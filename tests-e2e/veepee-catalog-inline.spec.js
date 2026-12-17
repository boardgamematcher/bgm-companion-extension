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
