/* global createShopTitleMatcher, buildTitleCandidates, normalizeName, createGtinObserver */
// Overlay game resolver: delegates matching to ShopTitleMatcher (POST /api/companion/resolve),
// caches user collections/ratings (60s), triggers organic GTIN & store-link observations,
// and injects CSP-safe Base64 cover CSS. Loaded in service-worker (importScripts) and Jest (CommonJS).

const OVERLAY_GAME_CACHE_TTL = 24 * 60 * 60 * 1000;
const COLLECTIONS_CACHE_TTL = 60 * 1000;
const OVERLAY_RATING_MAX = 5;
const MAX_DEFERRED_COVERS = 20;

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
  bgaMapping = null,
  now = Date.now,
} = {}) {
  const client = bgmClient || globalThis.BgmClient;
  const collectionsCache = new Map();
  const deferredCovers = new Map();
  let bgaMappingCache =
    bgaMapping && typeof bgaMapping === 'object' ? bgaMapping.mappings || bgaMapping : null;
  let bgaMappingPromise = null;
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

  async function loadBgaMapping() {
    if (bgaMappingCache) return bgaMappingCache;
    if (!bgaMappingPromise) {
      bgaMappingPromise = (async () => {
        const url = globalThis.chrome?.runtime?.getURL?.('patterns/bga-mapping.json');
        if (!url) {
          bgaMappingCache = {};
          return bgaMappingCache;
        }
        try {
          const res = await doFetch(url);
          const data = res?.ok ? await res.json().catch(() => null) : null;
          bgaMappingCache =
            data && typeof data.mappings === 'object' && data.mappings ? data.mappings : {};
        } catch {
          bgaMappingCache = {};
        }
        return bgaMappingCache;
      })();
    }
    return bgaMappingPromise;
  }

  async function resolveBgaSlugToBggId(bgaSlug) {
    if (typeof bgaSlug !== 'string' || !bgaSlug.trim()) return null;
    const mappings = await loadBgaMapping();
    const mapped = mappings[bgaSlug.trim().toLowerCase()];
    return typeof mapped === 'number' && Number.isSafeInteger(mapped) && mapped > 0 ? mapped : null;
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

  function startDeferredCover(imageUrl) {
    if (!imageUrl) return null;
    if (deferredCovers.has(imageUrl)) {
      return deferredCovers.get(imageUrl);
    }
    if (deferredCovers.size >= MAX_DEFERRED_COVERS) {
      const oldestKey = deferredCovers.keys().next().value;
      deferredCovers.delete(oldestKey);
    }
    const entry = { done: false, dataUrl: null, promise: null };
    entry.promise = fetchCoverDataUrl(imageUrl).then((dataUrl) => {
      entry.done = true;
      entry.dataUrl = dataUrl;
      if (!dataUrl && deferredCovers.get(imageUrl) === entry) {
        deferredCovers.delete(imageUrl);
      }
      return dataUrl;
    });
    deferredCovers.set(imageUrl, entry);
    return entry;
  }

  function consumeReadyDeferredCover(imageUrl) {
    const entry = imageUrl ? deferredCovers.get(imageUrl) : null;
    if (!entry || !entry.done) return null;
    deferredCovers.delete(imageUrl);
    return entry.dataUrl;
  }

  async function takeOrFetchCoverDataUrl(imageUrl) {
    if (!imageUrl) return null;
    const entry = deferredCovers.get(imageUrl);
    if (entry) {
      try {
        return await entry.promise;
      } finally {
        if (deferredCovers.get(imageUrl) === entry) {
          deferredCovers.delete(imageUrl);
        }
      }
    }
    return fetchCoverDataUrl(imageUrl);
  }

  async function injectCoverCss({
    gameId,
    imageDataUrl,
    tabId,
    coverSelector,
    scopeOverlayByGameId = false,
  }) {
    if (
      !imageDataUrl ||
      tabId == null ||
      !scriptingApi ||
      typeof scriptingApi.insertCSS !== 'function'
    ) {
      return false;
    }
    const safeGameId = String(gameId ?? '').replace(/[^a-zA-Z0-9_-]/g, '');
    const overlaySel =
      scopeOverlayByGameId && safeGameId
        ? `#bgm-overlay[data-game-id="${safeGameId}"]`
        : '#bgm-overlay';
    const selector =
      coverSelector ||
      `${overlaySel},#bgm-post-game-prompt,#bgm-cat-tooltip[data-game-id="${safeGameId}"],#bgm-ct-product-card[data-game-id="${safeGameId}"]`;
    const css = coverSelector
      ? `${coverSelector}{background-image:url("${imageDataUrl}") !important}`
      : `${selector}{--bgm-cover-bg:url("${imageDataUrl}") !important}`;
    try {
      await scriptingApi.insertCSS({
        target: { tabId },
        css,
      });
      return true;
    } catch {
      // insertCSS can fail if the tab navigated away or lacks host permission
      return false;
    }
  }

  async function injectOverlayCover({ gameId, imageUrl, tabId } = {}) {
    if (!imageUrl) {
      return { imageFetched: false, coverInjected: false };
    }
    const imageDataUrl = await takeOrFetchCoverDataUrl(imageUrl);
    if (!imageDataUrl) {
      return { imageFetched: false, coverInjected: false };
    }
    const coverInjected = await injectCoverCss({
      gameId,
      imageDataUrl,
      tabId,
      scopeOverlayByGameId: true,
    });
    return { imageFetched: true, coverInjected };
  }

  function buildOverlayResult({
    game,
    collectionTypes,
    userRating,
    imageFetched,
    coverInjected,
    coverPending,
    found,
  }) {
    return {
      game,
      collectionTypes,
      userRating,
      imageDataUrl: null,
      imageFetched,
      coverInjected,
      coverPending,
      resolvedBy: found.resolvedBy,
      gtinKnown: Boolean(found.gtinKnown),
    };
  }

  async function resolveOverlay(opts = {}) {
    const {
      title,
      titleVariants,
      bgaSlug,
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
      deferCover = false,
      preloadedGame = null,
      catalog,
      shopDomain,
    } = typeof opts === 'string' ? { title: opts } : opts || {};

    const hasPreloadedGame = Boolean(
      preloadedGame &&
      typeof preloadedGame === 'object' &&
      preloadedGame.id != null &&
      typeof preloadedGame.slug === 'string' &&
      preloadedGame.slug.trim()
    );

    const resolvedPageType = pageType || (catalog ? 'catalog' : 'product');
    const primaryGtin = gtin || (Array.isArray(gtins) ? gtins[0] : null);
    const effectiveBggId = hasPreloadedGame
      ? undefined
      : bggId != null
        ? bggId
        : bgaSlug
          ? await resolveBgaSlugToBggId(bgaSlug)
          : undefined;

    const found = hasPreloadedGame
      ? { game: preloadedGame, resolvedBy: 'preloaded', confidence: 1, gtinKnown: false }
      : await searchGameByTitle(title, {
          titleVariants,
          bggId: effectiveBggId,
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

    if (!hasPreloadedGame && observer && shopDomain) {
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

    if (deferCover) {
      if (game.image_url) {
        startDeferredCover(game.image_url);
      }
      const { collectionTypes, userRating } = await loadUserGameState(game.id, game.slug);
      const readyCover = game.image_url ? consumeReadyDeferredCover(game.image_url) : null;
      if (readyCover) {
        const coverInjected = await injectCoverCss({
          gameId: game.id,
          imageDataUrl: readyCover,
          tabId,
          coverSelector,
          scopeOverlayByGameId: true,
        });
        return buildOverlayResult({
          game,
          collectionTypes,
          userRating,
          imageFetched: true,
          coverInjected,
          coverPending: false,
          found,
        });
      }
      return buildOverlayResult({
        game,
        collectionTypes,
        userRating,
        imageFetched: false,
        coverInjected: false,
        coverPending: Boolean(game.image_url),
        found,
      });
    }

    const [{ collectionTypes, userRating }, imageDataUrl] = await Promise.all([
      loadUserGameState(game.id, game.slug),
      fetchCoverDataUrl(game.image_url),
    ]);

    const coverInjected = await injectCoverCss({
      gameId: game.id,
      imageDataUrl,
      tabId,
      coverSelector,
      scopeOverlayByGameId: false,
    });

    return buildOverlayResult({
      game,
      collectionTypes,
      userRating,
      imageFetched: !!imageDataUrl,
      coverInjected,
      coverPending: false,
      found,
    });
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
    injectOverlayCover,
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
