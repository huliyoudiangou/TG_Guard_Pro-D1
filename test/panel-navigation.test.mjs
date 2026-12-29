import test from 'node:test';
import assert from 'node:assert/strict';
import { processUpdate } from '../src/index.js';
import * as DB from '../src/db.js';
import { makeCtx, makeEnv } from './helpers.mjs';

const origin = 'https://guard.example.workers.dev';

test('后台子菜单原地编辑同一条消息；连续开关/输入完成后回到对应子菜单而非首页；错误可原地重试', async (t) => {
  const { env, tg } = await makeEnv(t);
  const adminChat = 1;
  let nextMsg = 500;

  await processUpdate({ update_id: 1, message: { message_id: nextMsg++, chat: { id: adminChat, type: 'private' }, from: { id: 1 }, text: '/start' } }, env, origin, makeCtx());
  const panel = tg.sent.at(-1).message;
  assert.ok(panel.text.includes('控制台'));

  const tap = async (data) => {
    await processUpdate({ update_id: nextMsg++, callback_query: { id: `cb_${nextMsg}`, from: { id: 1 }, message: { message_id: panel.message_id, chat: { id: adminChat, type: 'private' } }, data } }, env, origin, makeCtx());
    return tg.edited.at(-1);
  };
  const reply = async (text) => {
    await processUpdate({ update_id: nextMsg++, message: { message_id: nextMsg++, chat: { id: adminChat, type: 'private' }, from: { id: 1 }, text } }, env, origin, makeCtx());
    return tg.edited.at(-1);
  };

  // 进入验证子菜单：默认只开题库，平台预选极验 4
  let m = await tap('p:verify');
  assert.equal(m.message_id, panel.message_id);
  assert.ok(m.text.includes('验证方式与平台选择') && m.text.includes('当前 50 题'));

  // 防双关
  const sentCountBeforeToggle = tg.sent.length;
  await tap('cfg:qa');
  assert.equal((await DB.getSettings(env, null)).enableQa, true);
  assert.equal((await DB.getSettings(env, null)).humanEnabled, false);
  assert.equal(tg.sent.length, sentCountBeforeToggle);

  // 极验缺密钥时开启人机被拦截；填极验密钥后可开启
  env.GEETEST_ID = ''; env.GEETEST_KEY = '';
  await DB.setConfig(env, 'geetest_id', ''); await DB.setConfig(env, 'geetest_key', '');
  m = await tap('cfg:human');
  assert.equal((await DB.getSettings(env, null)).humanEnabled, false);
  assert.ok(m.text.includes('密钥未配齐'));
  await tap('cfg:key:geetest_id'); await reply('gt-my-id');
  await tap('cfg:key:geetest_key'); await reply('gt-my-key');
  m = await tap('cfg:human');
  assert.equal((await DB.getSettings(env, null)).humanEnabled, true);
  assert.ok(m.text.includes('极验 4'));

  // 开启人机状态下切到缺密钥平台会被保护；通过「全部平台密钥」页在线预填 CF 而不中断当前极验
  m = await tap('cfg:provider:turnstile');
  assert.equal((await DB.getSettings(env, null)).captchaProvider, 'geetest');
  assert.ok(m.text.includes('请先配齐'));
  m = await tap('cfg:keymenu');
  assert.ok(m.text.includes('全部平台密钥管理'));
  await tap('cfg:keycfg:turnstile_site_key'); m = await reply('cf-site-test');
  assert.ok(m.text.includes('全部平台密钥管理'), '预填备用平台密钥后留在密钥子页');
  await tap('cfg:keycfg:turnstile_secret_key'); await reply('cf-secret-test');
  assert.equal((await DB.getSettings(env, null)).humanEnabled, true, '预填密钥过程当前极验保持开启');
  m = await tap('cfg:provider:turnstile');
  let s = await DB.getSettings(env, null);
  assert.equal(s.humanEnabled && s.captchaProvider === 'turnstile', true);
  assert.ok(m.text.includes('已切换为 Cloudflare Turnstile') && m.text.includes('人机验证：<b>✅ 开启</b>'));

  // 切换到 Google reCAPTCHA v2 同理，三家密钥各自保留
  await tap('cfg:provider:recaptcha');
  assert.equal((await DB.getSettings(env, null)).captchaProvider, 'turnstile'); // 缺 Google 密钥被拒
  await tap('cfg:keymenu');
  await tap('cfg:keycfg:recaptcha_site_key'); await reply('gg-site-test');
  await tap('cfg:keycfg:recaptcha_secret_key'); await reply('gg-secret-test');
  await tap('p:verify');
  await tap('cfg:provider:recaptcha');
  s = await DB.getSettings(env, null);
  assert.equal(s.captchaProvider, 'recaptcha');
  assert.equal(s.humanEnabled, true);
  assert.equal(s.turnstile_secret_key, 'cf-secret-test');
  assert.equal(s.geetest_key, 'gt-my-key');

  // 只开人机时禁止关人机；再开题库回正常
  await tap('cfg:qa');
  assert.equal((await DB.getSettings(env, null)).enableQa, false);
  await tap('cfg:human');
  assert.equal((await DB.getSettings(env, null)).humanEnabled, true);
  await tap('cfg:qa');
  await tap('cfg:human');
  m = await tap('p:verify');
  assert.equal((await DB.getSettings(env, null)).humanEnabled, false);

  // 修改观察期：错误输入保留状态，正确输入回到验证子菜单
  m = await tap('cfg:watch');
  assert.ok(m.text.includes('输入设置'));
  m = await reply('abc');
  assert.ok(m.text.includes('输入有误'));
  assert.ok(await DB.getState(env, 1));
  m = await reply('12');
  assert.ok(m.text.includes('观察期已设为 12 小时') && m.text.includes('验证方式与平台选择'));
  assert.ok(!m.text.includes('控制台'), '表单完成后返回验证子菜单而非主页');
  assert.equal((await DB.getSettings(env, null)).watchHours, 12);

  // 添加简介规则完成后返回 p:bio
  await tap('p:bio');
  await tap('cfg:add_bio_rule');
  m = await reply('25|测试词A+测试词B');
  assert.ok(m.text.includes('简介风控规则') && m.text.includes('测试词A + 测试词B'));
  assert.ok(!m.text.includes('控制台'));

  // 白名单开关停留在白名单菜单；题库清空有二次确认
  await tap('p:wl');
  m = await tap('cfg:wl_mode');
  assert.ok(m.text.includes('授权群白名单') && m.text.includes('开启'));
  await tap('p:qa');
  m = await tap('cfg:clear_qa');
  assert.ok(m.text.includes('确认清空全部题库'));
  assert.ok(await DB.questionCount(env) > 0, '未确认前不清空');
});
