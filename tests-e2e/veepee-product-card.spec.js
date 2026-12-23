import { test, expect } from './fixtures/extension.js';
import { serveFixture, mockJson } from './helpers/routes.js';

const PRODUCT_URL = 'https://www.veepee.fr/gr/product/908040/103806698';

test('Veepee product page: one BGM card between price and cart, no bars on images', async ({
  context,
}) => {
  await serveFixture(context, PRODUCT_URL, 'shops/veepee-product.html');
  await mockJson(context, 'https://boardgamematcher.com/api/games/search**', {
    games: [
      {
        id: 7,
        name: 'Investigation Express',
        matched_name: 'Enquêtes Express',
        slug: 'investigation-express',
        display_rating: 3.3,
        users_rated: 57,
      },
      { id: 8, name: 'Enquêtes Express: Panique à Dinopark', slug: 'enquetes-express-panique' },
    ],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/7', {
    collection_types: ['wanttoplay'],
  });

  const page = await context.newPage();
  await page.goto(PRODUCT_URL);

  const card = page.locator('#bgm-ct-product-card');
  await expect(card.locator('.bgm-ct-name')).toHaveText('Investigation Express', {
    timeout: 8000,
  });
  await expect(card.locator('.bgm-ct-pill[data-type="wanttoplay"].bgm-ct-pill-on')).toHaveCount(1);
  await expect(card.locator('.bgm-ct-pill[data-type="wishlist"]')).toHaveCount(0);
  await expect(card.locator('.bgm-ct-link')).toHaveAttribute(
    'href',
    'https://boardgamematcher.com/game/investigation-express'
  );

  // Sits right after the price container, before the add-to-cart block
  const order = await page.evaluate(() => {
    const price = document.querySelector('[data-facil-iti="product-sheet--price-container"]');
    return price.nextElementSibling?.id;
  });
  expect(order).toBe('bgm-ct-product-card');

  // No per-image bar or badge on the product page
  await expect(page.locator('.bgm-cat-inline, .bgm-cat-badge')).toHaveCount(0);
  await expect(page.locator('#bgm-ct-product-card')).toHaveCount(1);
});

test('Veepee product page: no card when BGM does not know the product', async ({ context }) => {
  await serveFixture(context, PRODUCT_URL, 'shops/veepee-product.html');
  await mockJson(context, 'https://boardgamematcher.com/api/games/search**', { games: [] });

  const page = await context.newPage();
  await page.goto(PRODUCT_URL);
  await page.waitForTimeout(1500);
  await expect(page.locator('#bgm-ct-product-card')).toHaveCount(0);
});

test('Veepee product page: non-game product injects no card and makes zero BGM lookups', async ({
  context,
}) => {
  const NON_GAME_PRODUCT_URL = 'https://www.veepee.fr/gr/product/999001/22222222';
  const html = `<!doctype html>
<html lang="fr-fr">
<head><meta charset="utf-8"><title>Nike - Escape Run - Homme | Veepee</title></head>
<body>
<script id="__NEXT_DATA__" type="application/json">
{"props":{"initialState":{"Sale":{"result":{"name":"Nike Running","brandInfo":"Chaussures de sport"}}}}}
</script>
<div id="__next">
  <section data-facil-iti="product-sheet--product-section">
    <div data-facil-iti="product-sheet--infos">
      <div data-facil-iti="product-sheet--price-container">
        <h1><span>Nike - Escape Run - Homme</span></h1>
        <div data-facil-iti="product-sheet--price"><span>59,99 €</span></div>
      </div>
      <div data-facil-iti="product-sheet--add-to-cart"><button>Ajouter au panier</button></div>
    </div>
  </section>
</div>
</body>
</html>`;

  await context.route(NON_GAME_PRODUCT_URL, (route) =>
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
  await page.goto(NON_GAME_PRODUCT_URL);
  await page.waitForTimeout(1500);

  await expect(page.locator('#bgm-ct-product-card')).toHaveCount(0);
  expect(searchCalls).toBe(0);
});
