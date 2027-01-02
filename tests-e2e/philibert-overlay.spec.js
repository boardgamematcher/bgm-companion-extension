import { readFile } from 'node:fs/promises';
import { test, expect } from './fixtures/extension.js';
import { serveFixture, mockJson, mockResolve, pinActiveTab } from './helpers/routes.js';

test('Philibert product page renders the BGM overlay (BGM-976)', async ({ context }) => {
  await serveFixture(
    context,
    'https://www.philibertnet.com/fr/asmodee/12345-catan.html',
    'shops/philibert-product.html'
  );

  await mockResolve(context, {
    id: 13,
    name: 'Catan',
    slug: 'catan',
    display_rating: 7.2,
    digital_platforms: ['board-game-arena', 'steam'],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/13', {
    collection_types: ['wanttoplay'],
  });

  const page = await context.newPage();
  await page.goto('https://www.philibertnet.com/fr/asmodee/12345-catan.html');

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay).toBeVisible({ timeout: 8000 });
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible();
  await expect(overlay.locator('.bgm-u-cover')).toBeVisible();
  await expect(overlay.locator('.bgm-u-title')).toBeVisible();
  await expect(overlay.locator('.bgm-u-title')).toHaveText('Catan');
  await expect(overlay.locator('.bgm-u-report-hint')).toHaveText(
    /^(?:Auto-detected|Détection auto|Automatisch erkannt|Detección automática|Rilevato automaticamente)$/
  );
  const coverBox = await overlay.locator('.bgm-u-cover').boundingBox();
  expect(Math.round(coverBox?.width || 0)).toBe(34);
  expect(Math.round(coverBox?.height || 0)).toBe(42);
  await expect(overlay.locator('.bgm-strip-comm')).toHaveText('★ 3.6');
  await expect(overlay.locator('.bgm-u-hint--online')).toHaveText(
    /^(?:Playable online|Jouable en ligne|Online spielbar|Jugable en línea|Giocabile online)\s*:\s*BGA, Steam$/
  );
  await expect(overlay.locator('.bgm-strip-pl[data-type="wanttoplay"].bgm-active')).toHaveCount(1);
  await expect(overlay.locator('[data-type="wishlist"]')).toHaveCount(0);
  await expect(overlay.locator('.bgm-overlay-open-link')).toHaveAttribute(
    'href',
    /^https:\/\/boardgamematcher\.com\/game\/catan\?.*utm_content=overlay-cta$/
  );
  await expect(overlay.locator('.bgm-overlay-open-link')).toContainText(/View on the site ↗$/);

  // Prototype B unified mini-header: − (collapse) and × (dismiss)
  const collapseBtn = overlay.locator('.bgm-overlay-collapse');
  const dismissBtn = overlay.locator('.bgm-overlay-header .bgm-overlay-dismiss');
  await expect(collapseBtn).toBeVisible();
  await expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(dismissBtn).toBeVisible();

  // Collapse in place to compact pill (shows 5★ rating + collection status) and persists per domain
  await collapseBtn.click();
  await expect(overlay.locator('.bgm-strip-card')).toBeHidden();
  await expect(overlay.locator('.bgm-floating-pill')).toBeVisible();
  await expect(overlay.locator('.bgm-floating-pill')).toHaveAttribute('aria-expanded', 'false');
  await expect(overlay.locator('.bgm-floating-pill-label')).toHaveText('★ 3.6');
  await expect(overlay.locator('.bgm-pill-collection')).toBeVisible();

  // Reloading Philibert remembers compact mode for philibertnet.com
  await page.reload();
  await expect(overlay).toBeVisible({ timeout: 8000 });
  await expect(overlay.locator('.bgm-strip-card')).toBeHidden();
  await expect(overlay.locator('.bgm-pill-expand')).toBeVisible();

  // Expand back via explicit Expand/Déplier button, then dismiss via ×
  await overlay.locator('.bgm-pill-expand').click();
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible();
  await expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
  await dismissBtn.click();
  await expect(overlay).toHaveCount(0, { timeout: 2000 });
});

test('Philibert non-product page does not render the overlay', async ({ context }) => {
  await serveFixture(
    context,
    'https://www.philibertnet.com/fr/jeux-de-societe',
    'shops/philibert-search.html'
  );
  const page = await context.newPage();
  await page.goto('https://www.philibertnet.com/fr/jeux-de-societe');
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(500);
  await expect(page.locator('#bgm-overlay')).toHaveCount(0);
});

test('Parkage expansion page cannot display the base game when only that game is found', async ({
  context,
}) => {
  const url = 'https://www.parkage.com/fr/941980-root-monde-souterrain';
  await context.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Root - Monde Souterrain</h1>' })
  );
  let markResolved;
  const resolveCalled = new Promise((resolve) => {
    markResolved = resolve;
  });
  await mockResolve(context, (item) => {
    markResolved();
    return item.name === 'Root' ? { id: 1, name: 'Root', slug: 'root' } : null;
  });
  const page = await context.newPage();
  await page.goto(url);
  await resolveCalled;
  await page.waitForTimeout(200);
  await expect(page.locator('#bgm-overlay')).toHaveCount(0);
  await expect(page.locator('#bgm-overlay .bgm-overlay-open-link')).toHaveCount(0);
});

test('Philibert Heat uses player counts for both the overlay and popup', async ({
  context,
  extensionId,
}) => {
  const url = 'https://www.philibertnet.com/fr/days-of-wonder/12345-heat.html';
  const profiles = JSON.parse(
    await readFile(new URL('../patterns/built-in.json', import.meta.url), 'utf8')
  );
  await mockJson(context, /boardgamematcher\.com\/api\/companion\/profiles\.json/, profiles);
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  await worker.evaluate(() => refreshProfiles());
  await context.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<body id="product"><h1 class="product-title">Heat</h1><span class="product-top-features__item-label">1 à 6 joueurs</span></body>',
    })
  );
  await mockResolve(context, (item) =>
    item.player_range?.min === 1 && item.player_range?.max === 6
      ? {
          id: 2,
          name: 'Heat: Pedal to the Metal',
          slug: 'heat-pedal-to-the-metal',
          min_players: 1,
          max_players: 6,
          digital_platforms: [],
        }
      : null
  );
  await mockJson(context, 'https://boardgamematcher.com/api/collections/2', {
    collection_types: ['wanttoplay'],
  });
  await mockJson(
    context,
    'https://boardgamematcher.com/api/games/heat-pedal-to-the-metal/my-stats',
    { my_rating: 4 }
  );
  await mockJson(context, 'https://boardgamematcher.com/api/me', {}, 401);
  const page = await context.newPage();
  await page.goto(url);
  const expected =
    /^https:\/\/boardgamematcher\.com\/game\/heat-pedal-to-the-metal\?.*utm_content=overlay-cta$/;
  await expect(page.locator('#bgm-overlay .bgm-overlay-open-link')).toHaveAttribute(
    'href',
    expected
  );
  await expect(page.locator('#bgm-overlay .bgm-my-star-on')).toHaveCount(4);
  await expect(page.locator('#bgm-overlay [data-type="wishlist"]')).toHaveCount(0);
  await expect(page.locator('#bgm-overlay [data-type="wanttoplay"].bgm-active')).toHaveCount(1);
  await expect(page.locator('#bgm-overlay .bgm-u-hint--tabletop')).toHaveText(
    /^(?:Tabletop only|Jeu physique uniquement|Nur als Brettspiel|Solo juego físico|Solo gioco fisico)$/
  );
});

test('Philibert /fr/awards/3-as-d-or renders catalog badges without floating overlay (BGM-1874)', async ({
  context,
}) => {
  const url = 'https://www.philibertnet.com/fr/awards/3-as-d-or';
  const profiles = JSON.parse(
    await readFile(new URL('../patterns/built-in.json', import.meta.url), 'utf8')
  );
  await mockJson(context, /boardgamematcher\.com\/api\/companion\/profiles\.json/, profiles);
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  await worker.evaluate(() => refreshProfiles());

  await context.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="fr"><body>
        <div id="center_column">
          <h1>As d'Or</h1>
          <div class="product-card">
            <img class="product-card__thumb" src="https://cdn1.philibertnet.com/1-toy.jpg" width="120" height="120" />
            <a class="product-card__title" href="/fr/repos-production/150101-toy-battle-5425016929018.html">Toy Battle</a>
          </div>
          <div class="product-card">
            <img class="product-card__thumb" src="https://cdn1.philibertnet.com/2-mookies.jpg" width="120" height="120" />
            <a class="product-card__title" href="/fr/scorpion-masque/150102-l-ile-des-mookies-0807658009993.html">L'île des Mookies</a>
          </div>
          <div class="product-card">
            <img class="product-card__thumb" src="https://cdn1.philibertnet.com/3-zenith.jpg" width="120" height="120" />
            <a class="product-card__title" href="/fr/play-punk/150103-zenith-3770016123456.html">Zenith</a>
          </div>
          <div class="product-card">
            <img class="product-card__thumb" src="https://cdn1.philibertnet.com/4-civolution.jpg" width="120" height="120" />
            <a class="product-card__title" href="/fr/super-meeple/150104-civolution-3770023059992.html">Civolution</a>
          </div>
        </div>
      </body></html>`,
    })
  );

  const gamesByName = {
    'Toy Battle': { id: 101, name: 'Toy Battle', slug: 'toy-battle', display_rating: 3.9 },
    "L'île des Mookies": {
      id: 102,
      name: "L'île des Mookies",
      slug: 'l-ile-des-mookies',
      display_rating: 3.8,
    },
    Zenith: { id: 103, name: 'Zenith', slug: 'zenith', display_rating: 4.1 },
    Civolution: { id: 104, name: 'Civolution', slug: 'civolution', display_rating: 4.3 },
  };
  await mockResolve(context, (item) => gamesByName[item.name] || null);
  await mockJson(context, 'https://boardgamematcher.com/api/collections/**', {
    collection_types: [],
  });

  const page = await context.newPage();
  await page.goto(url);
  await expect(page.locator('.bgm-cat-badge')).toHaveCount(4, { timeout: 8000 });
  await expect(page.locator('.bgm-cat-badge').first().locator('.bgm-cat-badge-logo')).toHaveText(
    'BGM'
  );
  await expect(page.locator('.bgm-cat-badge').first().locator('.bgm-cat-badge-score')).toHaveText(
    '★ 3.9'
  );
  await expect(page.locator('#bgm-overlay')).toHaveCount(0);
});

test('Philibert grid card renders styled Shadow DOM badge without overlapping stars/stock even if getShadowCss returns empty (BGM-2019)', async ({
  context,
}) => {
  const url = 'https://www.philibertnet.com/fr/recherche?search_query=skyjo';
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  await worker.evaluate(() => {
    globalThis.readShadowCssFiles = async () => ({});
  });

  await context.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="fr"><head><style>
        .product-card { position: relative; width: 240px; display: flex; flex-direction: column; overflow: hidden; }
        .product-card__thumbs { position: relative; width: 240px; height: 240px; }
        .product-card__thumb { width: 100%; height: 100%; display: block; }
        .product-card__content-top { display: flex; justify-content: space-between; align-items: center; padding: 6px 8px; }
        .stars-container { display: flex; align-items: center; gap: 4px; }
        .stretched-link::after { content: ""; position: absolute; inset: 0; z-index: 2; }
      </style></head><body>
        <div id="center_column">
          <div class="product-card" data-pid="183380">
            <div class="product-card__thumbs">
              <img class="product-card__thumb" src="https://cdn1.philibertnet.com/skyjo-ext.jpg" width="240" height="240" />
            </div>
            <div class="product-card__content">
              <div class="product-card__content-top">
                <div class="stars-container">★★★★☆ 4.6/5</div>
                <p class="stock-block">En stock</p>
              </div>
              <p class="product-card__content-title">
                <a class="product-card__title stretched-link" href="/fr/magilano/183380-skyjo-extension.html">Skyjo Extension</a>
              </p>
            </div>
          </div>
        </div>
      </body></html>`,
    })
  );

  await mockResolve(context, {
    id: 183380,
    name: 'Skyjo: Extension',
    slug: 'skyjo-extension',
    display_rating: 7.2,
    users_rated: 42,
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/**', {
    collection_types: [],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/games/*/my-stats', {
    my_rating: null,
  });

  const page = await context.newPage();
  await page.goto(url);

  const host = page.locator('.bgm-badge-host--compact').first();
  await expect(host).toBeVisible({ timeout: 8000 });

  const metrics = await page.evaluate(() => {
    const h = document.querySelector('.bgm-badge-host--compact');
    const btn = h.shadowRoot.querySelector('.bgm-cat-badge');
    const logo = h.shadowRoot.querySelector('.bgm-cat-badge-logo');
    const thumbs = document.querySelector('.product-card__thumbs');
    const stars = document.querySelector('.stars-container');
    const stock = document.querySelector('.stock-block');
    return {
      hostPos: getComputedStyle(h).position,
      btnBg: getComputedStyle(btn).backgroundColor,
      btnRadius: getComputedStyle(btn).borderRadius,
      btnHeight: getComputedStyle(btn).height,
      logoBg: getComputedStyle(logo).backgroundColor,
      hostRect: h.getBoundingClientRect().toJSON(),
      thumbsRect: thumbs.getBoundingClientRect().toJSON(),
      starsRect: stars.getBoundingClientRect().toJSON(),
      stockRect: stock.getBoundingClientRect().toJSON(),
    };
  });

  expect(metrics.hostPos).toBe('absolute');
  expect(metrics.btnBg).not.toBe('rgb(239, 239, 239)');
  expect(metrics.btnRadius).toBe('6px');
  expect(metrics.btnHeight).toBe('24px');
  expect(metrics.logoBg).toBe('rgb(245, 166, 35)');
  expect(metrics.hostRect.top).toBeGreaterThanOrEqual(metrics.thumbsRect.top);
  expect(metrics.hostRect.bottom).toBeLessThanOrEqual(metrics.thumbsRect.bottom);
  expect(metrics.hostRect.bottom).toBeLessThanOrEqual(metrics.starsRect.top);
  expect(metrics.hostRect.bottom).toBeLessThanOrEqual(metrics.stockRect.top);

  // Clicking the badge opens the tooltip above .stretched-link without navigating away
  await host.locator('.bgm-cat-badge').click();
  await expect(page.locator('#bgm-cat-tooltip')).not.toHaveClass(/bgm-ct-hidden/);
  expect(page.url()).toBe(url);
});

test('Grid catalog badges stay styled and properly anchored on Amazon /s?, Ludum, and Zatu (BGM-2019)', async ({
  context,
}) => {
  const shops = [
    {
      url: 'https://www.amazon.fr/s?k=wingspan',
      expectedParentCls: 's-image-square-aspect',
      allowInsideAnchor: true,
      html: `<!doctype html><html><body>
        <div id="search"><div class="s-main-slot">
          <div data-component-type="s-search-result" data-asin="B07PPHVY2C" style="width:240px;">
            <a class="a-link-normal s-no-outline" tabindex="-1" aria-hidden="true" href="/dp/B07PPHVY2C" style="display:block;">
              <div class="a-section aok-relative s-image-square-aspect" style="width:200px;height:200px;">
                <img class="s-image" src="/wingspan.jpg" width="200" height="200" />
              </div>
            </a>
            <div data-cy="title-recipe"><a href="/dp/B07PPHVY2C"><h2><span>Wingspan</span></h2></a></div>
          </div>
        </div></div>
      </body></html>`,
    },
    {
      url: 'https://www.ludum.fr/8600-jeux-en-famille',
      expectedParentCls: 'product-thumbnail',
      expectedCorner: 'bottom-right',
      overlapSelector: '.product-flags',
      allowInsideAnchor: false,
      html: `<!doctype html><html><head><style>
        .thumbnail-container { position: relative; width: 220px; }
        .thumbnail.product-thumbnail { position: relative; display: flex; width: 220px; height: 220px; }
        .thumbnail.product-thumbnail a { position: relative; overflow: hidden; display: block; z-index: 1; width: 220px; height: 220px; }
        .product-flags { position: absolute; top: 0; left: 0; width: 100%; height: 28px; margin: 0; padding: 0; list-style: none; z-index: 3; }
      </style></head><body>
        <article class="product-miniature js-product-miniature" data-id-product="14322" style="width:220px;">
          <div class="thumbnail-container relative cc-miniature-card">
            <div class="thumbnail product-thumbnail relative flex-container">
              <a href="https://www.ludum.fr/jeux-de-strategie-en-famille/wingspan-101" class="relative oh db subimage-true">
                <picture class="cover-image smooth02"><img src="/wingspan.jpg" width="220" height="220" /></picture>
              </a>
            </div>
            <div class="product-desc-wrap">
              <div class="product-title text-left"><a href="https://www.ludum.fr/jeux-de-strategie-en-famille/wingspan-101">Wingspan</a></div>
            </div>
            <ul class="product-flags"><li class="product-flag">Ludum Adore</li></ul>
          </div>
        </article>
      </body></html>`,
    },
    {
      url: 'https://zatu.com/collections/board-games',
      expectedParentCls: 'product-card__image-wrapper',
      expectedCorner: 'top-left',
      overlapSelector: '.product-card__quickview, .swish-save-button, .award',
      allowInsideAnchor: false,
      html: `<!doctype html><html><head><style>
        div:empty { display: none !important; }
        .product-card__image-wrapper { position: relative; width: 220px; height: 220px; overflow: hidden; }
        .product-card__quickview { position: absolute; top: 20px; right: 5px; width: 48px; height: 48px; z-index: 2; }
        .swish-save-button { position: absolute; bottom: 10px; right: 10px; width: 40px; height: 40px; }
        .award { position: absolute; bottom: 6px; left: 8px; width: 50px; height: 60px; }
      </style></head><body>
        <div class="product-card" style="width:220px;">
          <div class="product-card__wrapper">
            <div class="product-card__image-wrapper">
              <a href="/products/wingspan">
                <motion-element class="block">
                  <div class="media-wrapper product-card__image product-card__image--main">
                    <img src="/wingspan.jpg" width="220" height="220" is="image-lazy" />
                  </div>
                </motion-element>
              </a>
              <swish-save context="product-card"><button class="swish-save-button" type="button">Save</button></swish-save>
              <button class="product-card__quickview" type="button">Quick view</button>
              <div class="award"><img src="/award.png" width="50" height="50" /></div>
            </div>
            <h3 class="product-card__title"><a href="/products/wingspan">Wingspan</a></h3>
          </div>
        </div>
      </body></html>`,
    },
  ];

  await mockResolve(context, {
    id: 1,
    name: 'Wingspan',
    slug: 'wingspan',
    display_rating: 8.6,
    users_rated: 1200,
  });

  for (const shop of shops) {
    await context.route(shop.url, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: shop.html })
    );
    const page = await context.newPage();
    await page.goto(shop.url);
    const host = page.locator('.bgm-badge-host--compact').first();
    await expect(host).toBeVisible({ timeout: 8000 });
    const check = await page.evaluate((overlapSel) => {
      const h = document.querySelector('.bgm-badge-host--compact');
      const btn = h.shadowRoot.querySelector('.bgm-cat-badge');
      const hRect = h.getBoundingClientRect();
      const overlaps = [];
      if (overlapSel) {
        for (const el of document.querySelectorAll(overlapSel)) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          const hit = !(
            hRect.right <= r.left ||
            r.right <= hRect.left ||
            hRect.bottom <= r.top ||
            r.bottom <= hRect.top
          );
          if (hit) overlaps.push(el.className || el.tagName);
        }
      }
      return {
        parentCls: h.parentElement?.className || '',
        corner: h.dataset.bgmCorner || '',
        insideAnchor: Boolean(h.closest('a')),
        btnRadius: getComputedStyle(btn).borderRadius,
        btnHeight: getComputedStyle(btn).height,
        btnBg: getComputedStyle(btn).backgroundColor,
        hostRect: hRect.toJSON(),
        parentRect: h.parentElement.getBoundingClientRect().toJSON(),
        overlaps,
      };
    }, shop.overlapSelector || null);
    expect(check.parentCls).toContain(shop.expectedParentCls);
    if (shop.expectedCorner) {
      expect(check.corner).toBe(shop.expectedCorner);
    }
    expect(check.overlaps).toEqual([]);
    if (!shop.allowInsideAnchor) {
      expect(check.insideAnchor).toBe(false);
    }
    expect(check.btnRadius).toBe('6px');
    expect(check.btnHeight).toBe('24px');
    expect(check.btnBg).not.toBe('rgb(239, 239, 239)');
    expect(check.hostRect.left).toBeGreaterThanOrEqual(check.parentRect.left);
    expect(check.hostRect.right).toBeLessThanOrEqual(check.parentRect.right);

    // Clicking the badge must open a visible tooltip (never collapsed by div:empty { display: none })
    await host.locator('.bgm-cat-badge').click();
    await expect(page.locator('#bgm-cat-tooltip')).not.toHaveClass(/bgm-ct-hidden/);
    const ttRect = await page.evaluate(() =>
      document.getElementById('bgm-cat-tooltip').getBoundingClientRect().toJSON()
    );
    expect(ttRect.width).toBeGreaterThanOrEqual(280);
    expect(ttRect.height).toBeGreaterThan(50);
    expect(page.url()).toBe(shop.url);
    await page.close();
  }
});

test('Ludum & Zatu PDP overlays render inline, non-overlapping, and survive Shopify div:empty rules', async ({
  context,
}) => {
  await mockResolve(context, {
    id: 42,
    name: 'Pandemic',
    slug: 'pandemic',
    display_rating: 3.8,
    users_rated: 137000,
  });

  const pdps = [
    {
      url: 'https://zatu.com/products/pandemic-2013',
      expectedPrevCls: 'product__block--price',
      html: `<!doctype html><html><head><style>
        div:empty { display: none !important; }
        .product__blocks { width: 620px; }
        .product__block { margin-bottom: 12px; }
      </style></head><body>
        <div class="product__blocks">
          <div class="product__block product__block--title"><h1 class="product__title h2">Pandemic (2013)</h1></div>
          <div class="product__block product__block--price">€43,67</div>
          <div class="product__block product__block--buy_buttons"><button>Add To Basket</button></div>
        </div>
        <section class="related">
          <div class="product-card"><a class="product-card__title">Ticket to Ride</a></div>
          <div class="product-card"><a class="product-card__title">Catan</a></div>
          <div class="product-card"><a class="product-card__title">Azul</a></div>
        </section>
      </body></html>`,
    },
    {
      url: 'https://www.ludum.fr/jeux-d-ambiance-en-famille/pandemic-8516',
      expectedPrevCls: 'global-price-card',
      html: `<!doctype html><html><head><style>
        .product-info-section { width: 620px; }
        .price-card-top { display: flex; gap: 12px; }
        .price-card-price { width: 120px; }
      </style></head><body>
        <div class="product-info-section">
          <div class="cc-shadow-card"><h1 class="h1">Pandemic</h1></div>
          <div id="backtotopprice" class="global-price-card">
            <div class="price-card">
              <div class="price-card-top">
                <div class="price-card-price"><div class="product-prices">17,90 €</div></div>
                <div class="price-card-action"><div class="product-add-to-cart">Ajouter</div></div>
              </div>
            </div>
          </div>
        </div>
      </body></html>`,
    },
  ];

  for (const pdp of pdps) {
    await context.route(pdp.url, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: pdp.html })
    );
    const page = await context.newPage();
    await page.goto(pdp.url);
    const overlay = page.locator('#bgm-overlay');
    await expect(overlay).toBeVisible({ timeout: 8000 });
    const check = await page.evaluate(() => {
      const el = document.getElementById('bgm-overlay');
      const r = el.getBoundingClientRect();
      const prev = el.previousElementSibling;
      const prevR = prev?.getBoundingClientRect();
      return {
        isInline: el.classList.contains('bgm-overlay-inline'),
        prevCls: prev?.className || '',
        width: r.width,
        height: r.height,
        top: r.top,
        prevBottom: prevR ? prevR.bottom : 0,
      };
    });
    expect(check.isInline).toBe(true);
    expect(check.prevCls).toContain(pdp.expectedPrevCls);
    expect(check.width).toBeGreaterThanOrEqual(260);
    expect(check.height).toBeGreaterThanOrEqual(100);
    expect(check.top).toBeGreaterThanOrEqual(check.prevBottom - 1);
    await page.close();
  }
});
