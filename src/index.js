import * as DB from './db.js';
import { getSessionSecret, getWebhookSecret, safeEqual } from './security.js';
import { escapeHtml, sendMessage, tgCall } from './telegram.js';
import { handleCallback, handlePrivateMessage } from './admin.js';
import { handleGroupMessage, handleJoin, handleLeftMessage, handleMemberUpdate, handleVerifyPage, handleVerifySubmit, cleanupExpiredSessions, recheckBios } from './lifecycle.js';
import { healthReport, runSetup } from './setup.js';

export function getOrigin(req, env) {
  const fallback = new URL(req.url).origin;
  const configured = String(env.WORKER_URL || '').trim().replace(/\/+$/, '');
  return configured && /^https:\/\//i.test(configured) ? configured : fallback;
}

export async function processUpdate(update, env, origin, ctx) {
  if (update.callback_query) {
    return handleCallback(env, origin, update.callback_query);
  }
  if (update.chat_member) {
    return handleMemberUpdate(env, origin, update);
  }
  if (update.my_chat_member) {
    const m = update.my_chat_member.new_chat_member;
    const chatId = update.my_chat_member.chat?.id;
    if (m?.status === 'member' || m?.status === 'administrator') {
      const missing = [];
      if (m.status !== 'administrator' || m.can_restrict_members !== true) missing.push('can_restrict_members（封禁/限制成员）');
      if (m.status !== 'administrator' || m.can_delete_messages !== true) missing.push('can_delete_messages（删除消息）');
      if (missing.length && chatId) {
        const text = `⚠️ Guard 风控权限不完整，缺少：${missing.map(escapeHtml).join('、')}。在补齐前，未验证用户消息只能尽力删除，无法保证禁言/封禁。`;
        await sendMessage(env, chatId, text).catch(() => {});
      }
    }
    return;
  }
  const msg = update.message || update.edited_message;
  if (!msg || !msg.chat) return;
  if (msg.left_chat_member) return handleLeftMessage(env, msg);
  if (msg.new_chat_members) return handleJoin(env, origin, msg);
  if (msg.chat.type === 'private') return handlePrivateMessage(env, origin, msg);
  return handleGroupMessage(env, origin, msg, ctx);
}

function setupHtml() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Guard Pro 初始化</title><style>body{font-family:system-ui,sans-serif;max-width:520px;margin:48px auto;padding:20px;line-height:1.6}input,button{width:100%;box-sizing:border-box;padding:12px;margin:6px 0;font-size:15px}pre{background:#f3f4f6;padding:12px;border-radius:8px;white-space:pre-wrap;word-break:break-all}</style></head><body><h2>🛡 Guard Pro 初始化 / 体检</h2><p>请输入部署时生成的 <code>ADMIN_API_KEY</code>。此页面不会匿名初始化或开放修改。</p><input id="key" type="password" placeholder="ADMIN_API_KEY" autocomplete="off"><button id="run">执行初始化 / 修复 Webhook 并体检</button><pre id="out">等待操作…</pre><script>document.getElementById('run').onclick=async function(){const k=document.getElementById('key').value.trim();const out=document.getElementById('out');out.textContent='执行中…';try{const r=await fetch('/api/setup',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+k},body:'{}'});out.textContent=await r.text()}catch(e){out.textContent=String(e)}};</script></body></html>`;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;
    const origin = getOrigin(req, env);

    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/healthz') {
      const report = await healthReport(env);
      return Response.json(report, { status: report.ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
    }

    if (path === '/verify' && req.method === 'GET') return handleVerifyPage(req, env);
    if (path === '/submit' && req.method === 'POST') return handleVerifySubmit(req, env, ctx);

    if (path === '/setup' && req.method === 'GET') {
      return new Response(setupHtml(), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
    }

    if (path === '/api/setup' && req.method === 'POST') {
      const expected = env.ADMIN_API_KEY || '';
      const supplied = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      if (!expected || !safeEqual(expected, supplied)) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
      let body = {};
      try { body = await req.json(); } catch { /* empty body uses request origin */ }
      let publicUrl = origin;
      if (typeof body.publicUrl === 'string' && /^https:\/\//i.test(body.publicUrl)) {
        try {
          const candidate = new URL(body.publicUrl);
          const allowedHosts = [new URL(origin).hostname.toLowerCase(), ...(env.WORKER_URL ? [new URL(env.WORKER_URL).hostname.toLowerCase()] : [])];
          if (allowedHosts.includes(candidate.hostname.toLowerCase())) publicUrl = candidate.origin;
        } catch { /* keep request origin */ }
      }
      try {
        const result = await runSetup(env, publicUrl);
        return Response.json(result, { status: result.ok ? 200 : 207 });
      } catch (err) {
        return Response.json({ ok: false, error: err.message }, { status: 500 });
      }
    }

    if ((path === '/webhook' || path === '/') && req.method === 'POST') {
      try {
        const expected = await getWebhookSecret(env);
        const supplied = req.headers.get('x-telegram-bot-api-secret-token') || '';
        if (!safeEqual(expected, supplied)) return new Response('Forbidden', { status: 403 });
        const update = await req.json();
        ctx.waitUntil(processUpdate(update, env, origin, ctx).catch(async (err) => {
          console.error('processUpdate failed', err?.stack || err);
          await DB.addLog(env, 'update_error', { reason: err?.message || String(err) }).catch(() => {});
        }));
        return new Response('OK');
      } catch (err) {
        return Response.json({ ok: false, error: 'Bad request' }, { status: 400 });
      }
    }

    if (path === '/' && req.method === 'GET') {
      return Response.json({ service: 'Telegram Guard Pro', version: '10.3.0', health: '/healthz' });
    }
    return new Response('Not Found', { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      await DB.ensureDatabase(env);
      // 串行小批量执行，避免同时占用 Workers 6 个外连配额并超过 Free 套餐 50 子请求预算。
      await cleanupExpiredSessions(env).catch((err) => DB.addLog(env, 'cron_cleanup_error', { reason: err.message }).catch(() => {}));
      await recheckBios(env, 3).catch((err) => DB.addLog(env, 'cron_bio_error', { reason: err.message }).catch(() => {}));
      const now = Date.now();
      await env.TG_GUARD_DB.batch([
        env.TG_GUARD_DB.prepare('DELETE FROM guard_rate_limits WHERE reset_at<?').bind(now - 3600000),
        env.TG_GUARD_DB.prepare('DELETE FROM guard_logs WHERE id IN (SELECT id FROM guard_logs WHERE created_at<? LIMIT 500)').bind(now - 30 * 86400 * 1000),
        env.TG_GUARD_DB.prepare("DELETE FROM guard_sessions WHERE id IN (SELECT id FROM guard_sessions WHERE status!='pending' AND created_at<? LIMIT 300)").bind(now - 7 * 86400 * 1000),
        env.TG_GUARD_DB.prepare('DELETE FROM guard_handoffs WHERE expires_at<?').bind(now - 3600000),
      ]).catch(() => {});
    })());
  },
};

export { getSessionSecret };
