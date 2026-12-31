/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach } = require('@jest/globals');

const ratingLib = require('../src/lib/rating.js');

Object.assign(globalThis, ratingLib);
globalThis.BgmClient = {
  bgmUrl: (p = '/') => `https://boardgamematcher.com${p}`,
  gameUrl: (slug, utm) =>
    `https://boardgamematcher.com/game/${encodeURIComponent(slug)}${utm ? '?utm_content=' + utm : ''}`,
};
globalThis.BgmGameCard = require('../src/content/bgm-game-card.js');
globalThis.BgmBadge = require('../src/content/bgm-badge.js');
globalThis.ProfileEngine = require('../src/lib/profile-engine.js');

const overlayApi = require('../src/content/game-overlay.js');

function createMemoryStorage(initial = {}) {
  const store = { ...initial };
  return {
    store,
    async get(key) {
      if (typeof key === 'string') {
        return key in store ? { [key]: store[key] } : {};
      }
      return { ...store };
    },
    async set(obj) {
      Object.assign(store, obj);
    },
  };
}

describe('BGM-1834 overlay collapse/expand (−) and dismiss (×)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    BgmBadge.prepare = () => ({
      cssFiles: [],
      themeController: { register: () => {}, apply: () => {} },
      ready: Promise.resolve(),
    });
  });

  test('normalizeOverlayDomain and defaultExpandedForOverlay enforce compact default on BGA /gamepanel and expanded on shops/BGG/Yucata', () => {
    const { normalizeOverlayDomain, defaultExpandedForOverlay, BGA_ADAPTER, BGG_ADAPTER } =
      overlayApi;

    expect(normalizeOverlayDomain('www.Philibertnet.com')).toBe('philibertnet.com');
    expect(normalizeOverlayDomain('fr.boardgamearena.com')).toBe('fr.boardgamearena.com');
    expect(normalizeOverlayDomain('  www.AMAZON.FR ')).toBe('amazon.fr');

    expect(defaultExpandedForOverlay({ activeAdapter: BGA_ADAPTER, isInline: false })).toBe(false);
    expect(defaultExpandedForOverlay({ activeAdapter: BGG_ADAPTER, isInline: true })).toBe(true);
    expect(defaultExpandedForOverlay({ activeAdapter: null, isInline: true })).toBe(true);
    expect(defaultExpandedForOverlay({ activeAdapter: null, isInline: false })).toBe(true);
  });

  test('readDomainOverlayExpanded & writeDomainOverlayExpanded persist per-domain mode in storageLocal', async () => {
    const { OVERLAY_MODE_STORAGE_KEY, readDomainOverlayExpanded, writeDomainOverlayExpanded } =
      overlayApi;

    const storageLocal = createMemoryStorage();
    expect(
      await readDomainOverlayExpanded({
        domain: 'philibertnet.com',
        defaultExpanded: true,
        storageLocal,
      })
    ).toBe(true);

    await writeDomainOverlayExpanded({
      domain: 'philibertnet.com',
      expanded: false,
      storageLocal,
    });
    await writeDomainOverlayExpanded({
      domain: 'boardgamearena.com',
      expanded: true,
      storageLocal,
    });

    expect(storageLocal.store[OVERLAY_MODE_STORAGE_KEY]).toEqual({
      'philibertnet.com': 'compact',
      'boardgamearena.com': 'expanded',
    });
    expect(
      await readDomainOverlayExpanded({
        domain: 'philibertnet.com',
        defaultExpanded: true,
        storageLocal,
      })
    ).toBe(false);
    expect(
      await readDomainOverlayExpanded({
        domain: 'boardgamearena.com',
        defaultExpanded: false,
        storageLocal,
      })
    ).toBe(true);
  });

  test('createOverlayHost renders unified Prototype B controls (−, ×, pill expand) for inline retail and persists toggle', async () => {
    const { createOverlayHost, buildOverlayShellHtml, OVERLAY_MODE_STORAGE_KEY } = overlayApi;
    document.body.innerHTML =
      '<div class="product-infos"><h1 class="product-title">Catan</h1></div>';
    const storageLocal = createMemoryStorage();
    const storageSession = createMemoryStorage();

    const { overlay, overlayRoot } = createOverlayHost({
      doc: document,
      cssFiles: [],
      dismissKey: 'bgmOverlayDismissed:https://www.philibertnet.com/catan',
      storageSession,
      storageLocal,
      hostname: 'www.philibertnet.com',
      initialExpanded: true,
      innerHtml: buildOverlayShellHtml({
        brandUrl: 'https://boardgamematcher.com/',
        title: 'Catan',
        showLoading: false,
      }),
    });

    // Inline retail defaults to expanded with unified header (− & ×) and no legacy .bgm-inline-dismiss
    expect(overlay.classList.contains('bgm-overlay-inline')).toBe(true);
    expect(overlay.classList.contains('bgm-overlay-expanded')).toBe(true);
    expect(overlayRoot.querySelector('.bgm-inline-dismiss')).toBeNull();

    const collapseBtn = overlayRoot.querySelector('.bgm-overlay-collapse');
    const pillBtn = overlayRoot.querySelector('.bgm-floating-pill');
    const pillExpandBtn = overlayRoot.querySelector('.bgm-pill-expand');
    const headerDismissBtn = overlayRoot.querySelector('.bgm-overlay-header .bgm-overlay-dismiss');
    const pillDismissBtn = overlayRoot.querySelector('.bgm-floating-pill-dismiss');

    expect(collapseBtn).not.toBeNull();
    expect(pillBtn).not.toBeNull();
    expect(pillExpandBtn).not.toBeNull();
    expect(headerDismissBtn).not.toBeNull();
    expect(pillDismissBtn).not.toBeNull();
    expect(collapseBtn.getAttribute('aria-expanded')).toBe('true');
    expect(pillBtn.getAttribute('aria-expanded')).toBe('true');
    expect(pillExpandBtn.getAttribute('aria-expanded')).toBe('true');

    // Click − collapses to compact pill and persists domain choice
    collapseBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(overlay.classList.contains('bgm-overlay-expanded')).toBe(false);
    expect(collapseBtn.getAttribute('aria-expanded')).toBe('false');
    expect(pillBtn.getAttribute('aria-expanded')).toBe('false');
    expect(pillExpandBtn.getAttribute('aria-expanded')).toBe('false');
    expect(storageLocal.store[OVERLAY_MODE_STORAGE_KEY]).toEqual({
      'philibertnet.com': 'compact',
    });

    // Click explicit Déplier button re-expands and persists expanded
    pillExpandBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(overlay.classList.contains('bgm-overlay-expanded')).toBe(true);
    expect(pillBtn.getAttribute('aria-expanded')).toBe('true');
    expect(storageLocal.store[OVERLAY_MODE_STORAGE_KEY]).toEqual({
      'philibertnet.com': 'expanded',
    });

    // Collapse again, then click × on compact pill to dismiss for session
    collapseBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    pillDismissBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(overlay.classList.contains('bgm-hidden')).toBe(true);
    expect(storageSession.store['bgmOverlayDismissed:https://www.philibertnet.com/catan']).toBe(
      true
    );
  });

  test('updateOverlayPillMeta renders 5-star rating + collection status and Escape collapses without destroying', () => {
    const { createOverlayHost, buildOverlayShellHtml, updateOverlayPillMeta, BGA_ADAPTER } =
      overlayApi;

    // 1. Floating BGA defaults to compact, Escape collapses when expanded and restores focus to pill
    document.body.innerHTML = '<div class="game_panel_header"><a id="game_name">Ark Nova</a></div>';
    const bgaHost = createOverlayHost({
      doc: document,
      cssFiles: [],
      dismissKey: 'bgmOverlayDismissed:https://boardgamearena.com/gamepanel?game=arknova',
      storageSession: createMemoryStorage(),
      storageLocal: createMemoryStorage(),
      activeAdapter: BGA_ADAPTER,
      hostname: 'boardgamearena.com',
      innerHtml: buildOverlayShellHtml({
        brandUrl: 'https://boardgamematcher.com/',
        title: 'Ark Nova',
        showLoading: false,
      }),
    });

    expect(bgaHost.overlay.classList.contains('bgm-overlay-badge-mode')).toBe(true);
    expect(bgaHost.overlay.classList.contains('bgm-overlay-expanded')).toBe(false);

    updateOverlayPillMeta(bgaHost.overlayRoot, {
      game: { id: 342942, name: 'Ark Nova', slug: 'ark-nova', display_rating: 8.6 },
      collectionTypes: ['wanttoplay'],
    });
    expect(bgaHost.overlayRoot.querySelector('.bgm-floating-pill-label').textContent).toBe('★ 4.3');
    const colEl = bgaHost.overlayRoot.querySelector('.bgm-pill-collection');
    expect(colEl.hidden).toBe(false);
    expect(colEl.textContent).toContain('To play');

    // Expand via pill click, then press Escape on collapse button -> collapses without dismissing
    bgaHost.overlayRoot.querySelector('.bgm-floating-pill').click();
    expect(bgaHost.overlay.classList.contains('bgm-overlay-expanded')).toBe(true);
    expect(bgaHost.overlayRoot.activeElement).toBe(
      bgaHost.overlayRoot.querySelector('.bgm-overlay-collapse')
    );

    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    bgaHost.overlayRoot.querySelector('.bgm-overlay-collapse').dispatchEvent(escEvent);
    expect(bgaHost.overlay.classList.contains('bgm-overlay-expanded')).toBe(false);
    expect(bgaHost.overlay.classList.contains('bgm-hidden')).toBe(false);
    expect(bgaHost.overlayRoot.activeElement).toBe(
      bgaHost.overlayRoot.querySelector('.bgm-floating-pill')
    );

    // Second Escape on compact floating pill dismisses
    bgaHost.overlayRoot
      .querySelector('.bgm-floating-pill')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(bgaHost.overlay.classList.contains('bgm-hidden')).toBe(true);
    bgaHost.overlay.remove();

    // Outside click collapses BGA floating badge, but does NOT collapse floating retail fallback
    document.body.innerHTML = '<main>Shop fallback</main>';
    const floatingRetail = createOverlayHost({
      doc: document,
      cssFiles: [],
      dismissKey: 'bgmOverlayDismissed:https://example-shop.com/catan',
      storageSession: createMemoryStorage(),
      storageLocal: createMemoryStorage(),
      hostname: 'example-shop.com',
      innerHtml: buildOverlayShellHtml({
        brandUrl: 'https://boardgamematcher.com/',
        title: 'Catan',
        showLoading: false,
      }),
    });
    expect(floatingRetail.overlay.classList.contains('bgm-overlay-badge-mode')).toBe(true);
    expect(floatingRetail.overlay.classList.contains('bgm-overlay-expanded')).toBe(true);
    document.body.click();
    expect(floatingRetail.overlay.classList.contains('bgm-overlay-expanded')).toBe(true);

    // Clear collectionTypes -> hides collection badge
    updateOverlayPillMeta(bgaHost.overlayRoot, {
      game: { id: 342942, name: 'Ark Nova', slug: 'ark-nova', display_rating: 8.6 },
      collectionTypes: [],
    });
    expect(colEl.hidden).toBe(true);

    // Own fallback when wanttoplay is absent
    updateOverlayPillMeta(bgaHost.overlayRoot, {
      game: { id: 342942, name: 'Ark Nova', slug: 'ark-nova', display_rating: 8.6 },
      collectionTypes: ['own'],
    });
    expect(colEl.hidden).toBe(false);
    expect(colEl.textContent).toContain('Own');
  });

  test('createAmazonOverlayController respects persisted compact/expanded mode per domain and keeps 5-star rating interactive', async () => {
    const { createAmazonOverlayController, OVERLAY_MODE_STORAGE_KEY } = overlayApi;
    const BUILT_IN_PROFILES = JSON.parse(
      require('node:fs').readFileSync(
        require('node:path').resolve(__dirname, '../patterns/built-in.json'),
        'utf8'
      )
    ).profiles;
    const AMAZON_PDP_PROFILE = BUILT_IN_PROFILES.find((p) => p.name === 'Amazon Product Page');

    document.body.innerHTML = `
      <div id="wayfinding-breadcrumbs_feature_div"><ul><li><a>Jeux de société</a></li></ul></div>
      <div id="title_feature_div"><h1 id="productTitle">Azul</h1></div>
    `;
    const storageLocal = createMemoryStorage({
      [OVERLAY_MODE_STORAGE_KEY]: { 'amazon.fr': 'compact' },
    });
    const storageSession = createMemoryStorage();
    const sent = [];

    const ctrl = createAmazonOverlayController({
      doc: document,
      url: 'https://www.amazon.fr/dp/B07FCLL8JB',
      hostname: 'amazon.fr',
      profile: AMAZON_PDP_PROFILE,
      storageLocal,
      storageSession,
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg.action === 'resolveGameOverlay') {
          return {
            game: { id: '1', name: 'Azul', slug: 'azul', display_rating: 3.9, users_rated: 90000 },
            collectionTypes: ['wanttoplay'],
            userRating: 4,
          };
        }
        return { success: true };
      },
      debounceMs: 0,
    });

    const res = await ctrl.evaluate();
    expect(res.status).toBe('matched');
    const overlay = document.getElementById('bgm-overlay');
    expect(overlay).not.toBeNull();
    // Respects stored compact mode on amazon.fr
    expect(overlay.classList.contains('bgm-overlay-expanded')).toBe(false);
    expect(overlay.shadowRoot.querySelector('.bgm-floating-pill-label').textContent).toBe('★ 3.9');
    expect(overlay.shadowRoot.querySelector('.bgm-pill-collection').textContent).toContain(
      'To play'
    );

    // Click Déplier -> expands, persists expanded, 5-star rating buttons remain interactive
    overlay.shadowRoot.querySelector('.bgm-pill-expand').click();
    await new Promise((r) => setTimeout(r, 10));
    expect(overlay.classList.contains('bgm-overlay-expanded')).toBe(true);
    expect(storageLocal.store[OVERLAY_MODE_STORAGE_KEY]['amazon.fr']).toBe('expanded');
    expect(overlay.shadowRoot.querySelectorAll('.bgm-my-star')).toHaveLength(5);

    // Click − -> collapses back to compact pill
    overlay.shadowRoot.querySelector('.bgm-overlay-collapse').click();
    await new Promise((r) => setTimeout(r, 10));
    expect(overlay.classList.contains('bgm-overlay-expanded')).toBe(false);
    expect(storageLocal.store[OVERLAY_MODE_STORAGE_KEY]['amazon.fr']).toBe('compact');

    ctrl.disconnect();
  });

  test('BGM-1911 compact pill exposes a Site link with overlay-pill UTM once the game is known', () => {
    const root = document.createElement('div');
    root.innerHTML = overlayApi.buildOverlayShellHtml({ title: 'Toy Battle' });
    const site = root.querySelector('.bgm-pill-site');
    expect(site).not.toBeNull();
    expect(site.hidden).toBe(true);

    overlayApi.updateOverlayPillMeta(root, { game: { slug: 'toy-battle', name: 'Toy Battle' } });
    expect(site.hidden).toBe(false);
    expect(site.href).toContain('/game/toy-battle');
    expect(site.href).toContain('utm_content=overlay-pill');
  });
});
