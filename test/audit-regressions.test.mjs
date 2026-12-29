import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import worker, { processUpdate } from '../src/index.js';
import * as DB from '../src/db.js';
import { verifyCaptcha } from '../src/verify.js';
import { recheckBios, cleanupExpiredSessions } from '../src/lifecycle.js';
import { sendMessage } from '../src/telegram.js';
import { readJson } from '../scripts/setup-local.mjs';
import { makeCtx, makeEnv, createInitData } from './helpers.mjs';

const origin = 'https://guard.example.workers.dev';

test('readJson 容忍 PowerShell 写入的 UTF-8 BOM；sendMessage 默认 HTML 且可覆盖', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-json-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'wrangler.json');
  fs.writeFileSync(file, '\uFEFF{"name":"custom","d1_databases":[{"database_id":"111"}]}', 'utf8');
  assert.equal(readJson(file).name, 'custom');

  const { env, tg } = await makeEnv(t);
  await sendMessage(env, 123, '<b>加粗</b>');
  await sendMessage(env, 123, 'plain', { parse_mode: undefined });
  assert.equal(tg.sent[0].body.parse_mode, 'HTML');
});

test('ADMIN_ID 主管理员即使不是群管理员，也绝不会被禁言或自动/按钮封禁', async (t) => {
  const { env, tg } = await makeEnv(t);
  env.ADMIN_ID = '42';
  const chatId = -10091;
  tg.bios.set('42', '双向号 约课号 可上门');
  await DB.upsertMember(env, { userId: 42, chatId, verifiedAt: Date.now() - 1000, watchUntil: 0 });
  await env.TG_GUARD_DB.prepare('UPDATE guard_members SET bio_checked_at=0 WHERE user_id=?').bind('42').run();
  await recheckBios(env, 5);
  assert.equal(tg.banned.has(`${chatId}:42`), false);

  // 验证超时清理也不处罚主管理员
  const { startVerification } = await import('../src/actions.js');
  await DB.setConfig(env, 'captcha_mode', 'off');
  await startVerification(env, { id: 42 }, chatId, origin);
  assert.equal(await DB.findActiveSession(env, 42, chatId), null); // 根本不为 ADMIN_ID 建会话

  // 伪造点击 ban_u:42
  await processUpdate({ update_id: 2, callback_query: { id: 'cbx', from: { id: 1 }, message: { message_id: 8, chat: { id: chatId } }, data: 'ban_u:42' } }, env, origin, makeCtx());
  assert.equal(tg.banned.has(`${chatId}:42`), false);
  assert.equal(tg.permissions.has(`${chatId}:42`), false);
});

test('过期会话在 Cron 前先发言也不能洗掉超时惩罚；ban API 限流失败保留下一轮重试', async (t) => {
  const { env, tg } = await makeEnv(t);
  await DB.setConfig(env, 'captcha_mode', 'off');
  const chatId = -10092, uid = 9501;
  const ctx = makeCtx();
  await processUpdate({ update_id: 1, message: { message_id: 1, chat: { id: chatId, type: 'supergroup' }, new_chat_members: [{ id: uid }] } }, env, origin, ctx);
  await ctx.flush();
  const oldSession = await DB.findActiveSession(env, uid, chatId);
  await env.TG_GUARD_DB.prepare('UPDATE guard_sessions SET expires_at=? WHERE id=?').bind(Date.now() - 1000, oldSession.id).run();

  // 模拟 banChatMember 首次 429 retry_after=5：失败不置 expired，不加失败次数
  tg.rateLimitOnce = 'banChatMember';
  await cleanupExpiredSessions(env);
  assert.equal((await DB.getSession(env, oldSession.id)).status, 'pending');
  assert.equal(await DB.getFailures(env, uid), 0);

  // 用户接着发言：startVerification 会先重试结算超时处罚，不再续发新会话
  await processUpdate({ update_id: 2, message: { message_id: 2, chat: { id: chatId, type: 'supergroup' }, from: { id: uid }, text: '绕过试试' } }, env, origin, makeCtx());
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(tg.banned.has(`${chatId}:${uid}`));
  assert.equal((await DB.getSession(env, oldSession.id)).status, 'expired');
  assert.equal(await DB.getFailures(env, uid), 1);
  assert.equal(await DB.findActiveSession(env, uid, chatId), null);
});

test('两个不同 isolate 语义的并发 handleJoin 由 D1 租约去重，只产生一个验证会话与一条提示', async (t) => {
  const { env, tg } = await makeEnv(t);
  const chatId = -10093, uid = 9601;
  const mk = (id) => ({ update_id: id, message: { message_id: id, chat: { id: chatId, type: 'supergroup' }, new_chat_members: [{ id: uid, first_name: 'A' }] } });
  await Promise.all([
    processUpdate(mk(101), env, origin, makeCtx()),
    processUpdate(mk(102), env, origin, makeCtx()),
    processUpdate(mk(103), env, origin, makeCtx()),
  ]);
  const rows = (await env.TG_GUARD_DB.prepare('SELECT * FROM guard_sessions WHERE user_id=?').bind(String(uid)).all()).results;
  assert.equal(rows.length, 1);
  const prompts = tg.sent.filter((m) => String(m.body.chat_id) === String(chatId) && (m.body.text.includes('安全验证') || m.body.text.includes('点击完成入群验证')));
  assert.equal(prompts.length, 1);
  const promptBody = prompts[0].body;
  assert.equal(String(promptBody.chat_id), String(chatId));
  assert.ok(promptBody.text.includes(`tg://user?id=${uid}`));
  const groupButton = promptBody.reply_markup.inline_keyboard[0][0];
  // 群消息严禁 web_app 按钮（模拟器会直接返回 BUTTON_TYPE_INVALID）；必须是私聊深链。
  assert.equal(groupButton.web_app, undefined);
  assert.ok(groupButton.url.startsWith('https://t.me/TestGuardBot?start=v_'));
  const startParam = new URL(groupButton.url).searchParams.get('start');
  assert.ok(startParam.length <= 64);

  // 别人的账号点这个深链不能领取验证页
  await processUpdate({ update_id: 201, message: { message_id: 201, chat: { id: 9999, type: 'private' }, from: { id: 9999 }, text: `/start ${startParam}` } }, env, origin, makeCtx());
  const deniedMsg = tg.sent.at(-1).body;
  assert.equal(deniedMsg.chat_id, 9999);
  assert.equal(deniedMsg.reply_markup, undefined);

  // 本人进入私聊深链后，收到合法的私聊 Web App 按钮并可打开验证页
  await processUpdate({ update_id: 202, message: { message_id: 202, chat: { id: uid, type: 'private' }, from: { id: uid }, text: `/start ${startParam}` } }, env, origin, makeCtx());
  const privatePrompt = tg.sent.at(-1).body;
  assert.equal(String(privatePrompt.chat_id), String(uid));
  const verifyButton = privatePrompt.reply_markup.inline_keyboard[0][0];
  assert.ok(verifyButton.web_app?.url.includes('/verify?token='));
  const verifyRes = await worker.fetch(new Request(verifyButton.web_app.url), env, makeCtx());
  assert.equal(verifyRes.status, 200);
  assert.ok((await verifyRes.text()).includes('入群安全验证'));
});

test('Cron 简介复查尊重群级白名单关闭；封禁失败采用约 1 小时退避而非直接 24h 忽略', async (t) => {
  const { env, tg } = await makeEnv(t);
  const protectedId = -10094, unprotectedId = -10095;
  await DB.setConfig(env, 'whitelist_only', 'true');
  await DB.setConfig(env, 'whitelist', String(protectedId));
  tg.bios.set('9701', '双向号 约课号 可上门');
  tg.bios.set('9702', '双向号 约课号 可上门');
  await DB.upsertMember(env, { userId: 9701, chatId: unprotectedId, verifiedAt: Date.now(), watchUntil: 0 });
  await DB.upsertMember(env, { userId: 9702, chatId: protectedId, verifiedAt: Date.now(), watchUntil: 0 });
  await env.TG_GUARD_DB.prepare('UPDATE guard_members SET bio_checked_at=0').run();

  tg.rateLimitOnce = 'banChatMember';
  await recheckBios(env, 5);
  assert.equal(tg.banned.has(`${unprotectedId}:9701`), false, '非白名单群不自动封');
  assert.equal(tg.banned.has(`${protectedId}:9702`), false, '模拟临时封禁失败');
  const row2 = await DB.getMember(env, 9702, protectedId);
  // 退避后下次到期时间约在 1 小时后（相对于 bio_checked_at + 24h），不应已刷新为 now
  assert.ok(Date.now() - Number(row2.bio_checked_at) > 22.9 * 3600 * 1000);
});

test('极验缺密钥、伪造签名或 bypass status 均 fail-closed；并发题库导入靠唯一索引不重复', async (t) => {
  const { env, tg } = await makeEnv(t);
  const token = JSON.stringify({ lot_number: 'lot_verify_1', captcha_output: 'o', pass_token: 'p', gen_time: String(Date.now()) });
  assert.equal((await verifyCaptcha('geetest', token, { geetest_id: '', geetest_key: '' })).ok, false);
  assert.equal((await verifyCaptcha('geetest', token, { geetest_id: 'gt-test-id', geetest_key: 'wrong-secret' })).ok, false);
  assert.equal((await verifyCaptcha('geetest', token, { geetest_id: 'gt-test-id', geetest_key: 'gt-test-secret-key' })).ok, true);
  tg.captchaBypass = true;
  assert.equal((await verifyCaptcha('geetest', token, { geetest_id: 'gt-test-id', geetest_key: 'gt-test-secret-key' })).ok, false);
  tg.captchaBypass = false;

  const item = { q: '并发唯一题测试 987?', a: '1' };
  const [a, b] = await Promise.all([DB.importQuestions(env, [item]), DB.importQuestions(env, [item])]);
  assert.equal(a + b, 1);
});
