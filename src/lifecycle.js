import * as DB from './db.js';
import { verifySessionToken, validateInitData } from './security.js';
import { getSessionSecret } from './security.js';
import { escapeHtml, isGroupAdmin, isPrimaryAdmin, sendMessage, tgCall } from './telegram.js';
import { verifyCaptcha, buildVerifyPage } from './verify.js';
import { extractUrlsAndText, scoreText } from './rules.js';
import { createReview, fetchUserBio, isChatProtected, punishBan, restoreMember, restrictMember, scoreBioWithSettings, sessionShortCode, settleExpiredSessions, startVerification } from './actions.js';

export async function handleJoin(env, origin, msg, syntheticUser = null) {
  const chatId = String(msg.chat.id);
  const users = syntheticUser ? [syntheticUser] : (msg.new_chat_members || []);
  const settings = await DB.getSettings(env, chatId);
  if (!isChatProtected(settings, chatId)) return;
  for (const user of users) {
    if (!user) continue;
    // 使用 D1 单语句原子租约，跨 Worker isolate 也能防止 chat_member 与入群服务消息并发重复处理。
    const { randomToken } = await import('./security.js');
    const leaseToken = randomToken(12);
    if (!(await DB.acquireJoinLease(env, user.id, chatId, leaseToken))) continue;
    try {
      await handleJoinSingle(env, origin, msg, chatId, user, settings);
    } finally {
      await DB.releaseJoinLease(env, user.id, chatId, leaseToken).catch(() => {});
    }
  }
}

async function handleJoinSingle(env, origin, msg, chatId, user, settings) {
  if (!user) return;
  if (user.is_bot) {
    await punishBan(env, { userId: user.id, chatId, reason: '机器人账号进群', messageIds: [msg.message_id] }).catch(() => {});
    return;
  }
  if (isPrimaryAdmin(env, user.id) || await isGroupAdmin(env, chatId, user.id)) return;
  if (Number(msg.message_id) > 0) await tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: Number(msg.message_id) }, { retries: 1 }).catch(() => {});

  // 进群第一件事是等待禁言结果；失败时继续风控并通知管理员。
  try { await restrictMember(env, chatId, user.id); } catch (err) {
    await DB.addLog(env, 'restrict_failed', { userId: user.id, chatId, reason: err.message });
    await sendMessage(env, chatId, `⚠️ 限制新成员发言失败：${escapeHtml(err.message)}。请确认 Bot 拥有管理员封禁权限。`).catch(() => {});
  }

  const failures = await DB.getFailures(env, user.id);
  if (failures >= 3) {
    await punishBan(env, { userId: user.id, chatId, reason: '历史验证超时/失败累计 >= 3' }).catch(() => {});
    return;
  }
  // 去重同一入群同时产生的 chat_member 与 new_chat_members 事件。
  if (await DB.findActiveSession(env, user.id, chatId)) return;
  if (await DB.getPendingCaseForUser(env, user.id, chatId)) return;
  if (await DB.hasRecentBan(env, user.id, chatId, Date.now() - 10 * 60 * 1000)) return;

  let bio = '';
  let bioError = '';
  try { bio = await fetchUserBio(env, user.id); } catch (err) { bioError = err.message; }
  const score = scoreBioWithSettings(settings, bio);
  if (bioError) await DB.addLog(env, 'bio_fetch_failed', { userId: user.id, chatId, reason: bioError });

  if (score.score >= settings.bioBlockScore) {
    const caseId = `auto_${Date.now()}_${user.id}`;
    await DB.createCase(env, { id: caseId, userId: user.id, chatId, bio, score: score.score, reasons: score.reasons });
    await DB.resolveCase(env, caseId, 'banned', 'system').catch(() => {});
    await punishBan(env, { userId: user.id, chatId, reason: `简介高危自动封禁(${score.score})`, bio, messageIds: [msg.message_id] });
    return;
  }
  if (score.score >= settings.bioReviewScore) {
    await createReview(env, { userId: user.id, chatId, bio, score: score.score, reasons: score.reasons });
    return;
  }

  const member = await DB.getMember(env, user.id, chatId);
  const now = Date.now();
  const ttlMs = settings.verifiedTtlDays * 86400 * 1000;
  // 仅允许本群已验证成员在 10 分钟退群回跳窗口内免重复答题，跨群记录无效。
  if (member && Number(member.last_left_ts) > 0 && now - Number(member.last_left_ts) < 10 * 60 * 1000 && now - Number(member.verified_at) < ttlMs) {
    try { await restoreMember(env, chatId, user.id); return; } catch { /* fall through */ }
  }
  await startVerification(env, user, chatId, origin);
}

export async function handleMemberUpdate(env, origin, update) {
  const cm = update.chat_member;
  if (!cm || !cm.chat) return;
  const oldStatus = cm.old_chat_member?.status;
  const newStatus = cm.new_chat_member?.status;
  const user = cm.new_chat_member?.user;
  if (!user) return;
  if (newStatus === 'left' || newStatus === 'kicked' || oldStatus === 'member' && newStatus === 'left') {
    await DB.touchMemberLeft(env, user.id, cm.chat.id).catch(() => {});
    return;
  }
  if (user.is_bot && newStatus === 'member') {
    await punishBan(env, { userId: user.id, chatId: cm.chat.id, reason: 'Bot 账号通过 chat_member 进群' }).catch(() => {});
    return;
  }
  if ((newStatus === 'member' || newStatus === 'restricted') && (oldStatus === 'left' || oldStatus === 'kicked')) {
    await handleJoin(env, origin, { chat: cm.chat, message_id: 0, new_chat_members: [user] }, user);
  }
}

export async function handleLeftMessage(env, msg) {
  if (msg.left_chat_member) await DB.touchMemberLeft(env, msg.left_chat_member.id, msg.chat.id).catch(() => {});
}

export async function handleGroupMessage(env, origin, msg, ctx) {
  const chatId = String(msg.chat.id);
  const user = msg.from;
  if (!user) return;
  if (msg.sender_chat && String(msg.sender_chat.id) === chatId) return;
  if (msg.sender_chat && msg.sender_chat.type === 'channel') return;

  // 群内管理员命令
  if (msg.text && await isPrimaryOrGroupAdmin(env, chatId, user.id)) {
    if (await handleGroupAdminCommand(env, msg)) return;
  }

  const settings = await DB.getSettings(env, chatId);
  if (!isChatProtected(settings, chatId)) return;
  if (isPrimaryAdmin(env, user.id) || await isGroupAdmin(env, chatId, user.id)) return;

  if (user.is_bot) {
    await tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: msg.message_id }, { retries: 1 }).catch(() => {});
    await punishBan(env, { userId: user.id, chatId, reason: '未授权机器人账号发言', messageIds: [msg.message_id] }).catch(() => {});
    return;
  }

  const now = Date.now();
  const member = await DB.getMember(env, user.id, chatId);
  const validMember = member && now - Number(member.verified_at) < settings.verifiedTtlDays * 86400 * 1000;

  const content = extractUrlsAndText(msg);
  if (validMember) {
    if (content.joined && await DB.checkSpamHash(env, content.joined)) {
      await punishBan(env, { userId: user.id, chatId, reason: '命中已收录广告哈希', messageIds: [msg.message_id] }).catch(() => {});
      return;
    }
    const spamScore = scoreText(content.joined, settings.spamRules);
    const watching = Number(member.watch_until || 0) > now;
    if (spamScore.score >= 60 || watching && settings.watchBlockLinks && content.hasLink) {
      await tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: msg.message_id }, { retries: 1 }).catch(() => {});
      const strikes = await DB.incrementStrike(env, user.id, chatId).catch(() => 1);
      const reason = watching && settings.watchBlockLinks && content.hasLink ? `观察期禁发外链(第${strikes}次)` : `发言命中广告规则(${spamScore.score})`;
      await DB.addLog(env, 'watch_delete', { userId: user.id, chatId, reason, meta: content.joined.slice(0, 300) });
      if (strikes >= 3 || spamScore.score >= 80) {
        await punishBan(env, { userId: user.id, chatId, reason, messageIds: [msg.message_id] }).catch(() => {});
      } else if (await DB.checkRateLimit(env, `warn:${chatId}:${user.id}`, 2, 10 * 60 * 1000)) {
        const sent = await sendMessage(env, chatId, `⚠️ 新手观察期提醒：观察期内请勿发送外部或 t.me 链接（${strikes}/3，累计 3 次将封禁）。`).catch(() => null);
        if (sent?.message_id) ctx.waitUntil(delayDelete(env, chatId, sent.message_id, 15000));
      }
      return;
    }
    if (spamScore.score >= 30) {
      await tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: msg.message_id }, { retries: 1 }).catch(() => {});
      await DB.addLog(env, 'spam_delete', { userId: user.id, chatId, reason: `疑似广告词(${spamScore.score})`, meta: content.joined.slice(0, 300) });
      return;
    }
    return;
  }

  // 未验证用户：始终删除 + 限制，但不写入任何伪造的默认答案。
  await tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: msg.message_id }, { retries: 1 }).catch(() => {});
  await restrictMember(env, chatId, user.id).catch((err) => DB.addLog(env, 'restrict_failed', { userId: user.id, chatId, reason: err.message }));

  const activeReview = await DB.getPendingCaseForUser(env, user.id, chatId);
  if (activeReview) {
    if (await DB.checkRateLimit(env, `reviewwarn:${chatId}:${user.id}`, 1, 10 * 60 * 1000)) {
      await sendMessage(env, chatId, `🕵️ 该成员简介正在等待管理员复核，复核完成前请稍候。`).catch(() => {});
    }
    return;
  }

  // startVerification 内部会复用活跃会话，不会在每次被删消息时重复建会话。
  await startVerification(env, user, chatId, origin);
}

async function handleGroupAdminCommand(env, msg) {
  const text = msg.text.trim();
  const chatId = msg.chat.id;
  if (text.startsWith('/kill') && msg.reply_to_message) {
    const target = msg.reply_to_message;
    if (!target.from || isPrimaryAdmin(env, target.from.id) || await isGroupAdmin(env, chatId, target.from.id)) return true;
    const content = extractUrlsAndText(target);
    await Promise.all([
      tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: Number(msg.message_id) }, { retries: 1 }).catch(() => {}),
      tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: Number(target.message_id) }, { retries: 1 }).catch(() => {}),
      punishBan(env, { userId: target.from.id, chatId, reason: '管理员 /kill', messageIds: [msg.message_id, target.message_id] }).catch(() => {}),
      DB.addSpamHash(env, content.joined),
    ]);
    return true;
  }
  const configMatch = text.match(/^\/(g_rule|g_srule|g_watch|g_watch_links|g_threshold|g_clear_rules|g_clear_srules|g_info)(?:@\w+)?(?:\s+([\s\S]+))?$/i);
  if (!configMatch) return false;
  const cmd = configMatch[1].toLowerCase();
  const arg = (configMatch[2] || '').trim();
  if (cmd === 'g_rule') {
    const parts = arg.split('|');
    const weight = Number(parts[0]);
    const terms = (parts[1] || '').split('+').map((x) => x.trim()).filter(Boolean);
    if (!Number.isFinite(weight) || weight < 1 || weight > 200 || !terms.length) {
      await sendMessage(env, chatId, '格式：<code>/g_rule 30|关键词1+关键词2</code>（分数 1–200，同一组内用 + 表示同时出现才计分）');
      return true;
    }
    const { setGroupJsonList } = await import('./db.js');
    await setGroupJsonList(env, chatId, 'bioRulesExtra', { id: `g_${Date.now()}`, terms, weight });
    await sendMessage(env, chatId, `✅ 已为本群追加简介规则：权重 ${weight}，词组 ${terms.map(escapeHtml).join(' + ')}`);
    return true;
  }
  if (cmd === 'g_srule') {
    const parts = arg.split('|');
    const weight = Number(parts[0]);
    const terms = (parts[1] || '').split('+').map((x) => x.trim()).filter(Boolean);
    if (!Number.isFinite(weight) || weight < 1 || weight > 200 || !terms.length) {
      await sendMessage(env, chatId, '格式：<code>/g_srule 40|发言词1+发言词2</code>');
      return true;
    }
    const { setGroupJsonList } = await import('./db.js');
    await setGroupJsonList(env, chatId, 'spamRulesExtra', { id: `gs_${Date.now()}`, terms, weight });
    await sendMessage(env, chatId, '✅ 已为本群追加发言广告词规则。');
    return true;
  }
  if (cmd === 'g_threshold') {
    const [b, r] = arg.split(/[\s,，|]+/).map(Number);
    if (!Number.isFinite(b) || !Number.isFinite(r) || r > b || r < 1) {
      await sendMessage(env, chatId, '格式：/g_threshold 80 30（封禁分在前，复核分在后）');
      return true;
    }
    await DB.setGroupConfig(env, chatId, { bio_block_score: b, bio_review_score: r });
    await sendMessage(env, chatId, `✅ 本群简介阈值已设为：封禁 ≥${b}，复核 ≥${r}`);
    return true;
  }
  if (cmd === 'g_clear_srules') {
    await DB.setGroupConfig(env, chatId, { spamRulesExtra: [] });
    await sendMessage(env, chatId, '✅ 已清空本群自定义发言广告词（全局规则仍生效）。');
    return true;
  }
  if (cmd === 'g_watch') {
    const hours = Number.parseInt(arg, 10);
    if (!Number.isFinite(hours) || hours < 0 || hours > 720) { await sendMessage(env, chatId, '请输入 0–720 的小时数，0 表示关闭观察期。'); return true; }
    await DB.setGroupConfig(env, chatId, { watch_hours: hours });
    await sendMessage(env, chatId, `✅ 本群新手观察期已设为 ${hours} 小时（对之后通过验证的成员生效）。`);
    return true;
  }
  if (cmd === 'g_watch_links') {
    await DB.setGroupConfig(env, chatId, { watch_block_links: arg === 'on' ? 'true' : 'false' });
    await sendMessage(env, chatId, `✅ 本群观察期链接拦截：${arg === 'on' ? '开启' : '关闭'}`);
    return true;
  }
  if (cmd === 'g_clear_rules') {
    await DB.setGroupConfig(env, chatId, { bioRulesExtra: [] });
    await sendMessage(env, chatId, '✅ 已清空本群自定义简介规则（全局规则仍生效）。');
    return true;
  }
  if (cmd === 'g_info') {
    const s = await DB.getSettings(env, chatId);
    const cfg = await DB.getGroupConfig(env, chatId);
    await sendMessage(env, chatId, `本群设置：观察期 ${s.watchHours}h，禁外链 ${s.watchBlockLinks ? '是' : '否'}，封禁线 ${s.bioBlockScore}，复核线 ${s.bioReviewScore}\n本群追加简介规则：${(cfg.bioRulesExtra || []).length} 条；发言规则：${(cfg.spamRulesExtra || []).length} 条\n命令：/g_rule、/g_srule、/g_threshold、/g_watch、/g_watch_links on|off、/g_clear_rules、/g_clear_srules`);
    return true;
  }
  return false;
}

async function isPrimaryOrGroupAdmin(env, chatId, userId) {
  return isPrimaryAdmin(env, userId) || await isGroupAdmin(env, chatId, userId);
}

export async function handleVerifyPage(req, env) {
  const url = new URL(req.url);
  const token = url.searchParams.get('token') || '';
  const secret = await getSessionSecret(env);
  const payload = await verifySessionToken(token, secret);
  if (!payload || Number(payload.exp) < Date.now()) return new Response('验证链接无效或已过期，请回群重新点击验证按钮。', { status: 400 });
  const session = await DB.getSession(env, payload.sid);
  if (payload.purpose && payload.purpose !== 'group_verify') return new Response('验证令牌用途不匹配', { status: 400 });
  if (payload.uid && (!session || String(payload.uid) !== String(session.user_id))) return new Response('令牌与用户不匹配', { status: 403 });
  if (payload.cid && (!session || String(payload.cid) !== String(session.chat_id))) return new Response('令牌与群组不匹配', { status: 403 });
  if (!session || session.status !== 'pending' || session.consumed_at || Number(session.expires_at) < Date.now()) {
    return new Response('该验证会话已使用或已失效，请回群查看最新提示。', { status: 410 });
  }
  const settings = await DB.getSettings(env, session.chat_id);
  const initData = '';
  const html = buildVerifyPage({ session, settings, origin: url.origin, token, initData });
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' } });
}

export async function handleVerifySubmit(req, env, ctx) {
  const contentLength = Number(req.headers.get('content-length') || 0);
  if (contentLength > 32768) return Response.json({ ok: false, msg: '请求过大', retry: false }, { status: 413 });
  let body;
  try { body = await req.json(); } catch { return Response.json({ ok: false, msg: 'Invalid JSON' }, { status: 400 }); }
  const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown';
  if (!(await DB.checkRateLimit(env, `submit_ip:${ip}`, 40, 10 * 60 * 1000))) {
    return Response.json({ ok: false, msg: '提交过于频繁，请稍后再试', retry: false }, { status: 429 });
  }

  const secret = await getSessionSecret(env);
  const payload = await verifySessionToken(body.token, secret);
  if (!payload || Number(payload.exp) < Date.now()) return Response.json({ ok: false, msg: '会话签名无效或已过期', retry: false });
  const session = await DB.getSession(env, payload.sid);
  if (payload.purpose && (payload.purpose !== 'group_verify' || payload.uid && String(payload.uid) !== String(session?.user_id) || payload.cid && String(payload.cid) !== String(session?.chat_id))) {
    return Response.json({ ok: false, msg: '会话绑定信息不匹配', retry: false });
  }
  if (!session || session.status !== 'pending' || session.consumed_at || Number(session.expires_at) < Date.now()) {
    return Response.json({ ok: false, msg: '会话已失效，请重新获取验证链接', retry: false });
  }
  if (!(await DB.checkRateLimit(env, `submit_sid:${session.id}`, 12, 10 * 60 * 1000))) {
    return Response.json({ ok: false, msg: '尝试次数过多，请重新发起验证', retry: false }, { status: 429 });
  }

  const initCheck = await validateInitData(body.initData, env.BOT_TOKEN);
  if (!initCheck.ok) return Response.json({ ok: false, msg: initCheck.error });
  if (String(initCheck.user.id) !== String(session.user_id)) {
    await DB.addLog(env, 'verify_identity_mismatch', { userId: session.user_id, chatId: session.chat_id, reason: `initData uid=${initCheck.user.id}` });
    return Response.json({ ok: false, msg: '只能由被邀请入群的本人账号完成此验证', retry: false });
  }

  const settings = await DB.getSettings(env, session.chat_id);
  if (settings.enableQa) {
    const expected = String(session.expected_answer || '').trim().toLowerCase();
    const actual = String(body.a || '').trim().toLowerCase();
    if (!expected || !actual || actual !== expected) {
      return Response.json({ ok: false, msg: '答案不正确，请检查后再试' });
    }
  }

  if (!settings.enableQa && !settings.humanEnabled) {
    return Response.json({ ok: false, msg: '后台未启用题库或人机验证，请管理员检查设置', retry: false });
  }
  settings.expected_hostnames = [new URL(req.url).hostname.toLowerCase(), ...(env.WORKER_URL ? [new URL(env.WORKER_URL).hostname.toLowerCase()] : [])];
  const captcha = await verifyCaptcha(settings.humanEnabled ? settings.captchaProvider : 'off', body.t, settings, ip);
  if (!captcha.ok) return Response.json({ ok: false, msg: captcha.error, resetCaptcha: settings.humanEnabled });

  // 解禁前重新拉最新简介，防“进群干净、过验证后换简介”。
  let freshBio = '';
  try { freshBio = await fetchUserBio(env, session.user_id, true); } catch { freshBio = ''; }
  const bioScore = scoreBioWithSettings(settings, freshBio);
  if (bioScore.score >= settings.bioBlockScore) {
    const claimed = await DB.claimSession(env, session.id);
    if (claimed) {
      await DB.setSessionStatus(env, session.id, 'blocked_bio');
      await punishBan(env, { userId: session.user_id, chatId: session.chat_id, reason: `解禁前复查简介命中(${bioScore.score})`, bio: freshBio });
    }
    return Response.json({ ok: false, msg: '账号简介未通过安全检查', retry: false });
  }
  if (bioScore.score >= settings.bioReviewScore) {
    const claimed = await DB.claimSession(env, session.id);
    if (claimed) {
      await DB.setSessionStatus(env, session.id, 'review');
      await restrictMember(env, session.chat_id, session.user_id).catch(() => {});
      await createReview(env, { userId: session.user_id, chatId: session.chat_id, bio: freshBio, score: bioScore.score, reasons: bioScore.reasons });
    }
    return Response.json({ ok: false, msg: '账号已转入管理员人工复核，请留意群内通知', retry: false });
  }

  // 原子消费一次性会话，防并发重放。
  const claimed = await DB.claimSession(env, session.id);
  if (!claimed) return Response.json({ ok: false, msg: '该验证刚刚已被使用或已过期', retry: false });
  try {
    await restoreMember(env, session.chat_id, session.user_id);
    const now = Date.now();
    const watchUntil = settings.watchHours > 0 ? now + settings.watchHours * 3600 * 1000 : 0;
    await DB.upsertMember(env, { userId: session.user_id, chatId: session.chat_id, verifiedAt: now, watchUntil });
    await DB.resetFailures(env, session.user_id);
    await DB.setSessionStatus(env, session.id, 'passed');
    await DB.addLog(env, 'verify_pass', { userId: session.user_id, chatId: session.chat_id, reason: `观察期 ${settings.watchHours}h` });
  } catch (err) {
    await DB.releaseSessionClaim(env, session.id).catch(() => {});
    return Response.json({ ok: false, msg: `解除限制失败：${err.message}` });
  }

  if (session.message_id) ctx.waitUntil(tgCall(env, 'deleteMessage', { chat_id: Number(session.chat_id), message_id: Number(session.message_id) }, { retries: 1 }).catch(() => {}));
  const passedCode = await sessionShortCode(session.id);
  const okMsg = await sendMessage(env, session.chat_id, `✅ 验证编号 <b>${passedCode}</b> 已完成验证（<a href="tg://user?id=${session.user_id}">这位成员</a> 已解锁）`, { disable_web_page_preview: true }).catch(() => null);
  if (okMsg?.message_id) ctx.waitUntil(delayDelete(env, session.chat_id, okMsg.message_id, 5000));
  return Response.json({ ok: true });
}

export async function delayDelete(env, chatId, messageId, ms = 5000) {
  await new Promise((r) => setTimeout(r, env.GUARD_TEST_FAST_TIMERS ? 1 : ms));
  await tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: Number(messageId) }, { retries: 1 }).catch(() => {});
}

export async function cleanupExpiredSessions(env) {
  await settleExpiredSessions(env, { limit: 4 });
}

export async function recheckBios(env, limit = 3) {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  const members = await DB.listMembersForBioCheck(env, cutoff, limit);
  for (const row of members) {
    const localSettings = await DB.getSettings(env, row.chat_id);
    if (!isChatProtected(localSettings, row.chat_id) || isPrimaryAdmin(env, row.user_id) || await isGroupAdmin(env, row.chat_id, row.user_id)) {
      await DB.touchMemberBioChecked(env, row.user_id, row.chat_id).catch(() => {});
      continue;
    }
    try {
      const bio = await fetchUserBio(env, row.user_id, true);
      const score = scoreBioWithSettings(localSettings, bio);
      if (score.score >= localSettings.bioBlockScore) {
        const done = await punishBan(env, { userId: row.user_id, chatId: row.chat_id, reason: `已验证用户后续改简介为广告(${score.score})`, bio });
        if (!done) await DB.touchMemberBioChecked(env, row.user_id, row.chat_id);
      } else if (score.score >= localSettings.bioReviewScore) {
        await restrictMember(env, row.chat_id, row.user_id);
        await createReview(env, { userId: row.user_id, chatId: row.chat_id, bio, score: score.score, reasons: score.reasons });
        await DB.deleteMember(env, row.user_id, row.chat_id);
      } else {
        await DB.touchMemberBioChecked(env, row.user_id, row.chat_id);
      }
    } catch (err) {
      // 临时失败延后约 1 小时重试，既不无限卡前 5 名，也不会直接 24 小时不再检查。
      const retryStamp = Date.now() - 23 * 3600 * 1000;
      try { await env.TG_GUARD_DB.prepare('UPDATE guard_members SET bio_checked_at=? WHERE user_id=? AND chat_id=?').bind(retryStamp, String(row.user_id), String(row.chat_id)).run(); } catch { /* ignore */ }
      await DB.addLog(env, 'bio_recheck_failed', { userId: row.user_id, chatId: row.chat_id, reason: err.message }).catch(() => {});
    }
  }
  return members.length;
}
