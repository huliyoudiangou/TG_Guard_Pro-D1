import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { processUpdate } from '../src/index.js';
import * as DB from '../src/db.js';
import { getWebhookSecret } from '../src/security.js';
import { makeSessionToken, startVerification } from '../src/actions.js';
import { cleanupExpiredSessions, handleVerifySubmit, recheckBios } from '../src/lifecycle.js';
import { makeCtx, makeEnv, createInitData, joinAndPass } from './helpers.mjs';

const origin = 'https://guard.example.workers.dev';

async function sendUpdate(env, update) {
  const ctx = makeCtx();
  await processUpdate(update, env, origin, ctx);
  await ctx.flush();
}

function memberMessage(chatId, userId, text, extra = {}) {
  return { message_id: Math.floor(Math.random() * 1000000) + 1000, chat: { id: chatId, type: 'supergroup' }, from: { id: userId, first_name: `U${userId}` }, ...(text ? { text } : {}), ...extra };
}

test('部署迁移 SQL 幂等、healthz、受保护初始化与 Webhook secret 校验', async (t) => {
  const { env, d1, tg } = await makeEnv(t, { applyMigrationFirst: true });
  // 运行时幂等建表在已有正式 migration 的库上重复执行不报错
  await DB.ensureDatabase(env, true);

  let health = await (await worker.fetch(new Request(`${origin}/healthz`), env, makeCtx())).json();
  assert.equal(health.ok, true);

  const unauth = await worker.fetch(new Request(`${origin}/api/setup`, { method: 'POST' }), env, makeCtx());
  assert.equal(unauth.status, 401);

  const setup = await worker.fetch(new Request(`${origin}/api/setup`, { method: 'POST', headers: { Authorization: `Bearer ${env.ADMIN_API_KEY}`, 'Content-Type': 'application/json' }, body: '{}' }), env, makeCtx());
  const setupData = await setup.json();
  assert.equal(setup.status, 200);
  assert.equal(setupData.ok, true);
  assert.equal(tg.webhook.url, `${origin}/webhook`);
  assert.ok(tg.webhook.allowed_updates.includes('chat_member'));
  assert.ok(tg.webhook.allowed_updates.includes('my_chat_member'));
  assert.ok(!tg.webhook.allowed_updates.includes('new_chat_members'));

  const badHook = await worker.fetch(new Request(`${origin}/webhook`, { method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': 'bad', 'Content-Type': 'application/json' }, body: '{}' }), env, makeCtx());
  assert.equal(badHook.status, 403);

  const secret = await getWebhookSecret(env);
  const goodHook = await worker.fetch(new Request(`${origin}/webhook`, { method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': secret, 'Content-Type': 'application/json' }, body: JSON.stringify({ update_id: 1, message: { ...memberMessage(-10010, 555, 'hi'), new_chat_members: [{ id: 555, first_name: 'New' }] } }) }), env, makeCtx());
  assert.equal(goodHook.status, 200);
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(await DB.findActiveSession(env, 555, -10010));
});

test('截图简介高置信自动封禁；单弱词保持禁言并转复核；管理员事件不重复建会话', async (t) => {
  const { env, tg } = await makeEnv(t);
  const chatId = -10020;
  tg.admins.add(`${chatId}:2`);
  const highUid = 6001;
  tg.bios.set(String(highUid), '😆相册：@bazhon 😆双向号: @kek0129bot 🤣约课号: @kek0129 可上门');
  const joinUpdate = (uid, messageId) => ({ update_id: messageId, message: { message_id: messageId, chat: { id: chatId, type: 'supergroup' }, from: { id: 2, first_name: 'admin' }, new_chat_members: [{ id: uid, first_name: 'N' }] } });
  await sendUpdate(env, joinUpdate(highUid, 1001));
  assert.ok(tg.banned.has(`${chatId}:${highUid}`), '高危简介应封禁');
  assert.equal(await DB.findActiveSession(env, highUid, chatId), null);

  const midUid = 6002;
  tg.bios.set(String(midUid), '可 上 门');
  await sendUpdate(env, joinUpdate(midUid, 1002));
  assert.equal(tg.banned.has(`${chatId}:${midUid}`), false);
  assert.equal(tg.permissions.get(`${chatId}:${midUid}`).can_send_messages, false);
  assert.equal(tg.permissions.get(`${chatId}:${midUid}`).can_react_to_messages, false);
  const pending = await DB.getPendingCaseForUser(env, midUid, chatId);
  assert.ok(pending, '中危简介应存在待复核记录');
  const countBefore = tg.sent.filter((m) => m.body.chat_id === chatId && m.text.includes('疑似广告')).length;

  // chat_member 状态迁移与重投不重复发复核提示
  await sendUpdate(env, { update_id: 1003, chat_member: { chat: { id: chatId, type: 'supergroup' }, from: { id: 2 }, old_chat_member: { status: 'left', user: { id: midUid } }, new_chat_member: { status: 'member', user: { id: midUid, first_name: 'N' } } } });
  const countAfter = tg.sent.filter((m) => m.body.chat_id === chatId && m.text.includes('疑似广告')).length;
  assert.equal(countAfter, countBefore);

  // 普通成员点放行无效
  await sendUpdate(env, { update_id: 1004, callback_query: { id: 'cb1', from: { id: 888 }, message: { message_id: pending.message_id, chat: { id: chatId } }, data: `rv:pass:${pending.id}` } });
  assert.equal((await DB.getCase(env, pending.id)).status, 'pending');

  // 群管理员点放行后进入正常验证
  await sendUpdate(env, { update_id: 1005, callback_query: { id: 'cb2', from: { id: 2 }, message: { message_id: pending.message_id, chat: { id: chatId } }, data: `rv:pass:${pending.id}` } });
  assert.equal((await DB.getCase(env, pending.id)).status, 'passed');
  assert.ok(await DB.findActiveSession(env, midUid, chatId));
});

test('验证必须本人 initData + 正确答案 + 一次性会话；缺密钥 fail-closed；本地群验证不跨群通用', async (t) => {
  const { env } = await makeEnv(t);
  await DB.setConfig(env, 'captcha_mode', 'off');
  const userA = 7001, chatA = -10031, chatB = -10032;
  await sendUpdate(env, { update_id: 1, message: { message_id: 11, chat: { id: chatA, type: 'supergroup' }, new_chat_members: [{ id: userA, first_name: 'A' }] } });

  const row = await DB.findActiveSession(env, userA, chatA);
  const token = await makeSessionToken(env, row);
  const submit = async (overrides = {}) => {
    const req = new Request(`${origin}/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, initData: '', a: row.expected_answer, ...overrides }) });
    const res = await worker.fetch(req, env, makeCtx());
    return res.json();
  };

  assert.equal((await submit({ initData: await createInitData(env.BOT_TOKEN, 7999) })).ok, false);
  assert.equal((await submit({ a: '2' })).ok, false); // 用户本群题若恰好答案是 2，这里用错误答案覆盖下方再校验
  const wrongAnswer = row.expected_answer === '2' ? '3' : '2';
  assert.equal((await submit({ a: wrongAnswer, initData: await createInitData(env.BOT_TOKEN, userA) })).ok, false);
  assert.equal((await submit({ initData: await createInitData(env.BOT_TOKEN, userA) })).ok, true);
  // 重放
  assert.equal((await submit({ initData: await createInitData(env.BOT_TOKEN, userA) })).ok, false);

  // 在 chatA 验证过，不代表能免验证进 chatB
  await sendUpdate(env, { update_id: 2, message: { message_id: 12, chat: { id: chatB, type: 'supergroup' }, new_chat_members: [{ id: userA, first_name: 'A' }] } });
  assert.ok(await DB.findActiveSession(env, userA, chatB), '另一群必须独立验证');

  // 开启极验但删掉密钥：即使答案对也不能放行
  const rowB = await DB.findActiveSession(env, userA, chatB);
  await DB.setConfig(env, 'geetest_enabled', 'true');
  await DB.setConfig(env, 'geetest_id', '');
  await DB.setConfig(env, 'geetest_key', '');
  env.GEETEST_ID = '';
  env.GEETEST_KEY = '';
  const failClosed = await handleVerifySubmit(new Request(`${origin}/submit`, { method: 'POST', body: JSON.stringify({ token: await makeSessionToken(env, rowB), initData: await createInitData(env.BOT_TOKEN, userA), a: rowB.expected_answer, t: 'x' }) }), env, makeCtx());
  const failData = await failClosed.json();
  assert.equal(failData.ok, false);
  const stillPending = await DB.getSession(env, rowB.id);
  assert.equal(stillPending.consumed_at, 0);
});

test('24 小时观察期删除外部链接、t.me 和裸域名，累计 3 次封禁；编辑消息同样拦截', async (t) => {
  const { env, tg } = await makeEnv(t);
  await DB.setConfig(env, 'captcha_mode', 'off');
  const chatId = -10041, uid = 8101;
  await joinAndPass(env, uid, chatId, origin);
  const member = await DB.getMember(env, uid, chatId);
  assert.ok(member.watch_until > Date.now() + 23 * 3600 * 1000);

  await sendUpdate(env, { update_id: 1, message: memberMessage(chatId, uid, '正常聊天没有问题') });
  assert.ok(!tg.banned.has(`${chatId}:${uid}`));

  for (const text of ['https://example.com/a', 't.me/+abc', '看看 abc123.xyz']) {
    const m = memberMessage(chatId, uid, text);
    await sendUpdate(env, { update_id: m.message_id, message: m });
  }
  assert.ok(tg.banned.has(`${chatId}:${uid}`), '观察期第 3 次发外链应封禁');

  // 另一个用户：edited_message 发裸域名也删除并计 strike
  const uid2 = 8102;
  await joinAndPass(env, uid2, chatId, origin);
  const editMsg = memberMessage(chatId, uid2, 'edited到 https://evil.test', { edited_message: true });
  await sendUpdate(env, { update_id: 77, edited_message: editMsg });
  assert.equal((await DB.getMember(env, uid2, chatId)).strikes, 1);
});

test('验证时临时把简介改广告不解禁；已验证后 24h 改简介会被 Cron 复查抓出', async (t) => {
  const { env, tg } = await makeEnv(t);
  await DB.setConfig(env, 'captcha_mode', 'off');
  const chatId = -10051, uid = 8201;
  await sendUpdate(env, { update_id: 1, message: { message_id: 1, chat: { id: chatId, type: 'supergroup' }, new_chat_members: [{ id: uid, first_name: 'A' }] } });
  const row = await DB.findActiveSession(env, uid, chatId);
  tg.bios.set(String(uid), '双向号 @bad 约课号 @bad2 可上门');
  const token = await makeSessionToken(env, row);
  const res = await worker.fetch(new Request(`${origin}/submit`, { method: 'POST', body: JSON.stringify({ token, initData: await createInitData(env.BOT_TOKEN, uid), a: row.expected_answer, t: '' }) }), env, makeCtx());
  assert.equal((await res.json()).ok, false);
  assert.ok(tg.banned.has(`${chatId}:${uid}`));

  // 已验证用户后改简介
  const uid2 = 8202;
  await joinAndPass(env, uid2, chatId, origin);
  tg.bios.set(String(uid2), '双向号 @bad 约课号 @bad2');
  await env.TG_GUARD_DB.prepare('UPDATE guard_members SET bio_checked_at=0 WHERE user_id=? AND chat_id=?').bind(String(uid2), String(chatId)).run();
  await recheckBios(env, 5);
  assert.ok(tg.banned.has(`${chatId}:${uid2}`));
});

test('超时清理使用合法秒级 until_date（>30 秒），累计失败 3 次永久封禁；管理员不会被自动封禁', async (t) => {
  const { env, tg } = await makeEnv(t);
  const chatId = -10061, uid = 8301;
  for (let i = 1; i <= 3; i++) {
    await startVerification(env, { id: uid, first_name: 'A' }, chatId, origin);
    await env.TG_GUARD_DB.prepare("UPDATE guard_sessions SET expires_at=? WHERE user_id=? AND status='pending'").bind(Date.now() - 1000, String(uid)).run();
    await cleanupExpiredSessions(env);
    const banBody = tg.calls.filter((c) => c.method === 'banChatMember' && c.body.user_id === uid).pop()?.body;
    assert.ok(banBody, '超时应有 banChatMember');
    if (i < 3) {
      assert.ok(banBody.until_date > Math.floor(Date.now() / 1000) + 30);
      // 模拟临时封禁到期后用户重新入群
      tg.banned.delete(`${chatId}:${uid}`);
    } else {
      assert.equal(banBody.until_date, undefined);
    }
  }

  // 管理员即使发言内容异常也不封不禁
  tg.admins.add(`${chatId}:5`);
  await sendUpdate(env, { update_id: 99, message: memberMessage(chatId, 5, '双向号 @admin 约课号') });
  assert.ok(!tg.banned.has(`${chatId}:5`));
});

test('白名单仅保护模式真正生效，/kill 记录广告哈希，群级 0 小时覆盖不被全局 24 小时吞掉', async (t) => {
  const { env, tg } = await makeEnv(t);
  const chatId = -10071, uid = 8401;
  await DB.setConfig(env, 'whitelist_only', 'true');
  await DB.setConfig(env, 'whitelist', '-100999');
  await sendUpdate(env, { update_id: 1, message: { message_id: 1, chat: { id: chatId, type: 'supergroup' }, new_chat_members: [{ id: uid, first_name: 'A' }] } });
  assert.equal(await DB.findActiveSession(env, uid, chatId), null);

  // 群级观察期 0 生效
  await DB.setGroupConfig(env, chatId, { watch_hours: 0 });
  assert.equal((await DB.getSettings(env, chatId)).watchHours, 0);

  // 主管理员回复 /kill
  await DB.setConfig(env, 'whitelist_only', 'false');
  const target = memberMessage(chatId, uid, '特别广告文案 abcd1234');
  const kill = memberMessage(chatId, 1, '/kill');
  kill.reply_to_message = target;
  await sendUpdate(env, { update_id: 2, message: kill });
  assert.ok(tg.banned.has(`${chatId}:${uid}`));
  assert.equal(await DB.checkSpamHash(env, '特别广告文案 abcd1234'), true);
});
