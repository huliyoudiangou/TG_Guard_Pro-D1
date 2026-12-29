import { DEFAULT_CONFIG, BUILTIN_QUESTIONS, BUILTIN_SEED_VERSION, DEFAULT_SPAM_RULES, DEFAULT_BIO_RULES } from './config.js';
import { parseRules } from './rules.js';

const schemaPromises = new WeakMap();
const configCaches = new WeakMap();

function getConfigCache(env) {
  if (!configCaches.has(env.TG_GUARD_DB)) configCaches.set(env.TG_GUARD_DB, { at: 0, values: {} });
  return configCaches.get(env.TG_GUARD_DB);
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS guard_config (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS guard_admin_state (user_id TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS guard_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, question TEXT NOT NULL, answer TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_guard_questions_unique ON guard_questions(question, answer)`,
  `CREATE TABLE IF NOT EXISTS guard_sessions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, chat_id TEXT NOT NULL, question_json TEXT NOT NULL,
    expected_answer TEXT NOT NULL, message_id INTEGER DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
    expires_at INTEGER NOT NULL, consumed_at INTEGER DEFAULT 0, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_guard_sessions_user_chat ON guard_sessions(user_id, chat_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_guard_sessions_expiry ON guard_sessions(expires_at, status)`,
  `CREATE TABLE IF NOT EXISTS guard_members (
    user_id TEXT NOT NULL, chat_id TEXT NOT NULL, verified_at INTEGER NOT NULL, last_left_ts INTEGER DEFAULT 0,
    bio_checked_at INTEGER DEFAULT 0, watch_until INTEGER NOT NULL DEFAULT 0, strikes INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, chat_id))`,
  `CREATE INDEX IF NOT EXISTS idx_guard_members_bio ON guard_members(bio_checked_at)`,
  `CREATE TABLE IF NOT EXISTS guard_reputation (user_id TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS guard_cases (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, chat_id TEXT NOT NULL, bio TEXT NOT NULL DEFAULT '',
    score INTEGER NOT NULL, reasons TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending',
    message_id INTEGER DEFAULT 0, created_at INTEGER NOT NULL, resolved_by TEXT, resolved_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_guard_cases_status ON guard_cases(status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS guard_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL DEFAULT '', chat_id TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_guard_logs_created ON guard_logs(created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS guard_spam_hashes (hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS guard_rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS guard_user_locks (user_id TEXT NOT NULL, chat_id TEXT NOT NULL, token TEXT NOT NULL, locked_until INTEGER NOT NULL, PRIMARY KEY (user_id, chat_id))`,
  `CREATE TABLE IF NOT EXISTS guard_handoffs (token TEXT PRIMARY KEY, session_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_guard_handoffs_session ON guard_handoffs(session_id)`,
];

export async function ensureDatabase(env, force = false) {
  if (!env.TG_GUARD_DB) throw new Error('D1 binding TG_GUARD_DB is missing');
  if (force) schemaPromises.delete(env.TG_GUARD_DB);
  let promise = schemaPromises.get(env.TG_GUARD_DB);
  if (!promise) {
    promise = (async () => {
      const statements = SCHEMA_STATEMENTS.map((sql) => env.TG_GUARD_DB.prepare(sql));
      await env.TG_GUARD_DB.batch(statements);
      const gtFlag = await env.TG_GUARD_DB.prepare("SELECT value FROM guard_config WHERE key='geetest_enabled'").first();
      if (!gtFlag) {
        await env.TG_GUARD_DB.batch([
          env.TG_GUARD_DB.prepare('INSERT OR IGNORE INTO guard_config(key,value) VALUES(?,?)').bind('geetest_enabled', 'false'),
          env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_config(key,value) VALUES(?,?)').bind('captcha_mode', 'off'),
        ]);
      }
      const flags = (await env.TG_GUARD_DB.prepare("SELECT key,value FROM guard_config WHERE key IN ('questions_seeded','questions_builtin_version','questions_cleared')").all()).results || [];
      const flagMap = Object.fromEntries(flags.map((r) => [r.key, r.value]));
      // 已手动清空时不自动重灌；首次部署或旧 20 题版本升级时，无重复补齐 50 道内置题并保留自定义题。
      if (flagMap.questions_cleared !== 'true' && (flagMap.questions_seeded !== 'true' || flagMap.questions_builtin_version !== BUILTIN_SEED_VERSION)) {
        await insertBuiltinBatch(env, true);
      }
    })().catch((err) => {
      schemaPromises.delete(env.TG_GUARD_DB);
      throw err;
    });
    schemaPromises.set(env.TG_GUARD_DB, promise);
  }
  return promise;
}

async function getAllConfig(env) {
  const cache = getConfigCache(env);
  if (Date.now() - cache.at < 20000) return cache.values;
  await ensureDatabase(env);
  const { results } = await env.TG_GUARD_DB.prepare('SELECT key,value FROM guard_config').all();
  const values = {};
  for (const row of results || []) values[row.key] = row.value;
  cache.at = Date.now();
  cache.values = values;
  return values;
}

export async function setConfig(env, key, value) {
  await ensureDatabase(env);
  await env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_config(key,value) VALUES(?,?)').bind(key, String(value)).run();
  getConfigCache(env).at = 0;
}

export async function getGroupConfig(env, chatId) {
  const all = await getAllConfig(env);
  try {
    const obj = JSON.parse(all[`group:${chatId}`] || '{}');
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

export async function setGroupConfig(env, chatId, patch) {
  const next = { ...(await getGroupConfig(env, chatId)), ...patch };
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined || v === null) delete next[k];
  }
  await setConfig(env, `group:${chatId}`, JSON.stringify(next));
  return next;
}

const ENV_MAP = {
  geetest_id: 'GEETEST_ID', geetest_key: 'GEETEST_KEY',
  turnstile_site_key: 'TURNSTILE_SITE_KEY', turnstile_secret_key: 'TURNSTILE_SECRET_KEY',
  recaptcha_site_key: 'RECAPTCHA_SITE_KEY', recaptcha_secret_key: 'RECAPTCHA_SECRET_KEY',
};

function builtinQuestionRow(item) {
  const question = Array.isArray(item.options) ? JSON.stringify({ t: 'select', q: item.q, o: item.options }) : item.q;
  return [question, String(item.a)];
}

async function insertBuiltinBatch(env, updateVersion) {
  const rows = BUILTIN_QUESTIONS.map(builtinQuestionRow);
  const statements = rows.map(([q, a]) => env.TG_GUARD_DB.prepare('INSERT OR IGNORE INTO guard_questions(question,answer) VALUES(?,?)').bind(q, a));
  if (updateVersion) {
    statements.push(
      env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_config(key,value) VALUES(?,?)').bind('questions_seeded', 'true'),
      env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_config(key,value) VALUES(?,?)').bind('questions_builtin_version', BUILTIN_SEED_VERSION),
      env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_config(key,value) VALUES(?,?)').bind('questions_cleared', 'false'),
    );
  }
  const results = await env.TG_GUARD_DB.batch(statements);
  getConfigCache(env).at = 0;
  return results.slice(0, rows.length).reduce((sum, r) => sum + Number(r.meta?.changes || 0), 0);
}

export async function getSettings(env, chatId = null) {
  const all = await getAllConfig(env);
  const group = chatId !== null ? await getGroupConfig(env, chatId) : {};
  const merged = { ...DEFAULT_CONFIG };
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    if (all[key] !== undefined) merged[key] = all[key];
  }
  for (const key of ['captcha_enabled', 'captcha_provider', 'geetest_enabled', 'enable_qa', 'watch_hours', 'watch_block_links', 'bio_block_score', 'bio_review_score']) {
    if (group[key] !== undefined) merged[key] = String(group[key]);
  }
  for (const [cfgKey, envKey] of Object.entries(ENV_MAP)) {
    if (env[envKey] && (!merged[cfgKey] || all[cfgKey] === undefined)) merged[cfgKey] = env[envKey];
  }
  merged.bioRules = [...parseRules(merged.bio_rules, DEFAULT_BIO_RULES), ...(Array.isArray(group.bioRulesExtra) ? group.bioRulesExtra : [])];
  merged.spamRules = [...parseRules(merged.spam_rules, DEFAULT_SPAM_RULES), ...(Array.isArray(group.spamRulesExtra) ? group.spamRulesExtra : [])];
  merged.bioBlockScore = clampInt(group.bio_block_score ?? merged.bio_block_score, 60, 1, 1000);
  merged.bioReviewScore = clampInt(group.bio_review_score ?? merged.bio_review_score, 30, 1, 1000);
  merged.watchHours = clampInt(merged.watch_hours, 24, 0, 720);
  merged.verifiedTtlDays = clampInt(all.verified_ttl_days ?? DEFAULT_CONFIG.verified_ttl_days, 7, 1, 3650);
  merged.watchBlockLinks = merged.watch_block_links !== 'false';
  merged.enableQa = merged.enable_qa === 'true';
  // 新库默认人机验证关闭；若已有 geetest_enabled=true 且尚未写新字段，继承当前已开启状态。
  const humanRaw = group.captcha_enabled !== undefined
    ? group.captcha_enabled
    : (all.captcha_enabled !== undefined && all.captcha_enabled !== '' ? all.captcha_enabled : merged.geetest_enabled);
  merged.humanEnabled = humanRaw === 'true';
  const rawProvider = String(group.captcha_provider || all.captcha_provider || 'geetest');
  merged.captchaProvider = ['geetest', 'turnstile', 'recaptcha'].includes(rawProvider) ? rawProvider : 'geetest';
  merged.geetestEnabled = merged.humanEnabled && merged.captchaProvider === 'geetest'; // 兼容旧字段读取
  merged.captcha_mode = merged.humanEnabled ? merged.captchaProvider : 'off';
  merged.whitelistOnly = (group.whitelist_only ?? all.whitelist_only ?? 'false') === 'true';
  merged.whitelist = String(all.whitelist || '').split(',').map((s) => s.trim()).filter(Boolean);
  return merged;
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export async function setGroupJsonList(env, chatId, field, item) {
  const cfg = await getGroupConfig(env, chatId);
  const list = Array.isArray(cfg[field]) ? cfg[field] : [];
  cfg[field] = [...list, item];
  await setConfig(env, `group:${chatId}`, JSON.stringify(cfg));
  getConfigCache(env).at = 0;
}

export async function setState(env, userId, state) {
  await env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_admin_state(user_id,state,updated_at) VALUES(?,?,?)').bind(String(userId), JSON.stringify(state), Date.now()).run();
}

export async function getState(env, userId) {
  const row = await env.TG_GUARD_DB.prepare('SELECT state,updated_at FROM guard_admin_state WHERE user_id=?').bind(String(userId)).first();
  if (!row || Date.now() - Number(row.updated_at) > 30 * 60 * 1000) return null;
  try { return JSON.parse(row.state); } catch { return null; }
}

export async function delState(env, userId) {
  await env.TG_GUARD_DB.prepare('DELETE FROM guard_admin_state WHERE user_id=?').bind(String(userId)).run();
}

export async function createSession(env, data) {
  await ensureDatabase(env);
  await env.TG_GUARD_DB.prepare("UPDATE guard_sessions SET status='replaced' WHERE user_id=? AND chat_id=? AND status='pending'").bind(data.userId, data.chatId).run();
  await env.TG_GUARD_DB.prepare(`INSERT INTO guard_sessions(id,user_id,chat_id,question_json,expected_answer,message_id,status,expires_at,consumed_at,created_at)
    VALUES(?,?,?,?,?,0,'pending',?,?,?)`).bind(data.id, data.userId, data.chatId, JSON.stringify(data.question), data.answer, data.expiresAt, 0, Date.now()).run();
}

export async function getSession(env, id) {
  await ensureDatabase(env);
  return env.TG_GUARD_DB.prepare('SELECT * FROM guard_sessions WHERE id=?').bind(String(id)).first();
}

export async function setSessionMessage(env, id, messageId) {
  await env.TG_GUARD_DB.prepare('UPDATE guard_sessions SET message_id=? WHERE id=?').bind(Number(messageId) || 0, id).run();
}

export async function claimSession(env, id) {
  const now = Date.now();
  return env.TG_GUARD_DB.prepare("UPDATE guard_sessions SET consumed_at=? WHERE id=? AND status='pending' AND consumed_at=0 AND expires_at>? RETURNING *").bind(now, id, now).first();
}

export async function releaseSessionClaim(env, id) {
  await env.TG_GUARD_DB.prepare('UPDATE guard_sessions SET consumed_at=0 WHERE id=?').bind(id).run();
}

export async function setSessionStatus(env, id, status) {
  await env.TG_GUARD_DB.prepare('UPDATE guard_sessions SET status=?,consumed_at=? WHERE id=?').bind(status, status === 'pending' ? 0 : Date.now(), id).run();
}

export async function findActiveSession(env, userId, chatId) {
  return env.TG_GUARD_DB.prepare("SELECT * FROM guard_sessions WHERE user_id=? AND chat_id=? AND status='pending' AND consumed_at=0 AND expires_at>? ORDER BY created_at DESC LIMIT 1").bind(String(userId), String(chatId), Date.now()).first();
}

export async function getMember(env, userId, chatId) {
  await ensureDatabase(env);
  return env.TG_GUARD_DB.prepare('SELECT * FROM guard_members WHERE user_id=? AND chat_id=?').bind(String(userId), String(chatId)).first();
}

export async function upsertMember(env, { userId, chatId, verifiedAt, watchUntil, bioCheckedAt = Date.now() }) {
  await env.TG_GUARD_DB.prepare(`INSERT INTO guard_members(user_id,chat_id,verified_at,last_left_ts,bio_checked_at,watch_until,strikes)
    VALUES(?,?,?,0,?,?,0) ON CONFLICT(user_id,chat_id) DO UPDATE SET verified_at=excluded.verified_at,last_left_ts=0,bio_checked_at=excluded.bio_checked_at,watch_until=excluded.watch_until,strikes=0`)
    .bind(String(userId), String(chatId), verifiedAt, bioCheckedAt, watchUntil).run();
}

export async function touchMemberLeft(env, userId, chatId, ts = Date.now()) {
  await env.TG_GUARD_DB.prepare('UPDATE guard_members SET last_left_ts=? WHERE user_id=? AND chat_id=?').bind(ts, String(userId), String(chatId)).run();
}

export async function touchMemberBioChecked(env, userId, chatId) {
  await env.TG_GUARD_DB.prepare('UPDATE guard_members SET bio_checked_at=? WHERE user_id=? AND chat_id=?').bind(Date.now(), String(userId), String(chatId)).run();
}

export async function deleteMember(env, userId, chatId) {
  await env.TG_GUARD_DB.prepare('DELETE FROM guard_members WHERE user_id=? AND chat_id=?').bind(String(userId), String(chatId)).run();
}

export async function incrementStrike(env, userId, chatId) {
  const row = await env.TG_GUARD_DB.prepare('UPDATE guard_members SET strikes=strikes+1 WHERE user_id=? AND chat_id=? RETURNING strikes').bind(String(userId), String(chatId)).first();
  return Number(row?.strikes || 1);
}

export async function addFailure(env, userId) {
  const row = await env.TG_GUARD_DB.prepare(`INSERT INTO guard_reputation(user_id,failures) VALUES(?,1)
    ON CONFLICT(user_id) DO UPDATE SET failures=failures+1 RETURNING failures`).bind(String(userId)).first();
  return Number(row?.failures || 1);
}

export async function getFailures(env, userId) {
  return Number((await env.TG_GUARD_DB.prepare('SELECT failures FROM guard_reputation WHERE user_id=?').bind(String(userId)).first())?.failures || 0);
}

export async function resetFailures(env, userId) {
  await env.TG_GUARD_DB.prepare('DELETE FROM guard_reputation WHERE user_id=?').bind(String(userId)).run();
}

export async function createCase(env, data) {
  const existing = await env.TG_GUARD_DB.prepare("SELECT id FROM guard_cases WHERE user_id=? AND chat_id=? AND status='pending' ORDER BY created_at DESC LIMIT 1").bind(String(data.userId), String(data.chatId)).first();
  if (existing) return existing.id;
  const id = data.id;
  await env.TG_GUARD_DB.prepare('INSERT INTO guard_cases(id,user_id,chat_id,bio,score,reasons,status,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .bind(id, String(data.userId), String(data.chatId), data.bio || '', data.score, JSON.stringify(data.reasons || []), 'pending', Date.now()).run();
  return id;
}

export async function getCase(env, id) {
  return env.TG_GUARD_DB.prepare('SELECT * FROM guard_cases WHERE id=?').bind(id).first();
}

export async function resolveCase(env, id, status, adminId) {
  const result = await env.TG_GUARD_DB.prepare("UPDATE guard_cases SET status=?,resolved_by=?,resolved_at=? WHERE id=? AND status IN ('pending','processing')").bind(status, String(adminId), Date.now(), id).run();
  return Number(result.meta?.changes || 0) > 0;
}

export async function claimCase(env, id, adminId) {
  return env.TG_GUARD_DB.prepare("UPDATE guard_cases SET status='processing',resolved_by=? WHERE id=? AND status='pending' RETURNING *").bind(String(adminId), id).first();
}

export async function reopenCase(env, id) {
  await env.TG_GUARD_DB.prepare("UPDATE guard_cases SET status='pending',resolved_by=NULL WHERE id=? AND status='processing'").bind(id).run();
}

export async function getPendingCaseForUser(env, userId, chatId) {
  return env.TG_GUARD_DB.prepare("SELECT * FROM guard_cases WHERE user_id=? AND chat_id=? AND status='pending' LIMIT 1").bind(String(userId), String(chatId)).first();
}

export async function hasRecentBan(env, userId, chatId, sinceMs) {
  return Boolean(await env.TG_GUARD_DB.prepare("SELECT id FROM guard_logs WHERE user_id=? AND chat_id=? AND action='ban' AND created_at>? LIMIT 1").bind(String(userId), String(chatId), sinceMs).first());
}

export async function listCases(env, status = 'pending', limit = 10) {
  if (status === 'pending') {
    return (await env.TG_GUARD_DB.prepare("SELECT * FROM guard_cases WHERE status='pending' ORDER BY created_at DESC LIMIT ?").bind(limit).all()).results || [];
  }
  return (await env.TG_GUARD_DB.prepare("SELECT * FROM guard_cases WHERE status IN ('pending','processing') ORDER BY created_at DESC LIMIT ?").bind(limit).all()).results || [];
}

export async function countCases(env) {
  return Number((await env.TG_GUARD_DB.prepare("SELECT COUNT(*) AS c FROM guard_cases WHERE status='pending'").first())?.c || 0);
}

export async function addLog(env, action, { userId = '', chatId = '', reason = '', meta = '' } = {}) {
  await env.TG_GUARD_DB.prepare('INSERT INTO guard_logs(user_id,chat_id,action,reason,meta,created_at) VALUES(?,?,?,?,?,?)')
    .bind(String(userId), String(chatId), String(action), String(reason).slice(0, 500), String(meta).slice(0, 1000), Date.now()).run();
}

export async function listLogs(env, limit = 10) {
  return (await env.TG_GUARD_DB.prepare('SELECT * FROM guard_logs ORDER BY id DESC LIMIT ?').bind(limit).all()).results || [];
}

export async function addSpamHash(env, text) {
  const clean = normalizeForHash(text);
  if (clean.length < 5) return;
  const { sha256Hex } = await import('./security.js');
  await env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_spam_hashes(hash,created_at) VALUES(?,?)').bind(await sha256Hex(clean), Date.now()).run();
}

export async function checkSpamHash(env, text) {
  const clean = normalizeForHash(text);
  if (clean.length < 5) return false;
  const { sha256Hex } = await import('./security.js');
  const hash = await sha256Hex(clean);
  return Boolean(await env.TG_GUARD_DB.prepare('SELECT hash FROM guard_spam_hashes WHERE hash=?').bind(hash).first());
}

function normalizeForHash(text) {
  return String(text || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export async function checkRateLimit(env, key, limit, windowMs) {
  const now = Date.now();
  const row = await env.TG_GUARD_DB.prepare(`INSERT INTO guard_rate_limits(key,count,reset_at) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN reset_at<? THEN 1 ELSE count+1 END, reset_at=CASE WHEN reset_at<? THEN ? ELSE reset_at END
    RETURNING count`).bind(key, now + windowMs, now, now, now + windowMs).first();
  return Number(row?.count || 1) <= limit;
}

export async function listQuestions(env, limit = 5) {
  return (await env.TG_GUARD_DB.prepare('SELECT id,question,answer FROM guard_questions ORDER BY RANDOM() LIMIT ?').bind(limit).all()).results || [];
}

export async function randomQuestion(env) {
  return env.TG_GUARD_DB.prepare('SELECT id,question,answer FROM guard_questions ORDER BY RANDOM() LIMIT 1').first();
}

export async function questionCount(env) {
  return Number((await env.TG_GUARD_DB.prepare('SELECT COUNT(*) AS c FROM guard_questions').first())?.c || 0);
}

export async function importQuestions(env, items) {
  if (!Array.isArray(items) || items.length > 500) throw new Error('题库必须是 JSON 数组且单次最多 500 题');
  const normalized = [];
  const seen = new Set();
  for (const item of items) {
    const q = String(item.q ?? item.question ?? '').trim();
    let answer = String(item.a ?? item.answer ?? '').trim();
    let questionText = q;
    if (Array.isArray(item.options) && item.options.length >= 2) {
      const options = item.options.map(String).slice(0, 10);
      questionText = JSON.stringify({ t: 'select', q, o: options });
      const letterIndex = /^[a-jA-J]$/.test(answer) ? answer.toUpperCase().charCodeAt(0) - 65 : -1;
      const foundIndex = letterIndex >= 0 && letterIndex < options.length ? letterIndex : options.findIndex((opt) => opt.trim() === answer || opt.trim().toLowerCase() === answer.toLowerCase());
      if (foundIndex >= 0) answer = String(options[foundIndex]).trim();
    }
    if (!q || !answer) continue;
    const key = `${questionText}\u0000${answer}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push([questionText, answer]);
  }
  const existingRows = (await env.TG_GUARD_DB.prepare('SELECT question,answer FROM guard_questions').all()).results || [];
  const existingKeys = new Set(existingRows.map((r) => `${r.question}\u0000${r.answer}`));
  const deduped = normalized.filter(([q, a]) => {
    const key = `${q}\u0000${a}`;
    if (existingKeys.has(key)) return false;
    existingKeys.add(key);
    return true;
  });
  const results = [];
  for (let i = 0; i < deduped.length; i += 100) {
    results.push(...(await env.TG_GUARD_DB.batch(deduped.slice(i, i + 100).map(([q, a]) => env.TG_GUARD_DB.prepare('INSERT OR IGNORE INTO guard_questions(question,answer) VALUES(?,?)').bind(q, a)))));
  }
  return results.reduce((sum, r) => sum + Number(r.meta?.changes || 0), 0);
}

export async function clearQuestions(env) {
  await env.TG_GUARD_DB.batch([
    env.TG_GUARD_DB.prepare('DELETE FROM guard_questions'),
    env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_config(key,value) VALUES(?,?)').bind('questions_cleared', 'true'),
    env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_config(key,value) VALUES(?,?)').bind('questions_seeded', 'true'),
    env.TG_GUARD_DB.prepare('INSERT OR REPLACE INTO guard_config(key,value) VALUES(?,?)').bind('questions_builtin_version', BUILTIN_SEED_VERSION),
  ]);
  getConfigCache(env).at = 0;
}

export async function restoreBuiltinQuestions(env) {
  await ensureDatabase(env);
  const added = await insertBuiltinBatch(env, true);
  return { added, total: await questionCount(env) };
}

export async function getExpiredSessionsForUser(env, userId, chatId, limit = 5) {
  return (await env.TG_GUARD_DB.prepare("SELECT * FROM guard_sessions WHERE user_id=? AND chat_id=? AND status='pending' AND consumed_at=0 AND expires_at<? LIMIT ?").bind(String(userId), String(chatId), Date.now(), limit).all()).results || [];
}

export async function hasExpiredPendingSession(env, userId, chatId) {
  return Boolean(await env.TG_GUARD_DB.prepare("SELECT id FROM guard_sessions WHERE user_id=? AND chat_id=? AND status='pending' AND consumed_at=0 AND expires_at<? LIMIT 1").bind(String(userId), String(chatId), Date.now()).first());
}

export async function getExpiredSessions(env, limit = 50) {
  return (await env.TG_GUARD_DB.prepare("SELECT * FROM guard_sessions WHERE status='pending' AND consumed_at=0 AND expires_at<? LIMIT ?").bind(Date.now(), limit).all()).results || [];
}

export async function expireSession(env, id) {
  const result = await env.TG_GUARD_DB.prepare("UPDATE guard_sessions SET status='expired' WHERE id=? AND status='pending' AND consumed_at=0").bind(id).run();
  return Number(result.meta?.changes || 0) > 0;
}

export async function listMembersForBioCheck(env, olderThan, limit = 20) {
  return (await env.TG_GUARD_DB.prepare('SELECT * FROM guard_members WHERE bio_checked_at<? AND last_left_ts=0 ORDER BY bio_checked_at ASC LIMIT ?').bind(olderThan, limit).all()).results || [];
}

export async function acquireJoinLease(env, userId, chatId, token, ttlMs = 30000) {
  const now = Date.now();
  const row = await env.TG_GUARD_DB.prepare(`INSERT INTO guard_user_locks(user_id,chat_id,token,locked_until) VALUES(?,?,?,?)
    ON CONFLICT(user_id,chat_id) DO UPDATE SET token=excluded.token,locked_until=excluded.locked_until
    WHERE guard_user_locks.locked_until<? RETURNING token`).bind(String(userId), String(chatId), token, now + ttlMs, now).first();
  return row?.token === token;
}

export async function releaseJoinLease(env, userId, chatId, token) {
  await env.TG_GUARD_DB.prepare('DELETE FROM guard_user_locks WHERE user_id=? AND chat_id=? AND token=?').bind(String(userId), String(chatId), token).run();
}

export async function insertHandoff(env, token, sessionId, expiresAt) {
  await env.TG_GUARD_DB.prepare('INSERT INTO guard_handoffs(token,session_id,expires_at) VALUES(?,?,?)').bind(token, sessionId, Number(expiresAt)).run();
}

export async function getSessionByHandoff(env, token) {
  await ensureDatabase(env);
  return env.TG_GUARD_DB.prepare('SELECT s.* FROM guard_handoffs h JOIN guard_sessions s ON s.id=h.session_id WHERE h.token=?').bind(String(token)).first();
}

export async function delPendingByUser(env, userId, chatId) {
  await env.TG_GUARD_DB.prepare("UPDATE guard_sessions SET status='banned' WHERE user_id=? AND chat_id=? AND status='pending'").bind(String(userId), String(chatId)).run();
}
