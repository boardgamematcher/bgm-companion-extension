/* global createShopTitleMatcher, buildTitleCandidates, normalizeName, createGtinObserver */
// Overlay game resolver: delegates matching to ShopTitleMatcher (POST /api/companion/resolve),
// caches user collections/ratings (60s), triggers organic GTIN & store-link observations,
// and injects CSP-safe Base64 cover CSS. Loaded in service-worker (importScripts) and Jest (CommonJS).

const OVERLAY_GAME_CACHE_TTL = 24 * 60 * 60 * 1000;
const COLLECTIONS_CACHE_TTL = 60 * 1000;
const OVERLAY_RATING_MAX = 5;

const titleMatcherModule =
  typeof createShopTitleMatcher === 'function' &&
  typeof buildTitleCandidates === 'function' &&
  typeof normalizeName === 'function'
    ? {
        createShopTitleMatcher,
        buildTitleCandidates,
        normalizeForMatch: normalizeName,
      }
    : typeof module !== 'undefined'
      ? module.require('../lib/shop-title-matcher.js')
      : null;

const gtinObserverFactory =
  typeof createGtinObserver === 'function'
    ? createGtinObserver
    : typeof module !== 'undefined'
      ? module.require('../lib/gtin-observer.js').createGtinObserver
      : null;

const normalizeForMatch = titleMatcherModule.normalizeForMatch;
const resolvedBuildTitleCandidates = titleMatcherModule.buildTitleCandidates;
const resolvedCreateShopTitleMatcher = titleMatcherModule.createShopTitleMatcher;

function createOverlayResolver({
  bgmClient,
  fetchImpl,
  scriptingApi = globalThis.chrome?.scripting,
  storageSession,
  storageLocal,
  gtinObserver,
  now = Date.now,
} = {}) {
  const client = bgmClient || globalThis.BgmClient;
  const collectionsCache = new Map();
  const observer =
    gtinObserver ||
    (typeof gtinObserverFactory === 'function'
      ? gtinObserverFactory({ bgmClient: client, storageLocal, now })
      : null);

  function doFetch(...args) {
    if (typeof fetchImpl === 'function') {
      return fetchImpl(...args);
    }
    return globalThis.fetch(...args);
  }

  async function readSessionCache(cacheKey) {
    if (!storageSession || typeof storageSession.get !== 'function') return null;
    try {
      const cached = await storageSession.get(cacheKey);
      const entry = cached?.[cacheKey];
      if (
        entry &&
        now() - entry.timestamp < OVERLAY_GAME_CACHE_TTL &&
        Array.isArray(entry.game?.digital_platforms)
      ) {
        return {
          game: entry.game,
          related: entry.related || [],
          resolvedBy: entry.resolvedBy || 'cache',
          gtinKnown: Boolean(entry.gtinKnown),
          confidence: typeof entry.confidence === 'number' ? entry.confidence : 0,
        };
      }
    } catch {
      // Ignore session cache read failures
    }
    return null;
  }

  async function writeSessionCache(cacheKey, game, related, resolvedBy, gtinKnown, confidence = 0) {
    if (!storageSession || typeof storageSession.set !== 'function') return;
    try {
      await storageSession.set({
        [cacheKey]: {
          game,
          related,
          resolvedBy,
          gtinKnown: Boolean(gtinKnown),
          confidence: typeof confidence === 'number' ? confidence : 0,
          timestamp: now(),
        },
      });
    } catch {
      // Ignore session cache write failures
    }
  }

  const matcher = resolvedCreateShopTitleMatcher({
    bgmClient: client,
    readCache: readSessionCache,
    writeCache: writeSessionCache,
  });

  async function searchGameByTitle(rawTitle, opts = {}) {
    return matcher.match(rawTitle, opts);
  }

  async function resolveKnownGames(rawItems, opts = {}) {
    const items = Array.isArray(rawItems) ? rawItems : [];
    if (items.length === 0) return [];
    const results = await matcher.matchBatch(items, opts);
    const matches = [];
    for (let i = 0; i < items.length; i += 1) {
      const res = results[i];
      if (res?.game) {
        matches.push({
          index: i,
          title: items[i].title ?? items[i].name ?? '',
          name: res.game.name,
          game: res.game,
          related: res.related || [],
          resolvedBy: res.resolvedBy,
          gtinKnown: Boolean(res.gtinKnown),
        });
      }
    }
    return matches;
  }

  async function readUserData(path) {
    try {
      const response = await client.request(path);
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  }

  async function loadUserGameState(gameId, slug) {
    const cacheKey = String(gameId);
    const cached = collectionsCache.get(cacheKey);
    if (cached && now() - cached.timestamp < COLLECTIONS_CACHE_TTL) {
      return { collectionTypes: cached.collectionTypes, userRating: cached.userRating };
    }

    const [collections, stats] = await Promise.all([
      readUserData(`/api/collections/${encodeURIComponent(gameId)}`),
      slug ? readUserData(`/api/games/${encodeURIComponent(slug)}/my-stats`) : null,
    ]);
    const collectionTypes = collections?.collection_types || [];
    const score = stats?.my_rating;
    const userRating =
      Number.isFinite(score) && score >= 0 && score <= OVERLAY_RATING_MAX ? score : null;
    if (collections && stats) {
      collectionsCache.set(cacheKey, { collectionTypes, userRating, timestamp: now() });
    }

    return { collectionTypes, userRating };
  }

  async function fetchCoverDataUrl(imageUrl) {
    if (!imageUrl) return null;
    try {
      const imgRes = await doFetch(imageUrl);
      if (!imgRes.ok) return null;

      const buffer = await imgRes.arrayBuffer();
      const ct = imgRes.headers?.get?.('content-type') || 'image/jpeg';
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const CHUNK = 8192;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      }
      return `data:${ct};base64,${btoa(binary)}`;
    } catch {
      return null;
    }
  }

  async function resolveOverlay(opts = {}) {
    const {
      title,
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
      isBoardgameCategory,
      pageType,
      tabId,
      coverSelector,
      catalog,
      shopDomain,
    } = typeof opts === 'string' ? { title: opts } : opts || {};

    const resolvedPageType = pageType || (catalog ? 'catalog' : 'product');
    const primaryGtin = gtin || (Array.isArray(gtins) ? gtins[0] : null);

    const found = await searchGameByTitle(title, {
      titleVariants,
      bggId,
      gtin: primaryGtin,
      gtins,
      externalId,
      sku,
      publisher,
      designer,
      playerRange,
      isExpansion,
      isBundle,
      isBoardgameCategory,
      pageType: resolvedPageType,
      catalog,
      ...(shopDomain ? { hostname: shopDomain, shopDomain } : {}),
    });
    if (found.error) {
      return { error: found.error, ...(found.ignored ? { ignored: true } : {}) };
    }
    const game = found.game;

    if (observer && shopDomain) {
      if (primaryGtin) {
        void observer
          .maybeObserve({
            gtin: primaryGtin,
            shopDomain,
            bggId,
            game,
            resolvedBy: found.resolvedBy,
            gtinKnown: found.gtinKnown,
            title,
            designer,
            playerRange,
          })
          .catch(() => {});
      }
      if (externalId && typeof observer.maybeObserveStoreLink === 'function') {
        void observer
          .maybeObserveStoreLink({
            externalId,
            gtin: primaryGtin,
            gtins,
            sku,
            shopDomain,
            pageType: resolvedPageType,
            bggId,
            game,
            resolvedBy: found.resolvedBy,
            confidence: found.confidence,
            gtinKnown: found.gtinKnown,
            title,
            designer,
            publisher,
            playerRange,
            isBoardgameCategory,
            isBundle,
          })
          .catch(() => {});
      }
    }

    const [{ collectionTypes, userRating }, imageDataUrl] = await Promise.all([
      loadUserGameState(game.id, game.slug),
      fetchCoverDataUrl(game.image_url),
    ]);

    let coverInjected = false;
    if (
      imageDataUrl &&
      tabId != null &&
      scriptingApi &&
      typeof scriptingApi.insertCSS === 'function'
    ) {
      const selector =
        coverSelector ||
        `#bgm-overlay,#bgm-post-game-prompt,#bgm-cat-tooltip[data-game-id="${game.id}"],#bgm-ct-product-card[data-game-id="${game.id}"]`;
      const css = coverSelector
        ? `${coverSelector}{background-image:url("${imageDataUrl}") !important}`
        : `${selector}{--bgm-cover-bg:url("${imageDataUrl}") !important}`;
      try {
        await scriptingApi.insertCSS({
          target: { tabId },
          css,
        });
        coverInjected = true;
      } catch {
        // insertCSS can fail if the tab navigated away or lacks host permission
      }
    }

    return {
      game,
      collectionTypes,
      userRating,
      imageDataUrl: null,
      imageFetched: !!imageDataUrl,
      coverInjected,
      resolvedBy: found.resolvedBy,
      gtinKnown: Boolean(found.gtinKnown),
    };
  }

  function invalidateCollectionsCache(gameId) {
    if (gameId != null) {
      collectionsCache.delete(String(gameId));
      return;
    }
    collectionsCache.clear();
  }

  return {
    searchGameByTitle,
    resolveKnownGames,
    resolveOverlay,
    invalidateCollectionsCache,
  };
}

globalThis.createOverlayResolver = createOverlayResolver;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    COLLECTIONS_CACHE_TTL,
    OVERLAY_GAME_CACHE_TTL,
    normalizeForMatch,
    buildTitleCandidates: resolvedBuildTitleCandidates,
    createOverlayResolver,
  };
}
