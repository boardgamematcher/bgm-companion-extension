/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach } = require('@jest/globals');
const fs = require('node:fs');
const path = require('node:path');

globalThis.pickDisplayRating = (g) =>
  g?.display_rating != null && g.display_rating > 0
    ? Number(g.display_rating) > 5
      ? Number(g.display_rating) / 2
      : Number(g.display_rating)
    : null;
globalThis.ratingTier = () => 'Good';
globalThis.ratingFillPercent = (r) => Math.round((r / 5) * 100);
globalThis.formatVoteCount = (n) => (n ? String(n) : '');
globalThis.isKeyboardStarClick = () => false;
globalThis.starValueFromPointer = (_b, n) => n;
globalThis.stepStarKeyboardPreview = () => null;
globalThis.BgmClient = {
  bgmUrl: (p = '/') => `https://boardgamematcher.com${p}`,
  gameUrl: (slug) => `https://boardgamematcher.com/game/${encodeURIComponent(slug)}`,
};
globalThis.BgmGameCard = require('../src/content/bgm-game-card.js');
globalThis.BgmBadge = require('../src/content/bgm-badge.js');
globalThis.ProfileEngine = require('../src/lib/profile-engine.js');

const BUILT_IN_PROFILES = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../patterns/built-in.json'), 'utf8')
).profiles;
const AMAZON_PDP_PROFILE = BUILT_IN_PROFILES.find((p) => p.name === 'Amazon Product Page');

const {
  extractRetailOverlayPayload,
  createAmazonOverlayController,
  waitForAmazonOverlayDom,
} = require('../src/content/game-overlay.js');

function buildDoc(html, url = 'https://www.amazon.fr/dp/B07FCLL8JB') {
  const doc = document.implementation.createHTMLDocument('Amazon');
  doc.body.innerHTML = html;
  return { doc, url };
}

describe('Amazon /dp/ guardrails, post-match injection, Twister & 0-PII misses (BGM-1800)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    BgmBadge.prepare = () => ({
      cssFiles: [],
      themeController: { register: () => {}, apply: () => {} },
      ready: Promise.resolve(),
    });
  });

  test('extractRetailOverlayPayload reads isBoardgameCategory, isBundle, titleVariants, and input#ASIN', () => {
    const { doc, url } = buildDoc(`
      <div id="wayfinding-breadcrumbs_feature_div">
        <ul><li><a>Jeux et Jouets</a></li><li><a>Jeux de société</a></li></ul>
      </div>
      <div id="title_feature_div"><h1 id="productTitle">Asmodee - Azul - Jeu de société</h1></div>
      <input type="hidden" id="ASIN" value="B08NEWASIN" />
    `);
    const payload = extractRetailOverlayPayload(doc, url, AMAZON_PDP_PROFILE);
    expect(payload).toMatchObject({
      title: 'Azul',
      externalId: 'B08NEWASIN',
      isBoardgameCategory: true,
      isBundle: false,
    });
    expect(payload.titleVariants).toEqual(expect.arrayContaining(['Azul']));

    const bookDoc = buildDoc(`
      <div id="wayfinding-breadcrumbs_feature_div">
        <ul><li><a>Livres</a></li><li><a>Science-fiction</a></li></ul>
      </div>
      <div id="title_feature_div"><h1 id="productTitle">Dune (Poche)</h1></div>
    `);
    const bookPayload = extractRetailOverlayPayload(
      bookDoc.doc,
      'https://www.amazon.fr/dp/2266320548',
      AMAZON_PDP_PROFILE
    );
    expect(bookPayload.isBoardgameCategory).toBe(false);

    const bundleDoc = buildDoc(`
      <div id="wayfinding-breadcrumbs_feature_div">
        <ul><li><a>Jeux et Jouets</a></li><li><a>Jeux de société</a></li></ul>
      </div>
      <div id="title_feature_div"><h1 id="productTitle">Catan + Extension 5-6 joueurs</h1></div>
    `);
    const bundlePayload = extractRetailOverlayPayload(
      bundleDoc.doc,
      'https://www.amazon.fr/dp/B07CATAN00',
      AMAZON_PDP_PROFILE
    );
    expect(bundlePayload.isBundle).toBe(true);
  });

  test('post-match injection: zero spinner flash before resolve and zero DOM on non-game book/film', async () => {
    // 1. Non-game book with ASIN -> sends empty title + isBoardgameCategory: false, injects 0 DOM
    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Livres</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Dune</h1></div>
    `;
    const messages = [];
    let domDuringResolve = null;

    const bookCtrl = createAmazonOverlayController({
      doc: document,
      url: 'https://www.amazon.fr/dp/2266320548',
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async (msg) => {
        messages.push(msg);
        domDuringResolve = document.getElementById('bgm-overlay');
        return { error: 'not_found', ignored: true };
      },
      debounceMs: 0,
    });
    const bookResult = await bookCtrl.evaluate();
    expect(domDuringResolve).toBeNull();
    expect(bookResult.status).toBe('ignored_or_miss');
    expect(document.getElementById('bgm-overlay')).toBeNull();
    expect(messages[0]).toMatchObject({
      action: 'resolveGameOverlay',
      title: '',
      externalId: '2266320548',
      isBoardgameCategory: false,
    });
    bookCtrl.disconnect();

    // 2. Confirmed boardgame match -> injects only AFTER resolve returns positive game
    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Jeux de société</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Azul</h1></div>
    `;
    let seenBeforeResolve = null;
    const gameCtrl = createAmazonOverlayController({
      doc: document,
      url: 'https://www.amazon.fr/dp/B07FCLL8JB',
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async () => {
        seenBeforeResolve = document.getElementById('bgm-overlay');
        return {
          game: { id: '1', name: 'Azul', slug: 'azul', display_rating: 3.9, users_rated: 90000 },
          collectionTypes: [],
          userRating: null,
        };
      },
      debounceMs: 0,
    });
    const gameResult = await gameCtrl.evaluate();
    expect(seenBeforeResolve).toBeNull();
    expect(gameResult.status).toBe('matched');
    const overlay = document.getElementById('bgm-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay.shadowRoot.querySelector('.bgm-overlay-loading')).toBeNull();
    expect(overlay.shadowRoot.querySelector('.bgm-strip-card')).not.toBeNull();
    gameCtrl.disconnect();
  });

  test('renders discreet "Missing game?" micro-invite on confirmed boardgame miss and sends 0-PII signal', async () => {
    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Jeux de société</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Asmodee - Rare Indie Board Game</h1></div>
    `;
    const sent = [];
    const ctrl = createAmazonOverlayController({
      doc: document,
      url: 'https://www.amazon.fr/dp/B09RARE123?secret=xyz',
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg.action === 'resolveGameOverlay') {
          return { error: 'not_found' };
        }
        if (msg.action === 'reportMissingGame') {
          return { ok: true, status: 201, data: { status: 'recorded', created: true } };
        }
        return null;
      },
      debounceMs: 0,
    });

    const res = await ctrl.evaluate();
    expect(res.status).toBe('miss_prompt');
    const overlay = document.getElementById('bgm-overlay');
    expect(overlay).not.toBeNull();
    const missBtn = overlay.shadowRoot.querySelector('.bgm-u-miss-btn');
    expect(missBtn).not.toBeNull();

    missBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({
      action: 'reportMissingGame',
      shopDomain: 'amazon.fr',
      externalId: 'B09RARE123',
      cleanedTitle: 'Rare Indie',
      isExpansion: false,
      isBoardgameCategory: true,
    });
    expect(JSON.stringify(sent[1])).not.toContain('https://');
    expect(JSON.stringify(sent[1])).not.toContain('secret');
    expect(overlay.shadowRoot.querySelector('.bgm-u-miss-done')).not.toBeNull();
    ctrl.disconnect();

    // Bundle or ignored (unmatchable) must NOT render the miss prompt
    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Jeux de société</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Catan + Extension 5-6 joueurs</h1></div>
    `;
    const bundleCtrl = createAmazonOverlayController({
      doc: document,
      url: 'https://www.amazon.fr/dp/B09BUNDLE0',
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async () => ({ error: 'not_found', ignored: true }),
      debounceMs: 0,
    });
    expect((await bundleCtrl.evaluate()).status).toBe('abstained');
    expect(document.getElementById('bgm-overlay')).toBeNull();
    bundleCtrl.disconnect();

    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Jeux de société</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Catan Wooden Dice Tray</h1></div>
    `;
    const unmatchableCtrl = createAmazonOverlayController({
      doc: document,
      url: 'https://www.amazon.fr/dp/B09UNMATCH',
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async () => ({ error: 'not_found', ignored: true }),
      debounceMs: 0,
    });
    expect((await unmatchableCtrl.evaluate()).status).toBe('ignored_or_miss');
    expect(document.getElementById('bgm-overlay')).toBeNull();
    unmatchableCtrl.disconnect();
  });

  test('Twister variation switch (input#ASIN + #productTitle + replaceState) dynamically updates overlay', async () => {
    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Jeux de société</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Catan</h1></div>
      <input type="hidden" id="ASIN" value="B000CATAN1" />
    `;
    let currentHref = 'https://www.amazon.fr/dp/B000CATAN1';
    const resolvedAsins = [];

    const ctrl = createAmazonOverlayController({
      doc: document,
      win: window,
      getUrl: () => currentHref,
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async (msg) => {
        resolvedAsins.push(msg.externalId);
        if (msg.externalId === 'B000CATAN1') {
          return {
            game: { id: '13', name: 'Catan', slug: 'catan', display_rating: 3.6 },
            collectionTypes: [],
            userRating: null,
          };
        }
        return {
          game: {
            id: '1138',
            name: 'Catan: Seafarers',
            slug: 'catan-seafarers',
            display_rating: 3.8,
          },
          collectionTypes: [],
          userRating: null,
        };
      },
      debounceMs: 10,
    });

    await ctrl.evaluate();
    ctrl.observe();
    expect(resolvedAsins).toEqual(['B000CATAN1']);
    expect(
      document.getElementById('bgm-overlay').shadowRoot.querySelector('.bgm-overlay-open-link')
        .getAttribute('href')
    ).toBe('https://boardgamematcher.com/game/catan');

    // Simulate Amazon Twister swatch click
    currentHref = 'https://www.amazon.fr/dp/B000SEAFAR?th=1';
    document.getElementById('ASIN').value = 'B000SEAFAR';
    document.getElementById('productTitle').textContent = 'Catan - Extension Marins';
    window.history.replaceState({}, '', '?th=1');

    await new Promise((r) => setTimeout(r, 80));

    expect(resolvedAsins).toEqual(['B000CATAN1', 'B000SEAFAR']);
    const updatedOverlay = document.getElementById('bgm-overlay');
    expect(updatedOverlay).not.toBeNull();
    expect(
      updatedOverlay.shadowRoot.querySelector('.bgm-overlay-open-link').getAttribute('href')
    ).toBe('https://boardgamematcher.com/game/catan-seafarers');

    ctrl.disconnect();
  });

  test('manifest.json injects game-overlay.js and catalog-badges.js at document_start (BGM-1876)', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../manifest.json'), 'utf8')
    );
    const overlayEntry = manifest.content_scripts.find((cs) =>
      cs.js?.includes('src/content/game-overlay.js')
    );
    const badgesEntry = manifest.content_scripts.find((cs) =>
      cs.js?.includes('src/content/catalog-badges.js')
    );
    expect(overlayEntry?.run_at).toBe('document_start');
    expect(badgesEntry?.run_at).toBe('document_start');
  });

  test('renders banner immediately with cover skeleton when coverPending: true, updates on injectOverlayCover, and falls back to initials on error (BGM-1876)', async () => {
    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Jeux de société</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Azul</h1></div>
    `;
    let resolveCover;
    const sent = [];

    const ctrl = createAmazonOverlayController({
      doc: document,
      url: 'https://www.amazon.fr/dp/B07FCLL8JB',
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg.action === 'resolveGameOverlay') {
          return {
            game: {
              id: '1',
              name: 'Azul',
              slug: 'azul',
              display_rating: 3.9,
              image_url: 'https://images.boardgamematcher.com/azul.png',
            },
            collectionTypes: [],
            userRating: null,
            coverPending: true,
            coverInjected: false,
            imageFetched: false,
          };
        }
        if (msg.action === 'injectOverlayCover') {
          return new Promise((resolve) => {
            resolveCover = resolve;
          });
        }
        return null;
      },
      debounceMs: 0,
    });

    const evalRes = await ctrl.evaluate();
    expect(evalRes.status).toBe('matched');
    expect(sent[0]).toMatchObject({ action: 'resolveGameOverlay', deferCover: true });

    const overlay = document.getElementById('bgm-overlay');
    expect(overlay).not.toBeNull();
    const coverEl = overlay.shadowRoot.querySelector('.bgm-u-cover');
    expect(coverEl).not.toBeNull();
    expect(coverEl.classList.contains('bgm-u-cover--loading')).toBe(true);
    expect(coverEl.classList.contains('bgm-u-cover--ph')).toBe(false);

    // Wait microtask so deferred cover call is dispatched
    await new Promise((r) => setTimeout(r, 0));
    expect(sent[1]).toEqual({
      action: 'injectOverlayCover',
      gameId: '1',
      imageUrl: 'https://images.boardgamematcher.com/azul.png',
    });

    // Cover succeeds -> removes loading class cleanly
    resolveCover({ imageFetched: true, coverInjected: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(coverEl.classList.contains('bgm-u-cover--loading')).toBe(false);
    expect(coverEl.classList.contains('bgm-u-cover--ph')).toBe(false);
    ctrl.disconnect();

    // Cover failure -> falls back to 2-letter placeholder initials
    let resolveFailCover;
    const failCtrl = createAmazonOverlayController({
      doc: document,
      url: 'https://www.amazon.fr/dp/B07FCLL8JB',
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async (msg) => {
        if (msg.action === 'resolveGameOverlay') {
          return {
            game: {
              id: '1',
              name: 'Azul',
              slug: 'azul',
              display_rating: 3.9,
              image_url: 'https://images.boardgamematcher.com/missing.png',
            },
            collectionTypes: [],
            userRating: null,
            coverPending: true,
            coverInjected: false,
            imageFetched: false,
          };
        }
        if (msg.action === 'injectOverlayCover') {
          return new Promise((resolve) => {
            resolveFailCover = resolve;
          });
        }
        return null;
      },
      debounceMs: 0,
    });
    await failCtrl.evaluate();
    await new Promise((r) => setTimeout(r, 0));
    resolveFailCover({ imageFetched: true, coverInjected: false });
    await new Promise((r) => setTimeout(r, 0));

    const failCover = document.getElementById('bgm-overlay').shadowRoot.querySelector('.bgm-u-cover');
    expect(failCover.classList.contains('bgm-u-cover--loading')).toBe(false);
    expect(failCover.classList.contains('bgm-u-cover--ph')).toBe(true);
    expect(failCover.textContent).toBe('AZ');
    failCtrl.disconnect();
  });

  test('ignores stale injectOverlayCover completion after Twister variation switch (BGM-1876)', async () => {
    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Jeux de société</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Catan</h1></div>
      <input type="hidden" id="ASIN" value="B000CATAN1" />
    `;
    let currentHref = 'https://www.amazon.fr/dp/B000CATAN1';
    let resolveCatanCover;
    const resolveCalls = [];

    const ctrl = createAmazonOverlayController({
      doc: document,
      win: window,
      getUrl: () => currentHref,
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async (msg) => {
        if (msg.action === 'resolveGameOverlay') {
          resolveCalls.push(msg.externalId);
          if (msg.externalId === 'B000CATAN1') {
            return {
              game: {
                id: '13',
                name: 'Catan',
                slug: 'catan',
                display_rating: 3.6,
                image_url: 'https://img/catan.png',
              },
              collectionTypes: [],
              userRating: null,
              coverPending: true,
            };
          }
          return {
            game: {
              id: '1138',
              name: 'Catan: Seafarers',
              slug: 'catan-seafarers',
              display_rating: 3.8,
              image_url: 'https://img/seafarers.png',
            },
            collectionTypes: [],
            userRating: null,
            coverPending: true,
          };
        }
        if (msg.action === 'injectOverlayCover') {
          if (msg.gameId === '13') {
            return new Promise((resolve) => {
              resolveCatanCover = resolve;
            });
          }
          return { imageFetched: true, coverInjected: true };
        }
        return null;
      },
      debounceMs: 10,
    });

    ctrl.observe();
    await ctrl.evaluate();
    await new Promise((r) => setTimeout(r, 0));

    // Switch Twister before Catan's cover finishes
    currentHref = 'https://www.amazon.fr/dp/B000SEAFAR?th=1';
    document.getElementById('ASIN').value = 'B000SEAFAR';
    document.getElementById('productTitle').textContent = 'Catan - Extension Marins';
    window.history.replaceState({}, '', '?th=1');

    await new Promise((r) => setTimeout(r, 50));

    // Now Catan's old cover fails late -> must NOT corrupt Seafarers' cover
    resolveCatanCover({ imageFetched: false, coverInjected: false });
    await new Promise((r) => setTimeout(r, 10));

    expect(resolveCalls).toEqual(['B000CATAN1', 'B000SEAFAR']);
    const overlay = document.getElementById('bgm-overlay');
    expect(overlay.dataset.gameId).toBe('1138');
    const seafarersCover = overlay.shadowRoot.querySelector('.bgm-u-cover');
    expect(seafarersCover.classList.contains('bgm-u-cover--ph')).toBe(false);
    expect(seafarersCover.classList.contains('bgm-u-cover--loading')).toBe(false);
    ctrl.disconnect();
  });

  test('MutationObserver mounts inline overlay as soon as #productTitle arrives after document_end without duplicate requests (BGM-1876)', async () => {
    document.body.innerHTML = '';
    const resolveCalls = [];
    const ctrl = createAmazonOverlayController({
      doc: document,
      url: 'https://www.amazon.fr/dp/B07P653L12',
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      sendMessage: async (msg) => {
        if (msg.action === 'resolveGameOverlay') {
          resolveCalls.push(msg.title);
          return {
            game: { id: '266192', name: 'Wingspan', slug: 'wingspan', display_rating: 4.1 },
            collectionTypes: [],
            userRating: null,
          };
        }
        return null;
      },
      debounceMs: 10,
    });

    ctrl.observe();
    const initial = await ctrl.evaluate();
    expect(initial.status).toBe('abstained');
    expect(resolveCalls).toEqual([]);

    // Delayed title/breadcrumbs arrive a few ms after document_end
    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Jeux de société</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Wingspan</h1></div>
    `;
    await new Promise((r) => setTimeout(r, 50));

    expect(resolveCalls).toEqual(['Wingspan']);
    const overlay = document.getElementById('bgm-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay.classList.contains('bgm-overlay-inline')).toBe(true);

    // Late input#ASIN insertion matching URL ASIN must NOT trigger a duplicate resolve
    const asinInput = document.createElement('input');
    asinInput.type = 'hidden';
    asinInput.id = 'ASIN';
    asinInput.value = 'B07P653L12';
    document.body.appendChild(asinInput);
    await new Promise((r) => setTimeout(r, 40));
    expect(resolveCalls).toEqual(['Wingspan']);

    ctrl.disconnect();
  });

  test('waitForAmazonOverlayDom resolves while readyState is still loading as soon as #productTitle and #title_feature_div appear (BGM-1876)', async () => {
    const doc = document.implementation.createHTMLDocument('Amazon Loading');
    Object.defineProperty(doc, 'readyState', { value: 'loading', configurable: true });

    let resolved = false;
    const promise = waitForAmazonOverlayDom(doc).then(() => {
      resolved = true;
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(resolved).toBe(false);

    doc.body.innerHTML = '<div id="title_feature_div"><h1 id="productTitle">Wingspan</h1></div>';
    await promise;
    expect(resolved).toBe(true);
  });
});
