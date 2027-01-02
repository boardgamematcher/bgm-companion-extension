// BGM Game Overlay — BGM-976 / BGM-1484
// Injects a personal game status card on supported retailer product detail pages
// (driven by site-profiles `product_overlay`) and BGA `/gamepanel*`.

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/"/g, '&quot;');
}

function overlayMsg(key, fallback) {
  return (typeof chrome !== 'undefined' && chrome.i18n?.getMessage?.(key)) || fallback;
}

// Opt-in, 0-PII analytics (BGM-1913): fire-and-forget straight to the background, which drops
// the event unless the user opted in. Kept off the overlay's own sendMessage channel.
function trackOverlayEvent(name, data) {
  try {
    const rt = typeof chrome !== 'undefined' ? chrome.runtime : null;
    if (!rt?.sendMessage) return;
    Promise.resolve(rt.sendMessage({ action: 'trackOverlayEvent', name, data })).catch(() => {});
  } catch {
    // analytics must never break the overlay
  }
}

function formatOverlayError(code) {
  if (code === 'no_game' || code === 'not_found') {
    return overlayMsg('overlayErrNotFound', 'Game not found on BoardGameMatcher');
  }
  if (code === 'timeout') {
    return overlayMsg('overlayErrTimeout', 'Request timed out. Please try again.');
  }
  return overlayMsg('overlayErrGeneric', 'Could not load game details');
}

function showOverlayError(overlay, code) {
  const root = overlay.shadowRoot || overlay;
  const pillLabel = root.querySelector('.bgm-floating-pill-label');
  if (pillLabel) pillLabel.textContent = '—';
  const loadingEl = root.querySelector('.bgm-overlay-loading');
  if (!loadingEl) return;
  loadingEl.outerHTML = `<div class="bgm-overlay-error" role="alert">${escapeHtml(formatOverlayError(code))}</div>`;
}

function getOverlayProfileEngine() {
  if (typeof ProfileEngine !== 'undefined') return ProfileEngine;
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    return module.require('../lib/profile-engine.js');
  }
  return null;
}

function getOverlayNormalize() {
  if (typeof isAmazonDomain === 'function' && typeof sanitizeMissTitle === 'function') {
    return { isAmazonDomain, sanitizeMissTitle };
  }
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    return module.require('../lib/normalize.js');
  }
  return null;
}

function isAmazonHost(hostname) {
  const clean = String(hostname || '').trim();
  if (!clean) return false;
  return Boolean(getOverlayNormalize()?.isAmazonDomain?.(clean));
}

function extractDomAsin(rootDoc) {
  const el = rootDoc?.querySelector?.(
    '#addToCart input#ASIN, #addToCart input[name="ASIN"], input#ASIN, input[name="ASIN"]'
  );
  const raw = el ? el.value || el.getAttribute?.('value') || '' : '';
  const trimmed = String(raw).trim();
  return /^[A-Z0-9]{10}$/.test(trimmed) ? trimmed : null;
}

function extractTitleFromProfile(rootDoc, profile) {
  const engine = getOverlayProfileEngine();
  if (!rootDoc || !profile || !engine) return null;
  const url = rootDoc.location?.href || '';
  const res = engine.extractPage(rootDoc, url, profile, { filterAccessories: false });
  if (res.items.length > 0) return res.items[0].name;
  // Synthetic snippets in unit tests may omit the outer card_selector wrapper (e.g. body#product).
  if (profile.card_selector && !rootDoc.querySelector?.(profile.card_selector)) {
    const direct = engine.extractPage(
      rootDoc,
      url,
      { ...profile, card_selector: undefined, page_type: 'product' },
      { filterAccessories: false }
    );
    if (direct.items.length > 0) return direct.items[0].name;
  }
  return null;
}

function extractBggIdFromDoc(rootDoc, profile) {
  const engine = getOverlayProfileEngine();
  const selector = profile?.product_overlay?.bgg_link_selector || profile?.bgg_id_selector;
  if (rootDoc && selector) {
    const el = rootDoc.querySelector(selector);
    if (el) {
      const href = el.href || el.getAttribute?.('href') || '';
      const match = href.match(/\/boardgame\/(\d+)/);
      if (match) return parseInt(match[1], 10);
    }
  }
  const product = engine?.collectSingleProductJsonLd?.(rootDoc);
  if (product) {
    const sameAs = Array.isArray(product.sameAs) ? product.sameAs : [product.sameAs];
    for (const link of sameAs) {
      if (typeof link !== 'string') continue;
      const m = link.match(/boardgamegeek\.com\/boardgame\/(\d+)/i);
      if (m) return parseInt(m[1], 10);
    }
  }
  return null;
}

async function findProductOverlayProfile({
  url,
  hostname,
  sendMessage,
  getBuiltInUrl,
  fetchImpl = globalThis.fetch,
}) {
  try {
    const res = await sendMessage({ action: 'checkSiteSupport', domain: hostname, url });
    if (res?.pattern?.product_overlay) return res.pattern;
  } catch (_) {
    // ignore and try built-in fallback
  }

  // Fallback to bundled built-in.json when remote site-profiles lacks product_overlay
  // (e.g. cached profile before an extension update or pre-merge CI run).
  if (typeof getBuiltInUrl !== 'function' || typeof fetchImpl !== 'function') return null;
  try {
    const res = await fetchImpl(getBuiltInUrl('patterns/built-in.json'));
    if (!res?.ok) return null;
    const data = await res.json();
    return (
      getOverlayProfileEngine()?.matchProfile(data?.profiles, url, {
        requireFeature: 'product_overlay',
      }) || null
    );
  } catch (_) {
    return null;
  }
}

const OVERLAY_MODE_STORAGE_KEY = 'bgmOverlayModeByDomain';

function normalizeOverlayDomain(hostname) {
  return String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
}

function defaultExpandedForOverlay({ activeAdapter = null, isInline = true } = {}) {
  if (!isInline && activeAdapter?.floatingBadge) return false;
  return true;
}

async function readDomainOverlayExpanded({
  domain,
  defaultExpanded = true,
  storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
} = {}) {
  const cleanDomain = normalizeOverlayDomain(domain);
  if (!cleanDomain || typeof storageLocal?.get !== 'function') return defaultExpanded;
  try {
    const stored = await storageLocal.get(OVERLAY_MODE_STORAGE_KEY);
    const val = stored?.[OVERLAY_MODE_STORAGE_KEY]?.[cleanDomain];
    if (val === 'expanded') return true;
    if (val === 'compact') return false;
  } catch {
    // ignore storage errors
  }
  return defaultExpanded;
}

async function writeDomainOverlayExpanded({
  domain,
  expanded,
  storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
} = {}) {
  const cleanDomain = normalizeOverlayDomain(domain);
  if (!cleanDomain || typeof storageLocal?.set !== 'function') return;
  try {
    const stored =
      typeof storageLocal.get === 'function'
        ? await storageLocal.get(OVERLAY_MODE_STORAGE_KEY)
        : null;
    const prev =
      stored &&
      typeof stored[OVERLAY_MODE_STORAGE_KEY] === 'object' &&
      stored[OVERLAY_MODE_STORAGE_KEY] !== null
        ? stored[OVERLAY_MODE_STORAGE_KEY]
        : {};
    await storageLocal.set({
      [OVERLAY_MODE_STORAGE_KEY]: {
        ...prev,
        [cleanDomain]: expanded ? 'expanded' : 'compact',
      },
    });
  } catch {
    // ignore storage errors
  }
}

const VALID_INSERT_POSITIONS = new Set(['beforebegin', 'afterbegin', 'beforeend', 'afterend']);

function resolveInsertTarget(rootDoc, overlayCfg) {
  const anchor =
    (overlayCfg?.anchor_selector && rootDoc.querySelector(overlayCfg.anchor_selector)) ||
    rootDoc.body;
  const position = VALID_INSERT_POSITIONS.has(overlayCfg?.insert_position)
    ? overlayCfg.insert_position
    : 'beforeend';
  return { anchor, position };
}

// Non-retail SPA / flagship platform adapters (BGA, Yucata, BGG — BGM-1581).
const BGA_ADAPTER = {
  id: 'bga',
  // BGA /gamepanel overlays its "Learn / Play" CTA bar directly over the seam
  // below .game_panel_header, so render a compact bottom-right floating badge
  // (above BGA's Global Messages bar) that expands into the BGM card on click.
  anchorSelectors: [],
  floatingBadge: true,
  matchesHost(hostname) {
    const host = String(hostname || '').toLowerCase();
    return host === 'boardgamearena.com' || host.endsWith('.boardgamearena.com');
  },
  isProductPage(loc = location) {
    return loc.pathname === '/gamepanel' && new URLSearchParams(loc.search).has('game');
  },
  extractTitle(rootDoc = document) {
    // BGA's #game_name anchor is server-rendered and locale-independent
    const nameEl = rootDoc.querySelector('a#game_name, span#game_name');
    if (nameEl?.textContent?.trim()) return nameEl.textContent.trim();

    // BGA title pattern varies by locale but always wraps the game name:
    // EN: "Play <Name> online from your browser"
    // FR: "Jouer à <Name> en ligne depuis votre navigateur"
    // DE: "Spielen Sie <Name> online..."  ES: "Jugar a <Name> en línea..."
    const BGA_TITLE_RE =
      /^(?:Play|Jouer\s+[aà]|Spielen?\s+(?:Sie\s+)?|Jugar?\s+(?:a\s+)?|Gioca(?:re)?\s+(?:a\s+)?|Speel\s+|Zagraj\s+w\s+|Hrát?\s+)\s*(.+?)\s+(?:online|en\s+ligne|en\s+l[ií]nea|in\s+lijn)\b/i;

    const og = rootDoc.querySelector('meta[property="og:title"]');
    if (og?.content) {
      const m = og.content.match(BGA_TITLE_RE);
      if (m) return m[1].trim();
    }

    const titleMatch = (rootDoc.title || '').match(BGA_TITLE_RE);
    if (titleMatch) return titleMatch[1].trim();

    return null;
  },
  // BGA is a SPA — the game name lands in the DOM after JS runs.
  // Poll for up to 5 s from document_end before giving up.
  async extractTitleAsync(rootDoc = document) {
    for (let i = 0; i < 50; i++) {
      const title = this.extractTitle(rootDoc);
      if (title) return title;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  },
};

const YUCATA_ADAPTER = {
  id: 'yucata',
  anchorSelectors: ['.game-info-header', '#content h1', 'h1'],
  matchesHost(hostname) {
    const clean = String(hostname || '')
      .toLowerCase()
      .replace(/^www\./, '');
    return clean === 'yucata.de';
  },
  isProductPage(loc = location) {
    return /\/GameInfo\//i.test(loc.pathname || '');
  },
  extractTitle(rootDoc = document) {
    const h1 = rootDoc.querySelector('.game-title, #content h1, h1');
    if (h1?.textContent?.trim()) return h1.textContent.trim();
    const docTitle = (rootDoc.title || '').replace(/\s*[-|–]\s*Yucata.*$/i, '').trim();
    return docTitle || null;
  },
};

const BGG_ADAPTER = {
  id: 'bgg',
  anchorSelectors: ['.game-header-body', '.game-header-primary-actions', 'h1'],
  matchesHost(hostname) {
    const clean = String(hostname || '')
      .toLowerCase()
      .replace(/^www\./, '');
    return clean === 'boardgamegeek.com';
  },
  isProductPage(loc = location) {
    return /^\/boardgame\/\d+/i.test(loc.pathname || '');
  },
  extractBggId(loc = location) {
    const m = (loc.pathname || '').match(/^\/boardgame\/(\d+)/i);
    return m ? parseInt(m[1], 10) : null;
  },
  extractTitle(rootDoc = document) {
    const h1 = rootDoc.querySelector(
      '.game-header-title-info h1 a, .game-header-title-info h1, h1 a, h1'
    );
    if (h1?.textContent?.trim()) return h1.textContent.trim();
    const docTitle = (rootDoc.title || '')
      .replace(/\s*\|\s*Board\s*Game\s*\|\s*BoardGameGeek.*$/i, '')
      .trim();
    if (!docTitle || /^BoardGameGeek$/i.test(docTitle)) return null;
    return docTitle;
  },
};

const RETAIL_INLINE_ANCHORS = [
  {
    match: (host) => host === 'philibertnet.com',
    selectors: [
      '.product-infos .product-top-features',
      '.product-top-features',
      '.product-infos .product-short-description',
      '.product-infos h1.product-title',
      '.pb-right-column #buy_block',
      '#buy_block',
      '.product-prices',
      '.pb-center-column h1',
    ],
  },
  {
    match: (host) => isAmazonHost(host),
    selectors: ['#title_feature_div', '#corePriceDisplay_desktop_feature_div', '#titleSection'],
  },
  {
    match: (host) => host === 'ludum.fr',
    selectors: [
      '.global-price-card',
      '.price-card',
      '.product-info-section > .cc-shadow-card',
      'h1.h1',
    ],
  },
  {
    match: (host) => host === 'board-game.co.uk' || host === 'zatu.com',
    selectors: [
      '.product__block--price',
      '.product__block--buy_buttons',
      '.product__block--title',
      'h1.product__title',
      '.product-info-price',
      '.price-box',
      'h1.page-title',
    ],
  },
];

const RETAIL_CATALOG_CARD_SELECTORS = [
  { match: (host) => host === 'philibertnet.com', selectors: ['.product-card'] },
  {
    match: (host) => isAmazonHost(host),
    selectors: ['div[data-component-type="s-search-result"]', '.p13n-sc-uncoverable-faceout'],
  },
  { match: (host) => host === 'espritjeu.com', selectors: ['.product_box'] },
  {
    match: (host) => host === 'ludum.fr' || host === 'ludifolie.com',
    selectors: ['.product-miniature'],
  },
  { match: (host) => host === 'le-passe-temps.com', selectors: ['.nq-c-ProductListItem'] },
  { match: (host) => host === 'lepion.com', selectors: ['li.product'] },
  {
    match: (host) =>
      host === 'gamersdream.shop' || host === 'board-game.co.uk' || host === 'zatu.com',
    selectors: ['.product-card'],
  },
  {
    match: (host) => host === 'ludisphere.fr' || host === 'boardgamebliss.com',
    selectors: ['.card'],
  },
  { match: (host) => host === 'ludiprix.fr', selectors: ['.searchinfocontainer'] },
  { match: (host) => host === 'miniaturemarket.com', selectors: ['.card.product-box'] },
  { match: (host) => host === 'gamenerdz.com', selectors: ['.store-pass-product'] },
  { match: (host) => host === 'spiele-offensive.de', selectors: ['li.ala'] },
  {
    match: (host) => host === 'parkage.com',
    selectors: [
      '.MuiPaper-root:has(:is(a[href^="/fr/0"],a[href^="/fr/1"],a[href^="/fr/2"],a[href^="/fr/3"],a[href^="/fr/4"],a[href^="/fr/5"],a[href^="/fr/6"],a[href^="/fr/7"],a[href^="/fr/8"],a[href^="/fr/9"]))',
    ],
  },
  { match: (host) => host === 'rebel.pl', selectors: ['.product'] },
  { match: (host) => host === 'planszomania.pl', selectors: ['tr:has(td.td_itemlist_gamebox)'] },
  { match: (host) => host === 'dungeondice.it', selectors: ['article.js-product-miniature'] },
  {
    match: (host) => host === 'play-in.com',
    selectors: ['li:has(a[href*="/produit/"]):has(img)', 'li:has(a[href*="/product/"]):has(img)'],
  },
  { match: (host) => host === 'chaoscards.co.uk', selectors: ['.prod-el'] },
];

const GENERIC_RETAIL_CARD_SELECTORS = [
  '.product-card',
  '.product-miniature',
  '.product-item',
  '.product-grid-item',
  'article.js-product-miniature',
];

function hasMultipleRetailProductCards(rootDoc, hostname = '') {
  if (!rootDoc?.querySelectorAll) return false;
  const clean = normalizeOverlayDomain(hostname);
  const entry = RETAIL_CATALOG_CARD_SELECTORS.find((item) => item.match(clean));
  const selectors = entry ? entry.selectors : GENERIC_RETAIL_CARD_SELECTORS;
  for (const sel of selectors) {
    try {
      if (rootDoc.querySelectorAll(sel).length >= 2) return true;
    } catch {
      // Ignore selectors unsupported by synthetic DOM engines
    }
  }
  return false;
}

function findRetailInlineAnchor(rootDoc, hostname) {
  if (!rootDoc || !hostname) return null;
  const clean = String(hostname)
    .toLowerCase()
    .replace(/^www\./, '');
  const entry = RETAIL_INLINE_ANCHORS.find((item) => item.match(clean));
  if (!entry) return null;
  for (const sel of entry.selectors) {
    const el = rootDoc.querySelector(sel);
    if (el && el !== rootDoc.body) return el;
  }
  return null;
}

function resolveFlagshipPlacement(rootDoc, adapter, overlayCfg, hostname = '') {
  if (adapter?.floatingBadge) {
    return { anchor: rootDoc.body, position: 'beforeend', isInline: false };
  }
  if (adapter?.anchorSelectors) {
    for (const sel of adapter.anchorSelectors) {
      const el = rootDoc.querySelector(sel);
      if (el) {
        return { anchor: el, position: 'afterend', isInline: true };
      }
    }
  }
  if (overlayCfg?.anchor_selector && overlayCfg.anchor_selector !== 'body') {
    const el = rootDoc.querySelector(overlayCfg.anchor_selector);
    if (el && el !== rootDoc.body) {
      const position = VALID_INSERT_POSITIONS.has(overlayCfg.insert_position)
        ? overlayCfg.insert_position
        : 'afterend';
      return { anchor: el, position, isInline: true };
    }
  }
  const retailEl = findRetailInlineAnchor(rootDoc, hostname);
  if (retailEl) {
    return { anchor: retailEl, position: 'afterend', isInline: true };
  }
  const fallback = resolveInsertTarget(rootDoc, overlayCfg);
  return { ...fallback, isInline: fallback.anchor !== rootDoc.body };
}

function getGameCardApi() {
  if (typeof BgmGameCard !== 'undefined') return BgmGameCard;
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    return module.require('./bgm-game-card.js');
  }
  return null;
}

function buildContextHintMeta(adapterId, game) {
  if (adapterId === 'bga' || adapterId === 'yucata') {
    return {
      text: overlayMsg('overlayHintPlayers', 'Find BGM players for this game'),
      tone: 'neutral',
      title: '',
    };
  }
  const cardApi = getGameCardApi();
  if (cardApi && typeof cardApi.buildPlayabilityHint === 'function') {
    return cardApi.buildPlayabilityHint(game);
  }
  return {
    text: overlayMsg('overlayHintTabletopOnly', 'Tabletop only'),
    tone: 'tabletop',
    title: '',
  };
}

function buildContextHint(adapterId, game) {
  return buildContextHintMeta(adapterId, game).text;
}

function extractRetailOverlayPayload(rootDoc, url, profile, engine = getOverlayProfileEngine()) {
  if (!rootDoc || !profile || !engine) return null;
  let hostname = '';
  try {
    hostname = new URL(url || rootDoc.location?.href || 'https://localhost').hostname.replace(
      /^www\./i,
      ''
    );
  } catch {
    hostname = '';
  }

  if (
    hasMultipleRetailProductCards(rootDoc, hostname) &&
    !findRetailInlineAnchor(rootDoc, hostname)
  ) {
    return null;
  }

  const extracted = engine.extractPage(rootDoc, url, profile, { filterAccessories: false });
  const primary = extracted?.items?.[0] || null;

  if ((hostname === 'philibertnet.com' || profile.card_selector) && !primary) return null;
  const isAmazon = isAmazonHost(hostname);
  let isAccessory = Boolean(primary?.is_accessory);
  if (isAccessory && !isAmazon) return null;

  const isBoardgameCategory =
    primary?.is_boardgame_category !== undefined
      ? primary.is_boardgame_category
      : (engine.detectIsBoardgameCategory?.(rootDoc, url, hostname, profile) ?? null);
  const rawTitle = primary?.rawName || primary?.name || extractTitleFromProfile(rootDoc, profile);
  const isBundle = Boolean(primary?.is_bundle ?? engine.detectIsBundle?.(rawTitle || '', hostname));

  let title = primary?.name || extractTitleFromProfile(rootDoc, profile);
  const bggId = primary?.bgg_id ?? extractBggIdFromDoc(rootDoc, profile);
  if (title && !bggId && engine.cleanTitle) {
    const cleaned = engine.cleanTitle(title, hostname, {
      brandHints: primary?.brandHints,
    });
    if (cleaned === null) {
      if (!isAmazon) return null;
      if (!isBundle) isAccessory = true;
      title = isBundle ? rawTitle : '';
    } else {
      title = cleaned;
    }
  }
  if (!title && !isBundle && !isAccessory) return null;

  const titleVariants =
    Array.isArray(primary?.titleVariants) && primary.titleVariants.length > 0
      ? primary.titleVariants
      : title && engine.buildTitleVariants
        ? engine.buildTitleVariants(title, {
            brandHints: primary?.brandHints,
            hostname,
          })
        : [];

  const docGtins = engine.extractGtinsFromDoc?.(rootDoc, url) || [];
  const gtins =
    Array.isArray(primary?.gtins) && primary.gtins.length > 0
      ? primary.gtins
      : docGtins.length > 0
        ? docGtins
        : primary?.gtin
          ? [primary.gtin]
          : [];
  const gtin = primary?.gtin ?? gtins[0] ?? null;
  const domAsin = isAmazon ? extractDomAsin(rootDoc) : null;
  const externalId =
    domAsin ||
    primary?.external_id ||
    engine.extractExternalId?.(url, primary?.element || null, profile) ||
    null;
  const sku = primary?.sku ?? engine.extractSkuFromDoc?.(rootDoc, url) ?? null;
  const publisher = primary?.publisher ?? engine.extractPublisherFromDoc?.(rootDoc, url) ?? null;
  const designer = primary?.designer ?? engine.extractDesignerFromDoc?.(rootDoc, url) ?? null;
  const playerRange =
    primary?.playerRange ?? engine.extractPlayerRangeFromDoc?.(rootDoc, url) ?? undefined;
  const isExpansion = Boolean(
    primary?.is_expansion ??
    engine.detectIsExpansion?.(title || rawTitle, rootDoc, rootDoc, profile, true)
  );

  return {
    title: title || '',
    titleVariants,
    bggId,
    gtin,
    gtins,
    externalId,
    sku,
    publisher,
    designer,
    playerRange,
    isExpansion,
    isBundle,
    isAccessory,
    isBoardgameCategory,
  };
}

const HISTORY_HOOK_EVENT = 'bgm:amazon-history-change';

function ensureHistoryHook(win) {
  if (!win?.history || win.__bgmHistoryHooked) return;
  win.__bgmHistoryHooked = true;
  for (const method of ['replaceState', 'pushState']) {
    const orig = win.history[method];
    if (typeof orig !== 'function') continue;
    win.history[method] = function (...args) {
      const result = orig.apply(this, args);
      try {
        win.dispatchEvent(new win.Event(HISTORY_HOOK_EVENT));
      } catch {
        // ignore synthetic environment without Event constructor
      }
      return result;
    };
  }
}

function getBadgeApi(override) {
  if (override) return override;
  if (typeof BgmBadge !== 'undefined') return BgmBadge;
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    return module.require('./bgm-badge.js');
  }
  return null;
}

function getClientApi(override) {
  if (override) return override;
  if (typeof BgmClient !== 'undefined') return BgmClient;
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    return module.require('../lib/bgm-client.js').BgmClient;
  }
  return null;
}

function getOverlayRatingValue(game) {
  let picker = typeof pickDisplayRating === 'function' ? pickDisplayRating : null;
  if (!picker && typeof module !== 'undefined' && typeof module.require === 'function') {
    try {
      picker = module.require('../lib/rating.js')?.pickDisplayRating || null;
    } catch {
      picker = null;
    }
  }
  return picker ? picker(game) : null;
}

function shouldHideCommunityRating({ hostname = '', activeAdapter = null } = {}) {
  return Boolean(activeAdapter?.id === 'bgg' || BGG_ADAPTER.matchesHost(hostname));
}

function updateOverlayPillMeta(
  overlayRoot,
  { game, collectionTypes = [], hideCommunityRating = false } = {}
) {
  if (!overlayRoot) return;
  const pillLabelEl = overlayRoot.querySelector('.bgm-floating-pill-label');
  if (pillLabelEl) {
    const ratingVal = hideCommunityRating ? null : getOverlayRatingValue(game);
    pillLabelEl.textContent =
      ratingVal != null && Number.isFinite(ratingVal)
        ? `★ ${ratingVal.toFixed(1)}`
        : game?.name || 'BGM';
  }

  const siteEl = overlayRoot.querySelector('.bgm-pill-site');
  const bgmClient = typeof BgmClient !== 'undefined' ? BgmClient : null;
  if (siteEl && game?.slug && bgmClient?.gameUrl) {
    siteEl.href = bgmClient.gameUrl(game.slug, 'overlay-pill');
    siteEl.hidden = false;
  }

  const colEl = overlayRoot.querySelector('.bgm-pill-collection');
  if (!colEl) return;
  const types = new Set(Array.isArray(collectionTypes) ? collectionTypes : []);
  if (types.has('wanttoplay')) {
    const label = overlayMsg('popupInPlaylistShort', 'To play');
    colEl.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg><span>${escapeHtml(label)}</span>`;
    colEl.dataset.status = 'wanttoplay';
    colEl.hidden = false;
  } else if (types.has('own')) {
    colEl.textContent = overlayMsg('cardOwn', '✓ Own');
    colEl.dataset.status = 'own';
    colEl.hidden = false;
  } else if (types.has('played')) {
    colEl.textContent = overlayMsg('cardPlayed', '● Played');
    colEl.dataset.status = 'played';
    colEl.hidden = false;
  } else {
    colEl.textContent = '';
    delete colEl.dataset.status;
    colEl.hidden = true;
  }
}

function bindPillCollectionSync(
  overlayRoot,
  game,
  initialCollectionTypes = [],
  { hideCommunityRating = false } = {}
) {
  updateOverlayPillMeta(overlayRoot, {
    game,
    collectionTypes: initialCollectionTypes,
    hideCommunityRating,
  });
  const plBtn = overlayRoot?.querySelector?.('.bgm-strip-pl');
  if (!plBtn || typeof MutationObserver === 'undefined') return;
  const baseTypes = (Array.isArray(initialCollectionTypes) ? initialCollectionTypes : []).filter(
    (t) => t !== 'wanttoplay'
  );
  const obs = new MutationObserver(() => {
    const nextTypes = plBtn.classList.contains('bgm-active')
      ? ['wanttoplay', ...baseTypes]
      : baseTypes;
    updateOverlayPillMeta(overlayRoot, {
      game,
      collectionTypes: nextTypes,
      hideCommunityRating,
    });
  });
  obs.observe(plBtn, { attributes: true, attributeFilter: ['class'] });
}

function buildOverlayShellHtml({
  brandUrl = 'https://boardgamematcher.com/',
  title = 'BGM',
  showLoading = true,
} = {}) {
  const dismissLabel = overlayMsg('cardDismiss', 'Dismiss');
  const collapseLabel = overlayMsg('overlayCollapse', 'Collapse to compact pill');
  const expandLabel = overlayMsg('overlayExpand', 'Expand');
  const expandCardLabel = overlayMsg('overlayExpandCard', 'Expand BoardGameMatcher card');
  const siteShortLabel = overlayMsg('overlayViewOnSiteShort', 'Site');
  const siteTitle = overlayMsg('overlayViewOnSiteTitle', 'View this game on BoardGameMatcher');
  const loadingLabel = overlayMsg('cardLoading', 'Loading…');
  const bodyHtml = showLoading
    ? `
        <div class="bgm-overlay-loading" role="status" aria-live="polite">
          <div class="bgm-spinner"></div>
          <span>${escapeHtml(loadingLabel)}</span>
        </div>`
    : '<div class="bgm-overlay-content"></div>';

  return `
    <div class="bgm-floating-pill-wrap">
      <button
        type="button"
        class="bgm-floating-pill"
        aria-expanded="false"
        aria-label="BoardGameMatcher: ${escapeAttr(title)}"
        title="${escapeAttr(expandCardLabel)}"
      >
        <span class="bgm-overlay-logo">BGM</span>
        <span class="bgm-floating-pill-label">…</span>
        <span class="bgm-pill-collection" hidden></span>
      </button>
      <div class="bgm-pill-actions">
        <a
          class="bgm-pill-site"
          href="${escapeAttr(brandUrl)}"
          target="_blank"
          rel="noopener noreferrer"
          title="${escapeAttr(siteTitle)}"
          hidden
        >${escapeHtml(siteShortLabel)}<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4 10 14M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg></a>
        <button
          type="button"
          class="bgm-pill-expand"
          aria-expanded="false"
          title="${escapeAttr(expandCardLabel)}"
          aria-label="${escapeAttr(expandCardLabel)}"
        >
          <span class="bgm-pill-expand-text">${escapeHtml(expandLabel)}</span>
          <span class="bgm-pill-expand-icon" aria-hidden="true">+</span>
        </button>
        <button
          type="button"
          class="bgm-floating-pill-dismiss bgm-overlay-dismiss"
          title="${escapeAttr(dismissLabel)}"
          aria-label="${escapeAttr(dismissLabel)}"
        >×</button>
      </div>
    </div>
    <div class="bgm-overlay-panel">
      <div class="bgm-overlay-header">
        <a class="bgm-overlay-brand" href="${escapeAttr(brandUrl)}" target="_blank" rel="noopener noreferrer">
          <div class="bgm-overlay-logo">BGM</div>
          <span class="bgm-overlay-title">BoardGameMatcher</span>
        </a>
        <div class="bgm-overlay-header-actions">
          <button
            type="button"
            class="bgm-overlay-collapse"
            aria-expanded="true"
            title="${escapeAttr(collapseLabel)}"
            aria-label="${escapeAttr(collapseLabel)}"
          >−</button>
          <button
            type="button"
            class="bgm-overlay-dismiss"
            title="${escapeAttr(dismissLabel)}"
            aria-label="${escapeAttr(dismissLabel)}"
          >×</button>
        </div>
      </div>
      ${bodyHtml}
    </div>
  `;
}

function createOverlayHost({
  doc = document,
  bgmBadge,
  cssFiles,
  themeController,
  innerHtml,
  dismissKey,
  storageSession,
  storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
  activeAdapter = null,
  overlayCfg = null,
  hostname = '',
  initialExpanded,
  placement,
  extraClasses = [],
  sendMessage,
}) {
  const badgeApi = getBadgeApi(bgmBadge);
  const cardApi = getGameCardApi();

  const overlay = badgeApi.createDetailSurface({
    id: 'bgm-overlay',
    themeController,
    cssFiles,
    innerHtml,
  });
  for (const cls of extraClasses) {
    if (cls) overlay.classList.add(cls);
  }

  const overlayRoot = overlay.shadowRoot;
  const overlayWrap = overlayRoot.querySelector('.bgm-shadow-root');
  if (overlayWrap) {
    overlayWrap.setAttribute('role', 'region');
    overlayWrap.setAttribute('aria-label', 'BoardGameMatcher');
  }

  const dismissOverlay = async () => {
    overlay.classList.add('bgm-hidden');
    setTimeout(() => overlay.remove(), 250);
    if (dismissKey && storageSession?.set) {
      try {
        await storageSession.set({ [dismissKey]: true });
      } catch {
        // ignore
      }
    }
  };

  const trackOverlay = (name, extra = {}) =>
    trackOverlayEvent(name, {
      state: overlay.classList.contains('bgm-overlay-expanded') ? 'expanded' : 'compact',
      retailer: normalizeOverlayDomain(hostname),
      ...extra,
    });

  const { anchor, position, isInline } =
    placement || resolveFlagshipPlacement(doc, activeAdapter, overlayCfg, hostname);
  if (isInline) {
    overlay.classList.add('bgm-overlay-inline');
    if (!activeAdapter) {
      overlay.classList.add('bgm-overlay-retail');
    }
  } else {
    overlay.classList.add('bgm-overlay-badge-mode');
    if (activeAdapter?.id === 'bga') {
      overlay.classList.add('bgm-overlay-bga');
    }
  }

  const domain = normalizeOverlayDomain(hostname);
  const resolvedInitialExpanded =
    typeof initialExpanded === 'boolean'
      ? initialExpanded
      : defaultExpandedForOverlay({ activeAdapter, isInline });

  const setExpanded = (nextState, { persist = true } = {}) => {
    const expanded =
      typeof nextState === 'boolean'
        ? nextState
        : !overlay.classList.contains('bgm-overlay-expanded');
    overlay.classList.toggle('bgm-overlay-expanded', expanded);
    const expandedAttr = expanded ? 'true' : 'false';
    for (const ctrl of overlayRoot.querySelectorAll(
      '.bgm-floating-pill, .bgm-pill-expand, .bgm-overlay-collapse'
    )) {
      ctrl.setAttribute('aria-expanded', expandedAttr);
    }
    if (persist && domain) {
      void writeDomainOverlayExpanded({ domain, expanded, storageLocal });
    }
    return expanded;
  };

  if (overlayRoot.querySelector('.bgm-overlay-panel')) {
    setExpanded(resolvedInitialExpanded, { persist: false });
  }

  for (const btn of overlayRoot.querySelectorAll('.bgm-floating-pill, .bgm-pill-expand')) {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setExpanded(true, { persist: true });
      trackOverlay('companion:overlay_expand');
      overlayRoot.querySelector('.bgm-overlay-collapse')?.focus?.();
    });
  }

  for (const btn of overlayRoot.querySelectorAll('.bgm-overlay-collapse')) {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setExpanded(false, { persist: true });
      trackOverlay('companion:overlay_collapse');
      overlayRoot.querySelector('.bgm-floating-pill')?.focus?.();
    });
  }

  for (const btn of overlayRoot.querySelectorAll('.bgm-overlay-dismiss')) {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      trackOverlay('companion:overlay_dismiss');
      void dismissOverlay();
    });
  }

  overlayRoot.addEventListener('click', (e) => {
    const link = e.target?.closest?.('.bgm-pill-site, .bgm-overlay-open-link');
    if (!link) return;
    trackOverlay('companion:cta_site_click', {
      variant: link.classList.contains('bgm-pill-site') ? 'pill' : 'card',
    });
  });

  overlayRoot.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.classList.contains('bgm-overlay-inline')) {
      e.preventDefault();
      e.stopPropagation();
      if (overlay.classList.contains('bgm-overlay-expanded')) {
        setExpanded(false, { persist: false });
        overlayRoot.querySelector('.bgm-floating-pill')?.focus?.();
        return;
      }
      void dismissOverlay();
    }
  });

  if (cardApi?.bindOpenTabLinks) {
    cardApi.bindOpenTabLinks(overlayRoot, sendMessage);
  }

  if (activeAdapter?.floatingBadge && overlayRoot.querySelector('.bgm-overlay-panel')) {
    const onDocClick = (e) => {
      if (!overlay.isConnected) {
        doc.removeEventListener('click', onDocClick);
        return;
      }
      if (!overlay.classList.contains('bgm-overlay-expanded')) return;
      if (
        e.target === overlay ||
        (typeof e.composedPath === 'function' && e.composedPath().includes(overlay))
      ) {
        return;
      }
      setExpanded(false, { persist: false });
    };
    doc.addEventListener('click', onDocClick);
  }

  anchor.insertAdjacentElement(position, overlay);
  return { overlay, overlayRoot, setExpanded };
}

async function openConfiguredOverlayHost({
  doc = document,
  bgmBadge,
  cssFiles,
  themeController,
  brandUrl,
  title,
  showLoading = true,
  dismissKey,
  storageSession,
  storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
  activeAdapter = null,
  overlayCfg = null,
  hostname = '',
  sendMessage,
}) {
  const placement = resolveFlagshipPlacement(doc, activeAdapter, overlayCfg, hostname);
  const initialExpanded = await readDomainOverlayExpanded({
    domain: hostname,
    defaultExpanded: defaultExpandedForOverlay({
      activeAdapter,
      isInline: placement.isInline,
    }),
    storageLocal,
  });
  return createOverlayHost({
    doc,
    bgmBadge,
    cssFiles,
    themeController,
    dismissKey,
    storageSession,
    storageLocal,
    activeAdapter,
    overlayCfg,
    hostname,
    initialExpanded,
    placement,
    sendMessage,
    innerHtml: buildOverlayShellHtml({ brandUrl, title, showLoading }),
  });
}

function sendWithTimeout(sendMessage, payload, timeoutMs = 10000) {
  const sendPromise = sendMessage(payload);
  const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('timeout')), timeoutMs)
  );
  return Promise.race([sendPromise, timeoutPromise]);
}

function sanitizeCleanMissTitle(rawTitle) {
  const fn = getOverlayNormalize()?.sanitizeMissTitle;
  return typeof fn === 'function' ? fn(rawTitle) : String(rawTitle || '').trim();
}

function buildAmazonDismissKey(currentUrl, externalId) {
  let pathname = '';
  try {
    pathname = new URL(currentUrl).pathname;
  } catch {
    pathname = String(currentUrl || '');
  }
  return `bgmOverlayDismissed:${pathname}:${externalId || ''}`;
}

function startDeferredOverlayCover({
  overlay,
  overlayRoot,
  cardApi,
  game,
  sendMessage,
  isActive = () => true,
}) {
  if (!overlay || !overlayRoot || !game?.image_url || typeof sendMessage !== 'function') {
    return null;
  }
  return Promise.resolve()
    .then(() =>
      sendMessage({
        action: 'injectOverlayCover',
        gameId: game.id,
        imageUrl: game.image_url,
      })
    )
    .catch(() => null)
    .then((coverRes) => {
      if (!isActive() || !overlay.isConnected) return coverRes;
      cardApi?.setCoverState?.(overlayRoot, game, Boolean(coverRes?.coverInjected));
      return coverRes;
    });
}

function buildAmazonResolvePayload(retail, hostname) {
  const suppressTitle = retail.isBoardgameCategory === false || retail.isAccessory;
  const title = suppressTitle ? '' : retail.title;
  const payload = {
    action: 'resolveGameOverlay',
    title,
    shopDomain: hostname,
    pageType: 'product',
    deferCover: true,
  };
  if (!suppressTitle && Array.isArray(retail.titleVariants) && retail.titleVariants.length > 0) {
    payload.titleVariants = retail.titleVariants;
  }
  if (retail.playerRange) payload.playerRange = retail.playerRange;
  if (retail.designer) payload.designer = retail.designer;
  if (retail.publisher) payload.publisher = retail.publisher;
  if (retail.sku) payload.sku = retail.sku;
  if (retail.externalId) payload.externalId = retail.externalId;
  if (retail.gtins?.length > 0) payload.gtins = retail.gtins;
  if (retail.gtin) payload.gtin = retail.gtin;
  if (retail.isExpansion) payload.isExpansion = true;
  if (retail.isBundle) payload.isBundle = true;
  if (typeof retail.isBoardgameCategory === 'boolean') {
    payload.isBoardgameCategory = retail.isBoardgameCategory;
  }
  if (retail.bggId != null) payload.bggId = retail.bggId;
  else payload.catalog = true;
  return payload;
}

function mountAmazonMissStrip({
  doc,
  bgmBadge,
  storageSession,
  dismissKey,
  overlayCfg,
  hostname,
  retail,
  sendMessage,
}) {
  const badgeApi = getBadgeApi(bgmBadge);
  const { cssFiles, themeController, ready } = badgeApi.prepare(['src/content/game-overlay.css']);
  return ready.then(() => {
    doc.getElementById('bgm-overlay')?.remove();
    const dismissLabel = overlayMsg('cardDismiss', 'Dismiss');
    const hintText = overlayMsg('overlayMissingHint', 'Not on BoardGameMatcher yet');
    const btnLabel = overlayMsg('overlayMissingBtn', 'Missing game?');
    const btnTooltip = overlayMsg(
      'overlayMissingTooltip',
      'Suggest this board game ASIN anonymously (no URL or account sent) to add it to BGM.'
    );
    const { overlayRoot } = createOverlayHost({
      doc,
      bgmBadge: badgeApi,
      cssFiles,
      themeController,
      dismissKey,
      storageSession,
      overlayCfg,
      hostname,
      extraClasses: ['bgm-overlay-miss'],
      sendMessage,
      innerHtml: `
        <div class="bgm-u-miss-bar">
          <div class="bgm-u-miss-left">
            <span class="bgm-u-badge" aria-hidden="true">BGM</span>
            <span class="bgm-u-report-hint">${escapeHtml(hintText)}</span>
          </div>
          <div class="bgm-u-miss-actions">
            <button
              type="button"
              class="bgm-u-report-btn bgm-u-miss-btn"
              title="${escapeAttr(btnTooltip)}"
            >${escapeHtml(btnLabel)}</button>
            <button
              type="button"
              class="bgm-overlay-dismiss"
              title="${escapeAttr(dismissLabel)}"
              aria-label="${escapeAttr(dismissLabel)}"
            >×</button>
          </div>
        </div>
      `,
    });

    const missBtn = overlayRoot.querySelector('.bgm-u-miss-btn');
    if (missBtn) {
      missBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (missBtn.disabled) return;
        missBtn.disabled = true;
        missBtn.textContent = overlayMsg('overlayMissingSending', 'Sending…');
        try {
          const res = await sendMessage({
            action: 'reportMissingGame',
            shopDomain: hostname,
            externalId: retail.externalId,
            cleanedTitle: sanitizeCleanMissTitle(retail.title),
            isExpansion: Boolean(retail.isExpansion),
            isBoardgameCategory: true,
          });
          if (res?.ok) {
            const done = doc.createElement('span');
            done.className = 'bgm-u-report-done bgm-u-miss-done';
            done.textContent = overlayMsg('overlayMissingSent', 'Suggested, thanks!');
            missBtn.replaceWith(done);
            return;
          }
        } catch {
          // ignore network errors and allow retry
        }
        missBtn.disabled = false;
        missBtn.textContent = btnLabel;
      });
    }
  });
}

function createAmazonOverlayController({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  url,
  getUrl,
  hostname,
  profile,
  sendMessage,
  storageSession = typeof chrome !== 'undefined' ? chrome.storage?.session : null,
  storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
  bgmBadge,
  bgmGameCard,
  bgmClient,
  engine = getOverlayProfileEngine(),
  debounceMs = 150,
} = {}) {
  const resolveUrl = () => {
    if (typeof getUrl === 'function') return getUrl();
    if (url) return url;
    return win?.location?.href || doc?.location?.href || '';
  };
  const send =
    sendMessage ||
    ((payload) =>
      typeof chrome !== 'undefined' && chrome.runtime?.sendMessage
        ? chrome.runtime.sendMessage(payload)
        : Promise.resolve(null));
  const badgeApi = getBadgeApi(bgmBadge);
  const clientApi = getClientApi(bgmClient);
  const cardApi = bgmGameCard || getGameCardApi();

  let latestRunId = 0;
  let activeSignature = '';
  let debounceTimer = null;
  let pollTimer = null;
  let mutationObserver = null;
  let observing = false;

  function computeSignature() {
    const currentUrl = resolveUrl();
    const effectiveAsin =
      extractDomAsin(doc) || engine?.extractExternalId?.(currentUrl, null, profile) || '';
    const titleText = (doc?.querySelector?.('#productTitle')?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    return `${currentUrl}|${effectiveAsin}|${titleText}`;
  }

  async function evaluate() {
    const runId = ++latestRunId;
    const currentUrl = resolveUrl();
    activeSignature = computeSignature();

    const retail = extractRetailOverlayPayload(doc, currentUrl, profile, engine);
    if (!retail || retail.isBundle) {
      doc.getElementById('bgm-overlay')?.remove();
      return { status: 'abstained' };
    }

    const hasStrongId = Boolean(
      retail.bggId != null || retail.gtins?.length > 0 || retail.externalId
    );
    if (retail.isBoardgameCategory === false && !hasStrongId) {
      doc.getElementById('bgm-overlay')?.remove();
      return { status: 'non_game_skipped' };
    }

    const dismissKey = buildAmazonDismissKey(currentUrl, retail.externalId);
    if (storageSession?.get) {
      try {
        const stored = await storageSession.get(dismissKey);
        if (stored?.[dismissKey]) {
          return { status: 'dismissed' };
        }
      } catch {
        // ignore
      }
    }

    let res;
    let preparedStyles;
    let initialExpanded;
    try {
      const payload = buildAmazonResolvePayload(retail, hostname);
      preparedStyles = badgeApi.prepare(['src/content/game-overlay.css']);
      const domain = normalizeOverlayDomain(hostname);
      [res, , initialExpanded] = await Promise.all([
        sendWithTimeout(send, payload, 10000),
        preparedStyles.ready,
        readDomainOverlayExpanded({
          domain,
          defaultExpanded: defaultExpandedForOverlay({ activeAdapter: null, isInline: true }),
          storageLocal,
        }),
      ]);
    } catch {
      if (runId !== latestRunId) return { status: 'stale' };
      doc.getElementById('bgm-overlay')?.remove();
      return { status: 'error' };
    }

    if (runId !== latestRunId) {
      return { status: 'stale' };
    }

    if (res?.game) {
      doc.getElementById('bgm-overlay')?.remove();
      const { game } = res;
      const placement = resolveFlagshipPlacement(
        doc,
        null,
        profile?.product_overlay || null,
        hostname
      );
      const { overlay, overlayRoot } = createOverlayHost({
        doc,
        bgmBadge: badgeApi,
        cssFiles: preparedStyles.cssFiles,
        themeController: preparedStyles.themeController,
        dismissKey,
        storageSession,
        storageLocal,
        overlayCfg: profile?.product_overlay || null,
        hostname,
        initialExpanded,
        placement,
        sendMessage: send,
        innerHtml: buildOverlayShellHtml({
          brandUrl: clientApi.bgmUrl('/'),
          title: game.name || retail.title || 'BGM',
          showLoading: false,
        }),
      });
      if (runId !== latestRunId) {
        overlay.remove();
        return { status: 'stale' };
      }
      mountOverlayGameCard({
        doc,
        overlay,
        overlayRoot,
        gameData: res,
        hostname,
        retail,
        cardApi,
        sendMessage: send,
        isActive: () => runId === latestRunId,
      });
      return { status: 'matched', game };
    }

    const canSuggestMissing =
      !res?.ignored &&
      (res?.error === 'not_found' || res?.error === 'no_game') &&
      retail.isBoardgameCategory === true &&
      !retail.isBundle &&
      !retail.isAccessory &&
      Boolean(retail.externalId) &&
      Boolean(sanitizeCleanMissTitle(retail.title));

    if (canSuggestMissing) {
      await mountAmazonMissStrip({
        doc,
        bgmBadge: badgeApi,
        storageSession,
        dismissKey,
        overlayCfg: profile?.product_overlay || null,
        hostname,
        retail,
        sendMessage: send,
      });
      return { status: 'miss_prompt' };
    }

    doc.getElementById('bgm-overlay')?.remove();
    return { status: 'ignored_or_miss' };
  }

  function scheduleReevaluate() {
    const nextSig = computeSignature();
    if (nextSig === activeSignature) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (computeSignature() !== activeSignature) {
        doc.getElementById('bgm-overlay')?.remove();
        void evaluate();
      }
    }, debounceMs);
  }

  function onHistoryOrInputChange() {
    scheduleReevaluate();
  }

  function onAsinChange(e) {
    const target = e?.target;
    if (target?.id === 'ASIN' || target?.name === 'ASIN') {
      scheduleReevaluate();
    }
  }

  function observe() {
    const observeTarget = doc?.body || doc?.documentElement;
    if (observing || !observeTarget) return;
    observing = true;
    ensureHistoryHook(win);
    win?.addEventListener?.('popstate', onHistoryOrInputChange);
    win?.addEventListener?.(HISTORY_HOOK_EVENT, onHistoryOrInputChange);
    // Navigation API crosses the MV3 isolated/main world boundary on main-world replaceState.
    win?.navigation?.addEventListener?.('currententrychange', onHistoryOrInputChange);
    doc.addEventListener?.('change', onAsinChange, true);
    doc.addEventListener?.('click', onHistoryOrInputChange, true);
    pollTimer = setInterval(() => {
      if (!doc.hidden) {
        scheduleReevaluate();
      }
    }, 500);

    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver((records) => {
        const relevant = records.some((rec) => {
          const target = rec.target;
          const el = target?.nodeType === 1 ? target : target?.parentElement;
          return !el?.closest?.('#bgm-overlay');
        });
        if (relevant) {
          scheduleReevaluate();
        }
      });
      mutationObserver.observe(observeTarget, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['value'],
      });
    }
  }

  function disconnect() {
    observing = false;
    clearTimeout(debounceTimer);
    clearInterval(pollTimer);
    pollTimer = null;
    mutationObserver?.disconnect();
    mutationObserver = null;
    win?.removeEventListener?.('popstate', onHistoryOrInputChange);
    win?.removeEventListener?.(HISTORY_HOOK_EVENT, onHistoryOrInputChange);
    win?.navigation?.removeEventListener?.('currententrychange', onHistoryOrInputChange);
    doc?.removeEventListener?.('change', onAsinChange, true);
    doc?.removeEventListener?.('click', onHistoryOrInputChange, true);
  }

  return { evaluate, observe, disconnect };
}

function waitForDomReady(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || doc.readyState !== 'loading') return Promise.resolve();
  return new Promise((resolve) => {
    doc.addEventListener('DOMContentLoaded', resolve, { once: true });
  });
}

function waitForAmazonOverlayDom(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return Promise.resolve();
  const hasCoreDom = () =>
    Boolean(doc.querySelector?.('#productTitle') && doc.querySelector?.('#title_feature_div'));
  if (doc.readyState !== 'loading' || hasCoreDom()) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    let observer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      doc.removeEventListener?.('DOMContentLoaded', finish);
      resolve();
    };
    doc.addEventListener?.('DOMContentLoaded', finish, { once: true });
    const target = doc.documentElement || doc.body;
    if (typeof MutationObserver !== 'undefined' && target) {
      observer = new MutationObserver(() => {
        if (hasCoreDom() || doc.readyState !== 'loading') finish();
      });
      observer.observe(target, { childList: true, subtree: true });
    }
  });
}

function waitForAdapterDom(
  rootDoc = typeof document !== 'undefined' ? document : null,
  adapter = null,
  timeoutMs = 5000
) {
  if (!rootDoc) return Promise.resolve();
  const selectors = Array.isArray(adapter?.anchorSelectors) ? adapter.anchorSelectors : [];
  const hasAnchor = () => selectors.some((sel) => Boolean(rootDoc.querySelector?.(sel)));
  if (selectors.length === 0 || hasAnchor()) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    let observer = null;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      if (timer) clearTimeout(timer);
      resolve();
    };
    const target = rootDoc.documentElement || rootDoc.body;
    if (typeof MutationObserver !== 'undefined' && target) {
      observer = new MutationObserver(() => {
        if (hasAnchor()) finish();
      });
      observer.observe(target, { childList: true, subtree: true });
    }
    timer = setTimeout(finish, timeoutMs);
  });
}

function mountOverlayGameCard({
  doc,
  overlay,
  overlayRoot,
  gameData,
  hostname,
  activeAdapter = null,
  retail = null,
  cardApi = getGameCardApi(),
  sendMessage,
  isActive = () => true,
}) {
  const { game, collectionTypes, userRating, coverInjected, imageFetched } = gameData;
  const hasCover = Boolean(coverInjected ?? imageFetched);
  const coverPending = Boolean(gameData.coverPending && !hasCover && game.image_url);
  overlay.dataset.gameId = String(game.id);
  const loadingEl = overlayRoot.querySelector('.bgm-overlay-loading');
  let contentSlot = overlayRoot.querySelector('.bgm-overlay-content');
  if (!contentSlot) {
    contentSlot = doc.createElement('div');
    contentSlot.className = 'bgm-overlay-content';
    if (loadingEl) loadingEl.replaceWith(contentSlot);
  }
  const hintMeta = buildContextHintMeta(activeAdapter?.id || hostname, game);
  const hideCommunityRating = shouldHideCommunityRating({ hostname, activeAdapter });
  cardApi.mount(contentSlot, {
    variant: 'strip',
    game,
    collectionTypes,
    userRating,
    hasCover,
    coverPending,
    showReviewLink: false,
    hideWishlist: true,
    hideCommunityRating,
    contextHint: hintMeta.text,
    contextTone: hintMeta.tone,
    contextTitle: hintMeta.title,
    ...(sendMessage ? { sendMessage } : {}),
    reportContext: activeAdapter
      ? null
      : {
          shopDomain: hostname,
          externalId: retail?.externalId ?? null,
          gtin14: retail?.gtin || retail?.gtins?.[0] || null,
          suggestedTitle: retail?.title || '',
        },
  });
  bindPillCollectionSync(overlayRoot, game, collectionTypes, { hideCommunityRating });
  trackOverlayEvent('companion:overlay_view', {
    state: overlay?.classList?.contains('bgm-overlay-expanded') ? 'expanded' : 'compact',
    retailer: normalizeOverlayDomain(hostname),
  });
  if (coverPending) {
    void startDeferredOverlayCover({
      overlay,
      overlayRoot,
      cardApi,
      game,
      sendMessage,
      isActive,
    });
  }
}

async function evaluateRetailOverlay({
  doc = typeof document !== 'undefined' ? document : null,
  url = typeof location !== 'undefined' ? location.href : '',
  hostname = '',
  profile,
  sendMessage = (p) => chrome.runtime.sendMessage(p),
  bgmBadge,
  bgmClient,
  storageSession = typeof chrome !== 'undefined' ? chrome.storage?.session : null,
  storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
  engine = getOverlayProfileEngine(),
} = {}) {
  if (!doc || !profile?.product_overlay) return { status: 'abstained' };

  const retail = extractRetailOverlayPayload(doc, url, profile, engine);
  if (!retail || !retail.title) return { status: 'abstained' };
  if (doc.getElementById('bgm-overlay')) return { status: 'duplicate' };

  const cacheKey = `bgmOverlayDismissed:${url}`;
  if (storageSession?.get) {
    try {
      const stored = await storageSession.get(cacheKey);
      if (stored?.[cacheKey]) return { status: 'dismissed' };
    } catch {
      // ignore
    }
  }

  const badgeApi = getBadgeApi(bgmBadge);
  const clientApi = getClientApi(bgmClient);
  const cardApi = getGameCardApi();
  const overlayCfg = profile.product_overlay;
  const placement = resolveFlagshipPlacement(doc, null, overlayCfg, hostname);
  const multiCards = hasMultipleRetailProductCards(doc, hostname);
  const allowInlineError = Boolean(placement.isInline && !multiCards);

  const payload = {
    action: 'resolveGameOverlay',
    title: retail.title,
    shopDomain: hostname,
    pageType: 'product',
    deferCover: true,
  };
  if (retail.playerRange) payload.playerRange = retail.playerRange;
  if (retail.designer) payload.designer = retail.designer;
  if (retail.publisher) payload.publisher = retail.publisher;
  if (retail.sku) payload.sku = retail.sku;
  if (retail.externalId) payload.externalId = retail.externalId;
  if (retail.gtins?.length > 0) payload.gtins = retail.gtins;
  if (retail.gtin) payload.gtin = retail.gtin;
  if (retail.isExpansion) payload.isExpansion = true;
  if (retail.bggId != null) payload.bggId = retail.bggId;
  else payload.catalog = true;

  const openHost = async (hostTitle, showLoading) => {
    const { cssFiles, themeController, ready } = badgeApi.prepare(['src/content/game-overlay.css']);
    await ready;
    if (doc.getElementById('bgm-overlay')) return null;
    return openConfiguredOverlayHost({
      doc,
      bgmBadge: badgeApi,
      cssFiles,
      themeController,
      brandUrl: clientApi.bgmUrl('/'),
      title: hostTitle,
      showLoading,
      dismissKey: cacheKey,
      storageSession,
      storageLocal,
      overlayCfg,
      hostname,
      sendMessage,
    });
  };

  if (!allowInlineError) {
    let res;
    try {
      res = await sendWithTimeout(sendMessage, payload, 10000);
    } catch {
      doc.getElementById('bgm-overlay')?.remove();
      return { status: 'not_found_suppressed' };
    }
    if (!res || res.error || !res.game) {
      doc.getElementById('bgm-overlay')?.remove();
      return { status: 'not_found_suppressed' };
    }
    const host = await openHost(res.game.name || retail.title, false);
    if (!host) return { status: 'duplicate' };
    mountOverlayGameCard({
      doc,
      overlay: host.overlay,
      overlayRoot: host.overlayRoot,
      gameData: res,
      hostname,
      retail,
      cardApi,
      sendMessage,
    });
    return { status: 'matched', game: res.game };
  }

  const host = await openHost(retail.title, true);
  if (!host) return { status: 'duplicate' };
  const { overlay, overlayRoot } = host;

  console.debug('[BGM overlay] resolving game for title:', retail.title);

  let gameData;
  try {
    const res = await sendWithTimeout(sendMessage, payload, 10000);
    console.debug('[BGM overlay] SW response:', res);
    if (!res || res.error || !res.game) {
      showOverlayError(overlay, res?.error || 'no_game');
      return { status: 'error' };
    }
    gameData = res;
  } catch (e) {
    console.warn('[BGM overlay] SW call failed:', e.message);
    showOverlayError(overlay, e.message);
    return { status: 'error' };
  }

  mountOverlayGameCard({
    doc,
    overlay,
    overlayRoot,
    gameData,
    hostname,
    retail,
    cardApi,
    sendMessage,
  });
  return { status: 'matched', game: gameData.game };
}

async function bgmGameOverlay() {
  if (typeof chrome === 'undefined' || !chrome.runtime) return;

  const hostname = location.hostname.replace(/^www\./, '');
  const isPlatformSite =
    BGA_ADAPTER.matchesHost(location.hostname) ||
    YUCATA_ADAPTER.matchesHost(location.hostname) ||
    BGG_ADAPTER.matchesHost(location.hostname);

  // Run startup IPC/storage checks in parallel so DOM detection starts immediately at document_end.
  const [pref, , prefetchedProfile] = await Promise.all([
    Promise.resolve(chrome.storage?.local?.get?.('bgmOverlaysEnabled')).catch(() => null),
    BgmClient.getBaseUrl().catch(() => {}),
    isPlatformSite
      ? Promise.resolve(null)
      : findProductOverlayProfile({
          url: location.href,
          hostname,
          sendMessage: (msg) => chrome.runtime.sendMessage(msg),
          getBuiltInUrl: (path) => chrome.runtime.getURL(path),
        }),
  ]);
  if (pref && pref.bgmOverlaysEnabled === false) return;

  let title = null;
  let bggId = null;
  let activeAdapter = null;

  if (BGA_ADAPTER.matchesHost(location.hostname)) {
    await waitForDomReady(document);
    if (!BGA_ADAPTER.isProductPage()) return;
    activeAdapter = BGA_ADAPTER;
    title = await BGA_ADAPTER.extractTitleAsync();
  } else if (YUCATA_ADAPTER.matchesHost(location.hostname)) {
    await waitForDomReady(document);
    if (!YUCATA_ADAPTER.isProductPage()) return;
    activeAdapter = YUCATA_ADAPTER;
    title = YUCATA_ADAPTER.extractTitle();
  } else if (BGG_ADAPTER.matchesHost(location.hostname)) {
    await waitForDomReady(document);
    const evaluateBgg = async () => {
      if (!BGG_ADAPTER.isProductPage()) {
        document.getElementById('bgm-overlay')?.remove();
        return;
      }
      const currentBggId = BGG_ADAPTER.extractBggId();
      const existing = document.getElementById('bgm-overlay');
      if (existing && existing.dataset.bggId === String(currentBggId)) return;
      existing?.remove();

      await waitForAdapterDom(document, BGG_ADAPTER, 5000);
      if (!BGG_ADAPTER.isProductPage()) return;
      const latestBggId = BGG_ADAPTER.extractBggId();
      const latestTitle = BGG_ADAPTER.extractTitle();
      if (!latestTitle) return;

      const cacheKey = `bgmOverlayDismissed:${location.href}`;
      try {
        const stored = await chrome.storage.session.get(cacheKey);
        if (stored[cacheKey]) return;
      } catch (_) {
        // ignore
      }

      const {
        cssFiles: overlayCssFiles,
        themeController,
        ready,
      } = BgmBadge.prepare(['src/content/game-overlay.css']);
      await ready;
      if (document.getElementById('bgm-overlay')) return;

      const { overlay, overlayRoot } = await openConfiguredOverlayHost({
        doc: document,
        bgmBadge: BgmBadge,
        cssFiles: overlayCssFiles,
        themeController,
        brandUrl: BgmClient.bgmUrl('/'),
        title: latestTitle,
        showLoading: true,
        dismissKey: cacheKey,
        storageSession: chrome.storage.session,
        storageLocal: chrome.storage?.local,
        activeAdapter: BGG_ADAPTER,
        overlayCfg: null,
        hostname,
      });
      if (latestBggId != null) overlay.dataset.bggId = String(latestBggId);

      try {
        const payload = {
          action: 'resolveGameOverlay',
          title: latestTitle,
          shopDomain: hostname,
          pageType: 'unknown',
          deferCover: true,
        };
        if (latestBggId != null) payload.bggId = latestBggId;

        const res = await sendWithTimeout((p) => chrome.runtime.sendMessage(p), payload, 10000);
        if (!res || res.error || !res.game) {
          showOverlayError(overlay, res?.error || 'no_game');
          return;
        }
        mountOverlayGameCard({
          doc: document,
          overlay,
          overlayRoot,
          gameData: res,
          hostname,
          activeAdapter: BGG_ADAPTER,
          sendMessage: (p) => chrome.runtime.sendMessage(p),
        });
      } catch (e) {
        console.warn('[BGM overlay] SW call failed:', e.message);
        showOverlayError(overlay, e.message);
      }
    };

    ensureHistoryHook(window);
    let bggEvalTimer = null;
    const scheduleBggEval = () => {
      if (bggEvalTimer) clearTimeout(bggEvalTimer);
      bggEvalTimer = setTimeout(() => {
        void evaluateBgg();
      }, 150);
    };
    window.addEventListener('popstate', scheduleBggEval);
    window.addEventListener(HISTORY_HOOK_EVENT, scheduleBggEval);
    window.navigation?.addEventListener?.('currententrychange', scheduleBggEval);

    // Watch for AngularJS re-rendering the header and detaching #bgm-overlay
    const target = document.documentElement || document.body;
    if (typeof MutationObserver !== 'undefined' && target) {
      let lastHadOverlay = false;
      const domObs = new MutationObserver(() => {
        const hasOverlay = Boolean(document.getElementById('bgm-overlay'));
        if (lastHadOverlay && !hasOverlay && BGG_ADAPTER.isProductPage()) {
          scheduleBggEval();
        }
        lastHadOverlay = hasOverlay;
      });
      domObs.observe(target, { childList: true, subtree: true });
    }

    await evaluateBgg();
    return;
  } else {
    const profile = prefetchedProfile;
    if (!profile?.product_overlay) return;

    if (isAmazonHost(hostname)) {
      await waitForAmazonOverlayDom(document);
      const controller = createAmazonOverlayController({
        doc: document,
        win: window,
        hostname,
        profile,
      });
      controller.observe();
      await controller.evaluate();
      return;
    }

    await waitForDomReady(document);
    await evaluateRetailOverlay({
      doc: document,
      url: location.href,
      hostname,
      profile,
    });
    return;
  }

  if (!title) return;

  // Deduplication: don't inject twice on the same page
  if (document.getElementById('bgm-overlay')) return;

  // Check session dismiss cache
  const cacheKey = `bgmOverlayDismissed:${location.href}`;
  try {
    const stored = await chrome.storage.session.get(cacheKey);
    if (stored[cacheKey]) return;
  } catch (_) {
    // ignore
  }

  const {
    cssFiles: overlayCssFiles,
    themeController,
    ready,
  } = BgmBadge.prepare(['src/content/game-overlay.css']);
  await ready;

  const { overlay, overlayRoot } = await openConfiguredOverlayHost({
    doc: document,
    bgmBadge: BgmBadge,
    cssFiles: overlayCssFiles,
    themeController,
    brandUrl: BgmClient.bgmUrl('/'),
    title,
    showLoading: true,
    dismissKey: cacheKey,
    storageSession: chrome.storage.session,
    storageLocal: chrome.storage?.local,
    activeAdapter,
    overlayCfg: null,
    hostname,
  });

  console.debug('[BGM overlay] resolving game for title:', title);

  let gameData;
  try {
    const payload = {
      action: 'resolveGameOverlay',
      title,
      shopDomain: hostname,
      pageType: 'unknown',
      deferCover: true,
    };
    if (bggId != null) payload.bggId = bggId;

    const res = await sendWithTimeout((p) => chrome.runtime.sendMessage(p), payload, 10000);
    console.debug('[BGM overlay] SW response:', res);
    if (!res || res.error || !res.game) {
      showOverlayError(overlay, res?.error || 'no_game');
      return;
    }
    gameData = res;
  } catch (e) {
    console.warn('[BGM overlay] SW call failed:', e.message);
    showOverlayError(overlay, e.message);
    return;
  }

  mountOverlayGameCard({
    doc: document,
    overlay,
    overlayRoot,
    gameData,
    hostname,
    activeAdapter,
    sendMessage: (p) => chrome.runtime.sendMessage(p),
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime && typeof document !== 'undefined') {
  bgmGameOverlay();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    extractTitleFromProfile,
    extractBggIdFromDoc,
    extractRetailOverlayPayload,
    hasMultipleRetailProductCards,
    evaluateRetailOverlay,
    createAmazonOverlayController,
    isAmazonHost,
    findProductOverlayProfile,
    resolveInsertTarget,
    resolveFlagshipPlacement,
    findRetailInlineAnchor,
    waitForAmazonOverlayDom,
    waitForAdapterDom,
    shouldHideCommunityRating,
    mountOverlayGameCard,
    buildContextHint,
    buildContextHintMeta,
    buildOverlayShellHtml,
    createOverlayHost,
    updateOverlayPillMeta,
    bindPillCollectionSync,
    BGA_ADAPTER,
    YUCATA_ADAPTER,
    BGG_ADAPTER,
    OVERLAY_MODE_STORAGE_KEY,
    normalizeOverlayDomain,
    defaultExpandedForOverlay,
    readDomainOverlayExpanded,
    writeDomainOverlayExpanded,
  };
}
