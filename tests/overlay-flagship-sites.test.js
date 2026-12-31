/**
 * @jest-environment jsdom
 */
const { describe, test, expect } = require('@jest/globals');
const BgmGameCard = require('../src/content/bgm-game-card.js');
const {
  BGA_ADAPTER,
  YUCATA_ADAPTER,
  BGG_ADAPTER,
  resolveFlagshipPlacement,
  waitForAdapterDom,
  shouldHideCommunityRating,
  mountOverlayGameCard,
  buildContextHint,
} = require('../src/content/game-overlay.js');

describe('Flagship in-page overlays (BGA, Yucata, Philibert, BGG — BGM-1581)', () => {
  test('BGA_ADAPTER matches apex and regional subdomains without matching lookalike domains', () => {
    expect(BGA_ADAPTER.matchesHost('boardgamearena.com')).toBe(true);
    expect(BGA_ADAPTER.matchesHost('en.boardgamearena.com')).toBe(true);
    expect(BGA_ADAPTER.matchesHost('fr.boardgamearena.com')).toBe(true);
    expect(BGA_ADAPTER.matchesHost('DE.BOARDGAMEARENA.COM')).toBe(true);
    expect(BGA_ADAPTER.matchesHost('evilboardgamearena.com')).toBe(false);
    expect(BGA_ADAPTER.matchesHost('example.com')).toBe(false);
  });

  test('YUCATA_ADAPTER detects GameInfo pages and extracts title cleanly', () => {
    expect(YUCATA_ADAPTER.matchesHost('www.yucata.de')).toBe(true);
    expect(YUCATA_ADAPTER.matchesHost('yucata.de')).toBe(true);
    expect(YUCATA_ADAPTER.matchesHost('example.com')).toBe(false);

    expect(YUCATA_ADAPTER.isProductPage({ pathname: '/en/GameInfo/CastlesOfBurgundy' })).toBe(true);
    expect(YUCATA_ADAPTER.isProductPage({ pathname: '/en/GameHistory' })).toBe(false);

    const doc = document.implementation.createHTMLDocument('Castles of Burgundy - Yucata');
    doc.body.innerHTML = '<div id="content"><h1>The Castles of Burgundy</h1></div>';
    expect(YUCATA_ADAPTER.extractTitle(doc)).toBe('The Castles of Burgundy');
  });

  test('BGG_ADAPTER detects /boardgame/<id> pages and extracts bggId + title', () => {
    expect(BGG_ADAPTER.matchesHost('boardgamegeek.com')).toBe(true);
    expect(BGG_ADAPTER.matchesHost('www.boardgamegeek.com')).toBe(true);
    expect(BGG_ADAPTER.isProductPage({ pathname: '/boardgame/266192/wingspan' })).toBe(true);
    expect(BGG_ADAPTER.isProductPage({ pathname: '/browse/boardgame' })).toBe(false);
    expect(BGG_ADAPTER.extractBggId({ pathname: '/boardgame/266192/wingspan' })).toBe(266192);

    const doc = document.implementation.createHTMLDocument('Wingspan | Board Game | BoardGameGeek');
    doc.body.innerHTML = '<div class="game-header-title-info"><h1><a>Wingspan</a></h1></div>';
    expect(BGG_ADAPTER.extractTitle(doc)).toBe('Wingspan');
  });

  test('resolveFlagshipPlacement uses floating badge on BGA, in-flow when anchor exists on BGG/Yucata, and body fallback otherwise', () => {
    const docBga = document.implementation.createHTMLDocument('BGA');
    docBga.body.innerHTML = '<div class="game_panel_header">Header</div>';
    const bgaPos = resolveFlagshipPlacement(docBga, BGA_ADAPTER, null);
    expect(bgaPos.isInline).toBe(false);
    expect(bgaPos.anchor).toBe(docBga.body);

    const docInline = document.implementation.createHTMLDocument('BGG');
    docInline.body.innerHTML = '<div class="game-header-body">Header</div>';
    const inlinePos = resolveFlagshipPlacement(docInline, BGG_ADAPTER, null);
    expect(inlinePos.isInline).toBe(true);
    expect(inlinePos.position).toBe('afterend');
    expect(inlinePos.anchor.className).toBe('game-header-body');

    const docFallback = document.implementation.createHTMLDocument('Empty');
    docFallback.body.innerHTML = '<div>No anchor here</div>';
    const fallbackPos = resolveFlagshipPlacement(docFallback, BGG_ADAPTER, null);
    expect(fallbackPos.isInline).toBe(false);
    expect(fallbackPos.anchor).toBe(docFallback.body);
  });

  test('BgmGameCard with hideWishlist=true omits Wishlist, keeps Want to play, and renders contextHint', () => {
    const container = document.createElement('div');
    BgmGameCard.mount(container, {
      variant: 'overlay',
      game: {
        id: 266192,
        name: 'Wingspan',
        slug: 'wingspan',
        display_rating: 4.1,
        users_rated: 5200,
      },
      collectionTypes: ['wanttoplay'],
      userRating: 4.5,
      hideWishlist: true,
      contextHint: 'Find BGM players for this game',
      sendMessage: jest.fn().mockResolvedValue({ success: true }),
    });

    expect(container.querySelector('[data-type="wishlist"]')).toBeNull();
    expect(
      container.querySelector('[data-type="wanttoplay"]').classList.contains('bgm-active')
    ).toBe(true);
    expect(container.querySelector('.bgm-overlay-context').textContent).toBe(
      'Find BGM players for this game'
    );
    expect(container.querySelector('.bgm-rating-value').textContent).toBe('4.1/5');
  });

  test('buildContextHint returns player hint on BGA/Yucata and online playability or Tabletop only on shops/BGG', () => {
    expect(buildContextHint('bga', {})).toContain('BGM');
    expect(buildContextHint('yucata', {})).toContain('BGM');
    expect(
      buildContextHint('bgg', { digital_platforms: [{ name: 'BGA' }, { name: 'Steam' }] })
    ).toBe('Playable online: BGA, Steam');
    expect(
      buildContextHint('philibertnet.com', { digital_platforms: ['board-game-arena', 'yucata'] })
    ).toBe('Playable online: BGA, Yucata');
    expect(buildContextHint('philibertnet.com', { digital_platforms: [] })).toBe('Tabletop only');
    expect(buildContextHint('bgg', {})).toBe('Tabletop only');
  });

  test('waitForAdapterDom resolves once BGG AngularJS anchor appears asynchronously', async () => {
    document.body.innerHTML = '';
    document.title = 'Ark Nova | Board Game | BoardGameGeek';
    let resolved = false;
    const waitPromise = waitForAdapterDom(document, BGG_ADAPTER, 500).then(() => {
      resolved = true;
    });

    await Promise.resolve();
    expect(resolved).toBe(false);

    const header = document.createElement('div');
    header.className = 'game-header-body';
    header.innerHTML = '<div class="game-header-title-info"><h1><a>Ark Nova</a></h1></div>';
    document.body.appendChild(header);

    await waitPromise;
    expect(resolved).toBe(true);
    expect(BGG_ADAPTER.extractTitle(document)).toBe('Ark Nova');
    expect(BGG_ADAPTER.extractBggId({ pathname: '/boardgame/342942/ark-nova' })).toBe(342942);
    const placement = resolveFlagshipPlacement(document, BGG_ADAPTER, null, 'boardgamegeek.com');
    expect(placement.isInline).toBe(true);
    expect(placement.position).toBe('afterend');
    expect(placement.anchor).toBe(header);
  });

  test('BGG_ADAPTER ignores bare BoardGameGeek placeholder title when h1 is not yet rendered', () => {
    const doc = document.implementation.createHTMLDocument('BoardGameGeek');
    expect(BGG_ADAPTER.extractTitle(doc)).toBeNull();
  });

  test('shouldHideCommunityRating is true on boardgamegeek.com and false on shops/BGA', () => {
    expect(shouldHideCommunityRating({ hostname: 'boardgamegeek.com' })).toBe(true);
    expect(shouldHideCommunityRating({ hostname: 'www.boardgamegeek.com' })).toBe(true);
    expect(shouldHideCommunityRating({ activeAdapter: BGG_ADAPTER })).toBe(true);
    expect(shouldHideCommunityRating({ hostname: 'philibertnet.com' })).toBe(false);
    expect(shouldHideCommunityRating({ hostname: 'boardgamearena.com', activeAdapter: BGA_ADAPTER })).toBe(false);
  });

  test('mountOverlayGameCard hides BGG community rating on boardgamegeek.com while keeping BGM rating, To play, platforms, and site link', () => {
    const doc = document.implementation.createHTMLDocument('Ark Nova');
    const overlay = doc.createElement('div');
    overlay.id = 'bgm-overlay';
    overlay.innerHTML = `
      <span class="bgm-floating-pill-label">…</span>
      <a class="bgm-pill-site" hidden></a>
      <span class="bgm-pill-collection" hidden></span>
      <div class="bgm-overlay-loading"></div>
    `;

    mountOverlayGameCard({
      doc,
      overlay,
      overlayRoot: overlay,
      gameData: {
        game: {
          id: 342942,
          name: 'Ark Nova',
          slug: 'ark-nova',
          display_rating: 4.4,
          users_rated: 45000,
          digital_platforms: [{ slug: 'board-game-arena', name: 'BGA' }],
        },
        collectionTypes: ['wanttoplay'],
        userRating: 4.5,
      },
      hostname: 'boardgamegeek.com',
      activeAdapter: BGG_ADAPTER,
      cardApi: BgmGameCard,
      sendMessage: jest.fn().mockResolvedValue({ success: true }),
    });

    // BGG community rating is hidden in both strip and collapsed pill
    expect(overlay.querySelector('.bgm-u-comm')).toBeNull();
    expect(overlay.querySelector('.bgm-strip-comm')).toBeNull();
    expect(overlay.querySelector('.bgm-floating-pill-label').textContent).toBe('Ark Nova');

    // BGM user rating stars, To play action, online platforms, and BGM link are preserved
    expect(overlay.querySelectorAll('.bgm-my-star')).toHaveLength(5);
    expect(overlay.querySelector('.bgm-u-rate-lbl').textContent).toBe('4.5★');
    expect(
      overlay.querySelector('[data-type="wanttoplay"]').classList.contains('bgm-active')
    ).toBe(true);
    expect(overlay.querySelector('.bgm-u-hint').textContent).toContain('BGA');
    expect(overlay.querySelector('.bgm-overlay-open-link').getAttribute('href')).toContain(
      '/game/ark-nova'
    );
  });
});
