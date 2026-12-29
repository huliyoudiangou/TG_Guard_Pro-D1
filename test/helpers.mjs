import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as DB from '../src/db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.args = []; }
  bind(...args) { const next = new Statement(this.db, this.sql); next.args = args; return next; }
  _stmt() { return this.db.prepare(this.sql); }
  first() { return this._stmt().get(...this.args) || null; }
  all() { return { results: this._stmt().all(...this.args), success: true, meta: {} }; }
  run() {
    if (/^\s*(SELECT|WITH)/i.test(this.sql) || /\bRETURNING\b/i.test(this.sql)) {
      return { results: this._stmt().all(...this.args), success: true, meta: { changes: 0 } };
    }
    const info = this._stmt().run(...this.args);
    return { success: true, meta: { changes: Number(info.changes || 0), last_row_id: Number(info.lastInsertRowid || 0) } };
  }
}

export class D1Mock {
  constructor() { this.sqlite = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Statement(this.sqlite, sql); }
  async batch(statements) {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const out = [];
      for (const s of statements) out.push(s.run());
      this.sqlite.exec('COMMIT');
      return out;
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
  }
  applyMigrations() {
    const sql = fs.readFileSync(path.join(ROOT, 'migrations', '0001_init.sql'), 'utf8');
    this.sqlite.exec(sql);
  }
  close() { this.sqlite.close(); }
}

export async function makeTelegramMock(t) {
  const state = {
    calls: [],
    bios: new Map(),
    admins: new Set(),
    banned: new Map(),
    permissions: new Map(),
    sent: [],
    webhook: { url: '' },
    nextMessageId: 100,
    captchaSuccess: true,
    rateLimitOnce: null,
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.startsWith('https://gcaptcha4.geetest.com/validate')) {
      const u = new URL(url);
      const params = Object.fromEntries(new URLSearchParams(String(options.body || '')));
      const { createHmac } = await import('node:crypto');
      const expectedSign = createHmac('sha256', 'gt-test-secret-key').update(params.lot_number || '').digest('hex');
      const captchaId = u.searchParams.get('captcha_id');
      const signOk = params.sign_token === expectedSign;
      state.captchaRequests = state.captchaRequests || [];
      state.captchaRequests.push({ kind: 'geetest', url, captchaId, params, signOk });
      const ok = state.captchaSuccess && signOk && captchaId === 'gt-test-id';
      return Response.json({ status: ok ? 'success' : 'error', result: ok ? 'success' : 'fail', reason: state.captchaBypass ? 'bypass status' : undefined });
    }
    if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/siteverify') || url.startsWith('https://www.google.com/recaptcha/api/siteverify')) {
      const kind = url.includes('turnstile') ? 'turnstile' : 'recaptcha';
      const params = Object.fromEntries(new URLSearchParams(String(options.body || '')));
      state.captchaRequests = state.captchaRequests || [];
      state.captchaRequests.push({ kind, url, params });
      const ok = state.captchaSuccess && Boolean(params.secret) && Boolean(params.response) && params.response !== 'bad-token';
      return Response.json({ success: ok, hostname: state.captchaHostname || 'guard.example.workers.dev' });
    }
    if (!url.startsWith('https://api.telegram.org/bot')) throw new Error(`Unexpected external fetch in test: ${url}`);
    const method = url.split('/').pop();
    const body = options.body ? JSON.parse(String(options.body)) : {};
    state.calls.push({ method, body });

    if (state.rateLimitOnce === method) {
      state.rateLimitOnce = null;
      return Response.json({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 5', parameters: { retry_after: 5 } }, { status: 429 });
    }
    let result;
    switch (method) {
      case 'getMe': result = { id: 999999, is_bot: true, first_name: 'Guard', username: 'TestGuardBot' }; break;
      case 'getChat':
        if (Number(body.chat_id) < 0) result = { id: body.chat_id, type: 'supergroup', title: '测试群', permissions: { can_send_messages: true } };
        else result = { id: body.chat_id, type: 'private', bio: state.bios.get(String(body.chat_id)) || '' };
        break;
      case 'getChatMember': {
        const uid = Number(body.user_id);
        const isAdmin = body.chat_id > 0 ? false : state.admins.has(`${body.chat_id}:${uid}`) || uid === 1;
        result = { status: isAdmin ? 'administrator' : 'member', user: { id: uid, is_bot: false, first_name: 'U' } };
        break;
      }
      case 'restrictChatMember': {
        const key = `${body.chat_id}:${body.user_id}`;
        if (state.admins.has(`${body.chat_id}:${body.user_id}`)) return Response.json({ ok: false, error_code: 400, description: 'user is an administrator of the chat' }, { status: 400 });
        state.permissions.set(key, body.permissions);
        result = true;
        break;
      }
      case 'banChatMember':
        state.banned.set(`${body.chat_id}:${body.user_id}`, body.until_date || 0);
        result = true;
        break;
      case 'unbanChatMember': result = true; break;
      case 'deleteMessage': result = true; break;
      case 'sendMessage': {
        // 复现 Telegram 真实限制：InlineKeyboard web_app 按钮只允许出现在机器人私聊。
        const buttons = (body.reply_markup?.inline_keyboard || []).flat();
        if (Number(body.chat_id) < 0 && buttons.some((b) => b.web_app)) {
          return Response.json({ ok: false, error_code: 400, description: 'Bad Request: BUTTON_TYPE_INVALID' }, { status: 400 });
        }
        const message = { message_id: state.nextMessageId++, chat: { id: Number(body.chat_id) }, text: body.text, ...body };
        state.sent.push({ method, body, message });
        result = message;
        break;
      }
      case 'editMessageText': {
        const message = { message_id: Number(body.message_id), chat: { id: Number(body.chat_id) }, text: body.text, ...body };
        state.edited = state.edited || [];
        state.edited.push(message);
        result = message;
        break;
      }
      case 'answerCallbackQuery': result = true; break;
      case 'setMyCommands': result = true; break;
      case 'setWebhook': state.webhook = { url: body.url, allowed_updates: body.allowed_updates, secret_token: body.secret_token }; result = true; break;
      case 'getWebhookInfo': result = { url: state.webhook.url, allowed_updates: state.webhook.allowed_updates }; break;
      default: result = true;
    }
    return Response.json({ ok: true, result });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  return state;
}

export async function makeEnv(t, { applyMigrationFirst = false } = {}) {
  const tg = await makeTelegramMock(t);
  const d1 = new D1Mock();
  if (applyMigrationFirst) d1.applyMigrations();
  t.after(() => d1.close());
  const env = {
    TG_GUARD_DB: d1,
    BOT_TOKEN: '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh',
    ADMIN_ID: '1',
    ADMIN_API_KEY: 'test-admin-api-key-123456',
    SESSION_SECRET: 'test-session-secret-at-least-32-bytes-long',
    GUARD_TEST_FAST_TIMERS: '1',
    GEETEST_ID: 'gt-test-id',
    GEETEST_KEY: 'gt-test-secret-key',
  };
  await DB.ensureDatabase(env, true);
  return { env, d1, tg };
}

export function makeCtx() {
  const tasks = [];
  return {
    waitUntil(promise) { tasks.push(Promise.resolve(promise)); },
    async flush() { await Promise.all(tasks); },
  };
}

export function createInitData(botToken, userId, authDate = Math.floor(Date.now() / 1000)) {
  const user = JSON.stringify({ id: userId, first_name: '测试', username: `u${userId}` });
  const params = new URLSearchParams({ auth_date: String(authDate), query_id: 'AAtest', user });
  // Node WebCrypto 同步生成 initData 签名用 crypto.subtle
  return (async () => {
    const enc = new TextEncoder();
    const keyData = await crypto.subtle.importKey('raw', enc.encode('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const secretKey = await crypto.subtle.sign('HMAC', keyData, enc.encode(botToken));
    const signKey = await crypto.subtle.importKey('raw', secretKey, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const dataCheckString = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('\n');
    const hashBytes = new Uint8Array(await crypto.subtle.sign('HMAC', signKey, enc.encode(dataCheckString)));
    const hash = [...hashBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    params.set('hash', hash);
    return params.toString();
  })();
}

export async function joinAndPass(env, userId, chatId, origin = 'https://guard.example.workers.dev') {
  const { processUpdate } = await import('../src/index.js');
  const { makeSessionToken } = await import('../src/actions.js');
  const ctx = makeCtx();
  await processUpdate({ update_id: Math.floor(Math.random() * 1e9), message: { message_id: 50 + userId, chat: { id: chatId, type: 'supergroup' }, from: { id: 777, first_name: 'inviter' }, new_chat_members: [{ id: userId, first_name: `U${userId}` }] } }, env, origin, ctx);
  await ctx.flush();
  const row = await env.TG_GUARD_DB.prepare("SELECT * FROM guard_sessions WHERE user_id=? AND chat_id=? AND status='pending' ORDER BY created_at DESC LIMIT 1").bind(String(userId), String(chatId)).first();
  if (!row) throw new Error('Expected verification session was not created');
  const token = await makeSessionToken(env, row);
  const body = { token, initData: await createInitData(env.BOT_TOKEN, userId), a: row.expected_answer, t: '' };
  const response = await (await import('../src/index.js')).default.fetch(new Request(`${origin}/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env, makeCtx());
  const data = await response.json();
  if (!data.ok) throw new Error(`Verification failed in helper: ${JSON.stringify(data)}`);
  return { session: row, token, body };
}
