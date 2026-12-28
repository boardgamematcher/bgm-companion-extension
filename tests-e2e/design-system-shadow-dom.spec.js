import { test, expect } from './fixtures/extension.js';
import { serveFixture, mockJson, mockResolve } from './helpers/routes.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

test('popup and options render Archivo font and canonical dark/light tokens', async ({
  context,
  extensionId,
}) => {
  await mockJson(context, 'https://boardgamematcher.com/api/auth/me', { user: null }, 401);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

  const popupFonts = await popup.evaluate(async () => {
    await document.fonts.ready;
    return {
      archivoLoaded: document.fonts.check('14px Archivo'),
      fontFamily: getComputedStyle(document.body).fontFamily,
      bgBase: getComputedStyle(document.body).backgroundColor,
    };
  });
  expect(popupFonts.archivoLoaded).toBe(true);
  expect(popupFonts.fontFamily).toContain('Archivo');
  expect(popupFonts.bgBase).toBe('rgb(20, 24, 28)');

  await popup.click('#settings-btn');
  await popup.click('#setting-theme-light');
  const popupLight = await popup.evaluate(() => ({
    bgBase: getComputedStyle(document.body).backgroundColor,
    amber: getComputedStyle(document.body).getPropertyValue('--bgm-amber').trim(),
  }));
  expect(popupLight.bgBase).toBe('rgb(234, 231, 225)');
  expect(popupLight.amber).toBe('#8c5200');
  await popup.close();

  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  const optionsFonts = await options.evaluate(async () => {
    await document.fonts.ready;
    return {
      archivoLoaded: document.fonts.check('14px Archivo'),
      fontFamily: getComputedStyle(document.body).fontFamily,
    };
  });
  expect(optionsFonts.archivoLoaded).toBe(true);
  expect(optionsFonts.fontFamily).toContain('Archivo');
});

test('shop overlay resists hostile CSS, loads cover in Shadow DOM, defaults to dark, and respects follow-system option', async ({
  context,
  extensionId,
}) => {
  const url = 'https://www.philibertnet.com/fr/asmodee/12345-catan.html';
  await context.route(url, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html>
        <html class="light" data-theme="light">
          <head>
            <style>
              * { color: hotpink !important; background-color: yellow !important; font-family: "Comic Sans MS", cursive !important; }
            </style>
          </head>
          <body id="product">
            <h1 class="product-title">Catan</h1>
          </body>
        </html>`,
    })
  );

  await mockResolve(context, {
    id: 13,
    name: 'Catan',
    slug: 'catan',
    display_rating: 7.2,
    image_url: 'https://images.boardgamematcher.com/catan.png',
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/13', {
    collection_types: ['own'],
  });
  await context.route('https://images.boardgamematcher.com/catan.png', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
  );

  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(url);

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible({ timeout: 8000 });

  const autoLightCheck = await page.evaluate(() => {
    const host = document.getElementById('bgm-overlay');
    const root = host.shadowRoot.querySelector('.bgm-shadow-root');
    const comm = root.querySelector('.bgm-strip-comm');
    return {
      mode: host.shadowRoot.mode,
      hasLightClass: root.classList.contains('light'),
      surfaceBg: getComputedStyle(root).backgroundColor,
      commColor: getComputedStyle(comm).color,
      fontFamily: getComputedStyle(root).fontFamily,
    };
  });

  expect(autoLightCheck.mode).toBe('open');
  expect(autoLightCheck.hasLightClass).toBe(true);
  expect(autoLightCheck.commColor).toBe('rgb(140, 82, 0)');
  expect(autoLightCheck.fontFamily).not.toContain('Comic Sans MS');

  // Switch Options -> Theme on shop pages: Always dark, then Follow system
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  await options.selectOption('#shop-theme-mode', 'dark');
  await expect(options.locator('#shop-theme-mode')).toHaveValue('dark');
  await expect(page.locator('#bgm-overlay .bgm-strip-comm')).toHaveCSS(
    'color',
    'rgb(245, 166, 35)'
  );

  await options.selectOption('#shop-theme-mode', 'follow-system');
  await expect(options.locator('#shop-theme-mode')).toHaveValue('follow-system');

  await expect(page.locator('#bgm-overlay .bgm-strip-comm')).toHaveCSS(
    'color',
    'rgb(140, 82, 0)'
  );
  const lightCheck = await page.evaluate(() => {
    const root = document
      .getElementById('bgm-overlay')
      .shadowRoot.querySelector('.bgm-shadow-root');
    return {
      hasLightClass: root.classList.contains('light'),
    };
  });

  expect(lightCheck.hasLightClass).toBe(true);
});

test('wishlist badge renders in open Shadow DOM with dark default even on light OS', async ({
  context,
  extensionId,
}) => {
  const seedPage = await context.newPage();
  await seedPage.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  await seedPage.evaluate(
    () =>
      new Promise((r) =>
        chrome.storage.local.set(
          {
            bgmWishlistBadgeEnabled: true,
            cachedWishlist: {
              wishlist: [{ slug: 'catan', title: 'Catan' }],
              timestamp: Date.now(),
            },
          },
          r
        )
      )
  );
  await seedPage.close();

  await serveFixture(context, 'https://www.amazon.com/**', 'shops/amazon-search.html');

  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('https://www.amazon.com/s?k=board+games');

  await expect(page.locator('.bgm-wishlist-badge')).toHaveCount(1, { timeout: 8000 });
  const badgeStyle = await page.evaluate(() => {
    const host = document.querySelector('.bgm-badge-host--wishlist');
    const badge = host.shadowRoot.querySelector('.bgm-wishlist-badge');
    return {
      mode: host.shadowRoot.mode,
      bg: getComputedStyle(badge).backgroundColor,
      color: getComputedStyle(badge).color,
    };
  });

  expect(badgeStyle.mode).toBe('open');
  expect(badgeStyle.bg).toBe('rgb(255, 255, 255)');
  expect(badgeStyle.color).toBe('rgb(140, 82, 0)');
});
