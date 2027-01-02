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

const {
  resolveFlagshipPlacement,
  findRetailInlineAnchor,
  extractRetailOverlayPayload,
} = require('../src/content/game-overlay.js');
const { createTooltip, renderGame } = require('../src/content/catalog-badges.js');
const ProfileEngine = require('../src/lib/profile-engine.js');
const builtInProfiles = require('../patterns/built-in.json').profiles;

describe('Secondary retail shops Direction A overlays (BGM-1582)', () => {
  test('findRetailInlineAnchor & resolveFlagshipPlacement place cards in-flow on Amazon, Ludum, Zatu, and Philibert', () => {
    const cases = [
      ['www.amazon.fr', '<div id="title_feature_div"><h1>Wingspan</h1></div>', 'title_feature_div'],
      [
        'www.ludum.fr',
        '<div class="global-price-card"><div class="price-card-top"><div class="product-prices">42€</div></div></div>',
        'global-price-card',
      ],
      [
        'zatu.com',
        '<div class="product__block product__block--price">€43,67</div>',
        'product__block--price',
      ],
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

  test('Ludum PDP anchors after full-width .global-price-card instead of narrow flex .product-prices', () => {
    const doc = document.implementation.createHTMLDocument('Ludum');
    doc.body.innerHTML = `
      <div class="product-info-section">
        <div class="cc-shadow-card"><h1 class="h1">FlipToons</h1></div>
        <div id="backtotopprice" class="global-price-card">
          <div class="cc-shadow-card price-card">
            <div class="price-card-top">
              <div class="price-card-price"><div class="product-prices">17,90 €</div></div>
              <div class="price-card-action"><div class="product-add-to-cart">Ajouter</div></div>
            </div>
          </div>
        </div>
      </div>
    `;
    const placed = resolveFlagshipPlacement(doc, null, { anchor_selector: 'body' }, 'www.ludum.fr');
    expect(placed.isInline).toBe(true);
    expect(placed.position).toBe('afterend');
    expect(placed.anchor.className).toContain('global-price-card');
  });

  test('Zatu Shopify PDP does not abstain when related .product-card items are present', () => {
    const doc = document.implementation.createHTMLDocument('Zatu');
    doc.body.innerHTML = `
      <div class="product__blocks">
        <div class="product__block product__block--title">
          <h1 class="product__title h2">Pandemic (2013)</h1>
        </div>
        <div class="product__block product__block--price">€43,67</div>
      </div>
      <section class="related">
        <div class="product-card"><a class="product-card__title">Ticket to Ride</a></div>
        <div class="product-card"><a class="product-card__title">Catan</a></div>
        <div class="product-card"><a class="product-card__title">Azul</a></div>
      </section>
    `;
    const url = 'https://zatu.com/products/pandemic-2013';
    const profile = ProfileEngine.matchProfile(builtInProfiles, url, {
      requireFeature: 'product_overlay',
    });
    expect(profile?.name).toBe('Zatu Games Product Page');
    const payload = extractRetailOverlayPayload(doc, url, profile, ProfileEngine);
    expect(payload).not.toBeNull();
    expect(payload.title).toContain('Pandemic');
  });

  test('Philibert 2026 prefers center-column .product-top-features over narrow right-column .product-prices', () => {
    const doc = document.implementation.createHTMLDocument('Philibert');
    doc.body.innerHTML = `
      <div class="product-infos">
        <h1 class="product-title">Cozy Stickerville</h1>
        <ul class="product-top-features"><li>1 à 6 joueurs</li></ul>
      </div>
      <div id="price-container" class="product-prices">32,35€</div>
    `;
    const placed = resolveFlagshipPlacement(
      doc,
      null,
      { anchor_selector: 'body' },
      'www.philibertnet.com'
    );
    expect(placed.isInline).toBe(true);
    expect(placed.position).toBe('afterend');
    expect(placed.anchor.className).toContain('product-top-features');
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
