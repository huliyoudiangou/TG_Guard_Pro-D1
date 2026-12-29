import { spawnSync } from 'node:child_process';
import process from 'node:process';

export function normalizeProxy(value) {
  if (!value || !String(value).trim()) return '';
  const v = String(value).trim();
  return v.includes('://') ? v : `http://${v}`;
}

export function parseWindowsProxyServer(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (!value.includes('=')) return normalizeProxy(value);
  const entries = Object.fromEntries(value.split(';').map((part) => part.split('=').map((x) => x.trim())).filter((x) => x.length === 2));
  return normalizeProxy(entries.https || entries.http || Object.values(entries)[0] || '');
}

export function detectProxy() {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) {
    if (process.env[key]) return normalizeProxy(process.env[key]);
  }
  if (process.platform === 'win32') {
    const keyPath = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const enabled = spawnSync('reg.exe', ['query', keyPath, '/v', 'ProxyEnable'], { encoding: 'utf8' });
    const server = spawnSync('reg.exe', ['query', keyPath, '/v', 'ProxyServer'], { encoding: 'utf8' });
    if (enabled.status === 0 && /0x1\b/i.test(enabled.stdout)) {
      const match = String(server.stdout).match(/ProxyServer\s+REG_SZ\s+(.+)/);
      if (match) return parseWindowsProxyServer(match[1]);
    }
  }
  return '';
}

export function proxyEnv(proxy = detectProxy()) {
  const env = { ...process.env };
  if (proxy) {
    env.HTTPS_PROXY = proxy;
    env.HTTP_PROXY = proxy;
    env.https_proxy = proxy;
    env.http_proxy = proxy;
  }
  return env;
}

export function curlRequest(method, url, { body, headers = {}, timeoutSec = 30, proxy = detectProxy() } = {}) {
  const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl';
  const args = ['-sS', '--max-time', String(timeoutSec), '-X', method, '-w', '\n%{http_code}'];
  if (proxy) args.push('-x', proxy);
  const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
  if (body !== undefined && !hasContentType) args.push('-H', 'Content-Type: application/json');
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  if (body !== undefined) args.push('--data-binary', '@-');
  args.push(url);
  const result = spawnSync(curlBin, args, {
    input: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    timeout: (timeoutSec + 10) * 1000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`curl ${method} failed: ${result.stderr || result.error?.message || result.status}`);
  }
  const output = String(result.stdout || '');
  const split = output.lastIndexOf('\n');
  const status = Number(split >= 0 ? output.slice(split + 1) : 0);
  const text = split >= 0 ? output.slice(0, split) : output;
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON */ }
  return { status, text, data };
}
