import { test, expect } from './fixtures/extension.js';
import { mockJson } from './helpers/routes.js';

test('Amazon /dp/ boardgame match, title_exact_boardgame_category 0-PII observation & Twister variation switch', async ({
  context,
}) => {
  const pdpUrl = 'https://www.amazon.fr/dp/B000CATAN1?secret=token123';
  await context.route('https://www.amazon.fr/dp/B000CATAN1**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body>
        <div id="wayfinding-breadcrumbs_feature_div">
          <ul><li><a href="/jeux">Jeux et Jouets</a></li><li><a href="/jeux-societe">Jeux de société</a></li></ul>
        </div>
        <a id="bylineInfo">Visiter la boutique Kosmos</a>
        <div id="title_feature_div"><h1 id="productTitle">Kosmos - Catan</h1></div>
        <form id="addToCart"><input type="hidden" id="ASIN" value="B000CATAN1" /></form>
      </body></html>`,
    })
  );

  await context.addCookies([
    {
      name: 'bgm_session',
      value: 'cookie-secret-val',
      domain: 'boardgamematcher.com',
      path: '/',
    },
  ]);

  const resolveCalls = [];
  const storeObservations = [];

  await context.route('https://boardgamematcher.com/api/companion/resolve', (route, request) => {
    const body = request.postDataJSON();
    resolveCalls.push({ body, headers: request.headers() });
    const items = (body.items || []).map((it) => {
      if (it.external_id === 'B000CITIES') {
        return {
          matched: true,
          id: '33333333-3333-4333-8333-333333333333',
          slug: 'catan-cities-knights',
          name: 'Catan: Cities & Knights',
          display_rating: 4.1,
          users_rated: 22000,
          resolved_by: 'title_exact',
          confidence: 0.94,
          gtin_matched: false,
        };
      }
      if (it.external_id === 'B000SEAFAR') {
        return {
          matched: true,
          id: '22222222-2222-4222-8222-222222222222',
          slug: 'catan-seafarers',
          name: 'Catan: Seafarers',
          display_rating: 3.8,
          users_rated: 18000,
          resolved_by: 'title_exact',
          confidence: 0.94,
          gtin_matched: false,
        };
      }
      return {
        matched: true,
        id: '11111111-1111-4111-8111-111111111111',
        slug: 'catan',
        name: 'Catan',
        display_rating: 3.6,
        users_rated: 125000,
        resolved_by: 'title_exact',
        confidence: 0.94,
        gtin_matched: false,
      };
    });
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items }),
    });
  });

  await context.route(
    'https://boardgamematcher.com/api/store-links/observations',
    (route, request) => {
      storeObservations.push({ body: request.postDataJSON(), headers: request.headers() });
      return route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'staged', distinct_sources: 1 }),
      });
    }
  );
  await mockJson(context, 'https://boardgamematcher.com/api/collections/**', {
    collection_types: [],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/games/*/my-stats', {
    my_rating: null,
  });

  const page = await context.newPage();
  await page.goto(pdpUrl);

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible({ timeout: 8000 });
  await expect(overlay.locator('.bgm-overlay-open-link')).toHaveAttribute(
    'href',
    /^https:\/\/boardgamematcher\.com\/game\/catan\?.*utm_content=overlay-cta$/
  );

  expect(resolveCalls[0].body.items[0]).toMatchObject({
    external_id: 'B000CATAN1',
    is_boardgame_category: true,
    is_expansion: false,
  });
  expect(resolveCalls[0].headers.cookie).toBeUndefined();

  await expect.poll(() => storeObservations.length).toBe(1);
  expect(storeObservations[0].headers.cookie).toBeUndefined();
  expect(JSON.stringify(storeObservations[0].body)).not.toContain('secret');
  expect(JSON.stringify(storeObservations[0].body)).not.toContain('https://');
  expect(storeObservations[0].body).toEqual({
    shop_domain: 'amazon.fr',
    external_id: 'B000CATAN1',
    boardgame_id: '11111111-1111-4111-8111-111111111111',
    confidence_signal: 'title_exact_boardgame_category',
    evidence: {
      title: 'Catan',
      page_type: 'product',
      resolved_by: 'title_exact',
      confidence: 0.94,
      is_boardgame_category: true,
      is_bundle: false,
    },
  });

  // Switch Amazon Twister variation dynamically via history.replaceState + input#ASIN + #productTitle
  await page.evaluate(() => {
    document.getElementById('ASIN').value = 'B000SEAFAR';
    document.getElementById('productTitle').textContent = 'Kosmos - Catan - Extension Marins';
    window.history.replaceState({}, '', '/dp/B000CATAN1?th=1');
  });

  await expect(overlay.locator('.bgm-overlay-open-link')).toHaveAttribute(
    'href',
    /^https:\/\/boardgamematcher\.com\/game\/catan-seafarers\?.*utm_content=overlay-cta$/,
    { timeout: 8000 }
  );
  expect(resolveCalls).toHaveLength(2);
  expect(resolveCalls[1].body.items[0]).toMatchObject({
    external_id: 'B000SEAFAR',
    is_expansion: true,
    is_boardgame_category: true,
  });

  // Also switch via main-world history.replaceState + input#ASIN.value WITHOUT mutating #productTitle
  await page.evaluate(() => {
    document.getElementById('ASIN').value = 'B000CITIES';
    window.history.replaceState({}, '', '/dp/B000CATAN1?th=2');
  });
  await expect(overlay.locator('.bgm-overlay-open-link')).toHaveAttribute(
    'href',
    /^https:\/\/boardgamematcher\.com\/game\/catan-cities-knights\?.*utm_content=overlay-cta$/,
    { timeout: 8000 }
  );
  expect(resolveCalls).toHaveLength(3);
  expect(resolveCalls[2].body.items[0].external_id).toBe('B000CITIES');
});

test('Amazon /dp/ non-game homonym (book/film) injects 0 overlay and sends 0 title search or miss', async ({
  context,
}) => {
  await context.route('https://www.amazon.fr/dp/2266320548**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body>
        <div id="wayfinding-breadcrumbs_feature_div">
          <ul><li><a href="/livres">Livres</a></li><li><a href="/sf">Science-fiction</a></li></ul>
        </div>
        <div id="title_feature_div"><h1 id="productTitle">Dune (Poche)</h1></div>
      </body></html>`,
    })
  );

  const resolveCalls = [];
  const missCalls = [];
  await context.route('https://boardgamematcher.com/api/companion/resolve', (route, request) => {
    resolveCalls.push(request.postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [{ matched: false, resolved_by: 'ignored' }] }),
    });
  });
  await context.route('https://boardgamematcher.com/api/companion/misses', (route, request) => {
    missCalls.push(request.postDataJSON());
    return route.fulfill({ status: 201, contentType: 'application/json', body: '{}' });
  });

  const page = await context.newPage();
  await page.goto('https://www.amazon.fr/dp/2266320548');
  await page.waitForLoadState('domcontentloaded');

  await expect.poll(() => resolveCalls.length, { timeout: 8000 }).toBe(1);
  await expect(page.locator('#bgm-overlay')).toHaveCount(0);
  expect(missCalls).toHaveLength(0);
  expect(resolveCalls[0].items[0].name).toBe('');
  expect(resolveCalls[0].items[0].is_boardgame_category).toBe(false);
});

test('Amazon /dp/ confirmed boardgame miss offers discreet Missing game? prompt sending 0-PII miss', async ({
  context,
}) => {
  await context.route('https://www.amazon.fr/dp/B09MISS123**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body>
        <div id="wayfinding-breadcrumbs_feature_div">
          <ul><li><a>Jeux et Jouets</a></li><li><a>Jeux de société</a></li></ul>
        </div>
        <div id="title_feature_div"><h1 id="productTitle">Asmodee - Obscure Indie Game</h1></div>
      </body></html>`,
    })
  );

  await context.addCookies([
    {
      name: 'bgm_session',
      value: 'sensitive-session-cookie',
      domain: 'boardgamematcher.com',
      path: '/',
    },
  ]);

  const missCalls = [];
  await context.route('https://boardgamematcher.com/api/companion/resolve', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [{ matched: false, resolved_by: 'miss' }] }),
    })
  );
  await context.route('https://boardgamematcher.com/api/companion/misses', (route, request) => {
    missCalls.push({ body: request.postDataJSON(), headers: request.headers() });
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'recorded', created: true, distinct_sources: 1 }),
    });
  });

  const page = await context.newPage();
  await page.goto('https://www.amazon.fr/dp/B09MISS123?secret_ref=abc');

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay.locator('.bgm-u-miss-btn')).toBeVisible({ timeout: 8000 });
  await overlay.locator('.bgm-u-miss-btn').click();
  await expect(overlay.locator('.bgm-u-miss-done')).toBeVisible({ timeout: 5000 });

  expect(missCalls).toHaveLength(1);
  expect(missCalls[0].headers.cookie).toBeUndefined();
  expect(JSON.stringify(missCalls[0].body)).not.toContain('https://');
  expect(JSON.stringify(missCalls[0].body)).not.toContain('secret_ref');
  expect(missCalls[0].body).toEqual({
    shop_domain: 'amazon.fr',
    external_id: 'B09MISS123',
    cleaned_title: 'Obscure Indie Game',
    is_expansion: false,
    is_boardgame_category: true,
  });
});

test('Amazon /s? search grid ignores separated brands, sponsored results, invalid ASINs & bundles', async ({
  context,
}) => {
  await context.route('https://www.amazon.fr/s**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body>
        <div id="search"><div class="s-main-slot">
          <div data-component-type="s-search-result" data-asin="B07FCLL8JB">
            <a class="a-link-normal s-no-outline" tabindex="-1" aria-hidden="true" href="/dp/B07FCLL8JB">
              <div class="a-section aok-relative s-image-square-aspect">
                <img class="s-image" src="/img/azul.jpg" width="120" height="120" />
              </div>
            </a>
            <div data-cy="title-recipe">
              <div><span class="a-size-base-plus">Plan B Games</span></div>
              <a href="/dp/B07FCLL8JB"><h2><span>Azul</span></h2></a>
            </div>
          </div>
          <div data-component-type="s-search-result" data-asin="B09SPONSOR">
            <img class="s-image" src="/img/sponsored.jpg" width="120" height="120" />
            <span class="puis-sponsored-label-text">Sponsorisé</span>
            <div data-cy="title-recipe">
              <a href="/sspa/click?url=%2Fdp%2FB09SPONSOR"><h2><span>Sponsored Fake Game</span></h2></a>
            </div>
          </div>
          <div data-component-type="s-search-result" data-asin="">
            <img class="s-image" src="/img/noasin.jpg" width="120" height="120" />
            <div data-cy="title-recipe"><a href="/gp/foo"><h2><span>Missing ASIN</span></h2></a></div>
          </div>
          <div data-component-type="s-search-result" data-asin="B08BUNDLE1">
            <img class="s-image" src="/img/bundle.jpg" width="120" height="120" />
            <div data-cy="title-recipe">
              <a href="/dp/B08BUNDLE1"><h2><span>Catan + Extension 5-6 joueurs</span></h2></a>
            </div>
          </div>
          <div data-component-type="s-search-result" data-asin="B09VERIF01">
            <img class="s-image" src="/img/rescued.jpg" width="120" height="120" />
            <div data-cy="title-recipe">
              <a href="/dp/B09VERIF01"><h2><span>Sleeves Game Edition</span></h2></a>
            </div>
          </div>
        </div></div>
      </body></html>`,
    })
  );

  const resolveCalls = [];
  await context.route('https://boardgamematcher.com/api/companion/resolve', (route, request) => {
    const body = request.postDataJSON();
    resolveCalls.push(body);
    const items = (body.items || []).map((it) =>
      it.name === 'Azul'
        ? {
            matched: true,
            id: 'bg-azul',
            slug: 'azul',
            name: 'Azul',
            display_rating: 3.9,
            resolved_by: 'title_exact',
            confidence: 0.95,
          }
        : it.external_id === 'B09VERIF01'
          ? {
              matched: true,
              id: 'bg-rescued',
              slug: 'rescued-game',
              name: 'Rescued Game',
              display_rating: 4.0,
              resolved_by: 'store_link',
              confidence: 0.99,
            }
          : { matched: false, resolved_by: 'miss' }
    );
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items }),
    });
  });

  const page = await context.newPage();
  await page.goto('https://www.amazon.fr/s?k=jeux+de+societe&i=toys');

  await expect(page.locator('.bgm-cat-badge')).toHaveCount(2, { timeout: 8000 });
  expect(resolveCalls).toHaveLength(1);
  expect(resolveCalls[0].shop_domain).toBe('amazon.fr');
  expect(resolveCalls[0].page_type).toBe('catalog');
  expect(resolveCalls[0].items).toHaveLength(2);
  expect(resolveCalls[0].items[0]).toMatchObject({
    name: 'Azul',
    external_id: 'B07FCLL8JB',
    is_boardgame_category: true,
  });
  // Accessory-titled item with ASIN is NOT short-circuited; sent with empty name for DB store_link rescue
  expect(resolveCalls[0].items[1]).toMatchObject({
    name: '',
    external_id: 'B09VERIF01',
    is_boardgame_category: true,
  });
});

test('Amazon /dp/ mounts overlay at document_end before slow cover/subresources complete and injects cover asynchronously (BGM-1876)', async ({
  context,
}) => {
  await context.route('https://www.amazon.fr/dp/B07FCLL8JB**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body>
        <div id="wayfinding-breadcrumbs_feature_div">
          <ul><li><a>Jeux et Jouets</a></li><li><a>Jeux de société</a></li></ul>
        </div>
        <div id="title_feature_div"><h1 id="productTitle">Plan B Games - Azul</h1></div>
        <img src="https://www.amazon.fr/slow-tracker-pixel.png" width="1" height="1" />
      </body></html>`,
    })
  );

  // Hold subresource image open so document_idle would be delayed if still used
  let releaseSlowPixel;
  await context.route('https://www.amazon.fr/slow-tracker-pixel.png', (route) => {
    releaseSlowPixel = () => route.abort();
  });

  // Hold cover image open so we can verify overlay renders BEFORE cover finishes downloading
  let releaseCover;
  await context.route('https://images.boardgamematcher.com/azul.png', (route) => {
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      'base64'
    );
    releaseCover = () =>
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: png1x1,
      });
  });

  await mockJson(context, 'https://boardgamematcher.com/api/companion/resolve', {
    items: [
      {
        matched: true,
        id: '44444444-4444-4444-8444-444444444444',
        slug: 'azul',
        name: 'Azul',
        display_rating: 3.9,
        users_rated: 90000,
        image_url: 'https://images.boardgamematcher.com/azul.png',
        resolved_by: 'title_exact',
        confidence: 0.96,
      },
    ],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/**', {
    collection_types: [],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/games/*/my-stats', {
    my_rating: null,
  });

  const page = await context.newPage();
  await page.goto('https://www.amazon.fr/dp/B07FCLL8JB', { waitUntil: 'domcontentloaded' });

  const overlay = page.locator('#bgm-overlay');
  // Banner appears even while both slow-tracker-pixel AND cover image are still pending
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible({ timeout: 5000 });
  await expect(overlay.locator('.bgm-u-cover.bgm-u-cover--loading')).toBeVisible();

  // Now complete the cover image request -> skeleton class clears and CSS var is injected
  releaseCover?.();
  await expect(overlay.locator('.bgm-u-cover--loading')).toHaveCount(0, { timeout: 5000 });
  const bgVar = await overlay.evaluate((el) =>
    getComputedStyle(el).getPropertyValue('--bgm-cover-bg')
  );
  expect(bgVar).toContain('data:image/png;base64,');

  releaseSlowPixel?.();
});
