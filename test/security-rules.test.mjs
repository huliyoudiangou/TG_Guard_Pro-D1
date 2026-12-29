import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { validateInitData, signSessionToken, verifySessionToken } from '../src/security.js';
import { normalizeBio, scoreText, extractUrlsAndText } from '../src/rules.js';
import { DEFAULT_BIO_RULES } from '../src/config.js';
import { parseD1ListJson } from '../scripts/setup-local.mjs';
import { parseWindowsProxyServer } from '../scripts/http-util.mjs';

test('WebApp initData 按官方 HMAC 算法验证，拒绝篡改、过期、未来时间与重复参数', async () => {
  const botToken = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh';
  const now = Math.floor(Date.now() / 1000);
  function rawData(authDate, uid = 42, extra = '') {
    const user = encodeURIComponent(JSON.stringify({ id: uid, first_name: 'A' }));
    const base = `auth_date=${authDate}&user=${user}${extra}`;
    const decoded = new URLSearchParams(base);
    const check = [...decoded.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${k}=${v}`).join('\n');
    const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
    const hash = createHmac('sha256', secret).update(check).digest('hex');
    return `${base}&hash=${hash}`;
  }
  assert.equal((await validateInitData(rawData(now), botToken, now)).ok, true);
  assert.equal((await validateInitData(rawData(now - 901), botToken, now)).ok, false);
  assert.equal((await validateInitData(rawData(now + 120), botToken, now)).ok, false);
  const tampered = rawData(now).replace(`%22id%22%3A42`, '%22id%22%3A43');
  assert.equal((await validateInitData(tampered, botToken, now)).ok, false);
  const dup = rawData(now) + '&user=%7B%22id%22%3A99%7D';
  assert.equal((await validateInitData(dup, botToken, now)).ok, false);
});

test('签名会话令牌防篡改并包含 uid/cid/purpose 绑定字段', async () => {
  const token = await signSessionToken({ sid: 's1', uid: '42', cid: '-1009', purpose: 'group_verify', exp: Date.now() + 10000 }, 'secret');
  const decoded = await verifySessionToken(token, 'secret');
  assert.equal(decoded.uid, '42');
  assert.equal(decoded.purpose, 'group_verify');
  assert.equal(await verifySessionToken(token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a'), 'secret'), null);
  assert.equal(await verifySessionToken(token, 'wrong-secret'), null);
});

test('简介归一化与计分能处理空格、emoji、零宽干扰，截图组合高置信，单弱词只转复核', () => {
  assert.equal(normalizeBio('可\u200B 上🤝门'), '可上门');
  const review = scoreText('可 上 门', DEFAULT_BIO_RULES);
  assert.ok(review.score >= 30 && review.score < 80);
  const shot = scoreText('😆相册：@bazhonshangmen_bazhon 😆双向号: @kek0129bot 🤣约课号: @kek0129 可上门', DEFAULT_BIO_RULES);
  assert.ok(shot.score >= 80, `expected high score, got ${shot.score}`);
});

test('外链识别覆盖协议链接、t.me、裸域名与 text_link 实体', () => {
  assert.equal(extractUrlsAndText({ text: '看这个 abc123.xyz/path' }).hasLink, true);
  assert.equal(extractUrlsAndText({ text: '加 t.me/+abc123' }).hasLink, true);
  assert.equal(extractUrlsAndText({ text: '点我', entities: [{ type: 'text_link', offset: 0, length: 2, url: 'https://hidden.example' }] }).hasLink, true);
  assert.equal(extractUrlsAndText({ text: '今天讨论 node 版本 2.0 更新' }).hasLink, false);
});

test('部署辅助函数能容错解析 Wrangler 输出与 Windows 代理字符串', () => {
  assert.equal(parseD1ListJson('noise\n[{"name":"guard","uuid":"abc"}]\nextra')[0].uuid, 'abc');
  assert.deepEqual(parseD1ListJson('bad'), []);
  assert.equal(parseWindowsProxyServer('http=127.0.0.1:7890;https=127.0.0.1:7897'), 'http://127.0.0.1:7897');
});
