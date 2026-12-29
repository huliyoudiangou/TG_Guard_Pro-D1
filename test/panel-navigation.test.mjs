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

  // 进入验证子菜单（原地编辑，不发新主页）；默认只开题库且已有 50 道内置题
  let m = await tap('p:verify');
  assert.equal(m.message_id, panel.message_id);
  assert.ok(m.text.includes('验证方式（极验 + 题库）'));
  assert.ok(m.text.includes('当前 50 题'));

  // 题库单独开启时禁止关闭题库（防双关）
  const sentCountBeforeToggle = tg.sent.length;
  m = await tap('cfg:qa');
  assert.equal((await DB.getSettings(env, null)).enableQa, true);
  assert.equal((await DB.getSettings(env, null)).geetestEnabled, false);
  assert.equal(tg.sent.length, sentCountBeforeToggle, '开关切换不额外发送主页消息');

  // 清空密钥后点开启极验会被拦截；填入密钥后可开启双验证
  env.GEETEST_ID = ''; env.GEETEST_KEY = '';
  await DB.setConfig(env, 'geetest_id', ''); await DB.setConfig(env, 'geetest_key', '');
  m = await tap('cfg:geetest');
  assert.equal((await DB.getSettings(env, null)).geetestEnabled, false);
  assert.ok(m.text.includes('极验密钥未配齐'));

  await tap('cfg:key:geetest_id');
  await reply('gt-my-id');
  await tap('cfg:key:geetest_key');
  await reply('gt-my-key');
  m = await tap('cfg:geetest');
  assert.equal((await DB.getSettings(env, null)).geetestEnabled, true);
  assert.ok(m.text.includes('极验 + 题库'));

  // 关闭题库后成为只开极验，此时禁止再关闭极验
  await tap('cfg:qa');
  assert.equal((await DB.getSettings(env, null)).enableQa, false);
  await tap('cfg:geetest');
  assert.equal((await DB.getSettings(env, null)).geetestEnabled, true);
  // 重新打开题库并关闭极验，回到默认只开题库
  await tap('cfg:qa');
  m = await tap('cfg:geetest');
  assert.equal((await DB.getSettings(env, null)).geetestEnabled, false);
  assert.equal((await DB.getSettings(env, null)).enableQa, true);
  assert.ok(m.text.includes('只开题库') && !m.text.includes('控制台'));

  // 修改观察期：错误输入保留状态，正确输入回到 p:verify
  m = await tap('cfg:watch');
  assert.ok(m.text.includes('输入设置'));
  m = await reply('abc');
  assert.ok(m.text.includes('输入有误'));
  assert.ok(await DB.getState(env, 1), '错误后输入状态保留');
  m = await reply('12');
  assert.ok(m.text.includes('观察期已设为 12 小时') && m.text.includes('验证方式（极验 + 题库）'));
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
