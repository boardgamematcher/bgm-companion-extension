const { describe, test, expect } = require('@jest/globals');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const http = require('node:http');
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const REPO_ROOT = resolve(__dirname, '..');
const SCRIPT_PATH = join(REPO_ROOT, 'scripts/sync-profiles.mjs');

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeFixtureRepos() {
  const root = mkdtempSync(join(tmpdir(), 'bgm-sync-test-'));
  const upstreamDir = join(root, 'site-profiles');
  const extDir = join(root, 'ext');

  mkdirSync(join(upstreamDir, 'runtime'), { recursive: true });
  mkdirSync(join(extDir, 'patterns'), { recursive: true });
  mkdirSync(join(extDir, 'src/lib'), { recursive: true });
  mkdirSync(join(extDir, 'scripts'), { recursive: true });

  const profilesContent =
    JSON.stringify({ profiles: [{ domain: 'example.com', name: 'Ex' }] }, null, 2) + '\n';
  const engineContent = '// mock engine\nglobalThis.ProfileEngine = { version: 1 };\n';

  writeFileSync(join(upstreamDir, 'profiles.json'), profilesContent);
  writeFileSync(join(upstreamDir, 'runtime/profile-engine.js'), engineContent);

  return { root, upstreamDir, extDir, profilesContent, engineContent };
}

describe('scripts/sync-profiles.mjs CLI & SHA-256 parity gate', () => {
  test('syncs profiles.json + runtime/profile-engine.js, writes SHA-256 checksums, and passes --check', () => {
    const { root, upstreamDir, extDir, profilesContent, engineContent } = makeFixtureRepos();
    try {
      execFileSync(process.execPath, [SCRIPT_PATH, '--root', extDir, '--from-dir', upstreamDir], {
        encoding: 'utf8',
      });

      expect(readFileSync(join(extDir, 'patterns/built-in.json'), 'utf8')).toBe(profilesContent);
      expect(readFileSync(join(extDir, 'src/lib/profile-engine.js'), 'utf8')).toBe(engineContent);

      const checksums = JSON.parse(
        readFileSync(join(extDir, 'scripts/sync-checksums.json'), 'utf8')
      );
      expect(checksums.files['patterns/built-in.json']).toBe(sha256(profilesContent));
      expect(checksums.files['src/lib/profile-engine.js']).toBe(sha256(engineContent));

      const checkRes = spawnSync(
        process.execPath,
        [SCRIPT_PATH, '--check', '--root', extDir, '--from-dir', upstreamDir],
        { encoding: 'utf8' }
      );
      expect(checkRes.status).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('--check fails on SHA-256 drift in profile-engine.js, built-in.json, or upstream source', () => {
    const { root, upstreamDir, extDir, engineContent } = makeFixtureRepos();
    try {
      execFileSync(process.execPath, [SCRIPT_PATH, '--root', extDir, '--from-dir', upstreamDir], {
        encoding: 'utf8',
      });

      // 1. Hand-edit src/lib/profile-engine.js -> fails checksum parity even without upstream
      writeFileSync(join(extDir, 'src/lib/profile-engine.js'), engineContent + '// drifted\n');
      const engineDrift = spawnSync(
        process.execPath,
        [SCRIPT_PATH, '--check', '--root', extDir, '--no-upstream'],
        { encoding: 'utf8' }
      );
      expect(engineDrift.status).not.toBe(0);
      expect(engineDrift.stderr).toContain('src/lib/profile-engine.js');

      // Restore engine, hand-edit built-in.json -> fails checksum parity
      writeFileSync(join(extDir, 'src/lib/profile-engine.js'), engineContent);
      writeFileSync(join(extDir, 'patterns/built-in.json'), '{"profiles":[]}\n');
      const profilesDrift = spawnSync(
        process.execPath,
        [SCRIPT_PATH, '--check', '--root', extDir, '--no-upstream'],
        { encoding: 'utf8' }
      );
      expect(profilesDrift.status).not.toBe(0);
      expect(profilesDrift.stderr).toContain('patterns/built-in.json');

      // Re-sync, then mutate upstream -> --check against upstream fails
      execFileSync(process.execPath, [SCRIPT_PATH, '--root', extDir, '--from-dir', upstreamDir], {
        encoding: 'utf8',
      });
      writeFileSync(
        join(upstreamDir, 'runtime/profile-engine.js'),
        engineContent + '// upstream v2\n'
      );
      const upstreamDrift = spawnSync(
        process.execPath,
        [SCRIPT_PATH, '--check', '--root', extDir, '--from-dir', upstreamDir],
        { encoding: 'utf8' }
      );
      expect(upstreamDrift.status).not.toBe(0);
      expect(upstreamDrift.stderr).toContain('site-profiles');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('repository passes sync:check SHA-256 parity gate', () => {
    const out = execFileSync(process.execPath, [SCRIPT_PATH, '--check', '--no-upstream'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(out).toContain('SHA-256 parity check passed');
  });

  function runSyncCli(args, env = {}) {
    return new Promise((resolvePromise) => {
      const child = spawn(process.execPath, [SCRIPT_PATH, ...args], {
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('close', (status) => resolvePromise({ status, stdout, stderr }));
    });
  }

  test('retries transient HTTP 503 responses in --remote mode', async () => {
    const { root, extDir, profilesContent, engineContent } = makeFixtureRepos();
    let profilesAttempts = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/profiles.json') {
        profilesAttempts += 1;
        if (profilesAttempts <= 2) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('Service Unavailable');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(profilesContent);
        return;
      }
      if (req.url === '/runtime/profile-engine.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end(engineContent);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address();
      const res = await runSyncCli(['--remote', '--root', extDir], {
        SITE_PROFILES_RAW_BASE_URL: `http://127.0.0.1:${port}`,
      });
      expect(res.status).toBe(0);
      expect(profilesAttempts).toBe(3);
      expect(readFileSync(join(extDir, 'patterns/built-in.json'), 'utf8')).toBe(profilesContent);
      expect(readFileSync(join(extDir, 'src/lib/profile-engine.js'), 'utf8')).toBe(engineContent);
    } finally {
      await new Promise((r) => server.close(r));
      rmSync(root, { recursive: true, force: true });
    }
  }, 10000);

  test('fails without retrying on non-retryable HTTP 404 in --remote mode', async () => {
    const { root, extDir } = makeFixtureRepos();
    let attempts = 0;
    const server = http.createServer((_req, res) => {
      attempts += 1;
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address();
      const res = await runSyncCli(['--remote', '--root', extDir], {
        SITE_PROFILES_RAW_BASE_URL: `http://127.0.0.1:${port}`,
      });
      expect(res.status).not.toBe(0);
      expect(attempts).toBe(1);
      expect(res.stderr).toContain('HTTP 404');
    } finally {
      await new Promise((r) => server.close(r));
      rmSync(root, { recursive: true, force: true });
    }
  });
});
