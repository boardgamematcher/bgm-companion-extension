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
  const loadingEl = root.querySelector('.bgm-overlay-loading');
  if (!loadingEl) return;
  loadingEl.outerHTML = `<div class="bgm-overlay-error">${escapeHtml(formatOverlayError(code))}</div>`;
}

function cleanText(raw, config) {
  if (typeof raw !== 'string') return '';
  let text = raw.trim();
  if (!config) return text;
  const flags = typeof config.flags === 'string' ? config.flags : '';
  if (config.strip_suffix_pattern) {
    text = text.replace(new RegExp(config.strip_suffix_pattern, flags), '');
  }
  if (config.strip_prefix_pattern) {
    text = text.replace(new RegExp(config.strip_prefix_pattern, flags), '');
  }
  return text.trim();
}

function getOverlayProfileExtractor() {
  if (typeof ProfileExtractor !== 'undefined') return ProfileExtractor;
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    return module.require('../lib/profile-extractor.js');
  }
  return null;
}

function extractJsonLdTitle(rootDoc, selector = 'script[type="application/ld+json"]') {
  return getOverlayProfileExtractor()?.extractJsonLdTitle(rootDoc, selector) ?? null;
}

function extractFallbackTitle(rootDoc, fallback) {
  if (!fallback) return null;
  if (typeof fallback === 'string') {
    const text = rootDoc.querySelector(fallback)?.textContent?.trim();
    return text || null;
  }
  if (typeof fallback !== 'object') return null;

  if (fallback.type === 'json_ld') {
    return extractJsonLdTitle(rootDoc, fallback.selector || 'script[type="application/ld+json"]');
  }

  if (!fallback.selector) return null;
  const el = rootDoc.querySelector(fallback.selector);
  if (!el) return null;
  const raw = fallback.attr ? el.getAttribute(fallback.attr) : el.textContent;
  const cleaned = cleanText(raw, fallback);
  return cleaned || null;
}

function extractTitleFromProfile(rootDoc, profile) {
  if (!rootDoc || !profile) return null;

  if (profile.selector) {
    const el = rootDoc.querySelector(profile.selector);
    const cleaned = el ? cleanText(el.textContent, profile.name_cleanup) : '';
    if (cleaned) return cleaned;
  }

  const fallbacks = profile.product_overlay?.title_fallbacks;
  if (Array.isArray(fallbacks)) {
    for (const fb of fallbacks) {
      const title = extractFallbackTitle(rootDoc, fb);
      if (title) return title;
    }
  }

  return null;
}

function extractBggIdFromDoc(rootDoc, profile) {
  const selector = profile?.product_overlay?.bgg_link_selector || profile?.bgg_id_selector;
  if (rootDoc && selector) {
    const el = rootDoc.querySelector(selector);
    if (el) {
      const href = el.href || el.getAttribute?.('href') || '';
      const match = href.match(/\/boardgame\/(\d+)/);
      if (match) return parseInt(match[1], 10);
    }
  }
  const product = getOverlayProfileExtractor()?.collectSingleProductJsonLd?.(rootDoc);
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

function matchProfileByUrl(profiles, url) {
  if (!Array.isArray(profiles) || !url) return null;
  for (const p of profiles) {
    if (!p?.url_pattern) continue;
    try {
      if (new RegExp(p.url_pattern).test(url)) return p;
    } catch (_) {
      // ignore invalid regex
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
    const matched = matchProfileByUrl(data?.profiles, url);
    return matched?.product_overlay ? matched : null;
  } catch (_) {
    return null;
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
  anchorSelectors: ['.game_panel_header', '#game_play_header', '.panel-header'],
  matchesHost(hostname) {
    return hostname === 'boardgamearena.com' || hostname === 'en.boardgamearena.com';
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
  // Poll for up to 3 s before giving up.
  async extractTitleAsync(rootDoc = document) {
    for (let i = 0; i < 30; i++) {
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
    return docTitle || null;
  },
};

const RETAIL_INLINE_ANCHORS = [
  {
    match: (host) => host === 'philibertnet.com',
    selectors: [
      '.pb-right-column #buy_block',
      '#buy_block',
      '.product-prices',
      '.pb-center-column h1',
    ],
  },
  {
    match: (host) => /^amazon\./i.test(host),
    selectors: ['#title_feature_div', '#corePriceDisplay_desktop_feature_div', '#titleSection'],
  },
  {
    match: (host) => host === 'ludum.fr',
    selectors: ['.product-prices', '.product-add-to-cart', 'h1.h1'],
  },
  {
    match: (host) => host === 'board-game.co.uk' || host === 'zatu.com',
    selectors: ['.product-info-price', '.price-box', 'h1.page-title'],
  },
];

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

function buildContextHint(adapterId, game) {
  if (adapterId === 'bga' || adapterId === 'yucata') {
    return overlayMsg('overlayHintPlayers', 'Find BGM players for this game');
  }
  const platforms = Array.isArray(game?.digital_platforms) ? game.digital_platforms : [];
  if (platforms.length > 0) {
    const names = platforms
      .slice(0, 2)
      .map((p) => (typeof p === 'string' ? p : p?.name || p?.slug || ''))
      .filter(Boolean)
      .join(', ');
    if (names) {
      return overlayMsg('overlayHintPlayableOn', `Playable online: ${names}`);
    }
  }
  return '';
}

async function bgmGameOverlay() {
  if (typeof chrome === 'undefined' || !chrome.runtime) return;

  // Respect Panel 5 Settings toggle (bgmOverlaysEnabled, default true)
  try {
    const pref = await chrome.storage?.local?.get?.('bgmOverlaysEnabled');
    if (pref && pref.bgmOverlaysEnabled === false) return;
  } catch (_) {
    // ignore
  }

  await BgmClient.getBaseUrl().catch(() => {});

  const hostname = location.hostname.replace(/^www\./, '');
  let title = null;
  let bggId = null;
  let gtin = null;
  let designer = null;
  let overlayCfg = null;
  let activeAdapter = null;
  let playerRange;

  if (BGA_ADAPTER.matchesHost(location.hostname)) {
    if (!BGA_ADAPTER.isProductPage()) return;
    activeAdapter = BGA_ADAPTER;
    title = await BGA_ADAPTER.extractTitleAsync();
  } else if (YUCATA_ADAPTER.matchesHost(location.hostname)) {
    if (!YUCATA_ADAPTER.isProductPage()) return;
    activeAdapter = YUCATA_ADAPTER;
    title = YUCATA_ADAPTER.extractTitle();
  } else if (BGG_ADAPTER.matchesHost(location.hostname)) {
    if (!BGG_ADAPTER.isProductPage()) return;
    activeAdapter = BGG_ADAPTER;
    bggId = BGG_ADAPTER.extractBggId();
    title = BGG_ADAPTER.extractTitle();
  } else {
    const profile = await findProductOverlayProfile({
      url: location.href,
      hostname,
      sendMessage: (msg) => chrome.runtime.sendMessage(msg),
      getBuiltInUrl: (path) => chrome.runtime.getURL(path),
    });
    if (!profile?.product_overlay) return;
    overlayCfg = profile.product_overlay;
    title = extractTitleFromProfile(document, profile);
    const extractor = getOverlayProfileExtractor();
    if (hostname === 'philibertnet.com' && extractor?.philibertProduct) {
      const product = extractor.philibertProduct(document, title);
      if (!product) return;
      title = product.name;
      playerRange =
        product.playerRange || extractor.extractPlayerRangeFromDoc?.(document) || undefined;
    } else {
      playerRange = extractor?.extractPlayerRangeFromDoc?.(document) || undefined;
    }
    bggId = extractBggIdFromDoc(document, profile);
    gtin = extractor?.extractGtinFromDoc?.(document, location.href) || null;
    designer = extractor?.extractDesignerFromDoc?.(document) || null;
    // Retail subtitles can identify an expansion. Never truncate them to a base game.
    if (title && !bggId) title = catalogSearchTitle(title, hostname);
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

  const dismissLabel =
    (typeof chrome !== 'undefined' && chrome.i18n?.getMessage?.('cardDismiss')) || 'Dismiss';
  const loadingLabel =
    (typeof chrome !== 'undefined' && chrome.i18n?.getMessage?.('cardLoading')) || 'Loading…';

  const overlay = BgmBadge.createDetailSurface({
    id: 'bgm-overlay',
    themeController,
    cssFiles: overlayCssFiles,
    innerHtml: `
      <div class="bgm-overlay-header">
        <a class="bgm-overlay-brand" href="${escapeAttr(BgmClient.bgmUrl('/'))}" target="_blank" rel="noopener noreferrer">
          <div class="bgm-overlay-logo">BGM</div>
          <span class="bgm-overlay-title">BoardGameMatcher</span>
        </a>
        <button type="button" class="bgm-overlay-dismiss" title="${escapeAttr(dismissLabel)}" aria-label="${escapeAttr(dismissLabel)}">×</button>
      </div>
      <div class="bgm-overlay-loading">
        <div class="bgm-spinner"></div>
        <span>${escapeHtml(loadingLabel)}</span>
      </div>
    `,
  });

  const overlayRoot = overlay.shadowRoot;
  overlayRoot.querySelector('.bgm-overlay-dismiss').addEventListener('click', async () => {
    overlay.classList.add('bgm-hidden');
    setTimeout(() => overlay.remove(), 250);
    try {
      await chrome.storage.session.set({ [cacheKey]: true });
    } catch (_) {
      // ignore
    }
  });

  BgmGameCard.bindOpenTabLinks(overlayRoot);

  const { anchor, position, isInline } = resolveFlagshipPlacement(
    document,
    activeAdapter,
    overlayCfg,
    hostname
  );
  if (isInline) {
    overlay.classList.add('bgm-overlay-inline');
  }
  anchor.insertAdjacentElement(position, overlay);

  console.debug('[BGM overlay] resolving game for title:', title);

  let gameData;
  try {
    const payload = { action: 'resolveGameOverlay', title };
    if (playerRange) payload.playerRange = playerRange;
    if (designer) payload.designer = designer;
    if (gtin) payload.gtin = gtin;
    if (bggId != null) payload.bggId = bggId;
    else if (overlayCfg) payload.catalog = true;

    const sendPromise = chrome.runtime.sendMessage(payload);
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), 10000)
    );
    const res = await Promise.race([sendPromise, timeoutPromise]);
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

  const { game, collectionTypes, userRating, coverInjected, imageFetched } = gameData;
  overlay.dataset.gameId = String(game.id);
  const loadingEl = overlayRoot.querySelector('.bgm-overlay-loading');
  const contentSlot = document.createElement('div');
  contentSlot.className = 'bgm-overlay-content';
  loadingEl.replaceWith(contentSlot);

  BgmGameCard.mount(contentSlot, {
    variant: 'overlay',
    game,
    collectionTypes,
    userRating,
    hasCover: Boolean(coverInjected ?? imageFetched),
    showReviewLink: true,
    hideWishlist: true,
    contextHint: buildContextHint(activeAdapter?.id || hostname, game),
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime && typeof document !== 'undefined') {
  bgmGameOverlay();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    extractTitleFromProfile,
    extractBggIdFromDoc,
    findProductOverlayProfile,
    resolveInsertTarget,
    resolveFlagshipPlacement,
    findRetailInlineAnchor,
    buildContextHint,
    BGA_ADAPTER,
    YUCATA_ADAPTER,
    BGG_ADAPTER,
  };
}
