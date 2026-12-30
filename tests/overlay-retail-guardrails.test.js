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

const {
  extractRetailOverlayPayload,
  evaluateRetailOverlay,
} = require('../src/content/game-overlay.js');

function buildHtmlDoc(html, title = 'Shop') {
  const doc = document.implementation.createHTMLDocument(title);
  doc.body.innerHTML = html;
  return doc;
}

describe('Retail overlay guardrails against editorial/multi-card false positives (BGM-1874)', () => {
  const philibertPdpProfile = BUILT_IN_PROFILES.find((p) => p.name === 'Philibert Product Page');

  beforeEach(() => {
    document.body.innerHTML = '';
    BgmBadge.prepare = () => ({
      cssFiles: [],
      themeController: { register: () => {}, apply: () => {} },
      ready: Promise.resolve(),
    });
  });

  test('extractRetailOverlayPayload returns null on Philibert /fr/awards/3-as-d-or even under stale PDP profile', () => {
    const awardsUrl = 'https://www.philibertnet.com/fr/awards/3-as-d-or';

    // Case A: no body#product and no #center_column (card_selector must not be stripped)
    const docWithoutCenter = buildHtmlDoc(`
      <h1>As d'Or</h1>
      <div class="product-card"><a class="product-card__title">Toy Battle</a></div>
      <div class="product-card"><a class="product-card__title">L'île des Mookies</a></div>
      <div class="product-card"><a class="product-card__title">Zenith</a></div>
      <div class="product-card"><a class="product-card__title">Civolution</a></div>
    `);
    expect(extractRetailOverlayPayload(docWithoutCenter, awardsUrl, philibertPdpProfile)).toBeNull();

    // Case B: #center_column wrapper exists on editorial multi-card page, but no product inline anchor
    const docWithCenter = buildHtmlDoc(`
      <div id="center_column">
        <h1>As d'Or</h1>
        <div class="product-card"><a class="product-card__title">Toy Battle</a></div>
        <div class="product-card"><a class="product-card__title">L'île des Mookies</a></div>
        <div class="product-card"><a class="product-card__title">Zenith</a></div>
        <div class="product-card"><a class="product-card__title">Civolution</a></div>
      </div>
    `);
    expect(extractRetailOverlayPayload(docWithCenter, awardsUrl, philibertPdpProfile)).toBeNull();

    // Case C: any profile with card_selector (e.g. Ludiprix #main) must not strip card_selector
    const ludiprixProfile = BUILT_IN_PROFILES.find((p) => p.name === 'Ludiprix Product Page');
    const docWithoutMain = buildHtmlDoc('<h1>News Ludiprix</h1>');
    expect(
      extractRetailOverlayPayload(docWithoutMain, 'https://ludiprix.fr/item/show/1', ludiprixProfile)
    ).toBeNull();
  });

  test('extractRetailOverlayPayload preserves real Philibert PDP even when related product cards exist', () => {
    const pdpUrl = 'https://www.philibertnet.com/fr/asmodee/12345-catan.html';
    const doc = buildHtmlDoc(`
      <h1 class="product-title">Catan</h1>
      <div class="product-prices"><span class="price">29,90 €</span></div>
      <div class="product-card"><a class="product-card__title">Catan : Extension 5-6 joueurs</a></div>
      <div class="product-card"><a class="product-card__title">Catan : Marins</a></div>
    `);
    doc.body.id = 'product';
    const payload = extractRetailOverlayPayload(doc, pdpUrl, philibertPdpProfile);
    expect(payload).toMatchObject({ title: 'Catan', externalId: '12345' });
  });

  test('evaluateRetailOverlay suppresses floating "Game not found" when no inline product anchor is present', async () => {
    const espritJeuProfile = BUILT_IN_PROFILES.find((p) => p.name === 'Esprit Jeu Product Page');
    document.body.innerHTML = '<h1>Conditions générales de vente</h1>';

    let seenDuringResolve = 'unset';
    const result = await evaluateRetailOverlay({
      doc: document,
      url: 'https://www.espritjeu.com/conditions-generales.html',
      hostname: 'espritjeu.com',
      profile: espritJeuProfile,
      sendMessage: async () => {
        seenDuringResolve = document.getElementById('bgm-overlay');
        return { error: 'no_game' };
      },
    });

    expect(seenDuringResolve).toBeNull();
    expect(result.status).toBe('not_found_suppressed');
    expect(document.getElementById('bgm-overlay')).toBeNull();
  });

  test('evaluateRetailOverlay suppresses "Game not found" when multiple product cards are present', async () => {
    const zatuProfile = BUILT_IN_PROFILES.find((p) => p.name === 'Zatu Games Product Page');
    document.body.innerHTML = `
      <h1 class="page-title">As d'Or Selection</h1>
      <div class="product-card">Toy Battle</div>
      <div class="product-card">Zenith</div>
      <div class="product-card">Civolution</div>
    `;

    let seenDuringResolve = 'unset';
    const result = await evaluateRetailOverlay({
      doc: document,
      url: 'https://zatu.com/en-fr/products/as-dor-selection',
      hostname: 'zatu.com',
      profile: zatuProfile,
      sendMessage: async () => {
        seenDuringResolve = document.getElementById('bgm-overlay');
        return { error: 'not_found' };
      },
    });

    expect(seenDuringResolve).toBeNull();
    expect(result.status).toBe('not_found_suppressed');
    expect(document.getElementById('bgm-overlay')).toBeNull();
  });

  test('evaluateRetailOverlay still renders inline error on confirmed single-product inline page and renders floating card on genuine match', async () => {
    // 1. Confirmed inline Philibert PDP with <2 product cards and missing game -> inline error allowed
    document.body.id = 'product';
    document.body.innerHTML = `
      <h1 class="product-title">Unlisted Indie Game</h1>
      <div class="product-prices"><span class="price">25 €</span></div>
    `;
    const inlineErrRes = await evaluateRetailOverlay({
      doc: document,
      url: 'https://www.philibertnet.com/fr/indie/99999-unlisted.html',
      hostname: 'philibertnet.com',
      profile: philibertPdpProfile,
      sendMessage: async () => ({ error: 'no_game' }),
    });
    expect(inlineErrRes.status).toBe('error');
    const inlineOverlay = document.getElementById('bgm-overlay');
    expect(inlineOverlay).not.toBeNull();
    expect(inlineOverlay.classList.contains('bgm-overlay-inline')).toBe(true);
    expect(inlineOverlay.shadowRoot.querySelector('.bgm-overlay-error')).not.toBeNull();

    // 2. Floating retail PDP (no inline anchor) WITH a valid BGM match -> renders card cleanly
    document.body.removeAttribute('id');
    document.body.innerHTML = '<h1>Catan</h1>';
    const parkageProfile = BUILT_IN_PROFILES.find((p) => p.name === 'Parkage Product Page');
    const matchedRes = await evaluateRetailOverlay({
      doc: document,
      url: 'https://www.parkage.com/fr/12345-catan',
      hostname: 'parkage.com',
      profile: parkageProfile,
      sendMessage: async () => ({
        game: { id: 13, name: 'Catan', slug: 'catan', display_rating: 3.6, users_rated: 1000 },
        collectionTypes: [],
        userRating: null,
      }),
    });
    expect(matchedRes.status).toBe('matched');
    const matchedOverlay = document.getElementById('bgm-overlay');
    expect(matchedOverlay).not.toBeNull();
    expect(matchedOverlay.shadowRoot.querySelector('.bgm-strip-card')).not.toBeNull();
  });
});
