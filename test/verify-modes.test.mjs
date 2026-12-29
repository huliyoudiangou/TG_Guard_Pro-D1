import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import worker, { processUpdate } from '../src/index.js';
import * as DB from '../src/db.js';
import { BUILTIN_QUESTIONS, BUILTIN_QUESTION_TARGET } from '../src/config.js';
import { makeSessionToken, startVerification } from '../src/actions.js';
import { createInitData, makeCtx, makeEnv } from './helpers.mjs';

const origin = 'https://guard.example.workers.dev';

function gtToken() {
  return JSON.stringify({ lot_number: `lot_${Date.now()}_${Math.random()}`, captcha_output: 'out_ok', pass_token: 'pass_ok', gen_time: String(Date.now()) });
}

async function getSessionPage(env, row) {
  const token = await makeSessionToken(env, row);
  const res = await worker.fetch(new Request(`${origin}/verify?token=${encodeURIComponent(token)}`), env, makeCtx());
  return { token, status: res.status, html: await res.text() };
}

async function submit(env, token, initData, a, t) {
  const res = await worker.fetch(new Request(`${origin}/submit`, { method: 'POST', body: JSON.stringify({ token, initData, a, t }) }), env, makeCtx());
  return res.json();
}

test('内置题库正好 50 题（30 简答 + 20 单选、无重复），旧 20 题库自动无重复补足且保留自定义题', async (t) => {
  assert.equal(BUILTIN_QUESTION_TARGET, 50);
  assert.equal(BUILTIN_QUESTIONS.length, 50);
  assert.equal(BUILTIN_QUESTIONS.filter((q) => Array.isArray(q.options)).length, 20);
  assert.equal(new Set(BUILTIN_QUESTIONS.map((q) => q.q)).size, 50);

  const { env } = await makeEnv(t);
  assert.equal(await DB.questionCount(env), 50);

  // 模拟线上已有 20 道默认题 + 1 道管理员自定义题，尚未执行 v2 种子版本标记
  const { d1 } = { d1: env.TG_GUARD_DB };
  await d1.prepare('DELETE FROM guard_questions').run();
  const first20 = BUILTIN_QUESTIONS.slice(0, 20);
  for (const item of first20) {
    await d1.prepare('INSERT INTO guard_questions(question,answer) VALUES(?,?)').bind(item.q, item.a).run();
  }
  await d1.prepare('INSERT INTO guard_questions(question,answer) VALUES(?,?)').bind('管理员自己加的特别题？', '特别答案').run();
  await DB.setConfig(env, 'questions_seeded', 'true');
  await DB.setConfig(env, 'questions_builtin_version', '1');
  await DB.setConfig(env, 'questions_cleared', 'false');
  await DB.ensureDatabase(env, true);

  assert.equal(await DB.questionCount(env), 51, '补足 30 道后成为 50 内置 + 1 自定义');
  assert.ok(await d1.prepare('SELECT id FROM guard_questions WHERE question=?').bind('管理员自己加的特别题？').first());
  // 再次初始化幂等，不重复插入
  await DB.ensureDatabase(env, true);
  assert.equal(await DB.questionCount(env), 51);

  // 手动清空不自动重灌；题库开启但题库为空时保持禁言、不发固定 1+1 会话；显式点击恢复才补回内置 50 题
  await DB.clearQuestions(env);
  assert.equal(await DB.questionCount(env), 0);
  await DB.ensureDatabase(env, true);
  assert.equal(await DB.questionCount(env), 0);
  const blocked = await startVerification(env, { id: 8899 }, -10999, origin);
  assert.equal(blocked, null);
  assert.equal(await DB.findActiveSession(env, 8899, -10999), null);
  const restored = await DB.restoreBuiltinQuestions(env);
  assert.equal(restored.added, 50);
  assert.equal(restored.total, 50);
});

function runPageScript(html, initData, fetchImpl) {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim());
  assert.equal(scripts.length, 1, '页面应只有一个内联业务脚本');
  const els = new Map();
  for (const id of ['btn', 'ans', 'msg', 'gt-status', 'gt-retry']) {
    els.set(id, { id, value: '', disabled: true, textContent: '', className: '', style: {}, listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } });
  }
  const appendedScripts = [];
  let gtCallback = null, gtSuccess = null, gtResetCount = 0, tsResetCount = 0, ggResetCount = 0;
  const windowObj = {
    Telegram: { WebApp: { initData, ready() {}, expand() {}, close() {} } },
  };
  const context = {
    window: windowObj,
    location: { reload() {} },
    setTimeout: () => 0,
    fetch: fetchImpl,
    document: {
      getElementById(id) { return els.get(id) || null; },
      querySelectorAll() { return []; },
      createElement() { return {}; },
      head: { appendChild(el) { appendedScripts.push(el); } },
    },
  };
  windowObj.turnstile = {
    render(sel, opts) { windowObj._tsOpts = opts; return 77; },
    reset(id) { tsResetCount++; windowObj._tsLastResetId = id; },
  };
  windowObj.grecaptcha = {
    render(el, opts) { windowObj._ggOpts = opts; return 88; },
    reset(id) { ggResetCount++; windowObj._ggLastResetId = id; },
  };
  windowObj.initGeetest4 = (cfg, cb) => {
    windowObj._lastGtConfig = cfg;
    cb({
      appendTo() {},
      onSuccess(fn) { gtSuccess = fn; },
      onError() {},
      getValidate() { return { lot_number: 'lot_vm_1', captcha_output: 'o', pass_token: 'p', gen_time: '123456' }; },
      reset() { gtResetCount++; },
    });
  };
  vm.runInNewContext(scripts[0], context);
  return {
    els, appendedScripts, windowObj,
    triggerGtSuccess() { assert.ok(gtSuccess); gtSuccess(); },
    triggerTsToken(t) { windowObj._tsOpts.callback(t); },
    triggerTsExpire() { windowObj._tsOpts['expired-callback'](); },
    triggerGgToken(t) { windowObj._ggOpts.callback(t); },
    triggerGgExpire() { windowObj._ggOpts['expired-callback'](); },
    getResetCount() { return gtResetCount; },
    getTsResetCount() { return tsResetCount; },
    getGgResetCount() { return ggResetCount; },
  };
}

test('默认只开题库：模拟真实页面脚本，输入答案立即解锁按钮且不加载极验脚本', async (t) => {
  const { env } = await makeEnv(t);
  const settings = await DB.getSettings(env, null);
  assert.equal(settings.enableQa, true);
  assert.equal(settings.geetestEnabled, false);

  const uid = 9901, chatId = -10101;
  await startVerification(env, { id: uid, first_name: 'A' }, chatId, origin);
  const row = await DB.findActiveSession(env, uid, chatId);
  const { html, token, status } = await getSessionPage(env, row);
  assert.equal(status, 200);
  assert.ok(html.includes('id="ans"') && !html.includes('<script src="https://static.geetest.com'));

  let postedBody = null;
  const initData = await createInitData(env.BOT_TOKEN, uid);
  const page = runPageScript(html, initData, async (url, opts) => {
    postedBody = JSON.parse(opts.body);
    return { json: async () => ({ ok: true }) };
  });
  assert.equal(page.appendedScripts.length, 0, '只开题库运行时绝不动态追加极验脚本');
  assert.equal(page.els.get('btn').disabled, true);
  const ans = page.els.get('ans');
  ans.value = row.expected_answer;
  ans.listeners.input();
  assert.equal(page.els.get('btn').disabled, false, '填入答案后按钮必须变为可点击');

  await page.els.get('btn').onclick();
  assert.equal(postedBody.t, '');
  assert.equal(page.els.get('msg').textContent.includes('验证通过'), true);
});

test('极验脚本加载与成功回调真实驱动按钮状态，验证码未通过时重置并要求重新极验', async (t) => {
  const { env } = await makeEnv(t);
  await DB.setConfig(env, 'enable_qa', 'true');
  await DB.setConfig(env, 'geetest_enabled', 'true');
  const uid = 9904, chatId = -10104;
  await startVerification(env, { id: uid }, chatId, origin);
  const row = await DB.findActiveSession(env, uid, chatId);
  const { html } = await getSessionPage(env, row);
  const initData = await createInitData(env.BOT_TOKEN, uid);
  let allow = false;
  let sentBody = null;
  const page = runPageScript(html, initData, async (url, opts) => {
    sentBody = JSON.parse(opts.body);
    return { json: async () => allow ? { ok: true } : { ok: false, msg: '极验校验未通过，请重新完成极验', resetCaptcha: true } };
  });

  assert.equal(page.appendedScripts.length, 1, '双开时应动态加载极验脚本');
  assert.equal(page.els.get('btn').disabled, true);
  // 模拟外部脚本 onload 初始化 gt4 组件
  page.appendedScripts[0].onload();
  assert.equal(page.windowObj._lastGtConfig.captchaId, 'gt-test-id');
  // 只填答案、不滑极验仍然不能提交
  const ans = page.els.get('ans');
  ans.value = row.expected_answer;
  ans.listeners.input();
  assert.equal(page.els.get('btn').disabled, true);
  // 完成极验后解锁
  page.triggerGtSuccess();
  assert.equal(page.els.get('btn').disabled, false);
  // 服务端拒绝后 resetCaptcha 清空 token 并调用组件 reset，再次锁住按钮直到重新完成
  await page.els.get('btn').onclick();
  assert.equal(page.getResetCount(), 1);
  assert.equal(page.els.get('btn').disabled, true);
  page.triggerGtSuccess();
  assert.equal(page.els.get('btn').disabled, false);
  allow = true;
  await page.els.get('btn').onclick();
  assert.ok(sentBody.t.includes('lot_vm_1'));
});

test('只开极验：页面不渲染题库输入框，a 为空 + 有效极验凭证即可通过', async (t) => {
  const { env, tg } = await makeEnv(t);
  await DB.setConfig(env, 'enable_qa', 'false');
  await DB.setConfig(env, 'geetest_enabled', 'true');
  const uid = 9902, chatId = -10102;
  await startVerification(env, { id: uid }, chatId, origin);
  const row = await DB.findActiveSession(env, uid, chatId);
  const { html, token } = await getSessionPage(env, row);
  assert.ok(html.includes('gt4.js') && html.includes('initGeetest4'));
  assert.ok(!html.includes('id="ans"'), '只开极验不显示答案输入框');

  const initData = await createInitData(env.BOT_TOKEN, uid);
  const result = await submit(env, token, initData, '', gtToken());
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(tg.captchaRequests.at(-1).signOk);
});

test('极验 + 题库双开：两个都满足才通过；答错题目不消耗极验凭证，允许只改答案重交', async (t) => {
  const { env, tg } = await makeEnv(t);
  await DB.setConfig(env, 'enable_qa', 'true');
  await DB.setConfig(env, 'geetest_enabled', 'true');
  const uid = 9903, chatId = -10103;
  await startVerification(env, { id: uid }, chatId, origin);
  const row = await DB.findActiveSession(env, uid, chatId);
  const { html, token } = await getSessionPage(env, row);
  assert.ok(html.includes('gt4.js') && html.includes('initGeetest4'));
  assert.ok(html.includes('id="ans"') && html.includes('① 完成人机验证'));

  const initData = await createInitData(env.BOT_TOKEN, uid);
  const gt = gtToken();
  // 缺极验 token 不通过
  assert.equal((await submit(env, token, initData, row.expected_answer, '')).ok, false);

  // 答错题目在服务端人机验证前拦截，返回 resetCaptcha=false/未设置，不浪费已滑好的极验
  const beforeCalls = (tg.captchaRequests || []).length;
  const wrongAns = row.expected_answer === '7' ? '8' : '7';
  const wrong = await submit(env, token, initData, wrongAns, gt);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.resetCaptcha, undefined);
  assert.equal((tg.captchaRequests || []).length, beforeCalls, '题目答错时不调用极验二次校验');

  const ok = await submit(env, token, initData, row.expected_answer, gt);
  assert.equal(ok.ok, true, JSON.stringify(ok));
});
