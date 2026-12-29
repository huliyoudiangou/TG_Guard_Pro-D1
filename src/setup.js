import * as DB from './db.js';
import { getWebhookSecret } from './security.js';
import { tgCall } from './telegram.js';
import { getWebhookInfo, setWebhook } from './telegram-ext.js';

export const ALLOWED_UPDATES = ['message', 'edited_message', 'callback_query', 'chat_member', 'my_chat_member'];

export async function healthReport(env) {
  const checks = {
    d1Bound: Boolean(env.TG_GUARD_DB),
    botTokenSet: Boolean(env.BOT_TOKEN),
    adminIdSet: /^\d+/.test(String(env.ADMIN_ID || '').trim()),
    dbReady: false,
  };
  if (checks.d1Bound) {
    try {
      const rows = await env.TG_GUARD_DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('guard_config','guard_sessions','guard_members','guard_cases')").all();
      checks.dbReady = (rows.results || []).length === 4;
    } catch { checks.dbReady = false; }
  }
  const ok = Object.values(checks).every(Boolean);
  return { ok, version: '10.2.0', checks, status: ok ? 'ready' : 'needs_setup' };
}

export async function runSetup(env, publicUrl) {
  await DB.ensureDatabase(env, true);
  const base = String(publicUrl || '').replace(/\/+$/, '');
  if (!/^https:\/\//i.test(base)) throw new Error('Worker 公网地址必须是 https://');
  const secretToken = await getWebhookSecret(env);
  const me = await tgCall(env, 'getMe');
  if (me.username) await DB.setConfig(env, 'bot_username', me.username);
  await setWebhook(env, `${base}/webhook`, secretToken, ALLOWED_UPDATES);
  const adminIds = String(env.ADMIN_ID || '').split(',').map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
  for (const id of adminIds) {
    await tgCall(env, 'setMyCommands', {
      scope: { type: 'chat', chat_id: Number(id) },
      commands: [
        { command: 'start', description: '打开 Guard 管理面板' },
        { command: 'doctor', description: '系统体检' },
        { command: 'setup', description: '初始化 / 修复 Webhook' },
        { command: 'import_qa', description: '导入题库 JSON' },
        { command: 'clear_qa', description: '清空题库' },
        { command: 'restore_qa', description: '补齐内置 50 题' },
      ],
    }).catch(() => {});
  }
  const webhook = await getWebhookInfo(env);
  const health = await healthReport(env);
  return { ok: health.ok && webhook.url === `${base}/webhook`, health, botUsername: me.username, webhook };
}
