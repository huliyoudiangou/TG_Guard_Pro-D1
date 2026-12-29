export async function tgCall(env, method, body = {}, options = {}) {
  if (!env.BOT_TOKEN) throw new Error('BOT_TOKEN is missing');
  const url = `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`;
  const maxRetries = options.retries ?? 3;
  let retries = maxRetries;
  let lastError;
  while (retries-- > 0) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null);
      if (response.status === 429) {
        const retryAfter = Math.max(1, Number(result?.parameters?.retry_after || response.headers.get('Retry-After')) || 1);
        if (retryAfter <= 3 && retries > 0) {
          await sleep(retryAfter * 1000 + Math.floor(Math.random() * 150));
          lastError = new Error('Telegram rate limited');
          continue;
        }
        const rateErr = new Error(`Telegram 限流：请约 ${retryAfter} 秒后重试`);
        rateErr.code = 429;
        throw rateErr;
      }
      if (!result || !result.ok) {
        const err = new Error(result?.description || `Telegram HTTP ${response.status}`);
        err.code = result?.error_code || response.status;
        throw err;
      }
      return result.result;
    } catch (err) {
      lastError = err;
      // 4xx 业务错误（除已处理的短 429）不重试；sendMessage 不做网络盲重试，避免重复刷屏。
      if (err.code >= 400 && err.code < 500) throw err;
      if (method === 'sendMessage' || retries <= 0) throw err;
      await sleep(250 * (maxRetries - retries) + Math.floor(Math.random() * 150));
    }
  }
  throw lastError || new Error(`Telegram ${method} failed`);
}

export async function sendMessage(env, chatId, text, extra = {}) {
  return tgCall(env, 'sendMessage', { parse_mode: 'HTML', ...extra, chat_id: chatId, text });
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function isGroupAdmin(env, chatId, userId) {
  try {
    const member = await tgCall(env, 'getChatMember', { chat_id: Number(chatId), user_id: Number(userId) }, { retries: 1 });
    return member.status === 'creator' || member.status === 'administrator';
  } catch {
    return false;
  }
}

export function isPrimaryAdmin(env, userId) {
  const ids = String(env.ADMIN_ID || '').split(',').map((x) => x.trim()).filter(Boolean);
  return ids.includes(String(userId));
}

export async function isPrivilegedAdmin(env, chatId, userId) {
  return isPrimaryAdmin(env, userId) || await isGroupAdmin(env, chatId, userId);
}
