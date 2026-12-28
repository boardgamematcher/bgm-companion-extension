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

  test('resolveFlagshipPlacement injects in-flow when anchor exists and falls back to floating body otherwise', () => {
    const docInline = document.implementation.createHTMLDocument('BGA');
    docInline.body.innerHTML = '<div class="game_panel_header">Header</div>';
    const inlinePos = resolveFlagshipPlacement(docInline, BGA_ADAPTER, null);
    expect(inlinePos.isInline).toBe(true);
    expect(inlinePos.position).toBe('afterend');
    expect(inlinePos.anchor.className).toBe('game_panel_header');

    const docFallback = document.implementation.createHTMLDocument('Empty');
    docFallback.body.innerHTML = '<div>No anchor here</div>';
    const fallbackPos = resolveFlagshipPlacement(docFallback, BGA_ADAPTER, null);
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
});
