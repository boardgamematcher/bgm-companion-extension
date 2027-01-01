/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach } = require('@jest/globals');

globalThis.pickDisplayRating = (g) =>
  g?.display_rating != null && g.display_rating > 0 ? Number(g.display_rating) / 2 : null;
globalThis.BgmClient = {
  gameUrl: (slug) => `https://boardgamematcher.com/game/${encodeURIComponent(slug)}`,
};
globalThis.BgmGameCard = require('../src/content/bgm-game-card.js');
globalThis.BgmBadge = require('../src/content/bgm-badge.js');

const {
  createTooltip,
  injectBadges,
  renderGame,
  waitForAmazonCatalogDom,
  readDomGames,
  resolveBadgeContainer,
} = require('../src/content/catalog-badges.js');

describe('catalog-badges display mode discoverability', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="card">
        <div class="img-wrap">
          <img src="https://shop.example/wingspan.jpg" alt="Wingspan" />
        </div>
      </div>
    `;
  });

  test('product card tooltip omits display mode footer while catalog tooltip includes it inside open Shadow DOM', () => {
    const productCard = createTooltip();
    expect(productCard.shadowRoot.mode).toBe('open');
    expect(productCard.shadowRoot.querySelector('.bgm-ct-footer')).toBeNull();

    const catalogTooltip = createTooltip({ showDisplayModeControl: true });
    expect(catalogTooltip.shadowRoot.mode).toBe('open');
    expect(catalogTooltip.shadowRoot.querySelector('.bgm-ct-footer')).not.toBeNull();
    expect(catalogTooltip.shadowRoot.querySelector('.bgm-ct-mode-btn')).not.toBeNull();
    expect(catalogTooltip.shadowRoot.querySelector('.bgm-ct-settings-btn')).not.toBeNull();
  });

  test('clicking "Switch to inline bar" in tooltip persists mode and live-switches Shadow DOM badges to inline strips', async () => {
    const storageData = {};
    const sentMessages = [];
    const sampleGame = { id: 42, name: 'Wingspan', slug: 'wingspan', display_rating: 8.2 };

    injectBadges(
      async () => [{ img: document.querySelector('img'), name: 'Wingspan', game: sampleGame }],
      {
        storageLocal: {
          get: async () => ({ ...storageData }),
          set: async (vals) => Object.assign(storageData, vals),
        },
        sendMessage: async (msg) => {
          sentMessages.push(msg);
          return { game: sampleGame, collectionTypes: [], userRating: null };
        },
      }
    );

    await new Promise((r) => setTimeout(r, 0));

    const compactHosts = document.querySelectorAll('.bgm-badge-host--compact');
    expect(compactHosts).toHaveLength(1);
    const badgeBtn = compactHosts[0].shadowRoot.querySelector('.bgm-cat-badge');
    expect(badgeBtn).not.toBeNull();
    expect(badgeBtn.querySelector('.bgm-cat-badge-logo')?.textContent).toBe('BGM');
    expect(badgeBtn.querySelector('.bgm-cat-badge-score')?.textContent).toBe('★ 4.1');
    expect(document.querySelectorAll('.bgm-badge-host--inline')).toHaveLength(0);

    const tooltip = document.getElementById('bgm-cat-tooltip');
    const modeBtn = tooltip.shadowRoot.querySelector('.bgm-ct-mode-btn');
    const settingsBtn = tooltip.shadowRoot.querySelector('.bgm-ct-settings-btn');
    expect(modeBtn).not.toBeNull();
    expect(settingsBtn).not.toBeNull();

    settingsBtn.click();
    expect(sentMessages).toContainEqual({
      action: 'openOptions',
      scrollTo: 'catalog-display-mode',
    });

    modeBtn.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(storageData.catalogDisplayMode).toBe('inline');
    expect(storageData.bgmDisplayModeHintDismissed).toBe(true);
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(0);
    const inlineHosts = document.querySelectorAll('.bgm-badge-host--inline');
    expect(inlineHosts).toHaveLength(1);
    expect(inlineHosts[0].shadowRoot.querySelector('.bgm-cat-inline').textContent).toContain('4.1');
  });

  test('storage.onChanged for catalogDisplayMode live-switches inline bars back to badges', async () => {
    const storageData = { catalogDisplayMode: 'inline' };
    const listeners = [];
    const sampleGame = { id: 42, name: 'Wingspan', slug: 'wingspan', display_rating: 8.2 };

    injectBadges(
      async () => [{ img: document.querySelector('img'), name: 'Wingspan', game: sampleGame }],
      {
        storageLocal: {
          get: async () => ({ ...storageData }),
          set: async (vals) => Object.assign(storageData, vals),
        },
        storageChanged: {
          addListener: (fn) => listeners.push(fn),
        },
        sendMessage: async () => ({ game: sampleGame, collectionTypes: [], userRating: null }),
      }
    );

    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelectorAll('.bgm-badge-host--inline')).toHaveLength(1);
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(0);

    storageData.catalogDisplayMode = 'badge';
    for (const fn of listeners) {
      fn({ catalogDisplayMode: { oldValue: 'inline', newValue: 'badge' } }, 'local');
    }
    await new Promise((r) => setTimeout(r, 0));

    expect(document.querySelectorAll('.bgm-badge-host--inline')).toHaveLength(0);
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(1);
  });

  test('clicking switch-to-badge button on inline bar persists badge mode and live-switches round-trip badge -> inline -> badge (BGM-1910)', async () => {
    document.body.innerHTML = `
      <div class="card">
        <a class="card-link" href="/game/wingspan">
          <div class="img-wrap">
            <img src="https://shop.example/wingspan.jpg" alt="Wingspan" />
          </div>
        </a>
      </div>
    `;
    const storageData = {};
    const listeners = [];
    const sampleGame = { id: 42, name: 'Wingspan', slug: 'wingspan', display_rating: 8.2 };
    let parentLinkClicked = false;
    document.querySelector('.card-link').addEventListener('click', (e) => {
      e.preventDefault();
      parentLinkClicked = true;
    });

    injectBadges(
      async () => [{ img: document.querySelector('img'), name: 'Wingspan', game: sampleGame }],
      {
        storageLocal: {
          get: async () => ({ ...storageData }),
          set: async (vals) => {
            const prev = storageData.catalogDisplayMode;
            Object.assign(storageData, vals);
            if ('catalogDisplayMode' in vals) {
              for (const fn of listeners) {
                fn(
                  { catalogDisplayMode: { oldValue: prev, newValue: vals.catalogDisplayMode } },
                  'local'
                );
              }
            }
          },
        },
        storageChanged: {
          addListener: (fn) => listeners.push(fn),
        },
        sendMessage: async () => ({ game: sampleGame, collectionTypes: [], userRating: null }),
      }
    );

    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(1);

    // 1. badge -> inline via tooltip button
    const tooltip = document.getElementById('bgm-cat-tooltip');
    tooltip.shadowRoot.querySelector('.bgm-ct-mode-btn').click();
    await new Promise((r) => setTimeout(r, 0));

    expect(storageData.catalogDisplayMode).toBe('inline');
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(0);
    const inlineHost = document.querySelector('.bgm-badge-host--inline');
    expect(inlineHost).not.toBeNull();

    // 2. inline -> badge via inline bar button
    const backBtn = inlineHost.shadowRoot.querySelector('.bgm-cat-inline-mode-btn');
    expect(backBtn).not.toBeNull();
    expect(backBtn.getAttribute('title')).toBeTruthy();
    expect(backBtn.getAttribute('aria-label')).toBe(backBtn.getAttribute('title'));

    backBtn.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(parentLinkClicked).toBe(false);
    expect(storageData.catalogDisplayMode).toBe('badge');
    expect(storageData.bgmDisplayModeHintDismissed).toBe(true);
    expect(document.querySelectorAll('.bgm-badge-host--inline')).toHaveLength(0);
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(1);

    // 3. badge -> inline again to confirm repeatable round-trip
    tooltip.shadowRoot.querySelector('.bgm-ct-mode-btn').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(storageData.catalogDisplayMode).toBe('inline');
    expect(document.querySelectorAll('.bgm-badge-host--inline')).toHaveLength(1);
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(0);
  });

  test('renderGame forwards reportContext so retail catalog tooltips expose Wrong game? micro-report', () => {
    const tooltip = createTooltip({ showDisplayModeControl: true });
    renderGame(tooltip, {
      game: {
        id: 42,
        name: 'Wingspan',
        slug: 'wingspan',
        display_rating: 4.1,
        digital_platforms: ['board-game-arena', 'steam', 'tabletopia'],
      },
      collectionTypes: [],
      userRating: null,
      hasCover: false,
      reportContext: {
        shopDomain: 'philibertnet.com',
        externalId: '81887',
        gtin14: '03760146645790',
        suggestedTitle: 'Wingspan',
      },
    });
    expect(tooltip.shadowRoot.querySelector('.bgm-u-report-btn')).not.toBeNull();
    const onlineHint = tooltip.shadowRoot.querySelector('.bgm-u-hint--online');
    expect(onlineHint).not.toBeNull();
    expect(onlineHint.textContent).toBe('Playable online: BGA, Steam +1');
    expect(onlineHint.getAttribute('title')).toBe('Playable online: BGA, Steam, Tabletopia');
  });

  test('renderGame displays Tabletop only hint when game has no digital platforms', () => {
    const tooltip = createTooltip({ showDisplayModeControl: true });
    renderGame(tooltip, {
      game: {
        id: 99,
        name: 'Brass: Birmingham',
        slug: 'brass-birmingham',
        display_rating: 4.4,
        digital_platforms: [],
      },
      collectionTypes: [],
      userRating: null,
      hasCover: false,
    });
    const tabletopHint = tooltip.shadowRoot.querySelector('.bgm-u-hint--tabletop');
    expect(tabletopHint).not.toBeNull();
    expect(tabletopHint.textContent).toBe('Tabletop only');
  });

  test('catalog tooltip opens on badge focus/click, moves focus inside on click/ArrowDown, and closes on Escape restoring focus', async () => {
    const sampleGame = { id: 42, name: 'Wingspan', slug: 'wingspan', display_rating: 8.2 };

    injectBadges(
      async () => [{ img: document.querySelector('img'), name: 'Wingspan', game: sampleGame }],
      {
        storageLocal: { get: async () => ({}), set: async () => {} },
        sendMessage: async () => ({ game: sampleGame, collectionTypes: [], userRating: null }),
      }
    );

    await new Promise((r) => setTimeout(r, 0));

    const badgeHost = document.querySelector('.bgm-badge-host--compact');
    const badgeBtn = badgeHost.shadowRoot.querySelector('.bgm-cat-badge');
    const tooltip = document.getElementById('bgm-cat-tooltip');
    const tooltipSurface = tooltip.shadowRoot.querySelector('.bgm-shadow-root');

    expect(tooltipSurface.getAttribute('role')).toBe('dialog');
    expect(tooltipSurface.getAttribute('aria-label')).toBe('BoardGameMatcher');
    expect(tooltip.classList.contains('bgm-ct-hidden')).toBe(true);

    // Focus opens tooltip passively (WCAG 1.4.13) without stealing focus from badgeBtn
    badgeBtn.focus();
    badgeBtn.dispatchEvent(new FocusEvent('focus'));
    await new Promise((r) => setTimeout(r, 0));

    expect(tooltip.classList.contains('bgm-ct-hidden')).toBe(false);
    expect(badgeBtn.getAttribute('aria-expanded')).toBe('true');

    // Escape closes tooltip and restores focus to badgeBtn
    badgeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(tooltip.classList.contains('bgm-ct-hidden')).toBe(true);
    expect(badgeBtn.getAttribute('aria-expanded')).toBe('false');

    // Clicking badgeBtn opens tooltip and focuses first control inside tooltip.shadowRoot
    badgeBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(tooltip.classList.contains('bgm-ct-hidden')).toBe(false);
    expect(tooltip.shadowRoot.activeElement).not.toBeNull();

    // Pressing Escape inside tooltip closes it and restores focus to badgeBtn
    tooltip.shadowRoot.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(tooltip.classList.contains('bgm-ct-hidden')).toBe(true);
    expect(badgeBtn.getAttribute('aria-expanded')).toBe('false');
    expect(badgeHost.shadowRoot.activeElement).toBe(badgeBtn);
  });

  test('injectBadges starts getTargets in parallel without waiting for storageLocal or stylesReady, and MutationObserver ignores BGM badge mutations without starving (BGM-1876)', async () => {
    let getTargetsCalls = 0;
    let resolveDisplayMode;
    let storageCalls = 0;
    const sampleGame = { id: 42, name: 'Wingspan', slug: 'wingspan', display_rating: 4.1 };

    injectBadges(
      async () => {
        getTargetsCalls += 1;
        return [...document.querySelectorAll('img')].map((img) => ({
          img,
          name: img.alt || 'Wingspan',
          game: sampleGame,
        }));
      },
      {
        storageLocal: {
          get: () => {
            storageCalls += 1;
            if (storageCalls === 1) {
              return new Promise((resolve) => {
                resolveDisplayMode = resolve;
              });
            }
            return Promise.resolve({});
          },
          set: async () => {},
        },
        sendMessage: async () => ({ game: sampleGame, collectionTypes: [], userRating: null }),
      }
    );

    // getTargets must already be invoked immediately even before catalogDisplayMode resolves
    expect(getTargetsCalls).toBe(1);

    resolveDisplayMode({});
    await new Promise((r) => setTimeout(r, 220));

    // Appending our own .bgm-badge-host must NOT trigger a redundant rescan
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(1);
    expect(getTargetsCalls).toBe(1);

    // Late-arriving card + continuous unrelated ad mutations must still badge within ~200 ms (no starvation)
    const lateCard = document.createElement('div');
    lateCard.className = 'card';
    lateCard.innerHTML =
      '<div class="img-wrap"><img src="https://shop.example/catan.jpg" alt="Catan" /></div>';
    document.body.appendChild(lateCard);

    for (let i = 0; i < 4; i += 1) {
      await new Promise((r) => setTimeout(r, 60));
      const ad = document.createElement('div');
      ad.className = 'ad-noise';
      document.body.appendChild(ad);
    }

    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(2);
    expect(getTargetsCalls).toBe(2);
  });

  test('waitForAmazonCatalogDom resolves shortly after first search card appears even while readyState is loading (BGM-1876)', async () => {
    const doc = document.implementation.createHTMLDocument('Amazon Search Loading');
    Object.defineProperty(doc, 'readyState', { value: 'loading', configurable: true });

    let resolved = false;
    const promise = waitForAmazonCatalogDom(
      doc,
      'div[data-component-type="s-search-result"]',
      20
    ).then(() => {
      resolved = true;
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(resolved).toBe(false);

    doc.body.innerHTML = '<div data-component-type="s-search-result" data-asin="B07P653L12"></div>';
    await promise;
    expect(resolved).toBe(true);
  });

  test('readDomGames prioritizes visible cards and emits badges progressively per chunk without waiting for hidden tabs', async () => {
    document.body.innerHTML = `
      <div class="hidden-tab">
        <div class="product-card"><img class="thumb" src="/h1.jpg" /><a class="title">Hidden One</a></div>
        <div class="product-card"><img class="thumb" src="/h2.jpg" /><a class="title">Hidden Two</a></div>
      </div>
      <div class="podium">
        <div class="product-card"><img class="thumb" src="/v1.jpg" /><a class="title">Toy Battle</a></div>
        <div class="product-card"><img class="thumb" src="/v2.jpg" /><a class="title">Zenith</a></div>
      </div>
    `;
    const imgs = [...document.querySelectorAll('img.thumb')];
    imgs[0].getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, bottom: 0 });
    imgs[1].getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, bottom: 0 });
    imgs[2].getBoundingClientRect = () => ({ width: 200, height: 200, top: 100, bottom: 300 });
    imgs[3].getBoundingClientRect = () => ({ width: 200, height: 200, top: 100, bottom: 300 });

    globalThis.ProfileExtractor = {
      extractShopItems: () => [
        { name: 'Hidden One', imageElement: imgs[0] },
        { name: 'Hidden Two', imageElement: imgs[1] },
        { name: 'Toy Battle', imageElement: imgs[2] },
        { name: 'Zenith', imageElement: imgs[3] },
      ],
    };

    const batches = [];
    let releaseSecondBatch;
    const secondBatchGate = new Promise((r) => {
      releaseSecondBatch = r;
    });
    const emittedChunks = [];

    const lookupMock = async (entries) => {
      batches.push(entries.map((e) => e.name));
      if (batches.length === 2) await secondBatchGate;
      return entries.map((e) => ({
        name: e.name,
        game: { id: batches.length, name: e.name, slug: e.name.toLowerCase().replace(/\s+/g, '-') },
      }));
    };

    const runPromise = readDomGames(
      { card_selector: '.product-card', selector: '.title', image_selector: '.thumb' },
      (chunk) => emittedChunks.push(chunk.map((c) => c.name)),
      { firstChunkSize: 2, restChunkSize: 2, lookup: lookupMock }
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(batches[0]).toEqual(['Toy Battle', 'Zenith']);
    expect(emittedChunks[0]).toEqual(['Toy Battle', 'Zenith']);

    releaseSecondBatch();
    await runPromise;
    expect(batches[1]).toEqual(['Hidden One', 'Hidden Two']);
    expect(emittedChunks[1]).toEqual(['Hidden One', 'Hidden Two']);
  });

  test('readDomGames skips hidden-tab cards when page has layout so background batches do not saturate tooltip resolution', async () => {
    document.body.getBoundingClientRect = () => ({ width: 1200, height: 800, top: 0, bottom: 800 });
    document.body.innerHTML = `
      <div class="tab-pane"><img class="thumb" src="/h1.jpg" /></div>
      <div class="podium"><img class="thumb" src="/v1.jpg" /></div>
    `;
    const imgs = [...document.querySelectorAll('img.thumb')];
    imgs[0].getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, bottom: 0 });
    imgs[1].getBoundingClientRect = () => ({ width: 200, height: 200, top: 100, bottom: 300 });

    globalThis.ProfileExtractor = {
      extractShopItems: () => [
        { name: 'Hidden Tab Game', imageElement: imgs[0] },
        { name: 'Toy Battle', imageElement: imgs[1] },
      ],
    };

    const batches = [];
    const emitted = [];
    await readDomGames(
      { card_selector: '.product-card', selector: '.title', image_selector: '.thumb' },
      (chunk) => emitted.push(...chunk.map((c) => c.name)),
      {
        lookup: async (entries) => {
          batches.push(entries.map((e) => e.name));
          return entries.map((e) => ({
            name: e.name,
            game: { id: 1, name: e.name, slug: 'toy-battle' },
          }));
        },
      }
    );

    expect(batches).toEqual([['Toy Battle']]);
    expect(emitted).toEqual(['Toy Battle']);
    delete document.body.getBoundingClientRect;
  });

  test('showFor renders preloaded game immediately without waiting for resolveGameOverlay, then hydrates user state', async () => {
    const sampleGame = { id: 42, name: 'Toy Battle', slug: 'toy-battle', display_rating: 3.9 };
    let resolvePending;
    const pendingPromise = new Promise((r) => {
      resolvePending = r;
    });

    injectBadges(
      async () => [{ img: document.querySelector('img'), name: 'Toy Battle', game: sampleGame }],
      {
        storageLocal: { get: async () => ({}), set: async () => {} },
        sendMessage: (msg) =>
          msg?.action === 'resolveGameOverlay' ? pendingPromise : Promise.resolve(null),
      }
    );

    await new Promise((r) => setTimeout(r, 15));
    const host = document.querySelector('.bgm-badge-host--compact');
    const btn = host.shadowRoot.querySelector('.bgm-cat-badge');
    btn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));

    const tooltip = document.getElementById('bgm-cat-tooltip');
    expect(tooltip.classList.contains('bgm-ct-hidden')).toBe(false);
    expect(tooltip.shadowRoot.querySelector('.bgm-ct-loading')).toBeNull();
    expect(tooltip.shadowRoot.querySelector('.bgm-u-title').textContent).toBe('Toy Battle');

    resolvePending({ game: sampleGame, collectionTypes: ['wanttoplay'], userRating: 4.5 });
    await new Promise((r) => setTimeout(r, 0));
    expect(
      tooltip.shadowRoot.querySelector('[data-type="wanttoplay"]').classList.contains('bgm-active')
    ).toBe(true);
  });

  test('showFor forwards preloadedGame + deferCover and triggers injectOverlayCover when coverPending', async () => {
    const sampleGame = {
      id: 42,
      name: 'Toy Battle',
      slug: 'toy-battle',
      display_rating: 3.9,
      image_url: 'https://cdn.example.com/toy-battle.jpg',
    };
    const sentMessages = [];

    injectBadges(
      async () => [{ img: document.querySelector('img'), name: 'Toy Battle', game: sampleGame }],
      {
        storageLocal: { get: async () => ({}), set: async () => {} },
        sendMessage: async (msg) => {
          sentMessages.push(msg);
          if (msg?.action === 'resolveGameOverlay') {
            return {
              game: sampleGame,
              collectionTypes: ['owned'],
              userRating: 4,
              coverPending: true,
            };
          }
          if (msg?.action === 'injectOverlayCover') {
            return { imageFetched: true, coverInjected: true };
          }
          return null;
        },
      }
    );

    await new Promise((r) => setTimeout(r, 15));
    const btn = document
      .querySelector('.bgm-badge-host--compact')
      .shadowRoot.querySelector('.bgm-cat-badge');
    btn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 15));

    const resolveCall = sentMessages.find((m) => m.action === 'resolveGameOverlay');
    expect(resolveCall).toMatchObject({
      preloadedGame: sampleGame,
      deferCover: true,
      catalog: true,
    });
    const coverCall = sentMessages.find((m) => m.action === 'injectOverlayCover');
    expect(coverCall).toMatchObject({
      gameId: 42,
      imageUrl: 'https://cdn.example.com/toy-battle.jpg',
    });
  });

  test('injectBadges renders compact [BGM] without misleading score when matched game has rating == null (BGM-1882)', async () => {
    const unratedGame = {
      id: 77,
      name: 'Brand New Game',
      slug: 'brand-new-game',
      display_rating: null,
    };

    injectBadges(
      async () => [
        { img: document.querySelector('img'), name: 'Brand New Game', game: unratedGame },
      ],
      {
        storageLocal: { get: async () => ({}), set: async () => {} },
        sendMessage: async () => ({ game: unratedGame, collectionTypes: [], userRating: null }),
      }
    );

    await new Promise((r) => setTimeout(r, 15));
    const btn = document
      .querySelector('.bgm-badge-host--compact')
      .shadowRoot.querySelector('.bgm-cat-badge');
    expect(btn.querySelector('.bgm-cat-badge-logo')?.textContent).toBe('BGM');
    expect(btn.querySelector('.bgm-cat-badge-score')).toBeNull();
    expect(btn.classList.contains('bgm-cat-badge--compact-only')).toBe(true);
  });

  test('resolveBadgeContainer skips <picture> and escapes z-index:0 image wrappers up to .bp_content on Esprit Jeu', () => {
    document.body.innerHTML = `
      <style>
        .bp_image { position: relative; z-index: 0; }
        .bp_etiquette { position: absolute; top: 0; left: 0; width: 100%; z-index: 2; }
      </style>
      <div class="product_box">
        <div class="boite_produit1">
          <div style="position:relative;" class="bp bp_content">
            <div class="bp_image">
              <a href="/invocations.html">
                <div class="imageGabarit">
                  <div class="pictureContainer" style="z-index:0;">
                    <picture><img id="ej-img" src="/invocations.jpg" alt="Invocations" /></picture>
                  </div>
                </div>
              </a>
            </div>
            <div class="bp_etiquette"><div class="bp_etiquette_nouveaute">Nouveau</div></div>
          </div>
          <div class="bp_footer"><h3 class="bp_designation">Invocations</h3></div>
        </div>
      </div>
    `;
    const img = document.getElementById('ej-img');
    const card = document.querySelector('.product_box');
    const container = resolveBadgeContainer(img, card);
    expect(container.classList.contains('bp_content')).toBe(true);
  });

  test('re-mounts live shadow badge when OwlCarousel clones a badged slide without shadowRoot', async () => {
    const sampleGame = { id: 99, name: 'Invocations', slug: 'invocations', display_rating: 4.1 };
    document.body.innerHTML = `
      <div class="product_box">
        <div class="bp_content" style="position:relative;">
          <img id="cloned-img" src="/invocations.jpg" data-bgm-badged="1" />
          <span class="bgm-badge-host bgm-badge-host--compact"></span>
        </div>
      </div>
    `;

    injectBadges(
      async () => [
        {
          img: document.getElementById('cloned-img'),
          card: document.querySelector('.product_box'),
          name: 'Invocations',
          game: sampleGame,
        },
      ],
      {
        storageLocal: { get: async () => ({}), set: async () => {} },
        sendMessage: async () => ({ game: sampleGame, collectionTypes: [], userRating: null }),
      }
    );

    await new Promise((r) => setTimeout(r, 15));
    const hosts = document.querySelectorAll('.bgm-badge-host--compact');
    expect(hosts).toHaveLength(1);
    expect(hosts[0].shadowRoot).not.toBeNull();
    hosts[0].shadowRoot
      .querySelector('.bgm-cat-badge')
      .dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    const tooltip = document.getElementById('bgm-cat-tooltip');
    expect(tooltip.classList.contains('bgm-ct-hidden')).toBe(false);
    expect(tooltip.shadowRoot.querySelector('.bgm-u-title').textContent).toBe('Invocations');
  });

  test('readDomGames keeps visible cards whose thumbnail link has aria-hidden="true" (Amazon search grid)', async () => {
    document.body.getBoundingClientRect = () => ({ width: 1200, height: 800, top: 0, bottom: 800 });
    document.body.innerHTML = `
      <div data-component-type="s-search-result" data-asin="B07PPHVY2C">
        <a class="a-link-normal s-no-outline" tabindex="-1" aria-hidden="true" href="/Matagot-Wingspan/dp/B07PPHVY2C">
          <div class="a-section aok-relative s-image-square-aspect">
            <img class="s-image" src="/wingspan.jpg" alt="Wingspan" />
          </div>
        </a>
        <div data-cy="title-recipe"><a href="/Matagot-Wingspan/dp/B07PPHVY2C"><h2><span>Wingspan</span></h2></a></div>
      </div>
      <div style="display:none;">
        <img class="s-image" src="/hidden.jpg" alt="Hidden Game" />
      </div>
    `;
    const imgs = [...document.querySelectorAll('img.s-image')];
    imgs[0].getBoundingClientRect = () => ({ width: 180, height: 180, top: 120, bottom: 300 });
    imgs[1].getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, bottom: 0 });

    globalThis.ProfileExtractor = {
      extractShopItems: () => [
        { name: 'Wingspan', imageElement: imgs[0] },
        { name: 'Hidden Game', imageElement: imgs[1] },
      ],
    };

    const emitted = [];
    await readDomGames(
      {
        card_selector: 'div[data-component-type="s-search-result"]',
        selector: 'div[data-cy="title-recipe"] a h2 span',
        image_selector: 'img.s-image',
      },
      (chunk) => emitted.push(...chunk.map((c) => c.name)),
      {
        lookup: async (entries) =>
          entries.map((e) => ({ name: e.name, game: { id: 1, name: e.name, slug: 'wingspan' } })),
      }
    );

    expect(emitted).toEqual(['Wingspan']);
    delete document.body.getBoundingClientRect;
  });

  test('resolveBadgeContainer keeps Philibert .product-card__thumbs, escapes <a> wrappers on Ludum/Zatu, and keeps Amazon s-image-square-aspect (BGM-2019)', () => {
    document.body.innerHTML = `
      <div class="product-card" id="philibert-card">
        <div class="product-card__thumbs">
          <img id="philibert-img" class="product-card__thumb" src="/skyjo.jpg" />
        </div>
        <div class="product-card__content">
          <div class="product-card__content-top">
            <div class="stars-container">4.6/5</div>
            <p class="stock-block">En stock</p>
          </div>
          <a class="product-card__title stretched-link" href="/fr/magilano/183380-skyjo-extension.html">Skyjo Extension</a>
        </div>
      </div>

      <article class="product-miniature" id="ludum-card">
        <a href="/jeux/101-wingspan.html"><img id="ludum-img" src="/wingspan.jpg" /></a>
        <h2><a href="/jeux/101-wingspan.html">Wingspan</a></h2>
      </article>

      <div class="product-card" id="zatu-card">
        <div class="product-card__wrapper">
          <div class="product-card__image-wrapper">
            <a href="/products/pandemic-2013">
              <div class="media-wrapper product-card__image">
                <img id="zatu-img" src="/pandemic.jpg" />
              </div>
            </a>
          </div>
        </div>
      </div>

      <div data-component-type="s-search-result" data-asin="B07FCLL8JB" id="amazon-card">
        <a class="a-link-normal s-no-outline" tabindex="-1" aria-hidden="true" href="/dp/B07FCLL8JB">
          <div class="a-section aok-relative s-image-square-aspect">
            <img id="amazon-img" class="s-image" src="/azul.jpg" />
          </div>
        </a>
      </div>
    `;

    expect(
      resolveBadgeContainer(
        document.getElementById('philibert-img'),
        document.getElementById('philibert-card')
      ).className
    ).toBe('product-card__thumbs');

    const ludumWrap = resolveBadgeContainer(
      document.getElementById('ludum-img'),
      document.getElementById('ludum-card')
    );
    expect(ludumWrap.id).toBe('ludum-card');
    expect(ludumWrap.tagName).not.toBe('A');

    const zatuWrap = resolveBadgeContainer(
      document.getElementById('zatu-img'),
      document.getElementById('zatu-card')
    );
    expect(zatuWrap.className).toBe('product-card__image-wrapper');
    expect(zatuWrap.closest('a')).toBeNull();

    const amazonWrap = resolveBadgeContainer(
      document.getElementById('amazon-img'),
      document.getElementById('amazon-card')
    );
    expect(amazonWrap.className).toContain('s-image-square-aspect');
  });

  test('readDomGames forwards pattern.badge_corner and ProfileExtractor + resolveBadgeContainer handle live Ludum & Zatu DOM (BGM-2026)', async () => {
    const BUILT_IN = require('../patterns/built-in.json').profiles;
    const ludumPattern = BUILT_IN.find((p) => p.name === 'Ludum');
    const zatuPattern = BUILT_IN.find((p) => p.name === 'Zatu Games');

    const originalExtractor = globalThis.ProfileExtractor;
    const originalEngine = globalThis.ProfileEngine;
    delete globalThis.ProfileExtractor;
    delete globalThis.ProfileEngine;
    let ProfileExtractor;
    jest.isolateModules(() => {
      ProfileExtractor = require('../src/lib/profile-extractor.js');
    });
    globalThis.ProfileExtractor = ProfileExtractor;

    document.body.innerHTML = `
      <article class="product-miniature js-product-miniature" data-id-product="14322" id="ludum-live-card">
        <div class="thumbnail-container relative cc-miniature-card">
          <div class="thumbnail product-thumbnail relative flex-container">
            <a href="https://www.ludum.fr/jeux-de-strategie-en-famille/harmonies-crescendo-extension-14322" class="relative oh db subimage-true">
              <picture class="cover-image smooth02">
                <img id="ludum-live-img" src="https://www.ludum.fr/48866-home_default/harmonies-crescendo-extension.jpg" alt="Harmonies : Crescendo - Extension" />
              </picture>
            </a>
          </div>
          <div class="product-desc-wrap">
            <div class="product-description">
              <div class="mini-title">
                <div class="product-title text-left">
                  <a href="https://www.ludum.fr/jeux-de-strategie-en-famille/harmonies-crescendo-extension-14322">Harmonies : Crescendo - Extension</a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </article>
    `;

    try {
      const ludumItems = ProfileExtractor.extractShopItems(document, ludumPattern, {
        includeElements: true,
      });
      expect(ludumItems).toHaveLength(1);
      expect(ludumItems[0].name).toBe('Harmonies : Crescendo - Extension');
      expect(ludumItems[0].external_id).toBe('14322');
      expect(ludumItems[0].is_expansion).toBe(true);

      const ludumWrap = resolveBadgeContainer(
        ludumItems[0].imageElement,
        ludumItems[0].cardElement || document.getElementById('ludum-live-card')
      );
      expect(ludumWrap.className).toContain('product-thumbnail');
      expect(ludumWrap.closest('a')).toBeNull();

      const ludumTargets = await readDomGames(ludumPattern, null, {
        lookup: async (entries) =>
          entries.map((e) => ({ name: e.name, game: { id: 1, name: e.name, slug: 'harmonies' } })),
      });
      expect(ludumTargets).toHaveLength(1);
      expect(ludumTargets[0].badgeCorner).toBe('bottom-right');

      document.body.innerHTML = `
        <div class="product-card" id="zatu-live-card">
          <div class="product-card__wrapper h-full">
            <div class="product-card__image-wrapper">
              <a href="https://zatu.com/products/pandemic-2013">
                <motion-element class="block">
                  <div class="media-wrapper product-card__image product-card__image--main">
                    <img id="zatu-live-img" src="//zatu.com/cdn/shop/files/Pandemic-2013.jpg" alt="Pandemic (2013)" is="image-lazy" />
                  </div>
                </motion-element>
              </a>
              <button class="product-card__quickview" type="button">Quick view</button>
              <div class="award"><img src="//zatu.com/award.png" alt="Sale" /></div>
            </div>
            <div class="product-card__info">
              <h3 class="product-card__title"><a href="https://zatu.com/products/pandemic-2013">Pandemic (2013)</a></h3>
            </div>
          </div>
        </div>
      `;

      const zatuItems = ProfileExtractor.extractShopItems(document, zatuPattern, {
        includeElements: true,
      });
      expect(zatuItems).toHaveLength(1);
      expect(zatuItems[0].name).toBe('Pandemic (2013)');
      expect(zatuItems[0].external_id).toBe('pandemic-2013');
      expect(zatuItems[0].imageElement.id).toBe('zatu-live-img');

      const zatuWrap = resolveBadgeContainer(
        zatuItems[0].imageElement,
        document.getElementById('zatu-live-card')
      );
      expect(zatuWrap.className).toBe('product-card__image-wrapper');
      expect(zatuWrap.closest('a')).toBeNull();

      const zatuTargets = await readDomGames(zatuPattern, null, {
        lookup: async (entries) =>
          entries.map((e) => ({ name: e.name, game: { id: 2, name: e.name, slug: 'pandemic' } })),
      });
      expect(zatuTargets).toHaveLength(1);
      expect(zatuTargets[0].badgeCorner).toBe('top-left');
    } finally {
      globalThis.ProfileExtractor = originalExtractor;
      globalThis.ProfileEngine = originalEngine;
    }
  });
});
