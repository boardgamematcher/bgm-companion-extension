/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach } = require('@jest/globals');

globalThis.pickDisplayRating = (g) =>
  g?.display_rating != null && g.display_rating > 0 ? Number(g.display_rating) / 2 : null;
globalThis.ratingTier = () => 'Excellent';
globalThis.ratingFillPercent = (r) => Math.round(r * 20);
globalThis.formatVoteCount = (n) => (n ? String(n) : '');
globalThis.BgmClient = {
  bgmUrl: (p = '/') => `https://boardgamematcher.com${p}`,
  gameUrl: (slug) => `https://boardgamematcher.com/game/${encodeURIComponent(slug)}`,
};
globalThis.BgmGameCard = require('../src/content/bgm-game-card.js');

const BgmBadge = require('../src/content/bgm-badge.js');

describe('BgmBadge unified Shadow DOM component (BGM-1560)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  test('resolveShopTheme defaults to auto (matches page background), respects dark and follow-system', async () => {
    const lightOs = () => ({ matches: true, addEventListener: () => {} });
    const darkOs = () => ({ matches: false, addEventListener: () => {} });

    expect(
      await BgmBadge.resolveShopTheme({
        storageLocal: { get: async () => ({}) },
        matchMedia: darkOs,
      })
    ).toBe('light');

    expect(
      await BgmBadge.resolveShopTheme({
        storageLocal: { get: async () => ({ shopTheme: 'dark' }) },
        matchMedia: lightOs,
      })
    ).toBe('dark');

    expect(
      await BgmBadge.resolveShopTheme({
        storageLocal: { get: async () => ({ shopTheme: 'follow-system' }) },
        matchMedia: lightOs,
      })
    ).toBe('light');

    expect(
      await BgmBadge.resolveShopTheme({
        storageLocal: { get: async () => ({ shopTheme: 'follow-system' }) },
        matchMedia: darkOs,
      })
    ).toBe('dark');
  });

  test('buildShadowTokensCss maps :root to :host and exposes theme-invariant brand tokens while preserving .light overrides', () => {
    const input =
      ':root {\n  --bgm-bg-base: #14181c;\n  --bgm-bg-surface: #1b2028;\n  --bgm-amber: #f5a623;\n  --bgm-amber-on-btn: #0e1114;\n}\n.light {\n  --bgm-bg-base: #eae7e1;\n  --bgm-bg-surface: #ffffff;\n}\n';
    const out = BgmBadge.buildShadowTokensCss(input);
    expect(out).toContain(':host {');
    expect(out).not.toMatch(/(?:^|\n):root\s*\{/);
    expect(out).toContain('--bgm-brand-bg: #14181c;');
    expect(out).toContain('--bgm-brand-amber: #f5a623;');
    expect(out).toContain('--bgm-brand-on-amber: #0e1114;');
    expect(out).toContain('.light {');
  });

  test('compact badge renders Prototype B two-tone pill [BGM] ★ X.X when game has rating, and compact [BGM] when rating is null (BGM-1882)', () => {
    const ratedHost = BgmBadge.createCompactBadge({
      gameName: 'Wingspan',
      game: { id: 1, name: 'Wingspan', slug: 'wingspan', display_rating: 8.8 },
      cssTexts: [''],
    });
    const ratedBtn = ratedHost.shadowRoot.querySelector('.bgm-cat-badge');
    expect(ratedBtn.querySelector('.bgm-cat-badge-logo')?.textContent).toBe('BGM');
    expect(ratedBtn.querySelector('.bgm-cat-badge-score')?.textContent).toBe('★ 4.4');
    expect(ratedBtn.classList.contains('bgm-cat-badge--compact-only')).toBe(false);
    expect(ratedBtn.getAttribute('aria-label')).toBe('BoardGameMatcher: Wingspan — ★ 4.4/5');

    const unratedHost = BgmBadge.createCompactBadge({
      gameName: 'Mystery Game',
      game: { id: 2, name: 'Mystery Game', slug: 'mystery-game', display_rating: null },
      cssTexts: [''],
    });
    const unratedBtn = unratedHost.shadowRoot.querySelector('.bgm-cat-badge');
    expect(unratedBtn.querySelector('.bgm-cat-badge-logo')?.textContent).toBe('BGM');
    expect(unratedBtn.querySelector('.bgm-cat-badge-score')).toBeNull();
    expect(unratedBtn.classList.contains('bgm-cat-badge--compact-only')).toBe(true);
    expect(unratedBtn.getAttribute('aria-label')).toBe('BoardGameMatcher: Mystery Game');
  });

  test('compact badge mounts in open Shadow DOM with configurable corner and live theme updates', async () => {
    const listeners = [];
    const storageData = {};
    const controller = BgmBadge.createThemeController({
      storageLocal: { get: async () => ({ ...storageData }) },
      storageChanged: { addListener: (fn) => listeners.push(fn) },
      matchMedia: () => ({ matches: true, addEventListener: () => {} }),
    });
    await controller.ready;

    const host = BgmBadge.createCompactBadge({
      gameName: 'Ark Nova',
      badgeCorner: 'bottom-left',
      themeController: controller,
      cssTexts: [':host { --bgm-amber: #f5a623; }'],
    });
    document.body.appendChild(host);

    expect(host.shadowRoot).not.toBeNull();
    expect(host.shadowRoot.mode).toBe('open');
    expect(host.dataset.bgmCorner).toBe('bottom-left');

    const root = host.shadowRoot.querySelector('.bgm-shadow-root');
    expect(root.classList.contains('light')).toBe(true);
    const btn = root.querySelector('.bgm-cat-badge');
    expect(btn).not.toBeNull();
    expect(btn.getAttribute('aria-label')).toBe('BoardGameMatcher: Ark Nova');
    expect(btn.getAttribute('aria-haspopup')).toBe('dialog');
    expect(btn.getAttribute('aria-expanded')).toBe('false');

    // Switching to dark removes .light inside ShadowRoot; follow-system on light OS restores it
    for (const fn of listeners) {
      fn({ shopTheme: { oldValue: 'auto', newValue: 'dark' } }, 'local');
    }
    expect(root.classList.contains('light')).toBe(false);
    for (const fn of listeners) {
      fn({ shopTheme: { oldValue: 'dark', newValue: 'follow-system' } }, 'local');
    }
    expect(root.classList.contains('light')).toBe(true);
  });

  test('compact badge invokes focus, blur, click, and keydown callbacks', () => {
    const events = [];
    const host = BgmBadge.createCompactBadge({
      gameName: 'Cascadia',
      cssTexts: [''],
      onFocus: () => events.push('focus'),
      onBlur: () => events.push('blur'),
      onClick: () => events.push('click'),
      onKeyDown: (_h, _b, e) => events.push(`keydown:${e.key}`),
    });
    document.body.appendChild(host);
    const btn = host.shadowRoot.querySelector('.bgm-cat-badge');
    btn.dispatchEvent(new FocusEvent('focus'));
    btn.click();
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    btn.dispatchEvent(new FocusEvent('blur'));
    expect(events).toEqual(['focus', 'click', 'keydown:Escape', 'blur']);
  });

  test('inline badge renders catalog and wishlist variants inside open Shadow DOM', () => {
    const catalogHost = BgmBadge.createInlineBadge({
      kind: 'catalog',
      game: { id: 1, name: 'Wingspan', slug: 'wingspan', display_rating: 8.2 },
      seeMoreLabel: 'See more on BGM',
      theme: 'dark',
    });
    expect(catalogHost.shadowRoot.mode).toBe('open');
    const strip = catalogHost.shadowRoot.querySelector('.bgm-cat-inline');
    expect(strip).not.toBeNull();
    expect(strip.textContent).toContain('4.1');
    expect(strip.querySelector('.bgm-cat-inline-link').getAttribute('href')).toBe(
      'https://boardgamematcher.com/game/wingspan'
    );

    const wishlistHost = BgmBadge.createInlineBadge({
      kind: 'wishlist',
      href: 'https://boardgamematcher.com/game/catan',
      label: '✓ On your wishlist',
      theme: 'dark',
    });
    expect(wishlistHost.shadowRoot.mode).toBe('open');
    const anchor = wishlistHost.shadowRoot.querySelector('.bgm-wishlist-badge');
    expect(anchor).not.toBeNull();
    expect(anchor.getAttribute('href')).toBe('https://boardgamematcher.com/game/catan');
    expect(anchor.textContent).toContain('✓ On your wishlist');
    expect(wishlistHost.shadowRoot.querySelector('.bgm-cat-inline-mode-btn')).toBeNull();
  });

  test('catalog inline badge renders monochrome switch-to-badge button and triggers onSwitchToBadge on click (BGM-1910)', () => {
    const onSwitchToBadge = jest.fn();
    const host = BgmBadge.createInlineBadge({
      kind: 'catalog',
      game: { id: 1, name: 'Wingspan', slug: 'wingspan', display_rating: 8.2 },
      seeMoreLabel: 'See more on BGM',
      switchToBadgeLabel: 'Switch back to compact badge (details on hover)',
      onSwitchToBadge,
      theme: 'dark',
    });

    const btn = host.shadowRoot.querySelector('.bgm-cat-inline-mode-btn');
    expect(btn).not.toBeNull();
    expect(btn.getAttribute('type')).toBe('button');
    expect(btn.getAttribute('title')).toBe('Switch back to compact badge (details on hover)');
    expect(btn.getAttribute('aria-label')).toBe('Switch back to compact badge (details on hover)');
    expect(btn.querySelector('svg')).not.toBeNull();

    btn.click();
    expect(onSwitchToBadge).toHaveBeenCalledTimes(1);
  });

  test('detail surface mounts BgmGameCard inside open Shadow DOM', () => {
    const host = BgmBadge.createDetailSurface({
      id: 'bgm-overlay',
      theme: 'dark',
      innerHtml: '<div class="bgm-overlay-content"></div>',
    });
    document.body.appendChild(host);

    expect(host.shadowRoot.mode).toBe('open');
    const slot = host.shadowRoot.querySelector('.bgm-overlay-content');
    BgmGameCard.mount(slot, {
      variant: 'overlay',
      game: { id: 42, name: 'Ark Nova', slug: 'ark-nova', display_rating: 8.0 },
      collectionTypes: ['own'],
      userRating: 4,
      hasCover: true,
      sendMessage: jest.fn(),
    });

    expect(host.shadowRoot.querySelector('.bgm-overlay-game-name').textContent).toBe('Ark Nova');
    expect(
      host.shadowRoot.querySelector('.bgm-collection-pill[data-type="own"].bgm-active')
    ).not.toBeNull();
  });

  test('compact badge still applies full bgm-tokens.css + bgm-badge.css when getShadowCss IPC returns empty or fails (BGM-2019)', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { cssFiles, ready } = BgmBadge.prepare(['src/content/catalog-badges.css'], {
        sendMessage: async () => ({ css: {} }),
        fetchImpl: async () => ({ ok: false }),
        getURL: (p) => `chrome-extension://test/${p}`,
        storageLocal: { get: async () => ({}) },
      });
      await ready;

      const host = BgmBadge.createCompactBadge({
        gameName: 'Skyjo Extension',
        game: { id: 183380, name: 'Skyjo Extension', slug: 'skyjo-extension', display_rating: 7.2 },
        cssFiles,
      });
      document.body.appendChild(host);

      const styleTags = [...host.shadowRoot.querySelectorAll('style')];
      const combinedCss = styleTags.map((s) => s.textContent).join('\n');
      expect(combinedCss).toContain(':host(.bgm-badge-host--compact)');
      expect(combinedCss).toContain('.bgm-cat-badge');
      expect(combinedCss).toContain('appearance: none');
      expect(combinedCss).toContain('--bgm-amber:');
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('mountShadow marks hosts non-:empty so host-page div:empty { display: none } cannot hide tooltips or overlays (BGM-2026)', () => {
    const surface = BgmBadge.createDetailSurface({
      id: 'bgm-cat-tooltip',
      innerHtml: '<div class="bgm-ct-body">Pandemic</div>',
    });
    document.body.appendChild(surface);
    expect(surface.matches(':empty')).toBe(false);
    expect(surface.textContent).toBe('');
  });
});
