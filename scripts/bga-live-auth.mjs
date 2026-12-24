#!/usr/bin/env node
/**
 * Interactive local session initializer for BGM-1550 live BGA E2E tests.
 *
 * Opens a headed Chromium persistent profile with dist/chrome/ loaded so the
 * operator can sign in manually to the dedicated BGM + BGA test accounts
 * (solving any Cloudflare Turnstile or BGA CAPTCHA interactively).
 *
 * Zero passwords are stored in Git or logged to stdout.
 *
 * Usage:
 *   npm run test:e2e:bga-live:auth
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { stageUnpackedChrome } from './package-chrome.mjs';
import {
  LIVE_USER_AGENT,
  REPO_ROOT,
  getBgaLiveConfig,
  getExtensionId,
  hasBgaSessionCookies,
  hasBggSessionCookies,
  hasYucataSessionCookies,
  launchDistChromeWithProfile,
} from '../tests-e2e/helpers/bga-live.js';

const POLL_INTERVAL_MS = 2000;
const AUTH_TIMEOUT_MS = 10 * 60 * 1000;

function parseRequestedPlatforms(argv) {
  if (argv.includes('--all')) return ['bga', 'bgg', 'yucata'];
  const flag = argv.find((a) => a.startsWith('--platforms='));
  if (!flag) return ['bga'];
  const list = flag
    .slice('--platforms='.length)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((p) => ['bga', 'bgg', 'yucata'].includes(p));
  return list.length > 0 ? list : ['bga'];
}

async function trySubmitBgmLogin(page, { email, password }) {
  if (!email) return;
  try {
    const emailInput = page.locator('input[name="email"], input[type="email"]').first();
    if (await emailInput.isVisible({ timeout: 4000 })) {
      await emailInput.fill(email);
    }
    const passInput = page.locator('input[name="password"], input[type="password"]').first();
    if (password && (await passInput.isVisible({ timeout: 2000 }).catch(() => false))) {
      await passInput.fill(password);
      const submitBtn = page.locator('button[type="submit"]').first();
      if (await submitBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await submitBtn.click();
        console.log('[auth] Submitted BGM login form.');
      }
    }
  } catch {
    // Non-fatal: operator can complete login manually in the visible browser window.
  }
}

async function trySubmitBgaLogin(page, { email, password }) {
  if (!email) return;
  try {
    // BGA /account renders multiple slides in DOM; target the active login slide input.
    const loginInput = page
      .locator('input[name="email"][placeholder*="username" i], input[placeholder*="Email address or username" i]')
      .first();
    await loginInput.waitFor({ state: 'visible', timeout: 8000 });
    await loginInput.fill(email);

    const nextLink = page.locator('a:has-text("Next"), button:has-text("Next")').first();
    if (await nextLink.isVisible({ timeout: 3000 }).catch(() => false)) {
      await nextLink.click();
    }

    const passInput = page.locator('input[type="password"], input[name="password"]').first();
    if (password && (await passInput.isVisible({ timeout: 6000 }).catch(() => false))) {
      await passInput.fill(password);
      const loginLink = page
        .locator('a:text-is("Login"), button:has-text("Login"), button[type="submit"]')
        .first();
      if (await loginLink.isVisible({ timeout: 3000 }).catch(() => false)) {
        await loginLink.click();
        console.log('[auth] Submitted BGA login form (complete any CAPTCHA/2FA if prompted).');
      }
    }
  } catch {
    // Non-fatal: operator can complete login manually in the visible browser window.
  }
}

async function checkBgmAuthenticated(context, bgmBaseUrl) {
  try {
    const res = await context.request.get(`${bgmBaseUrl}/api/me`, {
      headers: { 'User-Agent': LIVE_USER_AGENT },
    });
    if (!res.ok()) return null;
    const data = await res.json();
    return data?.username ? data : null;
  } catch {
    return null;
  }
}

async function main() {
  const platforms = parseRequestedPlatforms(process.argv.slice(2));
  const config = getBgaLiveConfig(REPO_ROOT);
  const distChromeDir = stageUnpackedChrome(config.distChromeDir);
  await fs.mkdir(path.dirname(config.profileDir), { recursive: true });

  console.log('=== BGM + Play Platforms Live E2E Session Initializer ===');
  console.log(`Extension: ${path.relative(REPO_ROOT, distChromeDir)}`);
  console.log(`Profile:   ${path.relative(REPO_ROOT, config.profileDir)}`);
  console.log(`BGM URL:   ${config.bgmBaseUrl}`);
  console.log(`Platforms: ${platforms.join(', ')}`);
  console.log('');
  console.log('Sign in to each requested tab in the opened Chromium window.');
  console.log('Complete any CAPTCHA / Turnstile / 2FA if prompted. Waiting up to 10 minutes...');
  console.log('');

  const context = await launchDistChromeWithProfile(distChromeDir, config.profileDir, {
    headful: true,
  });

  try {
    await getExtensionId(context);

    const bgmPage = context.pages()[0] ?? (await context.newPage());
    const alreadyBgm = await checkBgmAuthenticated(context, config.bgmBaseUrl);
    if (!alreadyBgm) {
      await bgmPage.goto(`${config.bgmBaseUrl}/auth/login`, { waitUntil: 'domcontentloaded' });
      await trySubmitBgmLogin(bgmPage, {
        email: process.env.BGM_E2E_EMAIL || process.env.BGM_TEST_EMAIL || '',
        password: process.env.BGM_E2E_PASSWORD || process.env.BGM_TEST_PASSWORD || '',
      });
    } else {
      console.log(`[auth] BGM already authenticated as ${alreadyBgm.username}.`);
    }

    if (platforms.includes('bga')) {
      const alreadyBga = await hasBgaSessionCookies(context);
      if (!alreadyBga.authenticated) {
        const bgaPage = await context.newPage();
        await bgaPage.goto('https://en.boardgamearena.com/account', { waitUntil: 'networkidle' });
        await trySubmitBgaLogin(bgaPage, {
          email: process.env.BGA_EMAIL || process.env.BGA_USERNAME || process.env.BGA_TEST_EMAIL || '',
          password: process.env.BGA_PASSWORD || process.env.BGA_TEST_PASSWORD || '',
        });
      } else {
        console.log('[auth] BGA already authenticated.');
      }
    }

    if (platforms.includes('bgg')) {
      const alreadyBgg = await hasBggSessionCookies(context);
      if (!alreadyBgg.authenticated) {
        const bggPage = await context.newPage();
        await bggPage.goto('https://boardgamegeek.com/login', { waitUntil: 'domcontentloaded' });
      } else {
        console.log(`[auth] BGG already authenticated as ${alreadyBgg.username}.`);
      }
    }

    if (platforms.includes('yucata')) {
      const alreadyYucata = await hasYucataSessionCookies(context);
      if (!alreadyYucata.authenticated) {
        const yucataPage = await context.newPage();
        await yucataPage.goto('https://www.yucata.de/en', { waitUntil: 'domcontentloaded' });
      } else {
        console.log('[auth] Yucata already authenticated.');
      }
    }

    const deadline = Date.now() + AUTH_TIMEOUT_MS;
    let bgmUser = null;
    let bgaState = { authenticated: false, playerId: null };
    let bggState = { authenticated: false, username: null };
    let yucataState = { authenticated: false };
    let ticks = 0;

    while (Date.now() < deadline) {
      bgmUser = await checkBgmAuthenticated(context, config.bgmBaseUrl);
      bgaState = platforms.includes('bga')
        ? await hasBgaSessionCookies(context)
        : { authenticated: true, playerId: null };
      bggState = platforms.includes('bgg')
        ? await hasBggSessionCookies(context)
        : { authenticated: true, username: null };
      yucataState = platforms.includes('yucata')
        ? await hasYucataSessionCookies(context)
        : { authenticated: true };

      if (bgmUser && bgaState.authenticated && bggState.authenticated && yucataState.authenticated) {
        break;
      }

      ticks++;
      if (ticks % 10 === 0) {
        const parts = [`BGM=${bgmUser ? `ok (${bgmUser.username})` : 'pending'}`];
        if (platforms.includes('bga')) parts.push(`BGA=${bgaState.authenticated ? 'ok' : 'pending'}`);
        if (platforms.includes('bgg')) {
          parts.push(`BGG=${bggState.authenticated ? `ok (${bggState.username})` : 'pending'}`);
        }
        if (platforms.includes('yucata')) {
          parts.push(`Yucata=${yucataState.authenticated ? 'ok' : 'pending'}`);
        }
        console.log(`[waiting] ${parts.join(' | ')}`);
      }
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    }

    if (!bgmUser || !bgaState.authenticated || !bggState.authenticated || !yucataState.authenticated) {
      throw new Error(
        `Timed out waiting for login (BGM=${Boolean(bgmUser)}, BGA=${bgaState.authenticated}, BGG=${bggState.authenticated}, Yucata=${yucataState.authenticated}).`
      );
    }

    const meta = {
      ...(config.meta || {}),
      bgmBaseUrl: config.bgmBaseUrl,
      bgmUsername: bgmUser.username,
      ...(bgaState.playerId ? { bgaPlayerId: bgaState.playerId } : {}),
      ...(bggState.username ? { bggUsername: bggState.username } : {}),
      platforms,
      initializedAt: new Date().toISOString(),
    };
    await fs.mkdir(path.dirname(config.metaPath), { recursive: true });
    await fs.writeFile(config.metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf-8');

    console.log('');
    console.log(`Authenticated! BGM user: ${bgmUser.username} | Platforms: ${platforms.join(', ')}`);
    console.log(`Saved metadata: ${path.relative(REPO_ROOT, config.metaPath)}`);
    console.log('Next step: npm run test:e2e:live');
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
