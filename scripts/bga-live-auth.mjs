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
  launchDistChromeWithProfile,
} from '../tests-e2e/helpers/bga-live.js';

const POLL_INTERVAL_MS = 2000;
const AUTH_TIMEOUT_MS = 10 * 60 * 1000;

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
  const config = getBgaLiveConfig(REPO_ROOT);
  const distChromeDir = stageUnpackedChrome(config.distChromeDir);
  await fs.mkdir(path.dirname(config.profileDir), { recursive: true });

  console.log('=== BGM + BGA Live E2E Session Initializer ===');
  console.log(`Extension: ${path.relative(REPO_ROOT, distChromeDir)}`);
  console.log(`Profile:   ${path.relative(REPO_ROOT, config.profileDir)}`);
  console.log(`BGM URL:   ${config.bgmBaseUrl}`);
  console.log('');
  console.log('Sign in to BOTH tabs in the opened Chromium window:');
  console.log(`  1. BoardGameMatcher test account (${config.bgmBaseUrl}/auth/login)`);
  console.log('  2. Board Game Arena test account (https://en.boardgamearena.com/account)');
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

    const alreadyBga = await hasBgaSessionCookies(context);
    if (!alreadyBga.authenticated) {
      const bgaPage = await context.newPage();
      await bgaPage.goto('https://en.boardgamearena.com/account', { waitUntil: 'networkidle' });
      await trySubmitBgaLogin(bgaPage, {
        email: process.env.BGA_EMAIL || process.env.BGA_USERNAME || process.env.BGA_TEST_EMAIL || '',
        password: process.env.BGA_PASSWORD || process.env.BGA_TEST_PASSWORD || '',
      });
    } else {
      console.log(`[auth] BGA already authenticated (player ${alreadyBga.playerId}).`);
    }

    const deadline = Date.now() + AUTH_TIMEOUT_MS;
    let bgmUser = null;
    let bgaState = { authenticated: false, playerId: null };
    let ticks = 0;

    while (Date.now() < deadline) {
      bgmUser = await checkBgmAuthenticated(context, config.bgmBaseUrl);
      bgaState = await hasBgaSessionCookies(context);

      if (bgmUser && bgaState.authenticated) {
        break;
      }

      ticks++;
      if (ticks % 10 === 0) {
        console.log(
          `[waiting] BGM=${bgmUser ? `ok (${bgmUser.username})` : 'pending'} | BGA=${
            bgaState.authenticated ? `ok (player ${bgaState.playerId})` : 'pending'
          }`
        );
      }
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    }

    if (!bgmUser || !bgaState.authenticated) {
      throw new Error(
        `Timed out waiting for login (BGM=${Boolean(bgmUser)}, BGA=${bgaState.authenticated}).`
      );
    }

    const meta = {
      bgmBaseUrl: config.bgmBaseUrl,
      bgmUsername: bgmUser.username,
      bgaPlayerId: bgaState.playerId,
      initializedAt: new Date().toISOString(),
    };
    await fs.mkdir(path.dirname(config.metaPath), { recursive: true });
    await fs.writeFile(config.metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf-8');

    console.log('');
    console.log(`Authenticated! BGM user: ${bgmUser.username} | BGA player ID: ${bgaState.playerId}`);
    console.log(`Saved metadata: ${path.relative(REPO_ROOT, config.metaPath)}`);
    console.log('Next step: npm run test:e2e:bga-live');
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
