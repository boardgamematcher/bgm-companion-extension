import { test, expect } from './fixtures/extension.js';
import { serveFixture, mockJson, mockResolve } from './helpers/routes.js';

// ── Happy path ────────────────────────────────────────────────────────────────

test('BGA game panel renders the BGM overlay', async ({ context }) => {
  await serveFixture(
    context,
    'https://boardgamearena.com/gamepanel?game=cafe',
    'shops/bga-gamepanel.html'
  );

  await mockResolve(context, { id: 42, name: 'Café', slug: 'cafe', display_rating: 3.8 });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/42', {
    collection_types: ['wanttoplay'],
  });

  const page = await context.newPage();
  await page.goto('https://boardgamearena.com/gamepanel?game=cafe');

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay).toBeVisible({ timeout: 8000 });
  await expect(overlay.locator('.bgm-floating-pill')).toBeVisible();
  await expect(overlay.locator('.bgm-floating-pill')).toHaveAttribute('aria-expanded', 'false');
  await expect(overlay.locator('.bgm-floating-pill-label')).toHaveText('★ 3.8');
  await expect(overlay.locator('.bgm-pill-collection')).toBeVisible();
  await expect(overlay.locator('.bgm-strip-card')).toBeHidden();

  // Clicking the compact floating badge expands the full BGM card
  await overlay.locator('.bgm-floating-pill').click();
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible();
  await expect(overlay.locator('.bgm-overlay-collapse')).toBeVisible();
  await expect(overlay.locator('.bgm-overlay-collapse')).toHaveAttribute('aria-expanded', 'true');
  await expect(overlay.locator('.bgm-strip-comm')).toHaveText('★ 3.8');
  await expect(overlay.locator('.bgm-strip-pl[data-type="wanttoplay"].bgm-active')).toHaveCount(1);
  await expect(overlay.locator('.bgm-overlay-open-link')).toHaveAttribute(
    'href',
    /^https:\/\/boardgamematcher\.com\/game\/cafe\?.*utm_content=overlay-cta$/
  );

  // Escape collapses expanded floating card back to compact pill without dismissing
  await overlay.locator('.bgm-overlay-collapse').focus();
  await page.keyboard.press('Escape');
  await expect(overlay).toBeVisible();
  await expect(overlay.locator('.bgm-strip-card')).toBeHidden();
  await expect(overlay.locator('.bgm-floating-pill')).toBeVisible();
  await expect(overlay.locator('.bgm-floating-pill')).toHaveAttribute('aria-expanded', 'false');

  // Re-expand via + button and collapse via − button
  await overlay.locator('.bgm-pill-expand').click();
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible();
  await overlay.locator('.bgm-overlay-collapse').click();
  await expect(overlay.locator('.bgm-strip-card')).toBeHidden();
  await expect(overlay.locator('.bgm-floating-pill')).toBeVisible();
});

// ── Subdomain variant ─────────────────────────────────────────────────────────

test('en.boardgamearena.com gamepanel renders the BGM overlay', async ({ context }) => {
  await serveFixture(
    context,
    'https://en.boardgamearena.com/gamepanel?game=cafe',
    'shops/bga-gamepanel.html'
  );

  await mockResolve(context, { id: 42, name: 'Café', slug: 'cafe', display_rating: 3.8 });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/42', {
    collection_types: [],
  });

  const page = await context.newPage();
  await page.goto('https://en.boardgamearena.com/gamepanel?game=cafe');

  await expect(page.locator('#bgm-overlay')).toBeVisible({ timeout: 8000 });
  await page.locator('#bgm-overlay .bgm-floating-pill').click();
  await expect(page.locator('#bgm-overlay .bgm-strip-card')).toBeVisible();
  await expect(page.locator('#bgm-overlay .bgm-overlay-open-link')).toHaveAttribute(
    'href',
    /^https:\/\/boardgamematcher\.com\/game\/cafe\?.*utm_content=overlay-cta$/
  );
});

test('fr.boardgamearena.com regional subdomain gamepanel renders the BGM overlay (BGM-1814)', async ({
  context,
}) => {
  await serveFixture(
    context,
    'https://fr.boardgamearena.com/gamepanel?game=cafe',
    'shops/bga-gamepanel.html'
  );

  await mockResolve(context, { id: 42, name: 'Café', slug: 'cafe', display_rating: 3.8 });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/42', {
    collection_types: [],
  });

  const page = await context.newPage();
  await page.goto('https://fr.boardgamearena.com/gamepanel?game=cafe');

  await expect(page.locator('#bgm-overlay')).toBeVisible({ timeout: 8000 });
  await page.locator('#bgm-overlay .bgm-floating-pill').click();
  await expect(page.locator('#bgm-overlay .bgm-strip-card')).toBeVisible();
});

// ── Title extraction fallbacks ────────────────────────────────────────────────

test('extracts title from document.title when game_name element and og:title are absent', async ({
  context,
}) => {
  await serveFixture(
    context,
    'https://boardgamearena.com/gamepanel?game=terraformingmars',
    'shops/bga-gamepanel-no-og.html'
  );

  await mockResolve(context, {
    id: 99,
    name: 'Terraforming Mars',
    slug: 'terraforming-mars',
    display_rating: 8.1,
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/99', {
    collection_types: [],
  });

  const page = await context.newPage();
  await page.goto('https://boardgamearena.com/gamepanel?game=terraformingmars');

  await expect(page.locator('#bgm-overlay')).toBeVisible({ timeout: 8000 });
  await page.locator('#bgm-overlay .bgm-floating-pill').click();
  await expect(page.locator('#bgm-overlay .bgm-strip-card')).toBeVisible();
  await expect(page.locator('#bgm-overlay .bgm-overlay-open-link')).toHaveAttribute(
    'href',
    /^https:\/\/boardgamematcher\.com\/game\/terraforming-mars\?.*utm_content=overlay-cta$/
  );
});

// ── Guard: non-gamepanel pages ────────────────────────────────────────────────

test('BGA non-gamepanel page does not render the overlay', async ({ context }) => {
  await serveFixture(context, 'https://boardgamearena.com/', 'shops/bga-gamepanel.html');
  const page = await context.newPage();
  await page.goto('https://boardgamearena.com/');
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(500);
  await expect(page.locator('#bgm-overlay')).toHaveCount(0);
});

// ── Error: game not found ─────────────────────────────────────────────────────

test('overlay shows error state when game is not found in BGM', async ({ context }) => {
  await serveFixture(
    context,
    'https://boardgamearena.com/gamepanel?game=unknowngame',
    'shops/bga-gamepanel.html'
  );

  await mockResolve(context, null);

  const page = await context.newPage();
  await page.goto('https://boardgamearena.com/gamepanel?game=unknowngame');

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay).toBeVisible({ timeout: 8000 });
  await overlay.locator('.bgm-floating-pill').click();
  await expect(overlay.locator('.bgm-overlay-error')).toBeVisible();
  await expect(overlay.locator('.bgm-overlay-game-name')).toHaveCount(0);
});

// ── Dismiss ───────────────────────────────────────────────────────────────────

test('dismiss button hides the overlay', async ({ context }) => {
  await serveFixture(
    context,
    'https://boardgamearena.com/gamepanel?game=cafe',
    'shops/bga-gamepanel.html'
  );

  await mockResolve(context, { id: 42, name: 'Café', slug: 'cafe', display_rating: 3.8 });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/42', {
    collection_types: [],
  });

  const page = await context.newPage();
  await page.goto('https://boardgamearena.com/gamepanel?game=cafe');

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay).toBeVisible({ timeout: 8000 });

  await overlay.locator('.bgm-floating-pill-dismiss').click();
  await expect(overlay).toHaveCount(0, { timeout: 2000 });
});
