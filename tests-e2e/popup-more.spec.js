import { test, expect } from './fixtures/extension.js';
import { mockJson } from './helpers/routes.js';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(resolve(__dirname, '../manifest.json'), 'utf-8'));

test.beforeEach(async ({ context }) => {
  await mockJson(context, 'https://boardgamematcher.com/api/me', {}, 401);
});

async function openSettingsView(context, extensionId) {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
  await popup.click('#settings-btn');
  await expect(popup.locator('#view-settings')).toBeVisible({ timeout: 5000 });
  return popup;
}

test('all main sections and links render', async ({ context, extensionId }) => {
  const popup = await openSettingsView(context, extensionId);

  // Theme & toggle controls
  await expect(popup.locator('#setting-theme-dark')).toBeVisible();
  await expect(popup.locator('#setting-theme-light')).toBeVisible();
  await expect(popup.locator('#setting-toggle-overlays')).toBeVisible();
  await expect(popup.locator('#setting-toggle-notifs')).toBeVisible();

  // "Help" section links
  await expect(
    popup.locator('#view-settings a[href*="boardgamematcher.com/contact"]')
  ).toBeVisible();
  await expect(popup.locator('#view-settings a[href*="PRIVACY.md"]')).toBeVisible();
});

test('version number matches manifest.json', async ({ context, extensionId }) => {
  const popup = await openSettingsView(context, extensionId);

  const versionEl = popup.locator('#settings-version');
  await expect(versionEl).toBeVisible();
  await expect(versionEl).toHaveText(`v${manifest.version}`);
});

test('theme toggle and back button return to main tabs', async ({ context, extensionId }) => {
  const popup = await openSettingsView(context, extensionId);

  await popup.click('#setting-theme-light');
  await expect(popup.locator('body')).toHaveClass(/light/);

  await popup.click('#settings-back-btn');
  await expect(popup.locator('#view-settings')).toBeHidden();
  await expect(popup.locator('#bottom-nav')).toBeVisible();
});
