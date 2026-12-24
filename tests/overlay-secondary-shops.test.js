/**
 * @jest-environment jsdom
 */
const { describe, test, expect } = require('@jest/globals');

globalThis.pickDisplayRating = (g) =>
  g?.display_rating != null && g.display_rating > 0
    ? Number(g.display_rating) > 5
      ? Number(g.display_rating) / 2
      : Number(g.display_rating)
    : null;
globalThis.BgmClient = {
  gameUrl: (slug) => `https://boardgamematcher.com/game/${encodeURIComponent(slug)}`,
};
globalThis.BgmGameCard = require('../src/content/bgm-game-card.js');
globalThis.BgmBadge = require('../src/content/bgm-badge.js');

const { resolveFlagshipPlacement, findRetailInlineAnchor } = require('../src/content/game-overlay.js');
const { createTooltip, renderGame } = require('../src/content/catalog-badges.js');

describe('Secondary retail shops Direction A overlays (BGM-1582)', () => {
  test('findRetailInlineAnchor & resolveFlagshipPlacement place cards in-flow on Amazon, Ludum, Zatu, and Philibert', () => {
    const cases = [
      ['www.amazon.fr', '<div id="title_feature_div"><h1>Wingspan</h1></div>', 'title_feature_div'],
      ['www.ludum.fr', '<div class="product-prices">42€</div>', 'product-prices'],
      ['www.board-game.co.uk', '<div class="product-info-price">£39</div>', 'product-info-price'],
      ['www.philibertnet.com', '<div id="buy_block">Acheter</div>', 'buy_block'],
    ];

    for (const [host, html, expectedMarker] of cases) {
      const doc = document.implementation.createHTMLDocument(host);
      doc.body.innerHTML = html;
      const anchor = findRetailInlineAnchor(doc, host);
      expect(anchor).not.toBeNull();
      const placed = resolveFlagshipPlacement(doc, null, { anchor_selector: 'body' }, host);
      expect(placed.isInline).toBe(true);
      expect(placed.position).toBe('afterend');
      expect(placed.anchor.id || placed.anchor.className).toContain(expectedMarker);
    }
  });

  test('falls back to floating bottom-right when secondary shop has no matching inline anchor', () => {
    const doc = document.implementation.createHTMLDocument('Amazon');
    doc.body.innerHTML = '<main>No known anchor</main>';
    const placed = resolveFlagshipPlacement(doc, null, { anchor_selector: 'body' }, 'amazon.de');
    expect(placed.isInline).toBe(false);
    expect(placed.anchor).toBe(doc.body);
  });

  test('catalog-badges renderGame hides Wishlist and preserves Want to play + 5-star rating', () => {
    const tooltip = createTooltip();
    renderGame(tooltip, {
      game: { id: 99, name: 'Heat: Pedal to the Metal', slug: 'heat', display_rating: 4.3 },
      collectionTypes: ['wanttoplay'],
      userRating: 4.5,
      hasCover: false,
    });

    const root = tooltip.shadowRoot;
    expect(root.querySelector('[data-type="wishlist"]')).toBeNull();
    expect(root.querySelector('[data-type="wanttoplay"]').classList.contains('bgm-active')).toBe(
      true
    );
    expect(root.querySelector('.bgm-u-comm').textContent).toContain('4.3');
    expect(root.querySelector('.bgm-u-title').textContent).toBe('Heat: Pedal to the Metal');
  });
});
