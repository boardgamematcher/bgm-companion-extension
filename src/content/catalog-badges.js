// BGM Catalog Badges — injects a BGM info badge on each game image of a
// catalog/listing page, showing game details on hover.
//  - Veepee (and Privalia): every image listed in __NEXT_DATA__.
//  - Profiles with `catalog_badges: true` (e.g. Parkage, Philibert): each card
//    (card_selector + image_selector, title from selector) whose title is a
//    game known to BoardGameMatcher.

(async function bgmCatalogBadges() {
  if (
    typeof chrome === 'undefined' ||
    !chrome.runtime ||
    (typeof module !== 'undefined' && module.exports)
  ) {
    return;
  }
  // Run startup IPC/storage checks in parallel so DOM scan begins immediately at document_end.
  let pattern;
  try {
    const [, pref, res] = await Promise.all([
      BgmClient.getBaseUrl().catch(() => {}),
      Promise.resolve(chrome.storage?.local?.get?.('bgmOverlaysEnabled')).catch(() => null),
      chrome.runtime.sendMessage({
        action: 'checkSiteSupport',
        domain: location.hostname,
        url: location.href,
      }),
    ]);
    if (pref && pref.bgmOverlaysEnabled === false) return;
    if (res?.supported) pattern = res.pattern;
  } catch {
    return;
  }

  const hasCatalogCardSelector = Boolean(pattern?.catalog_badges && pattern.card_selector);
  if (hasCatalogCardSelector) {
    await waitForAmazonCatalogDom(document, pattern.card_selector);
  } else {
    await waitForDomReady(document);
  }
  if (!document.body) return;

  // Veepee's product page is outside the catalog profile
  if (isVeepeeHost()) watchVeepeeProductPage();
  if (!pattern) return;

  if (
    pattern?.catalog_badges &&
    pattern.card_selector &&
    pattern.selector &&
    pattern.image_selector
  ) {
    injectBadges((emitTargets) => readDomGames(pattern, emitTargets));
    return;
  }

  if (!isVeepeeCatalog() || pattern?.data_source !== 'next_data') return;

  // __NEXT_DATA__ may not yet contain catalog items on SPA navigation; retry once
  let games = readNextDataGames(pattern);
  if (!games.length) {
    await new Promise((r) => setTimeout(r, 1500));
    games = readNextDataGames(pattern);
    if (!games.length) return;
  }

  injectNextDataBadges(games);
})();

function waitForDomReady(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || doc.readyState !== 'loading') return Promise.resolve();
  return new Promise((resolve) => {
    doc.addEventListener('DOMContentLoaded', resolve, { once: true });
  });
}

function waitForAmazonCatalogDom(
  doc = typeof document !== 'undefined' ? document : null,
  cardSelector,
  batchWaitMs = 120
) {
  if (!doc || doc.readyState !== 'loading') return Promise.resolve();
  const hasCard = () => Boolean(doc.body && cardSelector && doc.querySelector?.(cardSelector));

  return new Promise((resolve) => {
    let settled = false;
    let observer = null;
    let batchTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(batchTimer);
      observer?.disconnect();
      doc.removeEventListener?.('DOMContentLoaded', finish);
      resolve();
    };
    const scheduleBatch = () => {
      if (batchTimer) return;
      batchTimer = setTimeout(finish, batchWaitMs);
    };
    doc.addEventListener?.('DOMContentLoaded', finish, { once: true });
    if (hasCard()) {
      scheduleBatch();
      return;
    }
    const target = doc.documentElement || doc.body;
    if (typeof MutationObserver !== 'undefined' && target) {
      observer = new MutationObserver(() => {
        if (doc.readyState !== 'loading') {
          finish();
          return;
        }
        if (hasCard()) {
          scheduleBatch();
        }
      });
      observer.observe(target, { childList: true, subtree: true });
    }
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────

function isVeepeeHost() {
  return /veepee\.|privalia\.com/.test(location.hostname);
}

function isVeepeeCatalog() {
  return isVeepeeHost() && /\/catalog\//.test(location.pathname);
}

function isVeepeeProductPage() {
  return isVeepeeHost() && /\/product\/\d+\/\d+/.test(location.pathname);
}

// Name and blurb of the current sale (Veepee: initialState.Sale.result), e.g.
// "Jeux de sociète et puzzles". Prefers the live Redux store over __NEXT_DATA__
// because Next.js leaves __NEXT_DATA__ frozen on client-side SPA navigation.
function readSaleText() {
  const path = 'props.initialState.Sale.result';
  let sale;
  const redux = ProfileExtractor.findReactReduxState(document);
  if (redux) sale = ProfileExtractor.walkPath({ props: { initialState: redux } }, path);
  if (!sale) {
    try {
      sale = ProfileExtractor.walkPath(
        JSON.parse(document.getElementById('__NEXT_DATA__')?.textContent || ''),
        path
      );
    } catch {
      // ignore malformed __NEXT_DATA__
    }
  }
  return [sale?.name, sale?.brandInfo].filter((t) => typeof t === 'string').join(' ');
}

// Board-game sale keywords (FR/EN/DE/ES/IT/NL, including Veepee's "sociète" typo)
// and major board-game publishers commonly featured in Veepee flash sales.
// Uses explicit board-game phrases rather than bare "jeu"/"jeux"/"spiel" so
// fashion or beauty copy ("un jeu de matières", "jeu concours") never matches.
const VEEPEE_PUBLISHERS =
  'asmodee|gigamic|iello|blackrock\\s+games|matagot|libellud|repos\\s+production|space\\s+cowboys|days\\s+of\\s+wonder|ravensburger|kosmos|smartgames|blue\\s+orange|cocktail\\s+games|catch\\s+up\\s+games|dujardin|bioviva|hasbro\\s+gaming|haba|pegasus\\s+spiele|schmidt\\s+spiele|stonemaier|czech\\s+games|z-man\\s+games|fantasy\\s+flight|cmon|devir';

const VEEPEE_GAME_SALE_RE = new RegExp(
  `\\b(?:jeux?\\s+de\\s+(?:soci[eéè]t[eé]?|cartes?|plateau|strat[eé]gie|r[oô]le(?:s)?|famille|ambiance|r[eé]flexion|construction)|jeux\\s+(?:et|&)\\s+jouets|soci[eéè]t[eé]|puzzles?|board\\s*games?|card\\s*games?|tabletop|brettspiel(?:e)?|gesellschaftsspiel(?:e)?|kartenspiel(?:e)?|familienspiel(?:e)?|kinderspiel(?:e)?|juegos?\\s+de\\s+mesa|giochi\\s+da\\s+tavolo|gioco\\s+da\\s+tavolo|bordspel(?:len)?|${VEEPEE_PUBLISHERS})\\b`,
  'i'
);

// Stricter item-level markers used when sale metadata is absent (e.g. direct
// product-page loads or brand-only sales). Avoids matching generic words like
// "game" on apparel or accessories.
const VEEPEE_GAME_ITEM_RE = new RegExp(
  `(?:\\b(?:jeu(?:x)?\\s+de\\s+(?:soci[eéè]t[eé]?|cartes?|plateau|strat[eé]gie|r[oô]le(?:s)?)|board\\s*game|card\\s*game|brettspiel|gesellschaftsspiel|juego\\s+de\\s+mesa|gioco\\s+da\\s+tavolo|${VEEPEE_PUBLISHERS})\\b|\\b\\d+(?:\\s*(?:[àa–-]|to|bis)\\s*(?:plus\\s+de\\s+)?\\d+)?\\s*(?:joueurs?|players?|spieler|jugadores?|giocatori)\\b|jusqu'[àa]\\s*\\d+\\s*joueurs?)`,
  'i'
);

function isVeepeeBoardGameSale(rawNames = []) {
  const saleContext = `${readSaleText()} ${document.title || ''}`.trim();
  if (saleContext && VEEPEE_GAME_SALE_RE.test(saleContext)) return true;
  if (!rawNames.length) return false;
  const matched = rawNames.filter((n) => VEEPEE_GAME_ITEM_RE.test(n)).length;
  const minMatches = Math.min(2, rawNames.length);
  return matched >= minMatches && matched / rawNames.length >= 0.3;
}

function isVeepeeBoardGameProduct(title) {
  const saleText = readSaleText();
  if (saleText && VEEPEE_GAME_SALE_RE.test(saleText)) return true;
  const productContext = `${title || ''} ${document.title || ''}`.trim();
  return Boolean(productContext && VEEPEE_GAME_ITEM_RE.test(productContext));
}

function readNextDataGames(pattern) {
  return ProfileExtractor.extractShopItems(document, pattern, { includeRawName: true }).map(
    (item) => ({
      name: item.name,
      rawName: item.rawName,
      imageUrl: item.image,
    })
  );
}

// Cards on the page as { img, name, game }, from the profile's selectors. Only
// games BGM knows about are returned (title lookups are cached per page).
const knownTitles = new Map();

function catalogEntryKey(entry) {
  if (typeof entry === 'string') return entry;
  const name = entry?.name || entry?.title || '';
  const gtin = entry?.gtins?.[0] || entry?.gtin || '';
  const pr = entry?.playerRange
    ? `${entry.playerRange.min ?? ''}-${entry.playerRange.max ?? ''}`
    : '';
  return `${name}|${entry?.bggId ?? ''}|${gtin}|${entry?.externalId || ''}|${entry?.sku || ''}|${entry?.isExpansion ? 1 : 0}|${pr}`;
}

function hasStructuredItemId(item) {
  return Boolean(
    item?.bggId != null ||
    item?.bgg_id != null ||
    item?.gtin ||
    item?.gtins?.length > 0 ||
    item?.externalId ||
    item?.external_id
  );
}

function buildQueryDedupeKey(entry) {
  const pr = entry.playerRange
    ? `${entry.playerRange.min ?? ''}-${entry.playerRange.max ?? ''}`
    : '';
  return `${entry.query || entry.rawTitle || ''}|${entry.bggId ?? ''}|${entry.gtins[0] || entry.gtin || ''}|${entry.externalId || ''}|${entry.sku || ''}|${entry.isExpansion ? 1 : 0}|${pr}`;
}

function hasPageLayout() {
  try {
    return Boolean(document.body?.getBoundingClientRect?.().width > 0);
  } catch {
    return false;
  }
}

function isInsideHiddenContainer(el) {
  if (!el?.closest) return false;
  // Never filter on `[aria-hidden="true"]`: shops like Amazon wrap visible
  // product thumbnails in `<a aria-hidden="true" tabindex="-1">` so screen
  // readers do not announce both the image link and the title link.
  if (el.closest('[hidden], .tab-pane:not(.active), .d-none')) return true;
  let cur = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (getComputedStyle(cur).display === 'none') return true;
    cur = cur.parentElement;
  }
  return false;
}

function partitionAndOrderTargets(targets, { skipHidden = hasPageLayout() } = {}) {
  const viewportHeight =
    typeof globalThis.innerHeight === 'number' && globalThis.innerHeight > 0
      ? globalThis.innerHeight
      : 900;
  const viewportWidth =
    typeof globalThis.innerWidth === 'number' && globalThis.innerWidth > 0
      ? globalThis.innerWidth
      : 1440;
  const inViewport = [];
  const belowFold = [];
  const deferred = [];

  for (const target of targets) {
    if (skipHidden && isInsideHiddenContainer(target.img)) continue;
    const rect = target.img?.getBoundingClientRect?.();
    const hasBox = Boolean(rect && rect.width > 0 && rect.height > 0);
    const isHorizOffscreen =
      hasBox &&
      typeof rect.left === 'number' &&
      typeof rect.right === 'number' &&
      (rect.right <= 0 || rect.left >= viewportWidth);
    if (skipHidden && isHorizOffscreen) continue;
    if (!hasBox) {
      deferred.push(target);
    } else if (rect.bottom >= 0 && rect.top <= viewportHeight) {
      inViewport.push({ target, top: rect.top });
    } else {
      belowFold.push({ target, top: rect.top });
    }
  }

  inViewport.sort((a, b) => a.top - b.top);
  belowFold.sort((a, b) => a.top - b.top);
  return [...inViewport.map((x) => x.target), ...belowFold.map((x) => x.target), ...deferred];
}

async function readDomGames(
  pattern,
  emitTargets,
  { firstChunkSize = 24, restChunkSize = 60, lookup } = {}
) {
  const rawTargets = ProfileExtractor.extractShopItems(document, pattern, {
    includeElements: true,
    deduplicate: false,
    filterAccessories: false,
  })
    .filter((item) => {
      if (!item.imageElement) return false;
      if (item.is_bundle || item.is_boardgame_category === false) return false;
      if (item.is_accessory && !hasStructuredItemId(item)) return false;
      return true;
    })
    .map((item) => ({
      img: item.imageElement,
      card:
        item.cardElement ||
        (pattern.card_selector ? item.imageElement.closest?.(pattern.card_selector) : null) ||
        null,
      name: item.name,
      titleVariants: Array.isArray(item.titleVariants) ? item.titleVariants : [],
      bggId: item.bgg_id ?? null,
      gtin: item.gtin ?? null,
      gtins: Array.isArray(item.gtins) ? item.gtins : item.gtin ? [item.gtin] : [],
      externalId: item.external_id ?? null,
      sku: item.sku ?? null,
      publisher: item.publisher ?? null,
      designer: item.designer ?? null,
      playerRange: item.playerRange ?? null,
      isExpansion: Boolean(item.is_expansion),
      isBundle: Boolean(item.is_bundle),
      isBoardgameCategory:
        item.is_boardgame_category === undefined ? null : item.is_boardgame_category,
      ...(pattern.badge_corner ? { badgeCorner: pattern.badge_corner } : {}),
    }));

  const ordered = partitionAndOrderTargets(rawTargets);
  const chunks = [];
  if (ordered.length > 0) {
    chunks.push(ordered.slice(0, firstChunkSize));
    for (let i = firstChunkSize; i < ordered.length; i += restChunkSize) {
      chunks.push(ordered.slice(i, i + restChunkSize));
    }
  }

  const allMatched = [];
  for (const chunk of chunks) {
    let matchedChunk;
    if (typeof lookup === 'function') {
      const resolved = await lookup(chunk);
      const byName = new Map((resolved || []).map((r) => [r.name, r.game]));
      matchedChunk = chunk
        .filter((t) => byName.get(t.name))
        .map((t) => ({ ...t, key: catalogEntryKey(t), game: byName.get(t.name) }));
    } else {
      await lookupKnownGames(chunk);
      matchedChunk = chunk
        .filter((t) => knownTitles.get(catalogEntryKey(t)))
        .map((t) => ({ ...t, key: catalogEntryKey(t), game: knownTitles.get(catalogEntryKey(t)) }));
    }
    if (matchedChunk.length > 0) {
      allMatched.push(...matchedChunk);
      if (typeof emitTargets === 'function') emitTargets(matchedChunk);
    }
  }

  return typeof emitTargets === 'function' ? [] : allMatched;
}

// Shorter title that found the game, when the retailer's full title did not
const searchTitles = new Map();
const titleMetadata = new Map();

// Resolve titles (or structured item targets) to BGM games in 1 batch (cached in knownTitles).
async function lookupKnownGames(entries) {
  const queries = new Map();
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry : entry?.name;
    const entryKey = catalogEntryKey(entry);
    if (!name || knownTitles.has(entryKey)) continue;
    const isObj = typeof entry === 'object' && entry !== null;
    const meta = isObj
      ? {
          titleVariants: Array.isArray(entry.titleVariants) ? entry.titleVariants : [],
          bggId: entry.bggId ?? null,
          gtin: entry.gtin ?? null,
          gtins: Array.isArray(entry.gtins) ? entry.gtins : entry.gtin ? [entry.gtin] : [],
          externalId: entry.externalId ?? null,
          sku: entry.sku ?? null,
          publisher: entry.publisher ?? null,
          designer: entry.designer ?? null,
          playerRange: entry.playerRange ?? null,
          isExpansion: Boolean(entry.isExpansion),
          isBundle: Boolean(entry.isBundle),
          isBoardgameCategory:
            entry.isBoardgameCategory === undefined ? null : entry.isBoardgameCategory,
        }
      : {
          titleVariants: [],
          bggId: null,
          gtin: null,
          gtins: [],
          externalId: null,
          sku: null,
          publisher: null,
          designer: null,
          playerRange: null,
          isExpansion: false,
          isBundle: false,
          isBoardgameCategory: null,
        };
    if (
      meta.titleVariants.length > 0 ||
      meta.bggId != null ||
      meta.gtin ||
      meta.gtins.length > 0 ||
      meta.externalId ||
      meta.sku ||
      meta.publisher ||
      meta.designer ||
      meta.playerRange ||
      meta.isExpansion ||
      meta.isBundle ||
      meta.isBoardgameCategory !== null
    ) {
      titleMetadata.set(entryKey, meta);
    }
    const query = catalogSearchTitle(name, location.hostname);
    if (query) {
      queries.set(entryKey, { name, query, ...meta });
    } else if (hasStructuredItemId(meta) && !meta.isBundle) {
      queries.set(entryKey, { name, query: '', rawTitle: name, ...meta });
    } else {
      knownTitles.set(entryKey, null);
    }
  }
  if (!queries.size) return;
  const dedupedItems = new Map();
  for (const entry of queries.values()) {
    const key = buildQueryDedupeKey(entry);
    if (!dedupedItems.has(key)) {
      dedupedItems.set(key, {
        dedupeKey: key,
        title: entry.query || entry.rawTitle || '',
        ...(entry.titleVariants?.length > 0 ? { titleVariants: entry.titleVariants } : {}),
        ...(entry.bggId != null ? { bggId: entry.bggId } : {}),
        ...(entry.gtin ? { gtin: entry.gtin } : {}),
        ...(entry.gtins.length > 0 ? { gtins: entry.gtins } : {}),
        ...(entry.externalId ? { externalId: entry.externalId } : {}),
        ...(entry.sku ? { sku: entry.sku } : {}),
        ...(entry.publisher ? { publisher: entry.publisher } : {}),
        ...(entry.designer ? { designer: entry.designer } : {}),
        ...(entry.playerRange ? { playerRange: entry.playerRange } : {}),
        ...(entry.isExpansion ? { isExpansion: true } : {}),
        ...(entry.isBundle ? { isBundle: true } : {}),
        ...(typeof entry.isBoardgameCategory === 'boolean'
          ? { isBoardgameCategory: entry.isBoardgameCategory }
          : {}),
      });
    }
  }
  const dedupedList = [...dedupedItems.values()];
  const found = await findMatches(dedupedList);
  if (!found) return;
  for (const [entryKey, entry] of queries) {
    const key = buildQueryDedupeKey(entry);
    const game = found.get(key)?.game;
    knownTitles.set(entryKey, game || null);
    if (game && entry.query && entry.query !== entry.name) searchTitles.set(entryKey, entry.query);
  }
}

// dedupeKey -> { game, related } for a batch of titles/items, or null when the lookup failed.
async function findMatches(itemsOrTitles) {
  try {
    const items = itemsOrTitles.map((it) =>
      typeof it === 'string' ? { title: it, dedupeKey: it } : it
    );
    const titles = items.map((it) => it.title);
    const payload = {
      action: 'findKnownGames',
      titles,
      items: items.map(({ dedupeKey: _ignored, ...rest }) => rest),
      catalog: true,
      pageType: 'catalog',
      shopDomain: location.hostname,
    };
    const res = await chrome.runtime.sendMessage(payload);
    const byKey = new Map();
    for (const m of res?.matches || []) {
      const idx = typeof m.index === 'number' ? m.index : null;
      const key = idx != null && items[idx] ? items[idx].dedupeKey : m.title;
      if (key != null) byKey.set(key, m);
    }
    return byKey;
  } catch {
    return null;
  }
}

// Normalize an image URL to a stable key for matching.
// Handles Next.js image optimizer: /_next/image?url=ENCODED
function normalizeImgUrl(rawUrl) {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl, location.href);
    if (u.pathname === '/_next/image' && u.searchParams.has('url')) {
      try {
        return new URL(u.searchParams.get('url')).pathname;
      } catch {
        return u.searchParams.get('url');
      }
    }
    return u.pathname;
  } catch {
    return rawUrl;
  }
}

function getImgSrc(img) {
  return (
    img.src ||
    img.getAttribute('data-src') ||
    img.getAttribute('data-lazy-src') ||
    (img.getAttribute('srcset') || '').split(',')[0].trim().split(/\s+/)[0] ||
    ''
  );
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Tooltip ────────────────────────────────────────────────────────────────

const CATALOG_CSS_FILES = ['src/content/catalog-badges.css'];

function getBgmBadge() {
  if (typeof BgmBadge !== 'undefined') return BgmBadge;
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    return module.require('./bgm-badge.js');
  }
  return null;
}

function createTooltip({
  showDisplayModeControl = false,
  id = 'bgm-cat-tooltip',
  hostClass = 'bgm-ct-hidden',
  themeController = null,
} = {}) {
  const settingsLabel = esc(msg('tooltipDisplaySettings', 'Display settings'));
  const footerHtml = showDisplayModeControl
    ? `
    <div class="bgm-ct-footer">
      <button type="button" class="bgm-ct-mode-btn">
        ${esc(msg('tooltipSwitchToInline', 'Switch to inline bar'))}
      </button>
      <button
        type="button"
        class="bgm-ct-settings-btn"
        title="${settingsLabel}"
        aria-label="${settingsLabel}"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
    </div>`
    : '';
  const innerHtml = `
    <div class="bgm-ct-header">
      <div class="bgm-ct-logo">BGM</div>
      <span class="bgm-ct-brand">BoardGameMatcher</span>
    </div>
    <div class="bgm-ct-body"></div>
    ${footerHtml}
  `;
  const badgeApi = getBgmBadge();
  const surface = badgeApi.createDetailSurface({
    id,
    hostClass,
    innerHtml,
    themeController,
    cssFiles: [badgeApi.TOKENS_CSS_FILE, badgeApi.BASE_CSS_FILE, ...CATALOG_CSS_FILES],
  });
  const wrap = tooltipRoot(surface).querySelector('.bgm-shadow-root');
  if (wrap) {
    wrap.setAttribute('role', showDisplayModeControl ? 'dialog' : 'region');
    if (showDisplayModeControl) {
      wrap.setAttribute('aria-modal', 'true');
    }
    wrap.setAttribute('aria-label', 'BoardGameMatcher');
  }
  return surface;
}

function tooltipRoot(tooltip) {
  return tooltip.shadowRoot || tooltip;
}

function positionTooltip(tooltip, badge) {
  const r = badge.getBoundingClientRect();
  const TW = 304;
  let left = r.left;
  let top = r.bottom + 6;

  if (left + TW > window.innerWidth - 8) left = Math.max(8, r.right - TW);
  if (top + 250 > window.innerHeight) top = Math.max(8, r.top - 6 - (tooltip.offsetHeight || 200));

  tooltip.style.left = `${Math.round(left)}px`;
  tooltip.style.top = `${Math.round(top)}px`;
}

function setLoading(tooltip) {
  tooltipRoot(tooltip).querySelector('.bgm-ct-body').innerHTML =
    `<div class="bgm-ct-loading" role="status" aria-live="polite" aria-label="${esc(msg('cardLoading', 'Loading…'))}"><div class="bgm-ct-spinner" aria-hidden="true"></div></div>`;
}

function formatTooltipError(code) {
  if (code === 'not_found' || code === 'no_game') {
    return msg('overlayErrNotFound', 'Game not found on BoardGameMatcher');
  }
  if (code === 'timeout') {
    return msg('overlayErrTimeout', 'Request timed out. Please try again.');
  }
  return msg('overlayErrGeneric', 'Could not load game details');
}

function setError(tooltip, code) {
  tooltipRoot(tooltip).querySelector('.bgm-ct-body').innerHTML =
    `<div class="bgm-ct-error" role="alert">${esc(formatTooltipError(code))}</div>`;
}

function renderGame(
  tooltip,
  {
    game,
    collectionTypes,
    userRating,
    coverInjected,
    imageFetched,
    coverPending = false,
    reportContext = null,
  }
) {
  tooltip.dataset.gameId = String(game.id);
  const playability =
    typeof BgmGameCard.buildPlayabilityHint === 'function'
      ? BgmGameCard.buildPlayabilityHint(game)
      : { text: '', tone: '', title: '' };
  BgmGameCard.mount(tooltipRoot(tooltip).querySelector('.bgm-ct-body'), {
    variant: 'strip',
    game,
    collectionTypes,
    userRating,
    hasCover: Boolean(coverInjected ?? imageFetched),
    coverPending: Boolean(coverPending),
    showReviewLink: false,
    hideWishlist: true,
    contextHint: playability.text,
    contextTone: playability.tone,
    contextTitle: playability.title,
    reportContext,
  });
}

// ── Display mode ───────────────────────────────────────────────────────────

// 'badge' (default): BGM pill with a hover tooltip. 'inline': the BGM rating
// shown on the card with a "See more" link. Set in the popup or options page.
async function readDisplayMode(
  storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null
) {
  try {
    const { catalogDisplayMode } = (await storageLocal?.get?.('catalogDisplayMode')) || {};
    return catalogDisplayMode === 'inline' ? 'inline' : 'badge';
  } catch {
    return 'badge';
  }
}

function msg(key, fallback) {
  return (typeof chrome !== 'undefined' && chrome.i18n?.getMessage(key)) || fallback;
}

// Rating strip shown right under the card image.
function createInlineRating(
  game,
  { themeController = null, cssFiles, sendMessage, onSwitchToBadge = null } = {}
) {
  const badgeApi = getBgmBadge();
  return badgeApi.createInlineBadge({
    kind: 'catalog',
    game,
    seeMoreLabel: msg('catalogSeeMore', 'See more on BGM'),
    switchToBadgeLabel: msg(
      'inlineSwitchToBadge',
      'Switch back to compact badge (details on hover)'
    ),
    onSwitchToBadge,
    themeController,
    cssFiles: cssFiles || [badgeApi.TOKENS_CSS_FILE, badgeApi.BASE_CSS_FILE, ...CATALOG_CSS_FILES],
    sendMessage,
  });
}

// Where the inline strip goes: after the image's wrapper, but outside any
// wrapper that is no taller than the image itself (a carousel track, a
// fixed-height picture box). Inserted there it would be one more slide or be
// squashed to its 2px border, which is all Veepee showed.
function inlineAnchor(el) {
  for (let i = 0; i < 4; i++) {
    const parent = el.parentElement;
    const h = el.getBoundingClientRect().height;
    if (!parent || parent === document.body || !h) break;
    if (parent.getBoundingClientRect().height > h + 2) break;
    el = parent;
  }
  return el;
}

// Choose the container where the compact badge is mounted:
// 1. Skip `<picture>` (inline responsive wrapper, not a layout box).
// 2. Escape `<a>` wrappers when `img` sits directly inside `<a>` (e.g. Ludum,
//    Chaos Cards, Play-in, DungeonDice, Rebel) or when the enclosing `<a>` has a
//    dedicated image wrapper inside `card` (e.g. Zatu `.product-card__image-wrapper`),
//    so the badge `<button>` never nests inside `<a>` or collapses onto an inline
//    1px link box. Keep Amazon's `div.s-image-square-aspect` inside its
//    `<a>` when `<a>.parentElement === card` so horizontal search rows stay anchored
//    on the product image.
// 3. Escape low stacking-context image wrappers (`z-index <= 0`, e.g. Esprit Jeu
//    `.pictureContainer` and `.bp_image`) up to the card boundary so sibling
//    ribbon overlays (`.bp_etiquette` at `z-index: 2`) cannot sit above the
//    badge and swallow hover/click pointer events.
function canClimbTo(el, card) {
  if (!el || el === document.body || el === document.documentElement) return false;
  if (card && !card.contains(el)) return false;
  if (!card && el.querySelectorAll?.('img').length > 3) return false;
  return true;
}

function resolveBadgeContainer(img, card = null) {
  let wrap = img.parentElement;
  while (wrap && wrap.tagName === 'PICTURE' && wrap.parentElement) {
    wrap = wrap.parentElement;
  }
  if (wrap?.tagName === 'A' && canClimbTo(wrap.parentElement, card)) {
    wrap = wrap.parentElement;
  } else {
    const link = wrap?.closest?.('a');
    if (link && canClimbTo(link.parentElement, card) && (!card || link.parentElement !== card)) {
      wrap = link.parentElement;
    }
  }
  let probe = wrap;
  for (let depth = 0; depth < 5 && probe && probe !== document.body; depth++) {
    if (card && probe === card) break;
    const parent = probe.parentElement;
    if (!canClimbTo(parent, card)) break;
    const z = Number.parseInt(getComputedStyle(probe).zIndex, 10);
    if (!Number.isNaN(z) && z <= 0) {
      wrap = parent;
    }
    probe = parent;
  }
  return wrap || img.parentElement;
}

// ── Main badge injection ───────────────────────────────────────────────────

// Veepee: badge every <img> whose URL is listed in __NEXT_DATA__, strictly on
// board-game sales (never on fashion, wine, home, or travel sales).
function injectNextDataBadges(games) {
  const imageToGame = new Map();
  for (const g of games) {
    if (g.imageUrl) imageToGame.set(normalizeImgUrl(g.imageUrl), g);
  }
  if (!imageToGame.size) return;

  injectBadges(async () => {
    // The product page gets one card instead (watchVeepeeProductPage)
    if (isVeepeeProductPage()) return [];
    const targets = [];
    for (const img of document.querySelectorAll('img')) {
      const src = getImgSrc(img);
      const g = src && imageToGame.get(normalizeImgUrl(src));
      if (g) targets.push({ img, name: g.name, rawName: g.rawName });
    }
    if (!targets.length) return [];

    // Veepee sells far more than board games: stay completely silent (zero
    // lookups, zero badges) unless the sale itself is a board-game sale.
    const rawNames = [...new Set(targets.map((t) => t.rawName || t.name))];
    if (!isVeepeeBoardGameSale(rawNames)) return [];

    const names = [...new Set(targets.map((t) => t.name))];
    await lookupKnownGames(names);
    return targets.filter((t) => knownTitles.get(t.name));
  });
}

// ── Veepee product page ────────────────────────────────────────────────────

// One BGM card between the price and the add-to-cart button, when the product
// is a board game BGM knows. The page is a SPA: it is created, refreshed or
// removed as the visitor navigates.
const PRODUCT_CARD_ID = 'bgm-ct-product-card';
let productCardTitle = null;
let productCardBusy = false;

function watchVeepeeProductPage() {
  let timer;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(syncProductCard, 200);
  }).observe(document.body, { childList: true, subtree: true });
  syncProductCard();
}

async function syncProductCard() {
  if (productCardBusy) return;
  const existing = document.getElementById(PRODUCT_CARD_ID);
  if (!isVeepeeProductPage()) {
    existing?.remove();
    productCardTitle = null;
    return;
  }
  const anchor = document.querySelector('[data-facil-iti="product-sheet--price-container"]');
  const title = anchor?.querySelector('h1')?.textContent.trim();
  if (!anchor || !title) return;
  if (!isVeepeeBoardGameProduct(title)) {
    existing?.remove();
    productCardTitle = title;
    return;
  }
  if (title === productCardTitle && (existing || !knownTitles.get(title))) return;

  productCardBusy = true;
  try {
    existing?.remove();
    productCardTitle = title;
    await lookupKnownGames([title]);
    if (!knownTitles.get(title)) return;

    const { themeController, ready } = getBgmBadge().prepare(CATALOG_CSS_FILES);
    await ready;
    const card = createTooltip({ id: PRODUCT_CARD_ID, hostClass: '', themeController });
    anchor.insertAdjacentElement('afterend', card);
    setLoading(card);
    const res = await chrome.runtime.sendMessage({
      action: 'resolveGameOverlay',
      title: searchTitles.get(title) || title,
      catalog: true,
      pageType: 'product',
      shopDomain: location.hostname,
    });
    if (!res?.game) {
      card.remove();
      return;
    }
    renderGame(card, {
      ...res,
      reportContext: {
        shopDomain: location.hostname,
        suggestedTitle: title,
      },
    });
  } catch {
    document.getElementById(PRODUCT_CARD_ID)?.remove();
  } finally {
    productCardBusy = false;
  }
}

// getTargets() returns (or resolves to) [{ img, name }] for the images to badge.
function injectBadges(getTargets, deps = {}) {
  const storageLocal =
    deps.storageLocal ?? (typeof chrome !== 'undefined' ? chrome.storage?.local : null);
  const storageChanged =
    deps.storageChanged ?? (typeof chrome !== 'undefined' ? chrome.storage?.onChanged : null);
  const sendMessage =
    deps.sendMessage ??
    ((payload) =>
      typeof chrome !== 'undefined' && chrome.runtime?.sendMessage
        ? chrome.runtime.sendMessage(payload)
        : Promise.resolve(null));

  const badgeApi = getBgmBadge();
  const {
    cssFiles,
    themeController,
    ready: stylesReady,
  } = badgeApi.prepare(CATALOG_CSS_FILES, deps);

  const tooltip = createTooltip({ showDisplayModeControl: true, themeController });
  const observerRoot = document.body || document.documentElement;
  if (!observerRoot) return;
  observerRoot.appendChild(tooltip);
  let hideTimer = null;
  let currentGame = null;
  let activeMode = null;
  let activeBadgeBtn = null;
  let suppressFocusOpenBtn = null;
  let pendingFocusTooltip = false;
  let focusEnteredTooltip = false;

  function getTooltipFocusable() {
    return [
      ...tooltipRoot(tooltip).querySelectorAll(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ),
    ];
  }

  function focusFirstInTooltip() {
    const focusables = getTooltipFocusable();
    if (focusables.length > 0) {
      focusEnteredTooltip = true;
      focusables[0].focus();
    }
    pendingFocusTooltip = false;
  }

  function hideNow({ restoreFocus = false } = {}) {
    clearTimeout(hideTimer);
    tooltip.classList.add('bgm-ct-hidden');
    currentGame = null;
    pendingFocusTooltip = false;
    focusEnteredTooltip = false;
    const prevBtn = activeBadgeBtn;
    activeBadgeBtn = null;
    if (prevBtn) {
      prevBtn.setAttribute('aria-expanded', 'false');
      if (restoreFocus && typeof prevBtn.focus === 'function') {
        suppressFocusOpenBtn = prevBtn;
        prevBtn.focus();
        setTimeout(() => {
          if (suppressFocusOpenBtn === prevBtn) suppressFocusOpenBtn = null;
        }, 0);
      }
    }
  }

  function keepTooltip() {
    clearTimeout(hideTimer);
  }
  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (focusEnteredTooltip || tooltipRoot(tooltip).activeElement) return;
      hideNow({ restoreFocus: false });
    }, 200);
  }

  const tooltipSurface =
    tooltipRoot(tooltip).querySelector('.bgm-shadow-root') || tooltipRoot(tooltip);
  tooltip.addEventListener('mouseenter', keepTooltip);
  tooltip.addEventListener('mouseleave', scheduleHide);
  tooltipSurface.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      hideNow({ restoreFocus: true });
      return;
    }
    if (e.key === 'Tab' && focusEnteredTooltip) {
      const focusables = getTooltipFocusable();
      if (!focusables.length) return;
      const active = tooltipRoot(tooltip).activeElement;
      const idx = focusables.indexOf(active);
      if (e.shiftKey && (idx <= 0 || idx === -1)) {
        e.preventDefault();
        focusables[focusables.length - 1].focus();
      } else if (!e.shiftKey && idx === focusables.length - 1) {
        e.preventDefault();
        focusables[0].focus();
      }
    }
  });
  tooltipSurface.addEventListener('focusin', () => {
    focusEnteredTooltip = true;
    keepTooltip();
  });
  tooltipSurface.addEventListener('focusout', () => {
    setTimeout(() => {
      if (
        focusEnteredTooltip &&
        !tooltipRoot(tooltip).activeElement &&
        document.activeElement !== tooltip
      ) {
        hideNow({ restoreFocus: false });
      }
    }, 0);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !tooltip.classList.contains('bgm-ct-hidden')) {
      hideNow({ restoreFocus: activeBadgeBtn != null });
    }
  });

  function resetBadgedElements() {
    hideNow({ restoreFocus: false });
    document
      .querySelectorAll(
        '.bgm-badge-host--compact, .bgm-badge-host--inline, .bgm-cat-badge, .bgm-cat-inline'
      )
      .forEach((el) => el.remove());
    document.querySelectorAll('[data-bgm-badged]').forEach((img) => {
      delete img.dataset.bgmBadged;
    });
  }

  async function switchDisplayMode(nextMode) {
    await Promise.resolve(
      storageLocal?.set?.({ catalogDisplayMode: nextMode, bgmDisplayModeHintDismissed: true })
    ).catch(() => {});
    if (activeMode !== nextMode) {
      activeMode = nextMode;
      resetBadgedElements();
      scanAndBadge();
    }
  }

  tooltipRoot(tooltip)
    .querySelector('.bgm-ct-mode-btn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      void switchDisplayMode('inline');
    });

  tooltipRoot(tooltip)
    .querySelector('.bgm-ct-settings-btn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      Promise.resolve(
        sendMessage({ action: 'openOptions', scrollTo: 'catalog-display-mode' })
      ).catch(() => {});
    });

  function showFor(
    badge,
    gameName,
    targetKey = gameName,
    { moveFocus = false, knownGame = null } = {}
  ) {
    keepTooltip();
    tooltip.classList.remove('bgm-ct-hidden');
    positionTooltip(tooltip, badge);

    const nextBtn = badge?.shadowRoot?.querySelector('.bgm-cat-badge') || null;
    if (activeBadgeBtn && activeBadgeBtn !== nextBtn) {
      activeBadgeBtn.setAttribute('aria-expanded', 'false');
    }
    activeBadgeBtn = nextBtn;
    activeBadgeBtn?.setAttribute('aria-expanded', 'true');

    if (currentGame === targetKey) {
      if (moveFocus) focusFirstInTooltip();
      return;
    }
    currentGame = targetKey;
    pendingFocusTooltip = moveFocus;

    const meta = titleMetadata.get(targetKey) || titleMetadata.get(gameName);
    const reportContext = {
      shopDomain: location.hostname,
      externalId: meta?.externalId || null,
      gtin14: meta?.gtin || meta?.gtins?.[0] || null,
      suggestedTitle: gameName,
    };
    const preloaded = knownGame || knownTitles.get(targetKey) || knownTitles.get(gameName) || null;
    if (preloaded) {
      renderGame(tooltip, {
        game: preloaded,
        collectionTypes: [],
        userRating: null,
        hasCover: false,
        coverPending: Boolean(preloaded.image_url),
        reportContext,
      });
      positionTooltip(tooltip, badge);
      if (pendingFocusTooltip) focusFirstInTooltip();
    } else {
      setLoading(tooltip);
    }

    Promise.resolve(
      sendMessage({
        action: 'resolveGameOverlay',
        title: searchTitles.get(targetKey) || searchTitles.get(gameName) || gameName,
        ...(meta?.titleVariants?.length ? { titleVariants: meta.titleVariants } : {}),
        ...(meta?.gtin ? { gtin: meta.gtin } : {}),
        ...(meta?.gtins?.length ? { gtins: meta.gtins } : {}),
        ...(meta?.bggId != null ? { bggId: meta.bggId } : {}),
        ...(meta?.externalId ? { externalId: meta.externalId } : {}),
        ...(meta?.sku ? { sku: meta.sku } : {}),
        ...(meta?.publisher ? { publisher: meta.publisher } : {}),
        ...(meta?.designer ? { designer: meta.designer } : {}),
        ...(meta?.playerRange ? { playerRange: meta.playerRange } : {}),
        ...(meta?.isExpansion ? { isExpansion: true } : {}),
        ...(meta?.isBundle ? { isBundle: true } : {}),
        ...(typeof meta?.isBoardgameCategory === 'boolean'
          ? { isBoardgameCategory: meta.isBoardgameCategory }
          : {}),
        ...(preloaded?.id != null && preloaded?.slug ? { preloadedGame: preloaded } : {}),
        deferCover: true,
        shopDomain: location.hostname,
        pageType: 'catalog',
        catalog: true,
      })
    )
      .then((res) => {
        if (currentGame !== targetKey) return;
        if (!res?.game) {
          if (!preloaded) {
            setError(tooltip, res?.error || 'not_found');
            if (pendingFocusTooltip) focusFirstInTooltip();
          }
          return;
        }
        const hadFocusInside = Boolean(tooltipRoot(tooltip)?.activeElement);
        renderGame(tooltip, {
          ...res,
          reportContext,
        });
        positionTooltip(tooltip, badge);
        if (pendingFocusTooltip || hadFocusInside) focusFirstInTooltip();
        if (res.coverPending && res.game?.image_url) {
          Promise.resolve(
            sendMessage({
              action: 'injectOverlayCover',
              gameId: res.game.id,
              imageUrl: res.game.image_url,
            })
          )
            .catch(() => null)
            .then((coverRes) => {
              if (currentGame !== targetKey || tooltip.classList.contains('bgm-ct-hidden')) {
                return;
              }
              if (typeof BgmGameCard !== 'undefined') {
                BgmGameCard.setCoverState?.(
                  tooltipRoot(tooltip),
                  res.game,
                  Boolean(coverRes?.coverInjected)
                );
              }
            });
        }
      })
      .catch(() => {
        if (currentGame === targetKey && !preloaded) {
          setError(tooltip, 'error');
          if (pendingFocusTooltip) focusFirstInTooltip();
        }
      });
  }

  function renderTargets(targets, mode) {
    for (const { img, card, name: gameName, key: targetKey, game: known, badgeCorner } of targets) {
      const lookupKey = targetKey || gameName;
      const game = known || knownTitles.get(lookupKey) || knownTitles.get(gameName);
      const wrap = resolveBadgeContainer(img, card);
      if (img.dataset.bgmBadged) {
        const staleClone = wrap?.querySelector?.(':scope > .bgm-badge-host');
        if (!staleClone || staleClone.shadowRoot) continue;
        staleClone.remove();
      }
      img.dataset.bgmBadged = '1';

      // The badge is positioned absolutely inside the resolved container;
      // if it isn't positioned yet, make it relative.
      if (wrap && getComputedStyle(wrap).position === 'static') {
        wrap.style.position = 'relative';
      }

      if (mode === 'inline') {
        // Nothing to rate when BGM doesn't know the title.
        // Below the image, not over it: shops put their own labels on the image.
        if (game)
          inlineAnchor(wrap || img).insertAdjacentElement(
            'afterend',
            createInlineRating(game, {
              themeController,
              cssFiles,
              sendMessage,
              onSwitchToBadge: () => switchDisplayMode('badge'),
            })
          );
        continue;
      }

      const badge = badgeApi.createCompactBadge({
        game,
        gameName,
        badgeCorner,
        themeController,
        cssFiles,
        onMouseEnter: (host) => showFor(host, gameName, lookupKey, { knownGame: game }),
        onMouseLeave: scheduleHide,
        onFocus: (host, btn) => {
          if (suppressFocusOpenBtn === btn) {
            suppressFocusOpenBtn = null;
            return;
          }
          showFor(host, gameName, lookupKey, { knownGame: game });
        },
        onBlur: (_host, _btn, e) => {
          if (e?.relatedTarget !== tooltip && !pendingFocusTooltip && !focusEnteredTooltip) {
            scheduleHide();
          }
        },
        onClick: (host) => showFor(host, gameName, lookupKey, { moveFocus: true, knownGame: game }),
        onKeyDown: (host, _btn, e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            hideNow({ restoreFocus: true });
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            e.stopPropagation();
            showFor(host, gameName, lookupKey, { moveFocus: true, knownGame: game });
          }
        },
      });
      (wrap || img.parentElement).appendChild(badge);
    }
  }

  async function scanOnce() {
    let resolvedMode = null;
    let readyToRender = false;
    const queuedChunks = [];
    const emitTargets = (chunk) => {
      if (!Array.isArray(chunk) || chunk.length === 0) return;
      if (!readyToRender) {
        queuedChunks.push(chunk);
        return;
      }
      renderTargets(chunk, resolvedMode);
    };

    const targetsPromise = Promise.resolve(getTargets(emitTargets));
    const [, mode] = await Promise.all([stylesReady, readDisplayMode(storageLocal)]);
    if (activeMode !== null && activeMode !== mode) {
      resetBadgedElements();
    }
    activeMode = mode;
    resolvedMode = mode;
    readyToRender = true;
    for (const chunk of queuedChunks.splice(0)) {
      renderTargets(chunk, mode);
    }

    const targets = await targetsPromise;
    // Sources that list every image (Veepee) carry no game data; the inline
    // rating needs it, so resolve those titles here.
    if (mode === 'inline' && targets.length > 0)
      await lookupKnownGames(targets.filter((t) => !t.game).map((t) => t.name));
    if (targets.length > 0) {
      renderTargets(targets, mode);
    }
  }

  // Serialize scans: a scan may await title lookups while the DOM keeps changing.
  let scanning = false;
  let rescan = false;
  async function scanAndBadge() {
    if (scanning) {
      rescan = true;
      return;
    }
    scanning = true;
    try {
      do {
        rescan = false;
        await scanOnce();
      } while (rescan);
    } finally {
      scanning = false;
    }
  }

  scanAndBadge();

  storageChanged?.addListener?.((changes, area) => {
    if (area !== 'local' || !changes.catalogDisplayMode) return;
    const nextMode = changes.catalogDisplayMode.newValue === 'inline' ? 'inline' : 'badge';
    if (nextMode === activeMode) return;
    resetBadgedElements();
    scanAndBadge();
  });

  function isBgmUiNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (
      node.id === 'bgm-cat-tooltip' ||
      node.id === 'bgm-ct-product-card' ||
      node.id === 'bgm-overlay' ||
      node.classList?.contains('bgm-badge-host')
    ) {
      return true;
    }
    return Boolean(
      node.closest?.('#bgm-cat-tooltip, #bgm-ct-product-card, #bgm-overlay, .bgm-badge-host')
    );
  }

  function hasNonBgmMutation(records) {
    for (const rec of records) {
      if (isBgmUiNode(rec.target)) continue;
      for (const node of rec.addedNodes || []) {
        if (node.nodeType === 1 && !isBgmUiNode(node)) return true;
      }
      for (const node of rec.removedNodes || []) {
        if (node.nodeType === 1 && !isBgmUiNode(node)) return true;
      }
    }
    return false;
  }

  // Re-scan on DOM changes (lazy loading, SPA navigation within catalog) without starving on unrelated noise
  let scanTimer = null;
  const scheduleScan = () => {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanAndBadge();
    }, 150);
  };
  new MutationObserver((records) => {
    if (!hasNonBgmMutation(records)) return;
    scheduleScan();
  }).observe(observerRoot, { childList: true, subtree: true });

  // Re-scan after user clicks (e.g. switching product tabs that toggle display:none -> block)
  document.addEventListener(
    'click',
    (e) => {
      if (isBgmUiNode(e.target)) return;
      scheduleScan();
    },
    true
  );

  if (typeof window !== 'undefined' && document.readyState !== 'complete') {
    window.addEventListener('load', scheduleScan, { once: true });
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createTooltip,
    injectBadges,
    readDisplayMode,
    renderGame,
    waitForAmazonCatalogDom,
    readDomGames,
    resolveBadgeContainer,
  };
}
