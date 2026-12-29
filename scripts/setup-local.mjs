import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { curlRequest, detectProxy, proxyEnv } from './http-util.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const args = process.argv.slice(2);
const isUpdate = args.includes('--update');
const fresh = args.includes('--fresh');
const proxy = detectProxy();
const statePath = path.join(ROOT, '.guard-state.json');
const wranglerPkg = require.resolve('wrangler/package.json');
const wranglerJs = path.join(path.dirname(wranglerPkg), 'bin', 'wrangler.js');

function argValue(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

function runWrangler(wranglerArgs, { capture = true, input } = {}) {
  const result = spawnSync(process.execPath, [wranglerJs, ...wranglerArgs], {
    cwd: ROOT,
    input,
    encoding: 'utf8',
    timeout: 300000,
    env: proxyEnv(proxy),
    stdio: capture ? ['pipe', 'pipe', 'pipe'] : [input !== undefined ? 'pipe' : 'inherit', 'inherit', 'inherit'],
  });
  const output = { code: result.status ?? 1, stdout: result.stdout || '', stderr: result.stderr || '' };
  if (result.error) output.stderr += `\n${result.error.message}`;
  return output;
}

function mustWrangler(wranglerArgs, options) {
  const r = runWrangler(wranglerArgs, options);
  if (r.code !== 0) throw new Error(`Wrangler 命令失败：wrangler ${wranglerArgs.join(' ')}\n${r.stderr || r.stdout}`);
  return r;
}

function isPlaceholderDbId(id) {
  return !id || /^<.*>$/.test(id) || String(id).toLowerCase() === '00000000-0000-0000-0000-000000000000';
}

export function parseD1ListJson(text) {
  const start = String(text || '').indexOf('[');
  const end = String(text || '').lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  try { const parsed = JSON.parse(text.slice(start, end + 1)); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

export function readJson(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; }
}

function parseDotenv(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (match) out[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

function saveDotenv(file, values) {
  const oldLines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const keys = new Set(Object.keys(values));
  const lines = oldLines.filter((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/i);
    return !m || !keys.has(m[1]);
  });
  for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== '') lines.push(`${k}=${v}`);
  fs.writeFileSync(file, lines.filter((line, i) => line || i < lines.length - 1).join('\n').replace(/^\n+/, '') + '\n', { mode: 0o600 });
}

async function prompt(question, { defaultValue = '', secret = false } = {}) {
  if (!process.stdin.isTTY) {
    if (defaultValue) return defaultValue;
    throw new Error(`非交互环境缺少参数：${question}。请用 --bot-token、--admin-id 或环境变量提供。`);
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const suffix = defaultValue ? ` [${secret ? '已保存，回车保留' : defaultValue}]` : '';
    const answer = (await rl.question(`${question}${suffix}: `)).trim();
    return answer || defaultValue;
  } finally { rl.close(); }
}

function saveWranglerConfig(config) {
  const tmp = path.join(ROOT, `wrangler.json.tmp-${process.pid}`);
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, path.join(ROOT, 'wrangler.json'));
}

async function main() {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (nodeMajor < 20) throw new Error('需要 Node.js 20 或更高版本（推荐 22 LTS）');
  console.log(`\n🛡 Telegram Guard Pro 部署向导（${isUpdate ? '快速更新' : '首次安装/完整配置'}）`);
  if (proxy) console.log(`检测到系统/环境代理：${proxy.replace(/\/\/[^/@]+@/, '//***@')}（将传给 Wrangler 与 curl）`);

  const wranglerConfigPath = path.join(ROOT, 'wrangler.json');
  const wranglerConfig = readJson(wranglerConfigPath);
  const workerName = argValue('worker-name') || wranglerConfig.name || 'tg-guard-pro';
  const dbName = argValue('db-name') || wranglerConfig.d1_databases?.[0]?.database_name || 'tg-guard-db';

  mustWrangler(['--version']);
  const whoami = runWrangler(['whoami']);
  if (whoami.code !== 0) {
    console.log('需要登录 Cloudflare，正在打开浏览器 OAuth 授权页，请点击 Allow（允许）…');
    mustWrangler(['login'], { capture: false });
  } else {
    console.log('✅ Cloudflare 登录状态正常');
  }

  const d1List = mustWrangler(['d1', 'list', '--json']);
  let dbs = parseD1ListJson(d1List.stdout);
  const existingId = wranglerConfig.d1_databases?.[0]?.database_id;
  let dbId = (!fresh && !isPlaceholderDbId(existingId)) ? existingId : '';
  if (dbId && !dbs.some((d) => (d.uuid || d.id) === dbId)) dbId = '';
  if (!dbId) {
    const found = dbs.find((d) => d.name === dbName);
    if (found) dbId = found.uuid || found.id;
  }
  if (!dbId) {
    console.log(`正在创建 D1 数据库 ${dbName} …`);
    mustWrangler(['d1', 'create', dbName, '--update-config', '--binding', 'TG_GUARD_DB'], { input: 'n\n' });
    dbs = parseD1ListJson(mustWrangler(['d1', 'list', '--json']).stdout);
    const created = dbs.find((d) => d.name === dbName);
    dbId = created?.uuid || created?.id;
    if (!dbId) throw new Error('D1 已尝试创建，但从 d1 list --json 回查不到真实 UUID');
  }
  console.log(`✅ D1 已就绪：${dbName} (${dbId})`);

  wranglerConfig.name = workerName;
  wranglerConfig.main = 'src/index.js';
  wranglerConfig.compatibility_date ||= '2026-01-01';
  wranglerConfig.keep_vars = true;
  wranglerConfig.d1_databases = [{ binding: 'TG_GUARD_DB', database_name: dbName, database_id: dbId, migrations_dir: 'migrations' }];
  wranglerConfig.triggers = { crons: ['*/5 * * * *'] };
  wranglerConfig.observability = wranglerConfig.observability || { enabled: true };
  saveWranglerConfig(wranglerConfig);

  console.log('正在应用远程 D1 表结构迁移…');
  mustWrangler(['d1', 'migrations', 'apply', 'TG_GUARD_DB', '--remote', '--force'], { capture: false });

  const dotenvPath = path.join(ROOT, '.dev.vars');
  const oldEnv = parseDotenv(fs.existsSync(dotenvPath) ? fs.readFileSync(dotenvPath, 'utf8') : '');
  let botToken = process.env.BOT_TOKEN || argValue('bot-token') || '';
  let adminId = process.env.ADMIN_ID || argValue('admin-id') || '';

  if (!isUpdate) {
    botToken = botToken || await prompt('请粘贴 BotFather 的 BOT_TOKEN', { defaultValue: oldEnv.BOT_TOKEN || '', secret: true });
    botToken = botToken.replace(/^['"]|['"]$/g, '');
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(botToken)) throw new Error('BOT_TOKEN 格式不正确');

    adminId = adminId || await prompt('请填写你的 Telegram 数字用户 ID（ADMIN_ID）', { defaultValue: oldEnv.ADMIN_ID || '' });
    adminId = adminId.replace(/[，\s]+/g, ',').replace(/^,|,$/g, '');
    if (!/^\d+(,\d+)*$/.test(adminId)) throw new Error('ADMIN_ID 必须是数字（多个 ID 用英文逗号分隔）');

    const sessionSecret = oldEnv.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
    const adminApiKey = oldEnv.ADMIN_API_KEY || crypto.randomBytes(24).toString('hex');
    const secrets = { BOT_TOKEN: botToken, ADMIN_ID: adminId, SESSION_SECRET: sessionSecret, ADMIN_API_KEY: adminApiKey };
    for (const key of ['GEETEST_ID', 'GEETEST_KEY', 'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY', 'RECAPTCHA_SITE_KEY', 'RECAPTCHA_SECRET_KEY']) {
      if (process.env[key]) secrets[key] = process.env[key];
    }
    saveDotenv(dotenvPath, secrets);

    const secretsDir = path.join(ROOT, '.wrangler');
    fs.mkdirSync(secretsDir, { recursive: true });
    const secretsFile = path.join(secretsDir, `.setup-secrets-${process.pid}.json`);
    fs.writeFileSync(secretsFile, JSON.stringify(secrets), { mode: 0o600 });
    let deployResult;
    try {
      console.log('正在一次性原子发布 Worker 代码与 Secrets…');
      deployResult = runWrangler(['deploy', '--secrets-file', secretsFile], { capture: true });
    } finally {
      fs.rmSync(secretsFile, { force: true });
    }
    const deployOutput = `${deployResult.stdout}\n${deployResult.stderr}`;
    if (deployResult.code !== 0) throw new Error(`Worker 部署失败：\n${deployOutput}`);
    console.log(deployOutput.trim());
    await finishDeploy(deployOutput, { botToken, adminApiKey, sessionSecret });
  } else {
    console.log('正在免提问快速更新代码（保留线上 Secrets 与 Webhook，不重读本地 Token）…');
    const deployResult = runWrangler(['deploy'], { capture: true });
    const deployOutput = `${deployResult.stdout}\n${deployResult.stderr}`;
    if (deployResult.code !== 0) throw new Error(`Worker 快速更新失败：\n${deployOutput}`);
    console.log(deployOutput.trim());
    await finishDeploy(deployOutput, {});
  }
}

async function finishDeploy(deployOutput, credentials) {
  const explicitUrl = argValue('url') || process.env.WORKER_PUBLIC_URL || '';
  const state = readJson(statePath, {});
  const matched = deployOutput.match(/https:\/\/[a-zA-Z0-9-]+\.[a-zA-Z0-9-]+\.workers\.dev/i)?.[0];
  let publicUrl = String(explicitUrl || matched || state.publicUrl || '').replace(/\/+$/, '');
  if (!publicUrl && !isUpdate) {
    publicUrl = (await prompt('未能自动识别 Worker 地址，请手动输入 https:// 开头的公网地址')).replace(/\/+$/, '');
  }
  if (publicUrl && !/^https:\/\//i.test(publicUrl)) throw new Error(`公网地址必须以 https:// 开头：${publicUrl}`);

  const nextState = { publicUrl, setupComplete: isUpdate ? state.setupComplete === true : false, updatedAt: new Date().toISOString() };
  const writeState = () => fs.writeFileSync(statePath, JSON.stringify(nextState, null, 2) + '\n', { mode: 0o600 });
  writeState();

  if (!publicUrl) {
    console.log('⚠️ 代码已部署，但未识别到 workers.dev 地址；请用 --url 指定后重跑 setup，或打开 Cloudflare 控制台确认域名。');
    return;
  }

  const safeCurl = (label, method, url, options) => {
    try { return curlRequest(method, url, { ...options, proxy }); } catch (err) {
      console.log(`⚠️ ${label}网络请求未完成：${err.message}`);
      return { status: 0, text: err.message, data: null };
    }
  };

  if (!isUpdate) {
    console.log('正在让云端绑定 Telegram Webhook、注册管理员命令并做健康检查…');
    const setup = safeCurl('云端初始化', 'POST', `${publicUrl}/api/setup`, {
      headers: { Authorization: `Bearer ${credentials.adminApiKey}`, Origin: publicUrl },
      body: { publicUrl },
      timeoutSec: 60,
    });
    if (setup.status !== 200 || !setup.data?.ok) {
      nextState.setupComplete = false;
      writeState();
      console.log(`⚠️ 云端初始化未确认完成（HTTP ${setup.status}）：${setup.text.slice(0, 500)}`);
      console.log(`代码已部署成功。重跑本安装命令会自动再次执行完整初始化（不会直接跳成快速更新），也可在 Telegram 私聊机器人发送 /setup。`);
    } else {
      nextState.setupComplete = true;
      writeState();
      console.log(`✅ Webhook 已绑定并验证：${setup.data.webhook?.url}`);
    }
  }

  const health = safeCurl('健康检查', 'GET', `${publicUrl}/healthz`, { timeoutSec: 25 });
  if (health.status === 200 && health.data?.ok) {
    console.log(`✅ 健康检查通过：${publicUrl}/healthz`);
  } else {
    console.log(`⚠️ 健康检查暂未通过（HTTP ${health.status}）：${publicUrl}/healthz（可能是 DNS/网络传播延迟，稍后重试）`);
  }

  if (!isUpdate) {
    let username = '';
    try {
      const me = curlRequest('POST', `https://api.telegram.org/bot${credentials.botToken}/getMe`, { body: {}, timeoutSec: 20, proxy });
      username = me.data?.result?.username || '';
    } catch { /* optional */ }
    console.log('\n🎉 部署完成！');
    if (username) console.log(`机器人入口：https://t.me/${username}`);
    console.log('下一步：把机器人拉进需要保护的群，设为群管理员并勾选「封禁用户 / 限制成员」和「删除消息」，然后在群内发 /g_info 或在机器人私聊发 /start。');
  } else {
    console.log('✅ 快速更新完成（未改动线上 Secrets 或 Telegram Webhook）。');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`\n❌ ${err.message || err}`);
    process.exitCode = 1;
  });
}
