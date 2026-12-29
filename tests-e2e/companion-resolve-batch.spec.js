import { test, expect } from './fixtures/extension.js';
import { mockJson } from './helpers/routes.js';

test('Philibert catalog grid sends 1 single POST /api/companion/resolve batch (0 /api/games/search)', async ({
  context,
}) => {
  const catalogUrl = 'https://www.philibertnet.com/fr/10808-jeux-de-societe';
  const cards = Array.from({ length: 8 }, (_, i) => {
    const idx = i + 1;
    const gtinSuffix = idx === 1 ? '-3770023051064' : '';
    return `
      <div class="product-card">
        <a class="product-card__title" href="/fr/cat/${1000 + idx}-game-${idx}${gtinSuffix}.html">Game ${idx}</a>
        <img class="product-card__thumb" src="https://www.philibertnet.com/img/${idx}.jpg" width="120" height="120" />
      </div>
    `;
  }).join('\n');

  await context.route(catalogUrl, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body>${cards}</body></html>`,
    })
  );

  const resolveCalls = [];
  let legacySearchCalls = 0;
  await context.route('https://boardgamematcher.com/api/games/search**', (route) => {
    legacySearchCalls += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"games":[]}' });
  });
  await context.route('https://boardgamematcher.com/api/companion/resolve', (route, request) => {
    const body = request.postDataJSON();
    resolveCalls.push({ body, headers: request.headers() });
    const items = (body.items || []).map((it, idx) =>
      idx < 3
        ? {
            matched: true,
            id: `bg-${idx + 1}`,
            slug: `game-${idx + 1}`,
            name: it.name,
            display_rating: 4.1,
            users_rated: 500,
            digital_platforms: idx === 0 ? ['board-game-arena', 'yucata'] : [],
            resolved_by: 'title_exact',
            confidence: 0.94,
            gtin_matched: false,
          }
        : { matched: false, resolved_by: 'miss' }
    );
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items }),
    });
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/**', {
    collection_types: [],
  });

  const page = await context.newPage();
  await page.goto(catalogUrl);

  await expect(page.locator('.bgm-cat-badge')).toHaveCount(3, { timeout: 8000 });
  expect(legacySearchCalls).toBe(0);
  expect(resolveCalls).toHaveLength(1);
  expect(resolveCalls[0].body.shop_domain).toBe('philibertnet.com');
  expect(resolveCalls[0].body.page_type).toBe('catalog');
  expect(resolveCalls[0].body.items).toHaveLength(8);
  expect(resolveCalls[0].body.items[0].external_id).toBe('1001');
  expect(resolveCalls[0].body.items[0].gtins).toEqual(['03770023051064']);

  // Hovering catalog badges shows Playable online / Tabletop only inside the popover card
  const badges = page.locator('.bgm-badge-host--compact');
  await badges.nth(0).locator('.bgm-cat-badge').hover();
  const tooltip = page.locator('#bgm-cat-tooltip');
  await expect(tooltip.locator('.bgm-u-hint--online')).toHaveText(
    /^(?:Playable online|Jouable en ligne|Online spielbar|Jugable en línea|Giocabile online)\s*:\s*BGA, Yucata$/
  );

  await badges.nth(1).locator('.bgm-cat-badge').hover();
  await expect(tooltip.locator('.bgm-u-hint--tabletop')).toHaveText(
    /^(?:Tabletop only|Jeu physique uniquement|Nur als Brettspiel|Solo juego físico|Solo gioco fisico)$/
  );
});

test('Amazon /dp/ PDP resolves via ASIN+GTINs, fires 0-PII store-link observation, and submits 1-click Wrong game? report', async ({
  context,
}) => {
  const pdpUrl = 'https://www.amazon.fr/dp/B07FCLL8JB?secret_token=abc';
  await context.route('https://www.amazon.fr/dp/B07FCLL8JB**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head>
        <script type="application/ld+json">
          {
            "@type": "Product",
            "name": "Azul",
            "gtin13": "0826956610106",
            "isbn": "9782378961237",
            "mpn": "NMG60010FR",
            "brand": {"@type": "Brand", "name": "Plan B Games"}
          }
        </script>
      </head><body>
        <div id="title_feature_div"><h1 id="productTitle">Asmodee - Azul - Jeu de Société</h1></div>
      </body></html>`,
    })
  );

  // Set a BGM cookie to prove credentials: 'omit' suppresses it on anonymous endpoints
  await context.addCookies([
    {
      name: 'bgm_session',
      value: 'sensitive-cookie-value',
      domain: 'boardgamematcher.com',
      path: '/',
    },
  ]);

  const resolveRequests = [];
  const storeObservations = [];
  const matchReports = [];

  await context.route('https://boardgamematcher.com/api/companion/resolve', (route, request) => {
    resolveRequests.push({ body: request.postDataJSON(), headers: request.headers() });
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: [
          {
            matched: true,
            id: '11111111-1111-4111-8111-111111111111',
            slug: 'azul',
            name: 'Azul',
            display_rating: 3.9,
            users_rated: 91000,
            resolved_by: 'gtin14',
            confidence: 0.98,
            gtin_matched: true,
          },
        ],
      }),
    });
  });

  await context.route(
    'https://boardgamematcher.com/api/store-links/observations',
    (route, request) => {
      storeObservations.push({ body: request.postDataJSON(), headers: request.headers() });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'promoted' }),
      });
    }
  );

  await context.route(
    'https://boardgamematcher.com/api/companion/match-reports',
    (route, request) => {
      matchReports.push({ body: request.postDataJSON(), headers: request.headers() });
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'reported', distinct_reports: 1, quarantined: false }),
      });
    }
  );

  await mockJson(context, 'https://boardgamematcher.com/api/collections/**', {
    collection_types: ['wanttoplay'],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/games/azul/my-stats', {
    my_rating: 4.5,
  });

  const page = await context.newPage();
  await page.goto(pdpUrl);

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible({ timeout: 8000 });
  await expect(overlay.locator('.bgm-u-report-btn')).toBeVisible();

  // Verify resolve payload carried ASIN external_id, gtins[], sku, publisher
  expect(resolveRequests).toHaveLength(1);
  expect(resolveRequests[0].body.shop_domain).toBe('amazon.fr');
  expect(resolveRequests[0].body.page_type).toBe('product');
  expect(resolveRequests[0].body.items[0]).toMatchObject({
    external_id: 'B07FCLL8JB',
    gtins: ['00826956610106', '09782378961237'],
    sku: 'NMG60010FR',
    publisher: 'Plan B Games',
  });
  expect(resolveRequests[0].headers.cookie).toBeUndefined();

  // Verify organic store-link observation fired with zero cookies & zero full URL
  await expect.poll(() => storeObservations.length).toBe(1);
  expect(storeObservations[0].headers.cookie).toBeUndefined();
  expect(JSON.stringify(storeObservations[0].body)).not.toContain('secret_token');
  expect(JSON.stringify(storeObservations[0].body)).not.toContain('https://');
  expect(storeObservations[0].body).toEqual({
    shop_domain: 'amazon.fr',
    external_id: 'B07FCLL8JB',
    gtin14: '00826956610106',
    boardgame_id: '11111111-1111-4111-8111-111111111111',
    confidence_signal: 'verified_gtin14',
  });

  // 1-click "Wrong game?" sends anonymous match report and shows confirmation
  await overlay.locator('.bgm-u-report-btn').click();
  await expect(overlay.locator('.bgm-u-report-done')).toBeVisible({ timeout: 5000 });
  expect(matchReports).toHaveLength(1);
  expect(matchReports[0].headers.cookie).toBeUndefined();
  expect(JSON.stringify(matchReports[0].body)).not.toContain('secret_token');
  expect(JSON.stringify(matchReports[0].body)).not.toContain('https://');
  expect(matchReports[0].body).toMatchObject({
    shop_domain: 'amazon.fr',
    matched_boardgame_id: '11111111-1111-4111-8111-111111111111',
    external_id: 'B07FCLL8JB',
    gtin14: '00826956610106',
    reason: 'wrong_game',
  });
});

test('BGA gamepanel overlay does NOT display Wrong game? report link', async ({ context }) => {
  await context.route('https://boardgamearena.com/gamepanel?game=cafe', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<div class="game_panel_header"><a id="game_name">Café</a></div>',
    })
  );
  await context.route('https://boardgamematcher.com/api/companion/resolve', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: [{ matched: true, id: '42', name: 'Café', slug: 'cafe', display_rating: 3.8 }],
      }),
    })
  );
  await mockJson(context, 'https://boardgamematcher.com/api/collections/42', {
    collection_types: [],
  });

  const page = await context.newPage();
  await page.goto('https://boardgamearena.com/gamepanel?game=cafe');

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay.locator('.bgm-floating-pill')).toBeVisible({ timeout: 8000 });
  await overlay.locator('.bgm-floating-pill').click();
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible({ timeout: 8000 });
  await expect(overlay.locator('.bgm-u-report-btn')).toHaveCount(0);
});
