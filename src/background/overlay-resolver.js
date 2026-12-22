// Overlay game resolver: progressive title truncation search, 60s collections/rating
// cache with mutation invalidation, and CSP-safe Base64 cover CSS injection.
// Loaded in service-worker (importScripts) and Jest (CommonJS).

const OVERLAY_GAME_CACHE_TTL = 24 * 60 * 60 * 1000;
const COLLECTIONS_CACHE_TTL = 60 * 1000;
const OVERLAY_RATING_MAX = 5;

function normalizeForMatch(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeExactTitle(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/[^a-z0-9+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCatalogIdentity(name) {
  return (
    String(name || '')
      // Some catalog names give a romanized title in parentheses after a CJK title.
      .replace(
        /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\s]+\s+\(([a-z][^()]+)\)$/iu,
        '$1'
      )
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/ß/g, 'ss')
      .replace(/[:–—-]\s*extension\s+(?=[\p{L}\p{N}])/gu, ' ')
      .replace(/['’`]/g, '')
      .replace(/[^\p{L}\p{N}+]+/gu, ' ')
      .trim()
      .replace(/\bedition speciale (\d+) ans$/, 'anniversaire $1')
  );
}

function catalogVariant(title) {
  const name = normalizeCatalogIdentity(
    title
      .replace(/\s+double extension\s*:\s*(?=[\p{L}\p{N}])/iu, ': ')
      .replace(/\s*[:–—-]\s*the board game(?=\s*(?:$|[:–—-]))/i, '')
      .replace(/\bmercenary pack(?=\s+[-–—]\s+\S)/i, 'mercenary')
      .replace(/^(.+?(?::| [–—-] )\s*.+?)\s+(?:mini|unit) expansion$/i, '$1')
  );
  return name
    .replace(/ final fantasy (commander deck .+)$/, ' $1 final fantasy')
    .replace(/ set de base vert$/, ' boite verte')
    .replace(/ set de base rouge$/, ' boite rouge')
    .replace(/ les aventuriers du deck building$/, '')
    .replace(/ collectors edition$/, ' collector')
    .replace(/ anniversary edition$/, ' anniversary')
    .replace(/ edition collector$/, ' collector')
    .replace(/ edition champion$/, ' champion edition')
    .replace(/\b2vs2\b/g, '2v2');
}

const AMBIGUOUS_TITLE = Symbol('ambiguous title');

function findCatalogCandidate(games, title, range) {
  const name = normalizeCatalogIdentity(title);
  if (!name) return null;
  if (range) {
    // A localized alias can share a name with a different game's canonical title.
    const homonyms = games.filter(
      (game) =>
        normalizeCatalogIdentity(game.name) === name ||
        normalizeCatalogIdentity(game.matched_name) === name
    );
    if (new Set(homonyms.map((game) => game.id)).size > 1) {
      const matching = homonyms.filter(
        (game) => game.min_players === range.min && game.max_players === range.max
      );
      return matching[0]?.id != null && new Set(matching.map((game) => game.id)).size === 1
        ? matching[0]
        : AMBIGUOUS_TITLE;
    }
  }
  const exact =
    games.find((game) => normalizeCatalogIdentity(game.name) === name) ||
    games.find((game) => normalizeCatalogIdentity(game.matched_name) === name);
  if (exact) return exact;

  const variant = catalogVariant(title);
  const matches = games.filter((game) =>
    [game.name, game.matched_name].some((alias) => {
      if (!alias) return false;
      if (catalogVariant(alias) === variant) return true;
      if (!name.endsWith(' anniversaire')) return false;
      const identity = normalizeCatalogIdentity(alias);
      return identity.startsWith(`${name} `) && /^\d+$/.test(identity.slice(name.length + 1));
    })
  );
  return matches[0]?.id != null && new Set(matches.map((game) => game.id)).size === 1
    ? matches[0]
    : null;
}

function buildTitleCandidates(rawTitle) {
  const trimmed = String(rawTitle || '').trim();
  if (!trimmed) return [];

  const candidates = [trimmed];
  const seen = new Set([trimmed]);
  let current = trimmed;

  for (let step = 0; step < 10; step += 1) {
    let cutIndex = -1;

    const bracketMatch = current.match(/\s+[([][^()[\]]*[)\]]\s*$/);
    if (bracketMatch && typeof bracketMatch.index === 'number') {
      cutIndex = Math.max(cutIndex, bracketMatch.index);
    }

    const sepRegex = /\s*:\s+|\s+[-–—|]\s+/g;
    let sepMatch;
    while ((sepMatch = sepRegex.exec(current)) !== null) {
      cutIndex = Math.max(cutIndex, sepMatch.index);
    }

    if (cutIndex <= 0) break;

    const next = current.slice(0, cutIndex).trim();
    if (!next || next.length < 2 || next === current) break;

    if (!seen.has(next)) {
      seen.add(next);
      candidates.push(next);
    }
    current = next;
  }

  return candidates;
}

const catalogTitleCandidates =
  typeof buildCatalogTitleCandidates === 'function'
    ? buildCatalogTitleCandidates
    : typeof module !== 'undefined'
      ? module.require('../lib/normalize.js').buildCatalogTitleCandidates
      : null;

function createOverlayResolver({
  bgmClient,
  fetchImpl,
  scriptingApi = globalThis.chrome?.scripting,
  storageSession,
  now = Date.now,
} = {}) {
  const client = bgmClient || globalThis.BgmClient;
  const collectionsCache = new Map();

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
      if (entry && now() - entry.timestamp < OVERLAY_GAME_CACHE_TTL) {
        return { game: entry.game, related: entry.related || [] };
      }
    } catch {
      // Ignore session cache read failures
    }
    return null;
  }

  async function writeSessionCache(cacheKey, game, related) {
    if (!storageSession || typeof storageSession.set !== 'function') return;
    try {
      await storageSession.set({
        [cacheKey]: { game, related, timestamp: now() },
      });
    } catch {
      // Ignore session cache write failures
    }
  }

  async function searchGameByTitle(rawTitle, { bggId, gtin, catalog = false, playerRange } = {}) {
    if (!rawTitle || typeof rawTitle !== 'string' || !rawTitle.trim()) {
      return { error: 'invalid_title' };
    }

    const trimmed = rawTitle.trim();
    const byId = !catalog && Number.isSafeInteger(bggId) && bggId > 0;
    const validGtin =
      !byId && typeof gtin === 'string' && /^\d{14}$/.test(gtin.trim()) ? gtin.trim() : null;
    const range =
      catalog &&
      Number.isSafeInteger(playerRange?.min) &&
      Number.isSafeInteger(playerRange.max) &&
      playerRange.min > 0 &&
      playerRange.max >= playerRange.min
        ? playerRange
        : null;
    const cacheKey = byId
      ? `bgmOverlayBgg:${bggId}`
      : validGtin
        ? `bgmOverlayGtin:${validGtin}`
        : range
          ? `bgmCatalogPlayers:${range.min}-${range.max}:${trimmed}`
          : catalog
            ? `bgmCatalogGame:${trimmed}`
            : `bgmOverlayGame:${normalizeForMatch(trimmed)}`;
    const cached = await readSessionCache(cacheKey);
    if (cached?.game) {
      return cached;
    }

    let slug;
    let resolvedByGtin = false;
    try {
      let candidates;
      if (byId) {
        const preview = await client.previewExtraction([{ name: trimmed, bgg_id: bggId }]);
        if (!preview) return { error: 'preview_failed' };
        const match = preview.games?.[0];
        if (!match?.slug || !match.bgm_name) return { error: 'not_found' };
        slug = match.slug;
        candidates = [match.bgm_name];
      } else {
        if (validGtin && typeof client.previewExtraction === 'function') {
          try {
            const preview = await client.previewExtraction([{ name: trimmed, gtin: validGtin }]);
            const match = preview?.games?.[0];
            if (match?.slug && match.bgm_name && match.status !== 'unrecognised') {
              slug = match.slug;
              candidates = [match.bgm_name];
              resolvedByGtin = true;
            }
          } catch {
            // Fall back to title search when GTIN preview fails
          }
        }
        if (!resolvedByGtin) {
          candidates = catalog ? catalogTitleCandidates(trimmed) : buildTitleCandidates(trimmed);
        }
      }
      let bestCatalogMatch = null;
      for (const [index, candidate] of candidates.entries()) {
        const path = `/api/games/search?q=${encodeURIComponent(candidate)}`;
        const res = await client.request(path);
        if (!res.ok) {
          return { error: `search_${res.status}` };
        }

        const data = await res.json();
        const games = Array.isArray(data?.games) ? data.games : [];
        if (games.length === 0 && !catalog) continue;

        const wanted = normalizeForMatch(candidate);
        const wantedExact = normalizeExactTitle(candidate);
        let game;
        if (byId || resolvedByGtin) {
          game = games.find((g) => g.slug === slug);
          if (!game) return { error: 'not_found' };
        } else if (catalog) {
          for (const [rank, name] of candidates.entries()) {
            if (bestCatalogMatch && rank >= bestCatalogMatch.rank) break;
            game = findCatalogCandidate(games, name, range);
            if (game === AMBIGUOUS_TITLE) return { error: 'not_found' };
            if (game) {
              bestCatalogMatch = { rank, game, games };
              break;
            }
          }
          if (!bestCatalogMatch || bestCatalogMatch.rank > index) continue;
        } else {
          game =
            games.find(
              (g) =>
                normalizeExactTitle(g.name) === wantedExact || normalizeForMatch(g.name) === wanted
            ) ||
            games.find(
              (g) => g.matched_name && normalizeExactTitle(g.matched_name) === wantedExact
            ) ||
            games[0];
        }
        if (catalog && !resolvedByGtin) game = bestCatalogMatch.game;
        const related = [
          ...new Set(
            (catalog && !resolvedByGtin ? bestCatalogMatch.games : games)
              .filter((g) => g !== game)
              .slice(0, 5)
              .flatMap((g) => [g.name, g.matched_name])
              .filter((n) => typeof n === 'string' && n.length > 0)
          ),
        ];

        await writeSessionCache(cacheKey, game, related);
        return { game, related };
      }
      return { error: 'not_found' };
    } catch (e) {
      console.warn('[BGM overlay] search failed:', e.message);
      return { error: `network: ${e.message}` };
    }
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
    const { title, bggId, gtin, tabId, coverSelector, catalog, playerRange } =
      typeof opts === 'string' ? { title: opts } : opts || {};

    const found = await searchGameByTitle(title, { bggId, gtin, catalog, playerRange });
    if (found.error) return { error: found.error };
    const game = found.game;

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
        `#bgm-overlay .bgm-overlay-cover,#bgm-cat-tooltip .bgm-ct-cover[data-game-id="${game.id}"],#bgm-ct-product-card .bgm-ct-cover[data-game-id="${game.id}"]`;
      try {
        await scriptingApi.insertCSS({
          target: { tabId },
          css: `${selector}{background-image:url("${imageDataUrl}") !important}`,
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
    buildTitleCandidates,
    createOverlayResolver,
  };
}
