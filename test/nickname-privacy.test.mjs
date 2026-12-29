import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { processUpdate } from '../src/index.js';
import * as DB from '../src/db.js';
import { makeSessionToken, sessionShortCode } from '../src/actions.js';
import { createInitData, makeCtx, makeEnv } from './helpers.mjs';

const origin = 'https://guard.example.workers.dev';

test('群验证与通过提示绝不暴露昵称或 username；用中性链接+4位编号让本人核对', async (t) => {
  const { env, tg } = await makeEnv(t);
  await DB.setConfig(env, 'captcha_mode', 'off');
  const chatId = -10096, uid = 9801;
  const spamNickname = '约课号@ad888';
  const spamUsername = 'ad888promo';
  const joinMsg = {
    message_id: 901, chat: { id: chatId, type: 'supergroup' },
    from: { id: 777 }, new_chat_members: [{ id: uid, first_name: spamNickname, username: spamUsername }],
  };
  await processUpdate({ update_id: 901, message: joinMsg }, env, origin, makeCtx());

  const groupMessages = tg.sent.filter((m) => Number(m.body.chat_id) === chatId);
  assert.ok(groupMessages.length >= 1);
  for (const m of groupMessages) {
    assert.ok(!m.body.text.includes(spamNickname), '群消息不得包含广告昵称');
    assert.ok(!m.body.text.includes(spamUsername), '群消息不得包含 username');
    assert.equal(m.body.reply_to_message_id, undefined, '不得引用进群消息带出昵称');
  }

  const prompt = groupMessages.find((m) => m.body.text.includes('验证编号'));
  assert.ok(prompt, '群消息应包含验证编号');
  assert.ok(prompt.body.text.includes('>这位成员</a>'), '使用中性可点提及');
  assert.ok(prompt.body.text.includes('tg://user?id=' + uid));
  assert.equal(prompt.body.disable_web_page_preview, true);

  // 群里的编号与私聊里的编号一致，且私聊显示“这是你的安全验证”
  const groupCode = prompt.body.text.match(/验证编号：<b>([A-Z2-9]{4})<\/b>/)[1];
  const deepUrl = prompt.body.reply_markup.inline_keyboard[0][0].url;
  const startParam = new URL(deepUrl).searchParams.get('start');
  await processUpdate({ update_id: 902, message: { message_id: 902, chat: { id: uid, type: 'private' }, from: { id: uid }, text: `/start ${startParam}` } }, env, origin, makeCtx());
  const privateMsg = tg.sent.at(-1).body;
  assert.ok(privateMsg.text.includes('这是你的安全验证') && privateMsg.text.includes(groupCode));

  // 提交验证通过后的群公告同样只显示编号与中性提及，不带昵称
  const session = await DB.findActiveSession(env, uid, chatId);
  assert.equal(await sessionShortCode(session.id), groupCode);
  const token = await makeSessionToken(env, session);
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(`${origin}/submit`, { method: 'POST', body: JSON.stringify({ token, initData: await createInitData(env.BOT_TOKEN, uid), a: session.expected_answer }) }), env, ctx);
  assert.equal((await res.json()).ok, true);
  await ctx.flush();

  const passMsg = tg.sent.filter((m) => Number(m.body.chat_id) === chatId).at(-1).body;
  assert.ok(passMsg.text.includes(groupCode) && passMsg.text.includes('已完成验证'));
  assert.ok(!passMsg.text.includes(spamNickname) && !passMsg.text.includes(spamUsername));
});
