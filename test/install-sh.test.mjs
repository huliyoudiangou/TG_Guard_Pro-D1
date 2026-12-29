import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function findBash() {
  if (process.platform !== 'win32') return 'bash';
  const candidates = ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe', 'bash'];
  for (const bin of candidates) {
    const r = spawnSync(bin, ['--version'], { stdio: 'ignore' });
    if (!r.error && r.status === 0) return bin;
  }
  return null;
}

test('install.sh 通过 bash -n 语法检查，并在 PrepareOnly 下保留已有配置与 .dev.vars', { timeout: 180000 }, () => {
  const bash = findBash();
  assert.ok(bash, 'bash should be available on macOS, Linux and Windows Git Bash');

  const check = spawnSync(bash, ['-n', 'scripts/install.sh'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);

  const relTarget = `.wrangler/sh-install-test-${process.pid}`;
  const absTarget = path.join(ROOT, relTarget);
  fs.rmSync(absTarget, { recursive: true, force: true });
  fs.mkdirSync(absTarget, { recursive: true });
  try {
    fs.writeFileSync(path.join(absTarget, 'wrangler.json'), JSON.stringify({
      name: 'sh-custom-guard',
      d1_databases: [{ binding: 'TG_GUARD_DB', database_name: 'sh-custom-db', database_id: '22222222-3333-4444-5555-666666666666' }],
    }));
    fs.writeFileSync(path.join(absTarget, '.dev.vars'), 'BOT_TOKEN=keep-me-unchanged\nCUSTOM_KEEP=1\n');

    const run = spawnSync(bash, ['scripts/install.sh', '--source-dir', '.', '--install-dir', relTarget, '--prepare-only'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 150000,
      env: { ...process.env, TG_GUARD_REPO: '' },
    });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);

    const rawWj = fs.readFileSync(path.join(absTarget, 'wrangler.json'), 'utf8');
    assert.ok(!rawWj.startsWith('\uFEFF'), 'wrangler.json must not have BOM');
    const saved = JSON.parse(rawWj);
    assert.equal(saved.name, 'sh-custom-guard');
    assert.equal(saved.d1_databases[0].database_id, '22222222-3333-4444-5555-666666666666');
    assert.equal(saved.d1_databases[0].database_name, 'sh-custom-db');
    assert.equal(fs.readFileSync(path.join(absTarget, '.dev.vars'), 'utf8'), 'BOT_TOKEN=keep-me-unchanged\nCUSTOM_KEEP=1\n');
    assert.ok(fs.existsSync(path.join(absTarget, 'src', 'index.js')));
    assert.ok(fs.existsSync(path.join(absTarget, 'migrations', '0002_handoffs.sql')));
  } finally {
    fs.rmSync(absTarget, { recursive: true, force: true });
  }
});
