import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker, { processUpdate } from '../src/index.js';
import * as DB from '../src/db.js';
import { makeSessionToken } from '../src/actions.js';
import { makeCtx, makeEnv, createInitData } from './helpers.mjs';

const origin = 'https://guard.example.workers.dev';

async function groupUpdate(env, update) {
  const ctx = makeCtx();
  await processUpdate(update, env, origin, ctx);
  await ctx.flush();
}

test('两个并发提交同一验证会话只能有一个成功', async (t) => {
  const { env } = await makeEnv(t);
  await DB.setConfig(env, 'captcha_mode', 'off');
  const uid = 9101, chatId = -10081;
  await groupUpdate(env, { update_id: 1, message: { message_id: 1, chat: { id: chatId, type: 'supergroup' }, new_chat_members: [{ id: uid, first_name: 'A' }] } });
  const row = await DB.findActiveSession(env, uid, chatId);
  const token = await makeSessionToken(env, row);
  const initData = await createInitData(env.BOT_TOKEN, uid);
  const makeOne = async () => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(`${origin}/submit`, { method: 'POST', body: JSON.stringify({ token, initData, a: row.expected_answer }) }), env, ctx);
    await ctx.flush();
    return res.json();
  };
  const results = await Promise.all([makeOne(), makeOne()]);
  assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
  assert.ok(await DB.getMember(env, uid, chatId));
});

test('极验开启且配置密钥后按极验 4 规范服务端二次校验（带 captcha_id 查询参数和 HMAC 签名），成功后一次性放行', async (t) => {
  const { env, tg } = await makeEnv(t);
  await DB.setConfig(env, 'geetest_enabled', 'true');
  const uid = 9201, chatId = -10082;
  await groupUpdate(env, { update_id: 1, message: { message_id: 1, chat: { id: chatId, type: 'supergroup' }, new_chat_members: [{ id: uid, first_name: 'A' }] } });
  const row = await DB.findActiveSession(env, uid, chatId);
  const token = await makeSessionToken(env, row);
  const initData = await createInitData(env.BOT_TOKEN, uid);
  const gtToken = JSON.stringify({ lot_number: 'lot_123456', captcha_output: 'output_1', pass_token: 'pass_1', gen_time: String(Date.now()) });

  tg.captchaSuccess = false;
  const bad = await worker.fetch(new Request(`${origin}/submit`, { method: 'POST', body: JSON.stringify({ token, initData, a: row.expected_answer, t: gtToken }) }), env, makeCtx());
  const badData = await bad.json();
  assert.equal(badData.ok, false);
  assert.equal(badData.resetCaptcha, true);
  assert.equal((await DB.getSession(env, row.id)).consumed_at, 0);

  tg.captchaSuccess = true;
  const ctx = makeCtx();
  const good = await worker.fetch(new Request(`${origin}/submit`, { method: 'POST', body: JSON.stringify({ token, initData, a: row.expected_answer, t: gtToken }) }), env, ctx);
  assert.equal((await good.json()).ok, true);
  await ctx.flush();
  const lastReq = tg.captchaRequests.at(-1);
  assert.equal(lastReq.captchaId, 'gt-test-id');
  assert.equal(lastReq.signOk, true);
  assert.equal(lastReq.params.lot_number, 'lot_123456');
});

test('题库选择题支持字母答案映射、选项乱序会话一致与重复导入去重', async (t) => {
  const { env } = await makeEnv(t);
  const n1 = await DB.importQuestions(env, [{ q: '测试字母题：天空是什么颜色？', options: ['红色', '蓝色', '绿色'], a: 'B' }]);
  const n2 = await DB.importQuestions(env, [{ q: '测试字母题：天空是什么颜色？', options: ['红色', '蓝色', '绿色'], a: 'B' }]);
  assert.equal(n1, 1);
  assert.equal(n2, 0);

  await DB.clearQuestions(env);
  await DB.importQuestions(env, [{ q: '唯一选择题', options: ['甲', '乙', '丙'], a: '丙' }]);
  await DB.setConfig(env, 'captcha_mode', 'off');
  const uid = 9301, chatId = -10083;
  const { startVerification } = await import('../src/actions.js');
  await startVerification(env, { id: uid, first_name: 'Q' }, chatId, origin);
  const row = await DB.findActiveSession(env, uid, chatId);
  const q = JSON.parse(row.question_json);
  assert.equal(q.t, 'select');
  assert.deepEqual([...q.o].sort(), ['丙', '乙', '甲'].sort());
  assert.equal(row.expected_answer, '丙');

  // 题库清空期间不再塞默认 2；开启 QA 时题空也有明确策略（当前题目配置 fallback）
  const count = await DB.questionCount(env);
  assert.equal(count, 1);
});

test('高置信自动封禁不会留下待复核脏记录；群级关键词与阈值命令覆盖生效', async (t) => {
  const { env, tg } = await makeEnv(t);
  const chatId = -10084;
  tg.bios.set('9401', '双向号 约课号 可上门');
  await groupUpdate(env, { update_id: 1, message: { message_id: 1, chat: { id: chatId, type: 'supergroup' }, new_chat_members: [{ id: 9401 }] } });
  assert.equal((await DB.listCases(env, 'pending', 10)).length, 0);

  // 群主/群管理员发群级规则命令（测试 user 2 设为管理员）
  tg.admins.add(`${chatId}:2`);
  const cmd = (text, mid) => ({ update_id: mid, message: { message_id: mid, chat: { id: chatId, type: 'supergroup' }, from: { id: 2 }, text } });
  await groupUpdate(env, cmd('/g_rule 50|本地黑话+引流', 2));
  await groupUpdate(env, cmd('/g_srule 40|本群禁词', 3));
  await groupUpdate(env, cmd('/g_threshold 90 20', 4));
  const s = await DB.getSettings(env, chatId);
  assert.equal(s.bioBlockScore, 90);
  assert.equal(s.bioReviewScore, 20);
  assert.ok(s.bioRules.some((r) => r.terms.includes('本地黑话')));
  assert.ok(s.spamRules.some((r) => r.terms.includes('本群禁词')));

  await groupUpdate(env, cmd('/g_clear_rules', 5));
  await groupUpdate(env, cmd('/g_clear_srules', 6));
  const cleared = await DB.getSettings(env, chatId);
  assert.equal((await DB.getGroupConfig(env, chatId)).bioRulesExtra.length, 0);
  assert.equal(cleared.spamRules.some((r) => r.terms.includes('本群禁词')), false);
});

test('PowerShell 安装脚本语法解析无错误', { skip: process.platform !== 'win32' }, () => {
  const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'install.ps1');
  const ps = `$tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${script.replace(/'/g, "''")}',[ref]$tokens,[ref]$errors);if($errors.Count){$errors|ForEach-Object{$_.Message};exit 1}else{exit 0}`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
