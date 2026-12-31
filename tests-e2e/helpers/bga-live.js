import { chromium } from '@playwright/test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const DEFAULT_BGM_BASE_URL = 'https://boardgamematcher.com';
export const DEFAULT_PROFILE_REL = path.join('tests-e2e', '.auth', 'bga-live-profile');
export const DEFAULT_META_REL = path.join('tests-e2e', '.auth', 'bga-live-meta.json');
export const DIST_CHROME_REL = path.join('dist', 'chrome');

export const LIVE_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';

const SKIP_COPY_NAMES = new Set([
  'SingletonLock',
  'SingletonSocket',
  'SingletonCookie',
  'RunningChromeVersion',
  'Crashpad',
  'ShaderCache',
  'GrShaderCache',
  'GraphiteDawnCache',
]);

function resolveSearchDirs(rootDir) {
  const dirs = [rootDir];
  try {
    const dotGit = path.join(rootDir, '.git');
    if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
      const gitdirLine = fs.readFileSync(dotGit, 'utf-8').trim();
      const m = gitdirLine.match(/^gitdir:\s*(.+)$/);
      if (m) {
        const gitdirPath = path.resolve(rootDir, m[1].trim());
        const mainRepoDir = path.resolve(gitdirPath, '..', '..', '..');
        if (mainRepoDir !== rootDir && fs.existsSync(mainRepoDir)) {
          dirs.push(mainRepoDir);
        }
      }
    }
  } catch {
    // Non-fatal
  }
  return dirs;
}

/**
 * Load key=value pairs from .env.local (then .env) without overriding existing process.env.
 * Also checks the main repo checkout when invoked from a git worktree.
 */
export function loadLocalEnv(rootDir = REPO_ROOT) {
  for (const dir of resolveSearchDirs(rootDir)) {
    for (const filename of ['.env.local', '.env']) {
      const filePath = path.join(dir, filename);
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, 'utf-8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let val = line.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (key && !(key in process.env)) {
          process.env[key] = val;
        }
      }
    }
  }
}

export function getBgaLiveConfig(rootDir = REPO_ROOT) {
  loadLocalEnv(rootDir);

  const bgmBaseUrl = (process.env.BGM_BASE_URL || DEFAULT_BGM_BASE_URL).replace(/\/+$/, '');
  const rawProfileDir = process.env.BGA_LIVE_PROFILE_DIR || DEFAULT_PROFILE_REL;
  let profileDir = path.isAbsolute(rawProfileDir)
    ? rawProfileDir
    : path.resolve(rootDir, rawProfileDir);
  if (!hasPersistentChromiumProfile(profileDir) && !path.isAbsolute(rawProfileDir)) {
    for (const dir of resolveSearchDirs(rootDir).slice(1)) {
      const candidate = path.resolve(dir, rawProfileDir);
      if (hasPersistentChromiumProfile(candidate)) {
        profileDir = candidate;
        break;
      }
    }
  }
  const metaPath = path.resolve(path.dirname(profileDir), path.basename(DEFAULT_META_REL));
  const distChromeDir = process.env.BGM_EXTENSION_PATH
    ? path.resolve(rootDir, process.env.BGM_EXTENSION_PATH)
    : path.resolve(rootDir, DIST_CHROME_REL);

  let meta = null;
  if (fs.existsSync(metaPath)) {
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    } catch {
      meta = null;
    }
  }

  return {
    rootDir,
    bgmBaseUrl,
    profileDir,
    metaPath,
    meta,
    distChromeDir,
    headful: process.env.BGM_LIVE_HEADFUL === '1' || process.env.HEADFUL === '1',
    expectedUsername: (
      process.env.BGM_E2E_USERNAME ||
      process.env.BGM_TEST_USERNAME ||
      meta?.bgmUsername ||
      ''
    ).trim(),
    resetBgaPlays: process.env.BGM_LIVE_RESET_BGA_PLAYS !== '0',
    resetForce: process.env.BGM_LIVE_RESET_FORCE === '1',
  };
}

export function hasPersistentChromiumProfile(profileDir) {
  if (!fs.existsSync(profileDir)) return false;
  const cookieCandidates = [
    path.join(profileDir, 'Default', 'Cookies'),
    path.join(profileDir, 'Default', 'Network', 'Cookies'),
  ];
  return cookieCandidates.some((p) => fs.existsSync(p));
}

export function checkBgaLivePrereqs(rootDir = REPO_ROOT) {
  const config = getBgaLiveConfig(rootDir);

  if (process.env.CI && process.env.BGM_LIVE_E2E !== '1') {
    return {
      ready: false,
      reason: 'Skipped in CI (set BGM_LIVE_E2E=1 with a persisted profile to run live BGA E2E).',
      config,
    };
  }

  if (!hasPersistentChromiumProfile(config.profileDir)) {
    return {
      ready: false,
      reason: `Missing local BGM+BGA Chromium session profile (${path.relative(rootDir, config.profileDir)}). Run: npm run test:e2e:bga-live:auth`,
      config,
    };
  }

  return { ready: true, reason: '', config };
}

export async function cloneProfileToTempDir(profileDir) {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bgm-bga-live-'));
  await fsp.cp(profileDir, tempDir, {
    recursive: true,
    filter: (src) => !SKIP_COPY_NAMES.has(path.basename(src)),
  });
  return tempDir;
}

export async function launchDistChromeWithProfile(
  distChromeDir,
  userDataDir,
  { headful = false } = {}
) {
  const args = [
    `--disable-extensions-except=${distChromeDir}`,
    `--load-extension=${distChromeDir}`,
    '--lang=en-US',
    '--no-first-run',
    '--no-default-browser-check',
  ];
  if (!headful) {
    args.push(`--user-agent=${LIVE_USER_AGENT}`, '--headless=new');
  }

  return chromium.launchPersistentContext(userDataDir, {
    headless: false,
    channel: 'chromium',
    ...(headful ? {} : { userAgent: LIVE_USER_AGENT }),
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
    args,
  });
}

export async function getExtensionId(context) {
  let [worker] = context.serviceWorkers();
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const id = worker.url().split('/')[2];
  return { id, worker };
}

export function extractPlayerIdFromCookies(cookies = []) {
  const sso = cookies.find((c) => c.name === 'TournoiEnLigne_sso_user' && c.value);
  if (!sso) return null;
  const raw = sso.value;
  if (/^\d+$/.test(raw)) return raw;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const m = decoded.match(/"?id"?\s*[:=]\s*"?(\d+)/);
  return m ? m[1] : null;
}

export async function hasBgaSessionCookies(context) {
  const cookies = await context.cookies([
    'https://boardgamearena.com',
    'https://en.boardgamearena.com',
  ]);
  const sessionCookies = cookies.filter(
    (c) => c.name.startsWith('TournoiEnLigne') && (c.value || '').length > 4
  );
  const playerId = extractPlayerIdFromCookies(cookies);
  return {
    authenticated: sessionCookies.length > 0,
    cookieNames: [...new Set(sessionCookies.map((c) => c.name))].sort(),
    playerId,
  };
}

export async function hasBggSessionCookies(context) {
  const cookies = await context.cookies([
    'https://boardgamegeek.com',
    'https://www.boardgamegeek.com',
  ]);
  const usernameCookie = cookies.find((c) => /^bggusername$/i.test(c.name) && c.value);
  const sessionCookie = cookies.find(
    (c) => /^(?:SessionID|bggpassword)$/i.test(c.name) && (c.value || '').length > 4
  );
  return {
    authenticated: Boolean(usernameCookie && sessionCookie),
    username: usernameCookie ? decodeURIComponent(usernameCookie.value) : null,
  };
}

export async function hasYucataSessionCookies(context) {
  const cookies = await context.cookies(['https://www.yucata.de', 'https://yucata.de']);
  const authCookie = cookies.find(
    (c) =>
      /^(?:Yucata|\.ASPXAUTH|YucataAuth|ASP\.NET_SessionId)$/i.test(c.name) &&
      (c.value || '').length > 8
  );
  const hasStrongAuth = cookies.some(
    (c) => /^(?:Yucata|\.ASPXAUTH)$/i.test(c.name) && (c.value || '').length > 8
  );
  return {
    authenticated: hasStrongAuth,
    hasAnySession: Boolean(authCookie),
  };
}

export async function waitForImportJob(
  worker,
  platformId,
  { minUpdatedAt = 0, timeoutMs = 45_000 } = {}
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await worker.evaluate(async (pid) => {
      const data = await chrome.storage.local.get('bgmImportJobs');
      return data?.bgmImportJobs?.[pid] || null;
    }, platformId);
    if (
      job &&
      (job.updatedAt || 0) >= minUpdatedAt &&
      (job.status === 'done' || job.status === 'error')
    ) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${platformId.toUpperCase()} background import to finish.`
  );
}

export async function waitForBgaImportJob(worker, opts = {}) {
  return waitForImportJob(worker, 'bga', opts);
}
