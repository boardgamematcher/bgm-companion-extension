import { test, expect } from './fixtures/extension.js';
import { serveFixture, mockJson } from './helpers/routes.js';

const CATALOG_URL = 'https://www.veepee.fr/gr/catalog/908040/25760636';

test('Veepee catalog, inline mode: the rating strip sits under the picture box, not in its carousel', async ({
  context,
}) => {
  await serveFixture(context, CATALOG_URL, 'shops/veepee-catalog.html');
  await mockJson(context, 'https://boardgamematcher.com/api/games/search**', {
    games: [{ id: 9, name: 'Line-it', slug: 'line-it', display_rating: 3.0, users_rated: 800 }],
  });

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.local.set({ catalogDisplayMode: 'inline' }));

  const page = await context.newPage();
  await page.goto(CATALOG_URL);

  const strip = page.locator('.bgm-cat-inline');
  await expect(strip).toHaveCount(1, { timeout: 8000 });
  await expect(strip).toContainText('3.0');

  // Not a slide of the carousel track, and not squashed to its border
  await expect(page.locator('.Medias .bgm-cat-inline')).toHaveCount(0);
  const stripBox = await strip.boundingBox();
  const picturesBox = await page.locator('.PicturesContainer').boundingBox();
  expect(stripBox.height).toBeGreaterThan(15);
  expect(stripBox.y).toBeGreaterThanOrEqual(picturesBox.y + picturesBox.height - 1);
  expect(stripBox.width).toBeGreaterThan(300);
  await expect(strip.locator('.bgm-cat-inline-link')).toBeVisible();
});

test('Veepee catalog: non-game sale (shoes/fashion) injects zero badges and makes zero BGM lookups', async ({
  context,
}) => {
  const NON_GAME_CATALOG_URL = 'https://www.veepee.fr/gr/catalog/999001/11111111';
  const html = `<!doctype html>
<html lang="fr-fr">
<head><meta charset="utf-8"><title>Nike - Chaussures &amp; Mode | Veepee</title></head>
<body>
<script id="__NEXT_DATA__" type="application/json">
{"props":{"initialState":{
  "Sale":{"result":{"name":"Nike Running","brandInfo":"Un jeu de matières et de lumière — chaussures et vêtements de sport"}},
  "CatalogItems":{"result":{"items":[
    {"name":"Nike - Escape Run - Homme","medias":[{"url":"https://media.veepee.com/v1/media/shoe-1"}]},
    {"name":"Nike - Classic Paris - Femme","medias":[{"url":"https://media.veepee.com/v1/media/shoe-2"}]}
  ]}}
}}}
</script>
<div id="__next">
  <article>
    <div class="PicturesContainer"><img src="https://media.veepee.com/v1/media/shoe-1" alt="Nike - Escape Run - Homme" width="300" height="300"></div>
    <p class="title">Nike - Escape Run - Homme</p>
  </article>
  <article>
    <div class="PicturesContainer"><img src="https://media.veepee.com/v1/media/shoe-2" alt="Nike - Classic Paris - Femme" width="300" height="300"></div>
    <p class="title">Nike - Classic Paris - Femme</p>
  </article>
</div>
</body>
</html>`;

  await context.route(NON_GAME_CATALOG_URL, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: html })
  );

  let searchCalls = 0;
  await context.route('https://boardgamematcher.com/api/games/search**', (route) => {
    searchCalls += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        games: [{ id: 42, name: 'Escape Run', slug: 'escape-run', display_rating: 3.5 }],
      }),
    });
  });

  const page = await context.newPage();
  await page.goto(NON_GAME_CATALOG_URL);
  await page.waitForTimeout(1500);

  await expect(page.locator('.bgm-cat-badge, .bgm-cat-inline')).toHaveCount(0);
  expect(searchCalls).toBe(0);
});

test('Veepee catalog: badges translated title via matched_name (6 qui prend ! Anniversaire -> Take 5) and skips Ultra Pro accessory', async ({
  context,
}) => {
  const GIGAMIC_CATALOG_URL = 'https://www.veepee.fr/gr/catalog/908040/25760699';
  const html = `<!doctype html>
<html lang="fr-fr">
<head><meta charset="utf-8"><title>Gigamic - Jeux de société | Veepee</title></head>
<body>
<script id="__NEXT_DATA__" type="application/json">
{"props":{"initialState":{
  "Sale":{"result":{"name":"Gigamic - Jeux de société"}},
  "CatalogItems":{"result":{"items":[
    {"name":"Gigamic - 6 qui prend ! Anniversaire - 2 à 10 joueurs - dès 10 ans","medias":[{"url":"https://media.veepee.com/v1/media/take5-30th"}]},
    {"name":"Ultra Pro - Classeur Ultra Pro 9 cases","medias":[{"url":"https://media.veepee.com/v1/media/ultrapro-9"}]}
  ]}}
}}}
</script>
<div id="__next">
  <article data-testid="card-take5" style="width:361px">
    <div class="PicturesContainer"><img src="https://media.veepee.com/v1/media/take5-30th" alt="Gigamic - 6 qui prend ! Anniversaire - 2 à 10 joueurs - dès 10 ans" width="300" height="300"></div>
    <p class="title">Gigamic - 6 qui prend ! Anniversaire - 2 à 10 joueurs - dès 10 ans</p>
  </article>
  <article data-testid="card-ultrapro" style="width:361px">
    <div class="PicturesContainer"><img src="https://media.veepee.com/v1/media/ultrapro-9" alt="Ultra Pro - Classeur Ultra Pro 9 cases" width="300" height="300"></div>
    <p class="title">Ultra Pro - Classeur Ultra Pro 9 cases</p>
  </article>
</div>
</body>
</html>`;

  await context.route(GIGAMIC_CATALOG_URL, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: html })
  );

  await context.route('https://boardgamematcher.com/api/games/search**', (route) => {
    const q = new URL(route.request().url()).searchParams.get('q') || '';
    const games = q.toLowerCase().includes('prend')
      ? [
          {
            id: 'a032a2c4-3000-4000-8000-000000000030',
            name: 'Take 5: 30th Anniversary Edition',
            slug: 'take-5-30th-anniversary-edition',
            matched_name: '6 Qui Prend: Édition Spéciale 30 ans',
            display_rating: 3.6,
            users_rated: 741,
          },
        ]
      : [
          {
            id: 'b032a2c4-3000-4000-8000-000000000099',
            name: 'Chasseur de tête',
            slug: 'chasseur-de-tete',
            matched_name: 'Chasseur de tête',
            display_rating: 3.1,
            users_rated: 53,
          },
        ];
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ games }),
    });
  });

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.local.set({ catalogDisplayMode: 'inline' }));

  const page = await context.newPage();
  await page.goto(GIGAMIC_CATALOG_URL);

  const take5Strip = page.locator('[data-testid="card-take5"] .bgm-cat-inline');
  await expect(take5Strip).toHaveCount(1, { timeout: 6000 });
  await expect(take5Strip).toContainText('3.6');
  await expect(take5Strip.locator('.bgm-cat-inline-link')).toHaveAttribute(
    'href',
    /\/game\/take-5-30th-anniversary-edition/
  );
  await expect(page.locator('[data-testid="card-ultrapro"] .bgm-cat-inline')).toHaveCount(0);
});

test('Veepee catalog, badge mode: hovering badge opens tooltip with inline-mode switch and settings link', async ({
  context,
}) => {
  await serveFixture(context, CATALOG_URL, 'shops/veepee-catalog.html');
  await mockJson(context, 'https://boardgamematcher.com/api/games/search**', {
    games: [{ id: 9, name: 'Line-it', slug: 'line-it', display_rating: 3.0, users_rated: 800 }],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/9', {
    collection_types: [],
  });

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.local.set({ catalogDisplayMode: 'badge' }));

  const page = await context.newPage();
  await page.goto(CATALOG_URL);

  const badge = page.locator('.bgm-cat-badge').first();
  await expect(badge).toBeVisible({ timeout: 8000 });
  await badge.hover();

  const tooltip = page.locator('#bgm-cat-tooltip');
  await expect(tooltip).not.toHaveClass(/bgm-ct-hidden/, { timeout: 5000 });
  const modeBtn = tooltip.locator('.bgm-ct-mode-btn');
  const settingsBtn = tooltip.locator('.bgm-ct-settings-btn');
  await expect(modeBtn).toBeVisible();
  await expect(settingsBtn).toBeVisible();

  // Clicking settings opens options scrolled to #catalog-display-mode
  const [optionsPage] = await Promise.all([context.waitForEvent('page'), settingsBtn.click()]);
  await optionsPage.waitForLoadState('domcontentloaded');
  expect(optionsPage.url()).toContain('options.html');
  await expect(optionsPage.locator('#catalog-display-mode')).toBeVisible({ timeout: 5000 });
  await optionsPage.close();

  // Re-hover badge and click "Switch to inline bar" -> live-switches badges to inline strips
  await badge.hover();
  await expect(modeBtn).toBeVisible();
  await modeBtn.click();

  await expect(page.locator('.bgm-cat-inline')).toHaveCount(1, { timeout: 5000 });
  await expect(page.locator('.bgm-cat-badge')).toHaveCount(0);
});
