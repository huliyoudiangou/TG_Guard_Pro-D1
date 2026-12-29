const encoder = new TextEncoder();

export function bytesToBase64Url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function randomToken(byteLength = 24) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return bytesToBase64Url(bytes);
}

export async function hmacRaw(key, data) {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, typeof data === 'string' ? encoder.encode(data) : data));
}

export async function hmacSha256(key, message) {
  return bytesToHex(await hmacRaw(encoder.encode(key), message));
}

export function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function safeEqual(a, b) {
  const left = typeof a === 'string' ? encoder.encode(a) : a;
  const right = typeof b === 'string' ? encoder.encode(b) : b;
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export async function getSessionSecret(env) {
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  if (!env.BOT_TOKEN) throw new Error('Missing BOT_TOKEN');
  return bytesToBase64Url(await hmacRaw(encoder.encode('tg-guard-session-root'), env.BOT_TOKEN)).slice(0, 43);
}

export async function signSessionToken(payload, secret) {
  const encoded = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = bytesToBase64Url(await hmacRaw(encoder.encode(secret), encoded));
  return `${encoded}.${sig}`;
}

export async function verifySessionToken(token, secret) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const [encoded, sig, extra] = token.split('.');
  if (!encoded || !sig || extra) return null;
  const expected = bytesToBase64Url(await hmacRaw(encoder.encode(secret), encoded));
  if (!safeEqual(sig, expected)) return null;
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlToBytes(encoded)));
  } catch {
    return null;
  }
}

export async function getWebhookSecret(env) {
  if (env.TELEGRAM_WEBHOOK_SECRET) return env.TELEGRAM_WEBHOOK_SECRET;
  const key = await getSessionSecret(env);
  return bytesToBase64Url(await hmacRaw(encoder.encode(key), 'tg-guard-webhook')).slice(0, 48);
}

export async function validateInitData(initData, botToken, nowSeconds = Math.floor(Date.now() / 1000), maxAgeSeconds = 900) {
  if (!initData || typeof initData !== 'string' || !botToken || initData.length > 8192) {
    return { ok: false, error: '缺少 Telegram initData，请通过群里的「点击进行验证」按钮进入机器人私聊，并在私聊中打开验证页' };
  }
  try {
    const params = new URLSearchParams(initData);
    for (const key of ['hash', 'user', 'auth_date']) {
      if (params.getAll(key).length > 1) return { ok: false, error: `initData 包含重复的 ${key} 参数` };
    }
    const hash = params.get('hash') || '';
    if (!/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, error: 'initData hash 格式无效' };
    params.delete('hash');
    const pairs = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`);
    const dataCheckString = pairs.join('\n');
    const secretKey = await hmacRaw(encoder.encode('WebAppData'), botToken);
    const computedHex = bytesToHex(await hmacRaw(secretKey, dataCheckString));
    if (!safeEqual(computedHex, hash.toLowerCase())) return { ok: false, error: 'initData 签名无效' };
    const authDate = Number(params.get('auth_date'));
    if (!Number.isFinite(authDate) || authDate > nowSeconds + 60 || nowSeconds - authDate > maxAgeSeconds) {
      return { ok: false, error: '验证页面已过期，请重新点击群内的验证按钮' };
    }
    const user = JSON.parse(params.get('user') || 'null');
    if (!user || !user.id) return { ok: false, error: 'initData 缺少用户身份' };
    return { ok: true, user };
  } catch {
    return { ok: false, error: '无法解析 Telegram initData' };
  }
}

export async function sha256Hex(text) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))));
}
