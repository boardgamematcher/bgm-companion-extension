const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { describe, test, expect, beforeEach } = require('@jest/globals');

const BgmGameCard = require('../src/content/bgm-game-card.js');
const {
  extractTitleFromProfile,
  extractBggIdFromDoc,
  findProductOverlayProfile,
  resolveInsertTarget,
} = require('../src/content/game-overlay.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const BUILT_IN_PROFILES = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'patterns/built-in.json'), 'utf8')
).profiles;
const MANIFEST = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'manifest.json'), 'utf8'));

function buildDoc(html = '') {
  const doc = document.implementation.createHTMLDocument('Test');
  doc.body.innerHTML = html;
  return doc;
}

function pointerEvent(type, { offsetX, width = 20 } = {}) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true });
  if (typeof offsetX === 'number') {
    Object.defineProperty(ev, 'offsetX', { value: offsetX, configurable: true });
  }
  return { ev, width };
}

function mockStarWidths(container, starClass, width = 20) {
  container.querySelectorAll(`.${starClass}`).forEach((btn) => {
    Object.defineProperty(btn, 'offsetWidth', { value: width, configurable: true });
  });
}

describe('BgmGameCard', () => {
  const sampleGame = {
    id: 42,
    name: 'Ark Nova',
    slug: 'ark-nova',
    display_rating: 7.6, // legacy 0-10 normalized to 3.8
    users_rated: 12345,
  };

  let container;

  beforeEach(() => {
    document.body.innerHTML = '';
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  test('renders overlay variant with display rating, tier, votes, cover, and review link', () => {
    const sendMessage = jest.fn().mockResolvedValue({ success: true });

    BgmGameCard.mount(container, {
      variant: 'overlay',
      game: sampleGame,
      collectionTypes: ['own', 'played'],
      userRating: 3.5,
      hasCover: true,
      showReviewLink: true,
      sendMessage,
    });

    expect(container.querySelector('.bgm-overlay-game-name').textContent).toBe('Ark Nova');
    expect(container.querySelector('.bgm-overlay-cover').dataset.gameId).toBe('42');
    expect(container.querySelector('.bgm-rating-stars').getAttribute('aria-label')).toBe(
      '3.8 out of 5'
    );
    expect(container.querySelector('.bgm-stars-fill').style.width).toBe('76%');
    expect(container.querySelector('.bgm-rating-value').textContent).toBe('3.8/5');
    expect(container.querySelector('.bgm-rating-label').textContent).toBe('Excellent · 12K votes');

    expect(
      container
        .querySelector('.bgm-collection-pill[data-type="own"]')
        .classList.contains('bgm-active')
    ).toBe(true);
    expect(
      container
        .querySelector('.bgm-collection-pill[data-type="played"]')
        .classList.contains('bgm-active')
    ).toBe(true);
    expect(
      container
        .querySelector('.bgm-collection-pill[data-type="wishlist"]')
        .classList.contains('bgm-active')
    ).toBe(false);

    const stars = [...container.querySelectorAll('.bgm-my-star')];
    expect(stars.slice(0, 3).every((s) => s.classList.contains('bgm-my-star-on'))).toBe(true);
    expect(stars[3].classList.contains('bgm-my-star-half')).toBe(true);
    expect(stars[4].classList.contains('bgm-my-star-on')).toBe(false);
    expect(stars[4].classList.contains('bgm-my-star-half')).toBe(false);

    expect(container.querySelector('.bgm-overlay-open-link').href).toBe(
      'https://boardgamematcher.com/game/ark-nova'
    );
    expect(container.querySelector('.bgm-overlay-write-review').href).toBe(
      'https://boardgamematcher.com/game/ark-nova#write-review'
    );
    expect(container.querySelector('.bgm-u-report-btn')).toBeNull();
  });

  test('strip variant shows discreet Wrong game? link only on retail shop surfaces and submits 1-click report', async () => {
    const sendMessage = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({ ok: true, status: 201, data: { status: 'reported' } });

    // 1. Omitted when reportContext is null or non-retail domain (BGA/Yucata/BGG)
    BgmGameCard.mount(container, {
      variant: 'strip',
      game: sampleGame,
      reportContext: null,
      sendMessage,
    });
    expect(container.querySelector('.bgm-u-report-btn')).toBeNull();
    expect(container.querySelector('.bgm-overlay-open-link').textContent).toBe(
      'View on the site ↗'
    );

    BgmGameCard.mount(container, {
      variant: 'strip',
      game: sampleGame,
      reportContext: { shopDomain: 'fr.boardgamearena.com' },
      sendMessage,
    });
    expect(container.querySelector('.bgm-u-report-btn')).toBeNull();

    // Overlay variant also supports reportContext and strips URLs from suggestedTitle
    BgmGameCard.mount(container, {
      variant: 'overlay',
      game: sampleGame,
      reportContext: {
        shopDomain: 'philibertnet.com',
        suggestedTitle: 'Ark Nova https://shop.example/secret',
      },
      sendMessage,
    });
    expect(container.querySelector('.bgm-u-report-btn')).not.toBeNull();

    // 2. Rendered on retail shop surface with pedagogical hint + 1-click report
    BgmGameCard.mount(container, {
      variant: 'strip',
      game: sampleGame,
      reportContext: {
        shopDomain: 'www.amazon.fr',
        externalId: 'B07FCLL8JB',
        gtin14: '00826956610106',
        suggestedTitle: 'Asmodee - Azul',
      },
      sendMessage,
    });

    const row = container.querySelector('.bgm-u-report-row');
    const btn = container.querySelector('.bgm-u-report-btn');
    expect(row).not.toBeNull();
    expect(btn).not.toBeNull();
    expect(container.querySelector('.bgm-u-report-hint').textContent.length).toBeGreaterThan(0);

    // First click fails -> re-enables button cleanly
    btn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(sendMessage).toHaveBeenNthCalledWith(1, {
      action: 'reportWrongGame',
      shopDomain: 'amazon.fr',
      matchedBoardgameId: '42',
      externalId: 'B07FCLL8JB',
      gtin14: '00826956610106',
      reason: 'wrong_game',
      suggestedTitle: 'Asmodee - Azul',
    });
    expect(btn.disabled).toBe(false);

    // Second click succeeds -> shows confirmation
    btn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(container.querySelector('.bgm-u-report-done').textContent).toBe('Reported, thanks!');
    expect(container.querySelector('.bgm-u-report-btn')).toBeNull();
  });

  test('renders tooltip variant and omits rating, cover, and review link when disabled', () => {
    BgmGameCard.mount(container, {
      variant: 'tooltip',
      game: { id: 9, name: 'Line-it', slug: 'line-it', display_rating: 0, users_rated: 0 },
      collectionTypes: ['wishlist'],
      userRating: null,
      hasCover: false,
      showReviewLink: false,
      sendMessage: jest.fn(),
    });

    expect(container.querySelector('.bgm-ct-name').textContent).toBe('Line-it');
    expect(container.querySelector('.bgm-ct-cover')).toBeNull();
    expect(container.querySelector('.bgm-ct-rating')).toBeNull();
    expect(
      container
        .querySelector('.bgm-ct-pill[data-type="wishlist"]')
        .classList.contains('bgm-ct-pill-on')
    ).toBe(true);
    expect(container.querySelector('.bgm-ct-link').href).toBe(
      'https://boardgamematcher.com/game/line-it'
    );
    expect(container.querySelector('.bgm-overlay-write-review')).toBeNull();
  });

  test('collection pill toggle updates active state, clears loading class, and preserves state on error', async () => {
    let resolvePending;
    const sendMessage = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve;
          })
      )
      .mockResolvedValueOnce({ success: false })
      .mockRejectedValueOnce(new Error('network down'));

    BgmGameCard.mount(container, {
      variant: 'overlay',
      game: sampleGame,
      collectionTypes: ['own'],
      userRating: null,
      hasCover: false,
      showReviewLink: false,
      sendMessage,
    });

    const wishlistBtn = container.querySelector('.bgm-collection-pill[data-type="wishlist"]');
    const ownBtn = container.querySelector('.bgm-collection-pill[data-type="own"]');
    expect(ownBtn.getAttribute('aria-pressed')).toBe('true');
    expect(wishlistBtn.getAttribute('aria-pressed')).toBe('false');

    wishlistBtn.click();
    expect(wishlistBtn.classList.contains('bgm-loading')).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith({
      action: 'setCollectionType',
      gameId: 42,
      collectionType: 'wishlist',
      add: true,
    });

    resolvePending({ success: true });
    await new Promise((r) => setTimeout(r, 0));

    expect(wishlistBtn.classList.contains('bgm-loading')).toBe(false);
    expect(wishlistBtn.classList.contains('bgm-active')).toBe(true);
    expect(wishlistBtn.getAttribute('aria-pressed')).toBe('true');

    // Unsuccessful response keeps active state unchanged and removes loading class
    ownBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(ownBtn.classList.contains('bgm-loading')).toBe(false);
    expect(ownBtn.classList.contains('bgm-active')).toBe(true);

    // Rejected promise also removes loading class cleanly
    ownBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(ownBtn.classList.contains('bgm-loading')).toBe(false);
    expect(ownBtn.classList.contains('bgm-active')).toBe(true);
  });

  test('half-star rating supports hover preview, optimistic paint, toggle-off, error rollback, and 401 login redirect', async () => {
    let resolveRating;
    const sendMessage = jest
      .fn()
      // 1st click: 4.5 optimistic -> succeeds
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRating = resolve;
          })
      )
      // 2nd click: same 4.5 -> toggle off -> succeeds
      .mockResolvedValueOnce({ success: true })
      // 3rd click: 3.0 -> server failure 500 -> rollback to 0
      .mockResolvedValueOnce({ success: false, status: 500 })
      // 4th click: 2.5 -> 401 -> rollback to 0 + openTab login redirect
      .mockResolvedValueOnce({ success: false, status: 401 })
      // openTab call
      .mockResolvedValueOnce({ success: true });

    BgmGameCard.mount(container, {
      variant: 'tooltip',
      game: sampleGame,
      collectionTypes: [],
      userRating: 2,
      hasCover: false,
      showReviewLink: false,
      sendMessage,
    });
    mockStarWidths(container, 'bgm-ct-my-star', 20);

    const stars = [...container.querySelectorAll('.bgm-ct-my-star')];

    // Hover left half of star 3 -> previews 2.5
    stars[2].dispatchEvent(pointerEvent('mousemove', { offsetX: 4 }).ev);
    expect(stars[0].classList.contains('bgm-ct-my-star-on')).toBe(true);
    expect(stars[1].classList.contains('bgm-ct-my-star-on')).toBe(true);
    expect(stars[2].classList.contains('bgm-ct-my-star-half')).toBe(true);

    // Mouseleave restores committed rating (2)
    stars[2].dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    expect(stars[1].classList.contains('bgm-ct-my-star-on')).toBe(true);
    expect(stars[2].classList.contains('bgm-ct-my-star-half')).toBe(false);

    // Click left half of star 5 -> optimistic 4.5 before promise resolves
    stars[4].dispatchEvent(pointerEvent('click', { offsetX: 5 }).ev);
    expect(stars[3].classList.contains('bgm-ct-my-star-on')).toBe(true);
    expect(stars[4].classList.contains('bgm-ct-my-star-half')).toBe(true);
    expect(sendMessage).toHaveBeenNthCalledWith(1, {
      action: 'setGameRating',
      gameId: 42,
      rating: 4.5,
    });

    resolveRating({ success: true });
    await new Promise((r) => setTimeout(r, 0));

    // Click same half-star (4.5) again -> toggles off (null)
    stars[4].dispatchEvent(pointerEvent('click', { offsetX: 5 }).ev);
    expect(
      stars.every(
        (s) =>
          !s.classList.contains('bgm-ct-my-star-on') && !s.classList.contains('bgm-ct-my-star-half')
      )
    ).toBe(true);
    expect(sendMessage).toHaveBeenNthCalledWith(2, {
      action: 'setGameRating',
      gameId: 42,
      rating: null,
    });
    await new Promise((r) => setTimeout(r, 0));

    // Click right half of star 3 -> optimistic 3, fails 500 -> rolls back to 0 without openTab
    stars[2].dispatchEvent(pointerEvent('click', { offsetX: 16 }).ev);
    expect(stars[2].classList.contains('bgm-ct-my-star-on')).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(stars[2].classList.contains('bgm-ct-my-star-on')).toBe(false);
    expect(sendMessage).toHaveBeenCalledTimes(3);

    // Click left half of star 3 -> fails 401 -> rolls back to 0 AND opens game page for login
    stars[2].dispatchEvent(pointerEvent('click', { offsetX: 4 }).ev);
    await new Promise((r) => setTimeout(r, 0));
    expect(stars[2].classList.contains('bgm-ct-my-star-half')).toBe(false);
    expect(sendMessage).toHaveBeenNthCalledWith(5, {
      action: 'openTab',
      url: 'https://boardgamematcher.com/game/ark-nova',
    });
  });

  test('keyboard rating selects whole stars (1-5) on Enter/Space and half-stars via ArrowLeft/ArrowRight', async () => {
    const sendMessage = jest.fn().mockResolvedValue({ success: true });

    BgmGameCard.mount(container, {
      variant: 'overlay',
      game: sampleGame,
      collectionTypes: [],
      userRating: null,
      hasCover: false,
      showReviewLink: false,
      sendMessage,
    });
    mockStarWidths(container, 'bgm-my-star', 20);

    const group = container.querySelector('.bgm-my-stars');
    expect(group.getAttribute('aria-label')).toBe('Your rating');

    const stars = [...container.querySelectorAll('.bgm-my-star')];
    expect(stars[3].getAttribute('aria-label')).toBe('4 / 5');

    // Keyboard activation (detail === 0, offsetX === 0, clientX === 0) must submit whole star 4, NOT 3.5
    stars[3].focus();
    const kbClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: 0,
      clientX: 0,
      clientY: 0,
    });
    Object.defineProperty(kbClick, 'offsetX', { value: 0, configurable: true });
    stars[3].dispatchEvent(kbClick);
    await new Promise((r) => setTimeout(r, 0));

    expect(sendMessage).toHaveBeenNthCalledWith(1, {
      action: 'setGameRating',
      gameId: 42,
      rating: 4,
    });

    // ArrowLeft from star 4 (rating 4) previews 3.5, then keyboard click submits 3.5
    stars[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(stars[2].classList.contains('bgm-my-star-on')).toBe(true);
    expect(stars[3].classList.contains('bgm-my-star-half')).toBe(true);

    const kbHalfClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: 0,
      clientX: 0,
      clientY: 0,
    });
    Object.defineProperty(kbHalfClick, 'offsetX', { value: 0, configurable: true });
    stars[3].dispatchEvent(kbHalfClick);
    await new Promise((r) => setTimeout(r, 0));

    expect(sendMessage).toHaveBeenNthCalledWith(2, {
      action: 'setGameRating',
      gameId: 42,
      rating: 3.5,
    });
  });

  test('capture-phase link clicks bypass host click hijacking and fall back to window.open on rejection', async () => {
    const hostClickSpy = jest.fn();
    document.body.addEventListener('click', hostClickSpy);

    const openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);
    const sendMessage = jest
      .fn()
      .mockResolvedValueOnce({ success: true })
      .mockRejectedValueOnce(new Error('SW asleep'));

    BgmGameCard.mount(container, {
      variant: 'overlay',
      game: sampleGame,
      collectionTypes: [],
      userRating: null,
      hasCover: false,
      showReviewLink: true,
      sendMessage,
    });

    const openLink = container.querySelector('.bgm-overlay-open-link');
    const reviewLink = container.querySelector('.bgm-overlay-write-review');

    const ev1 = new MouseEvent('click', { bubbles: true, cancelable: true });
    openLink.dispatchEvent(ev1);
    expect(ev1.defaultPrevented).toBe(true);
    expect(hostClickSpy).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 0));
    expect(sendMessage).toHaveBeenCalledWith({
      action: 'openTab',
      url: 'https://boardgamematcher.com/game/ark-nova',
    });

    reviewLink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(openSpy).toHaveBeenCalledWith(
      'https://boardgamematcher.com/game/ark-nova#write-review',
      '_blank',
      'noopener'
    );

    openSpy.mockRestore();
    document.body.removeEventListener('click', hostClickSpy);
  });

  test('buildPlayabilityHint spells out Tabletop Simulator instead of TTS', () => {
    expect(
      BgmGameCard.buildPlayabilityHint({ digital_platforms: ['tabletop-simulator-mod-tts-1'] })
    ).toEqual({
      text: 'Playable online: Tabletop Simulator',
      tone: 'online',
      title: 'Playable online: Tabletop Simulator',
    });
  });

  test('buildPlayabilityHint formats platform slugs, caps at 2 +N, and falls back to Tabletop only with localization', () => {
    expect(
      BgmGameCard.buildPlayabilityHint({
        digital_platforms: ['board-game-arena', 'yucata', 'steam'],
      })
    ).toEqual({
      text: 'Playable online: BGA, Yucata +1',
      tone: 'online',
      title: 'Playable online: BGA, Yucata, Steam',
    });

    expect(BgmGameCard.buildPlayabilityHint({ digital_platforms: [] })).toEqual({
      text: 'Tabletop only',
      tone: 'tabletop',
      title: 'Tabletop only',
    });

    global.chrome = {
      i18n: {
        getMessage: (key, subs) => {
          if (key === 'overlayHintPlayableOn') return `Jouable en ligne : ${subs[0]}`;
          if (key === 'overlayHintTabletopOnly') return 'Jeu physique uniquement';
          return '';
        },
      },
    };
    try {
      const online = BgmGameCard.buildPlayabilityHint({
        digital_platforms: ['board-game-arena', 'steam'],
      });
      expect(online).toEqual({
        text: 'Jouable en ligne : BGA, Steam',
        tone: 'online',
        title: 'Jouable en ligne : BGA, Steam',
      });
      expect(BgmGameCard.buildPlayabilityHint({ digital_platforms: [] })).toEqual({
        text: 'Jeu physique uniquement',
        tone: 'tabletop',
        title: 'Jeu physique uniquement',
      });
    } finally {
      delete global.chrome;
    }
  });
});

describe('game-overlay declarative product_overlay profile resolution', () => {
  const philibertProfile = BUILT_IN_PROFILES.find((p) => p.name === 'Philibert Product Page');
  const ludiprixProfile = BUILT_IN_PROFILES.find((p) => p.name === 'Ludiprix Product Page');
  const parkageProfile = BUILT_IN_PROFILES.find((p) => p.name === 'Parkage Product Page');

  test('built-in profiles declare product_overlay for Philibert, Ludiprix, and Parkage', () => {
    expect(philibertProfile?.product_overlay).toBeDefined();
    expect(ludiprixProfile?.product_overlay?.bgg_link_selector).toBe(
      "a[href*='boardgamegeek.com/boardgame/']"
    );
    expect(parkageProfile?.product_overlay).toBeDefined();
  });

  test('extractTitleFromProfile handles Philibert primary + fallbacks (h1#product_name, json_ld, og:title, h1)', () => {
    expect(
      extractTitleFromProfile(buildDoc('<h1 class="product-title">Ark Nova</h1>'), philibertProfile)
    ).toBe('Ark Nova');

    expect(
      extractTitleFromProfile(buildDoc('<h1 id="product_name">Catan</h1>'), philibertProfile)
    ).toBe('Catan');

    expect(
      extractTitleFromProfile(
        buildDoc(
          '<script type="application/ld+json">{"@type":"Product","name":"Wingspan"}</script>'
        ),
        philibertProfile
      )
    ).toBe('Wingspan');

    const ogDoc = buildDoc('');
    const meta = ogDoc.createElement('meta');
    meta.setAttribute('property', 'og:title');
    meta.setAttribute('content', 'Acheter Terraforming Mars - Jeu de société - Intrafin');
    ogDoc.head.appendChild(meta);
    expect(extractTitleFromProfile(ogDoc, philibertProfile)).toBe('Terraforming Mars');

    for (const [ogContent, expected] of [
      ['Acheter Le Dilemme de la Reine - Iello - Jeux de société', 'Le Dilemme de la Reine'],
      [
        'Acheter Ticket to Ride - Europe - Days of Wonder - Jeux de société',
        'Ticket to Ride - Europe',
      ],
      ['Buy Cozy Stickerville - Unexpected Games - Board games', 'Cozy Stickerville'],
    ]) {
      const og2026Doc = buildDoc('');
      const meta2026 = og2026Doc.createElement('meta');
      meta2026.setAttribute('property', 'og:title');
      meta2026.setAttribute('content', ogContent);
      og2026Doc.head.appendChild(meta2026);
      expect(extractTitleFromProfile(og2026Doc, philibertProfile)).toBe(expected);
    }

    expect(extractTitleFromProfile(buildDoc('<h1>Cascadia</h1>'), philibertProfile)).toBe(
      'Cascadia'
    );
  });

  test('extractTitleFromProfile and extractBggIdFromDoc handle Ludiprix and Parkage', () => {
    const ludiprixDoc = buildDoc(`
      <div class="productname"><h1>Hamlet</h1></div>
      <ul class="actions"><li><a href="https://boardgamegeek.com/boardgame/276086/hamlet">BGG</a></li></ul>
    `);
    expect(extractTitleFromProfile(ludiprixDoc, ludiprixProfile)).toBe('Hamlet');
    expect(extractBggIdFromDoc(ludiprixDoc, ludiprixProfile)).toBe(276086);

    const parkageDoc = buildDoc('<h1>Terminus</h1>');
    expect(extractTitleFromProfile(parkageDoc, parkageProfile)).toBe('Terminus');
    expect(resolveInsertTarget(parkageDoc, parkageProfile.product_overlay)).toEqual({
      anchor: parkageDoc.body,
      position: 'beforeend',
    });
  });

  test('findProductOverlayProfile falls back to built-in.json when remote lacks product_overlay and ignores search pages', async () => {
    const fetchMock = async () => ({
      ok: true,
      json: async () => ({ profiles: BUILT_IN_PROFILES }),
    });

    const philibertProduct = await findProductOverlayProfile({
      url: 'https://www.philibertnet.com/fr/asmodee/12345-catan.html',
      hostname: 'philibertnet.com',
      sendMessage: async () => ({
        supported: true,
        pattern: { name: 'Philibert Product Page', selector: 'h1.product-title' },
      }),
      getBuiltInUrl: (p) => p,
      fetchImpl: fetchMock,
    });
    expect(philibertProduct?.name).toBe('Philibert Product Page');
    expect(philibertProduct?.product_overlay).toBeDefined();

    const philibertSearch = await findProductOverlayProfile({
      url: 'https://www.philibertnet.com/fr/jeux-de-societe',
      hostname: 'philibertnet.com',
      sendMessage: async () => ({
        supported: true,
        pattern: { name: 'Philibert Search / Category', selector: '.product-card__title' },
      }),
      getBuiltInUrl: (p) => p,
      fetchImpl: fetchMock,
    });
    expect(philibertSearch).toBeNull();
  });

  test('extractRetailOverlayPayload extracts ASIN external_id, multi-gtins, sku, publisher, and is_expansion on Amazon /dp/', () => {
    const { extractRetailOverlayPayload } = require('../src/content/game-overlay.js');
    const amazonProfile = BUILT_IN_PROFILES.find((p) => p.name === 'Amazon Product Page');
    const doc = buildDoc(`
      <h1 id="productTitle">Azul : Pavillon d'été - Extension</h1>
      <script type="application/ld+json">
        {
          "@type": "Product",
          "name": "Azul : Pavillon d'été - Extension",
          "gtin13": "0826956610106",
          "isbn": "9782378961237",
          "mpn": "NMG60010FR",
          "brand": {"@type": "Brand", "name": "Plan B Games"},
          "author": {"@type": "Person", "name": "Michael Kiesling"}
        }
      </script>
    `);
    const payload = extractRetailOverlayPayload(
      doc,
      'https://www.amazon.fr/dp/B07FCLL8JB?th=1',
      amazonProfile
    );
    expect(payload).toMatchObject({
      title: "Azul : Pavillon d'été - Extension",
      externalId: 'B07FCLL8JB',
      gtin: '00826956610106',
      gtins: ['00826956610106', '09782378961237'],
      sku: 'NMG60010FR',
      publisher: 'Plan B Games',
      designer: 'Michael Kiesling',
      isExpansion: true,
    });
  });
});

describe('Manifest sync & zero rating duplication invariants', () => {
  test('manifest.json loads rating.js and bgm-game-card.js for game-overlay and catalog-badges', () => {
    const gameOverlayCs = MANIFEST.content_scripts.find((cs) =>
      cs.js?.includes('src/content/game-overlay.js')
    );
    const catalogBadgesCs = MANIFEST.content_scripts.find((cs) =>
      cs.js?.includes('src/content/catalog-badges.js')
    );

    expect(gameOverlayCs.js).toContain('src/lib/rating.js');
    expect(gameOverlayCs.js).toContain('src/content/bgm-game-card.js');
    expect(catalogBadgesCs.js).toContain('src/lib/rating.js');
    expect(catalogBadgesCs.js).toContain('src/content/bgm-game-card.js');

    const gameOverlaySrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/content/game-overlay.js'),
      'utf8'
    );
    const catalogBadgesSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/content/catalog-badges.js'),
      'utf8'
    );
    expect(gameOverlaySrc).not.toMatch(
      /function\s+(?:normalizeBgg|pickDisplayRating|ratingTier)\b/
    );
    expect(catalogBadgesSrc).not.toMatch(
      /function\s+(?:normBgg|pickDisplayRating|ratingTier|ratingPct|formatVotes)\b/
    );

    expect(gameOverlayCs.js).toContain('src/lib/profile-engine.js');
    expect(catalogBadgesCs.js).toContain('src/lib/profile-engine.js');
    expect(MANIFEST.host_permissions).toContain('*://*.privalia.com/*');
    expect(
      MANIFEST.content_scripts.find((cs) => cs.js?.includes('src/content/content-script.js'))
        .matches
    ).toContain('*://*.amazon.in/*');
  });

  test('scripts/update-manifest-matches.js --check passes on repo manifest and fails on drift across all 5 targets', () => {
    const checkOut = execFileSync(
      'node',
      [path.join(REPO_ROOT, 'scripts/update-manifest-matches.js'), '--check'],
      { encoding: 'utf8' }
    );
    expect(checkOut).toContain('manifest.json is up to date');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgm-manifest-test-'));
    try {
      const targetScripts = [
        'src/content/content-script.js',
        'src/content/wishlist-badge.js',
        'src/content/catalog-badges.js',
        'src/content/game-overlay.js',
      ];

      for (const script of targetScripts) {
        const drifted = JSON.parse(JSON.stringify(MANIFEST));
        const entry = drifted.content_scripts.find((cs) => cs.js?.includes(script));
        entry.matches.push('*://*.drifted-example.test/*');
        const tmpManifest = path.join(tmpDir, 'manifest.json');
        fs.writeFileSync(tmpManifest, JSON.stringify(drifted, null, 2));

        const res = spawnSync(
          'node',
          [
            path.join(REPO_ROOT, 'scripts/update-manifest-matches.js'),
            '--check',
            '--manifest',
            tmpManifest,
          ],
          { encoding: 'utf8' }
        );
        expect(res.status).not.toBe(0);
        expect(res.stderr).toContain(script);
      }

      // Also verify host_permissions drift fails --check
      const driftedPerms = JSON.parse(JSON.stringify(MANIFEST));
      driftedPerms.host_permissions.pop();
      const tmpManifestPerms = path.join(tmpDir, 'manifest-perms.json');
      fs.writeFileSync(tmpManifestPerms, JSON.stringify(driftedPerms, null, 2));

      const permsRes = spawnSync(
        'node',
        [
          path.join(REPO_ROOT, 'scripts/update-manifest-matches.js'),
          '--check',
          '--manifest',
          tmpManifestPerms,
        ],
        { encoding: 'utf8' }
      );
      expect(permsRes.status).not.toBe(0);
      expect(permsRes.stderr).toContain('host_permissions');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
