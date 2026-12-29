import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import worker, { processUpdate } from '../src/index.js';
import * as DB from '../src/db.js';
import { makeSessionToken, startVerification } from '../src/actions.js';
import { createInitData, makeCtx, makeEnv } from './helpers.mjs';

const origin = 'https://guard.example.workers.dev';

function runPageScript(html, initData, fetchImpl) {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim());
  const els = new Map();
  for (const id of ['btn', 'ans', 'msg', 'gt-status', 'gt-retry']) {
    els.set(id, { id, value: '', disabled: true, textContent: '', className: '', style: {}, listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } });
  }
  const appendedScripts = [];
  let gtSuccess = null, resets = { geetest: 0, turnstile: 0, recaptcha: 0 };
  const windowObj = { Telegram: { WebApp: { initData, ready() {}, expand() {}, close() {} } } };
  windowObj.initGeetest4 = (cfg, cb) => cb({ appendTo() {}, onSuccess(fn) { gtSuccess = fn; }, onError() {}, getValidate() { return { lot_number: 'lot_x', captcha_output: 'o', pass_token: 'p', gen_time: '1' }; }, reset() { resets.geetest++; } });
  windowObj.turnstile = { render(sel, opts) { windowObj._tsOpts = opts; return 71; }, reset(id) { resets.turnstile++; } };
  windowObj.grecaptcha = { render(el, opts) { windowObj._ggOpts = opts; return 72; }, reset(id) { resets.recaptcha++; } };

  vm.runInNewContext(scripts[0], {
    window: windowObj,
    location: { reload() {} },
    setTimeout: () => 0,
    fetch: fetchImpl,
    document: {
      getElementById: (id) => els.get(id) || null,
      querySelectorAll: () => [],
      createElement: () => ({}),
      head: { appendChild(el) { appendedScripts.push(el); } },
    },
  });
  return {
    els, appendedScripts, windowObj, resets,
    triggerGt() { gtSuccess(); },
    triggerTsToken(t) { windowObj._tsOpts.callback(t); },
    triggerTsExpire() { windowObj._tsOpts['expired-callback'](); },
    triggerGgToken(t) { windowObj._ggOpts.callback(t); },
  };
}

async function pageAndToken(env, uid, chatId) {
  await startVerification(env, { id: uid }, chatId, origin);
  const row = await DB.findActiveSession(env, uid, chatId);
  const token = await makeSessionToken(env, row);
  const res = await worker.fetch(new Request(`${origin}/verify?token=${encodeURIComponent(token)}`), env, makeCtx());
  return { row, token, html: await res.text() };
}

async function postSubmit(env, token, initData, a, t) {
  const res = await worker.fetch(new Request(`${origin}/submit`, { method: 'POST', body: JSON.stringify({ token, initData, a, t }) }), env, makeCtx());
  return res.json();
}

test('Cloudflare Turnstile 只开人机：页面不含私钥、渲染成功回调解锁、过期锁定、失败 reset，服务端校验成功', async (t) => {
  const { env, tg } = await makeEnv(t);
  await DB.setConfig(env, 'enable_qa', 'false');
  await DB.setConfig(env, 'captcha_enabled', 'true');
  await DB.setConfig(env, 'captcha_provider', 'turnstile');
  await DB.setConfig(env, 'turnstile_site_key', 'ts-public-site');
  await DB.setConfig(env, 'turnstile_secret_key', 'ts-super-secret');

  const uid = 9951, chatId = -10111;
  const { token, html } = await pageAndToken(env, uid, chatId);
  assert.ok(html.includes('ts-public-site'));
  assert.ok(!html.includes('ts-super-secret'), '私钥绝不能下发到网页 HTML');
  const initData = await createInitData(env.BOT_TOKEN, uid);
  let sent = null;
  const page = runPageScript(html, initData, async (u, o) => {
    sent = JSON.parse(o.body);
    return worker.fetch(new Request(u, { method: 'POST', headers: o.headers, body: o.body }), env, makeCtx());
  });
  assert.equal(page.appendedScripts.length, 1);
  assert.ok(page.appendedScripts[0].src.includes('challenges.cloudflare.com/turnstile/v0/api.js'));
  page.appendedScripts[0].onload();
  assert.equal(page.windowObj._tsOpts.sitekey, 'ts-public-site');
  assert.equal(page.els.get('btn').disabled, true);

  page.triggerTsToken('cf-token-1');
  assert.equal(page.els.get('btn').disabled, false);
  // 过期回调清空 token 并锁按钮
  page.triggerTsExpire();
  assert.equal(page.els.get('btn').disabled, true);
  page.triggerTsToken('cf-token-2');

  tg.captchaSuccess = false;
  await page.els.get('btn').onclick();
  assert.equal(page.resets.turnstile, 1);
  assert.equal(page.els.get('btn').disabled, true);
  tg.captchaSuccess = true;
  page.triggerTsToken('cf-token-3');
  await page.els.get('btn').onclick();
  assert.equal(sent.a, '');

  const calls = tg.captchaRequests.filter((c) => c.kind === 'turnstile');
  assert.equal(calls.length, 2, '只有实际提交到服务端时才调用 CF siteverify');
  assert.equal(calls.at(-1).params.secret, 'ts-super-secret');
  assert.equal(calls.at(-1).params.response, 'cf-token-3');
  assert.ok(await DB.getMember(env, uid, chatId));
});

test('Google reCAPTCHA v2 + 题库：显式渲染、回调解锁、hostname 错误拒绝，答案错误不消耗验证码', async (t) => {
  const { env, tg } = await makeEnv(t);
  await DB.setConfig(env, 'enable_qa', 'true');
  await DB.setConfig(env, 'captcha_enabled', 'true');
  await DB.setConfig(env, 'captcha_provider', 'recaptcha');
  await DB.setConfig(env, 'recaptcha_site_key', 'gg-public-site');
  await DB.setConfig(env, 'recaptcha_secret_key', 'gg-secret-value');

  const uid = 9952, chatId = -10112;
  const { row, token, html } = await pageAndToken(env, uid, chatId);
  assert.ok(html.includes('gg-public-site') && !html.includes('gg-secret-value'));
  const initData = await createInitData(env.BOT_TOKEN, uid);
  const page = runPageScript(html, initData, async (u, o) => worker.fetch(new Request(u, { method: 'POST', headers: o.headers, body: o.body }), env, makeCtx()));
  assert.ok(page.appendedScripts[0].src.includes('www.google.com/recaptcha/api.js'));
  page.appendedScripts[0].onload();
  assert.equal(typeof page.windowObj.__guardRecaptchaReady, 'function');
  page.windowObj.__guardRecaptchaReady();
  assert.equal(page.windowObj._ggOpts.sitekey, 'gg-public-site');

  // 只过 Google 不填答案仍锁定
  page.triggerGgToken('gg-tok-1');
  assert.equal(page.els.get('btn').disabled, true);
  const ans = page.els.get('ans');
  ans.value = row.expected_answer === '7' ? '8' : '7';
  ans.listeners.input();
  assert.equal(page.els.get('btn').disabled, false);
  await page.els.get('btn').onclick();
  assert.equal(page.resets.recaptcha, 0, '答错题目不重置 Google 验证组件');

  // 域名不匹配的 token 服务端拒绝并 reset
  tg.captchaHostname = 'evil-other-domain.example';
  ans.value = row.expected_answer;
  page.triggerGgToken('gg-tok-2');
  ans.listeners.input();
  await page.els.get('btn').onclick();
  assert.equal(page.resets.recaptcha, 1);

  // 正确域名 + 正确答案通过
  tg.captchaHostname = null;
  page.triggerGgToken('gg-tok-3');
  await page.els.get('btn').onclick();
  const calls = tg.captchaRequests.filter((c) => c.kind === 'recaptcha');
  assert.equal(calls.length, 2, '第一次错误域名调用了 siteverify，第一次答错题目未调用');
  assert.equal(calls.at(-1).params.secret, 'gg-secret-value');
  assert.equal(calls.at(-1).params.response, 'gg-tok-3');
  assert.ok(await DB.getMember(env, uid, chatId));
});

test('三家密钥分开保存且互不清除；开启中的平台切到缺密钥平台会被保护，旧 geetest_enabled 状态平滑继承', async (t) => {
  const { env } = await makeEnv(t);
  // 只存在旧字段 geetest_enabled=true 时，继承为已开启的极验
  await DB.setConfig(env, 'geetest_enabled', 'true');
  await DB.setConfig(env, 'geetest_id', 'keep-gt-id');
  await DB.setConfig(env, 'geetest_key', 'keep-gt-key');
  await DB.setConfig(env, 'captcha_enabled', '');
  const settings = await DB.getSettings(env, null);
  assert.equal(settings.humanEnabled, true);
  assert.equal(settings.captchaProvider, 'geetest');

  await DB.setConfig(env, 'captcha_enabled', 'true');
  await DB.setConfig(env, 'turnstile_site_key', 'ts1');
  await DB.setConfig(env, 'turnstile_secret_key', 'ts2');
  await DB.setConfig(env, 'recaptcha_site_key', 'gg1');
  await DB.setConfig(env, 'recaptcha_secret_key', 'gg2');
  await DB.setConfig(env, 'captcha_provider', 'turnstile');
  const switched = await DB.getSettings(env, null);
  assert.equal(switched.captchaProvider, 'turnstile');
  assert.equal(switched.humanEnabled, true);
  assert.equal(switched.captcha_mode, 'turnstile');
  assert.equal(switched.geetest_id, 'keep-gt-id');
  assert.equal(switched.recaptcha_secret_key, 'gg2');
});
