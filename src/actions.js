import { FULL_RESTRICTIONS, NORMAL_PERMISSIONS } from './config.js';
import * as DB from './db.js';
import { randomToken, signSessionToken } from './security.js';
import { escapeHtml, isGroupAdmin, isPrimaryAdmin, sendMessage, tgCall } from './telegram.js';
import { scoreText } from './rules.js';

const bioCache = new Map();

export async function fetchUserBio(env, userId, fresh = false) {
  const key = String(userId);
  const cached = bioCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < 120000) return cached.bio;
  const chat = await tgCall(env, 'getChat', { chat_id: Number(userId) }, { retries: 2 });
  const bio = typeof chat.bio === 'string' ? chat.bio : '';
  bioCache.set(key, { at: Date.now(), bio });
  if (bioCache.size > 1000) bioCache.delete(bioCache.keys().next().value);
  return bio;
}

export async function restrictMember(env, chatId, userId) {
  if (isPrimaryAdmin(env, userId)) return false;
  return tgCall(env, 'restrictChatMember', { chat_id: Number(chatId), user_id: Number(userId), permissions: FULL_RESTRICTIONS, use_independent_chat_permissions: true }, { retries: 2 });
}

export async function restoreMember(env, chatId, userId) {
  return tgCall(env, 'restrictChatMember', { chat_id: Number(chatId), user_id: Number(userId), permissions: NORMAL_PERMISSIONS, use_independent_chat_permissions: true }, { retries: 2 });
}

export async function banMember(env, chatId, userId, untilDateSeconds = 0) {
  if (isPrimaryAdmin(env, userId)) {
    await DB.addLog(env, 'ban_skipped_admin', { userId, chatId, reason: '目标是主管理员 ADMIN_ID，跳过封禁' });
    return false;
  }
  if (await isGroupAdmin(env, chatId, userId)) {
    await DB.addLog(env, 'ban_skipped_admin', { userId, chatId, reason: '目标是群主或管理员，跳过封禁' });
    return false;
  }
  const body = { chat_id: Number(chatId), user_id: Number(userId) };
  if (untilDateSeconds) body.until_date = Math.floor(untilDateSeconds);
  await tgCall(env, 'banChatMember', body, { retries: 2 });
  await DB.deleteMember(env, userId, chatId).catch(() => {});
  return true;
}

export function isChatProtected(settings, chatId) {
  if (!settings.whitelistOnly) return true;
  return settings.whitelist.includes(String(chatId));
}

export async function notifyPrimaryAdmins(env, text, extra = {}) {
  const ids = String(env.ADMIN_ID || '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x));
  for (const id of ids) {
    try { await sendMessage(env, id, text, extra); } catch { /* admin may not have started the bot */ }
  }
}

export async function makeSessionToken(env, session) {
  const { getSessionSecret } = await import('./security.js');
  const secret = await getSessionSecret(env);
  return signSessionToken({ sid: session.id, uid: String(session.user_id || session.userId), cid: String(session.chat_id || session.chatId), purpose: 'group_verify', exp: Number(session.expires_at || session.expiresAt) }, secret);
}

export async function sessionShortCode(sessionOrId) {
  const sessionId = typeof sessionOrId === 'string' ? sessionOrId : sessionOrId.id;
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(sessionId))));
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆的 0/1/I/O
  return Array.from(bytes.slice(0, 4), (b) => alphabet[b & 31]).join('');
}

export async function getBotUsername(env) {
  const configured = (await DB.getSettings(env)).bot_username;
  if (configured && /^[A-Za-z0-9_]{3,32}$/.test(configured)) return configured;
  const me = await tgCall(env, 'getMe');
  if (!me.username) throw new Error('Bot 未设置 username');
  await DB.setConfig(env, 'bot_username', me.username);
  return me.username;
}

export async function sendSessionPrompt(env, origin, session) {
  const chatId = session.chat_id || session.chatId;
  const userId = session.user_id || session.userId;
  // Telegram 限制群消息内联键盘不能使用 web_app 按钮；先用普通 URL 按钮跳转私聊深链，再在私聊发 Web App 按钮。
  const handoffToken = randomToken(24); // 32 字符，带 v_ 前缀后 34 字符，满足 start 参数 ≤64 字符
  const expiresAt = Number(session.expires_at || session.expiresAt);
  await DB.insertHandoff(env, handoffToken, session.id, expiresAt);
  const botUsername = await getBotUsername(env);
  const deepLink = `https://t.me/${botUsername}?start=v_${handoffToken}`;
  const shortCode = await sessionShortCode(session);
  const sent = await sendMessage(env, chatId, `🛡️ <b>新成员安全验证</b>\n\n验证编号：<b>${shortCode}</b>\n<a href="tg://user?id=${userId}">这位成员</a> 请在 3 分钟内完成验证（仅本人可操作）。\n\n1️⃣ 点击下方按钮进入机器人私聊\n2️⃣ 如有提示请点 <b>Start / 开始</b>\n3️⃣ 核对私聊里的编号也是 <b>${shortCode}</b>，点击「开始验证」`, {
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [
      [{ text: '🤖 点击进行验证', url: deepLink }],
      [{ text: '拉黑 (Ban)', callback_data: `ban_u:${userId}` }],
    ] },
  });
  if (sent.message_id) await DB.setSessionMessage(env, session.id, sent.message_id).catch(() => {});
  return sent;
}

export async function handleVerifyDeepLink(env, origin, msg, handoffToken) {
  const session = await DB.getSessionByHandoff(env, handoffToken);
  if (!session || session.status !== 'pending' || session.consumed_at || Number(session.expires_at) < Date.now()) {
    return sendMessage(env, msg.chat.id, '⚠️ 该验证链接已过期或已使用，请回群重新点击最新验证按钮。');
  }
  if (String(session.user_id) !== String(msg.from.id)) {
    await DB.addLog(env, 'handoff_identity_mismatch', { userId: session.user_id, chatId: session.chat_id, reason: `deep link opened by ${msg.from.id}` });
    return sendMessage(env, msg.chat.id, '⚠️ 这个验证入口不属于你的账号，不能替他人完成验证。请回群点击发给你本人的验证按钮。');
  }
  const token = await makeSessionToken(env, session);
  const shortCode = await sessionShortCode(session);
  const webAppUrl = `${origin}/verify?token=${encodeURIComponent(token)}`;
  return sendMessage(env, msg.chat.id, `🔐 <b>这是你的安全验证</b>\n\n验证编号：<b>${shortCode}</b>\n已确认是你本人的会话，请在 3 分钟内点击下面按钮（将在 Telegram 内打开验证页）。`, {
    reply_markup: { inline_keyboard: [[{ text: '🤖 开始验证', web_app: { url: webAppUrl } }]] },
  });
}

export async function startVerification(env, user, chatId, origin) {
  if (!user || isPrimaryAdmin(env, user.id)) return null;
  try {
    await restrictMember(env, chatId, user.id);
  } catch (err) {
    await DB.addLog(env, 'restrict_failed', { userId: user.id, chatId, reason: err.message });
    await notifyPrimaryAdmins(env, `⚠️ 无法禁言新成员 <code>${escapeHtml(user.id)}</code>（群 <code>${chatId}</code>）：${escapeHtml(err.message)}\n请检查 Bot 是否拥有「封禁用户 / 限制成员」管理员权限。`);
  }

  // 在创建新会话前先结算已过期待罚会话；若封禁 API 暂失败，保留限制且不发放新会话防续期绕过。
  const settledTimeouts = await settleExpiredSessions(env, { userId: user.id, chatId, limit: 5 });
  if (settledTimeouts > 0) return null; // 刚完成超时封禁的用户不再发新验证会话
  if (await DB.hasExpiredPendingSession(env, user.id, chatId)) {
    await DB.addLog(env, 'timeout_punish_pending_retry', { userId: user.id, chatId });
    return null;
  }

  const existing = await DB.findActiveSession(env, user.id, chatId);
  if (existing) return existing;

  const settings = await DB.getSettings(env, chatId);
  if (!settings.enableQa && !settings.geetestEnabled) {
    await DB.addLog(env, 'verify_config_disabled', { chatId, reason: '题库与极验均未开启，拒绝放行未验证用户' });
    return null;
  }
  let question = { t: 'none', q: '' };
  let answer = '';
  if (settings.enableQa) {
    const randomQ = await DB.randomQuestion(env);
    if (!randomQ) {
      // 题库被清空时不使用固定 1+1 或默认答案 2 兜底；保持禁言并限频提醒管理员补题。
      await DB.addLog(env, 'question_bank_empty', { userId: user.id, chatId, reason: '题库为空，保持禁言并拒绝发题' });
      if (await DB.checkRateLimit(env, `emptyqa:${chatId}`, 1, 10 * 60 * 1000)) {
        await sendMessage(env, chatId, '⚠️ 题库当前为空，该成员已保持禁言且不会发放固定题。请管理员在私聊面板「题库管理」中导入题目或一键恢复内置 50 题。').catch(() => {});
        await notifyPrimaryAdmins(env, `⚠️ 群 <code>${escapeHtml(chatId)}</code> 题库已空，请尽快补充题库或恢复内置 50 题。`);
      }
      return null;
    }
    if (randomQ.question.trim().startsWith('{')) {
      try { question = JSON.parse(randomQ.question); } catch { question = { t: 'text', q: randomQ.question }; }
    } else question = { t: 'text', q: randomQ.question };
    answer = randomQ.answer;
    if (question.t === 'select' && Array.isArray(question.o)) {
      question = { ...question, o: [...question.o] };
      for (let i = question.o.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [question.o[i], question.o[j]] = [question.o[j], question.o[i]];
      }
    }
  }

  const id = randomToken(18);
  const now = Date.now();
  const expiresAt = now + 3 * 60 * 1000;
  const session = { id, userId: String(user.id), chatId: String(chatId), question, answer, expiresAt, createdAt: now };
  await DB.createSession(env, session);
  try {
    await sendSessionPrompt(env, origin, session);
  } catch (err) {
    await DB.setSessionStatus(env, id, 'error').catch(() => {});
    await DB.addLog(env, 'verify_prompt_failed', { userId: user.id, chatId, reason: err.message });
    await notifyPrimaryAdmins(env, `⚠️ 发送验证提示失败（群 ${chatId}）：${escapeHtml(err.message)}`);
  }
  return session;
}

export async function createReview(env, { userId, chatId, bio, score, reasons }) {
  const id = randomToken(9);
  const caseId = await DB.createCase(env, { id, userId, chatId, bio, score, reasons });
  await DB.addLog(env, 'bio_review', { userId, chatId, reason: reasons.join('; '), meta: `score=${score}` });
  try {
    const sent = await sendMessage(env, chatId, `🕵️ <a href="tg://user?id=${userId}">该成员</a> 的简介疑似广告（风险分 <b>${score}</b>），已保持禁言等待管理员复核。\n命中：${escapeHtml(reasons.slice(0, 4).join('；'))}`, {
      reply_markup: { inline_keyboard: [
        [{ text: '✅ 放行并验证', callback_data: `rv:pass:${caseId}` }, { text: '🚫 封禁', callback_data: `rv:ban:${caseId}` }],
        [{ text: '🔍 查看简介与规则', callback_data: `rv:view:${caseId}` }],
      ] },
    });
    if (sent.message_id) await env.TG_GUARD_DB.prepare('UPDATE guard_cases SET message_id=? WHERE id=?').bind(sent.message_id, caseId).run();
  } catch (err) {
    await DB.addLog(env, 'review_prompt_failed', { userId, chatId, reason: err.message });
  }
  return caseId;
}

export async function punishBan(env, { userId, chatId, reason, bio = '', messageIds = [] }) {
  const banned = await banMember(env, chatId, userId);
  if (!banned) return false;
  for (const mid of messageIds.filter(Boolean)) {
    await tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: Number(mid) }, { retries: 1 }).catch(() => {});
  }
  await DB.deleteMember(env, userId, chatId).catch(() => {});
  await DB.addLog(env, 'ban', { userId, chatId, reason, meta: bio.slice(0, 500) });
  return true;
}

export async function settleExpiredSessions(env, { userId = null, chatId = null, limit = 10 } = {}) {
  const rows = userId !== null && chatId !== null
    ? await DB.getExpiredSessionsForUser(env, userId, chatId, limit)
    : await DB.getExpiredSessions(env, limit);
  let settled = 0;
  for (const row of rows) {
    if (isPrimaryAdmin(env, row.user_id) || await isGroupAdmin(env, row.chat_id, row.user_id)) {
      await DB.expireSession(env, row.id);
      continue;
    }
    await restrictMember(env, row.chat_id, row.user_id).catch(() => {});
    const currentFailures = await DB.getFailures(env, row.user_id).catch(() => 0);
    const until = currentFailures + 1 >= 3 ? 0 : Math.floor(Date.now() / 1000) + 600;
    let banned = false;
    try { banned = await banMember(env, row.chat_id, row.user_id, until); } catch (err) {
      await DB.addLog(env, 'timeout_ban_failed', { userId: row.user_id, chatId: row.chat_id, reason: err.message });
      continue; // 不置终态，保留给下一轮 Cron 或用户下次操作重试
    }
    if (!banned) continue;
    // 只有封禁成功后才条件迁移终态；只有真正完成状态迁移的那个执行者才累加失败次数。
    if (await DB.expireSession(env, row.id)) {
      const failures = await DB.addFailure(env, row.user_id).catch(() => currentFailures + 1);
      if (row.message_id) await tgCall(env, 'deleteMessage', { chat_id: Number(row.chat_id), message_id: Number(row.message_id) }, { retries: 1 }).catch(() => {});
      await DB.addLog(env, 'verify_timeout', { userId: row.user_id, chatId: row.chat_id, reason: `第 ${failures} 次超时，封禁 ${failures >= 3 ? '永久' : '10 分钟'}` });
      settled++;
    }
  }
  return settled;
}

export function scoreBioWithSettings(settings, bio) {
  const result = scoreText(bio, settings.bioRules);
  if (bio && /(https?:\/\/|t\.me\/|telegram\.me\/)/i.test(bio) && result.score > 0) {
    result.score += 15;
    result.reasons.push('bio_link_bonus (+15)');
  }
  return result;
}
