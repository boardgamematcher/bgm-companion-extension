// Deep BGM Backend Client & Canonical URL Module (BGM-1482).
// Loaded across service-worker (importScripts), extension pages (<script>),
// content scripts (manifest.json), and Jest (CommonJS).

const DEFAULT_BGM_BASE_URL = 'https://boardgamematcher.com';
const PLAY_SOURCE_MAP = {
  bga: 'bga_import',
  'board-game-arena': 'bga_import',
  yucata: 'yucata_import',
  bgg: 'bgg_import',
  boardgamegeek: 'bgg_import',
  tabletopia: 'tabletopia_import',
  ludopedia: 'ludopedia_import',
};
const PLATFORM_SLUG_MAP = {
  bga: 'board-game-arena',
  bga_import: 'board-game-arena',
  'board-game-arena': 'board-game-arena',
  yucata: 'yucata',
  yucata_import: 'yucata',
  bgg: 'boardgamegeek',
  bgg_import: 'boardgamegeek',
  boardgamegeek: 'boardgamegeek',
  tabletopia: 'tabletopia',
  tabletopia_import: 'tabletopia',
  ludopedia: 'ludopedia',
  ludopedia_import: 'ludopedia',
};
const RATING_MAX = 5;
const MAX_RESOLVE_BATCH_SIZE = 60;
const MAX_TITLE_VARIANTS = 10;
const RESOLVE_DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const RESOLVE_PAGE_TYPES = new Set(['catalog', 'product', 'unknown']);

function createBgmClient({
  fetchImpl,
  storageLocal,
  storageArea,
  storageChanged = globalThis.chrome?.storage?.onChanged,
  defaultBaseUrl = DEFAULT_BGM_BASE_URL,
} = {}) {
  const storage = storageLocal || storageArea || globalThis.chrome?.storage?.local;
  const normalizedDefault = normalizeBaseUrl(defaultBaseUrl, DEFAULT_BGM_BASE_URL);

  let cachedBaseUrl = null;
  let lastKnownBaseUrl = normalizedDefault;
  let csrfToken = null;
  let csrfPromise = null;

  function doFetch(...args) {
    if (typeof fetchImpl === 'function') {
      return fetchImpl(...args);
    }
    return globalThis.fetch(...args);
  }

  function normalizeBaseUrl(raw, fallback = normalizedDefault) {
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim().replace(/\/+$/, '');
    }
    return fallback;
  }

  if (storageChanged && typeof storageChanged.addListener === 'function') {
    storageChanged.addListener((changes, areaName) => {
      if (areaName && areaName !== 'local') return;
      if (changes && Object.prototype.hasOwnProperty.call(changes, 'apiUrl')) {
        cachedBaseUrl = null;
        csrfToken = null;
        csrfPromise = null;
        lastKnownBaseUrl = normalizeBaseUrl(changes.apiUrl?.newValue);
      }
    });
  }

  async function getBaseUrl() {
    if (cachedBaseUrl !== null) return cachedBaseUrl;
    let resolved = normalizedDefault;
    if (storage && typeof storage.get === 'function') {
      try {
        const result = await storage.get('apiUrl');
        resolved = normalizeBaseUrl(result?.apiUrl);
      } catch {
        resolved = normalizedDefault;
      }
    }
    cachedBaseUrl = resolved;
    lastKnownBaseUrl = resolved;
    return resolved;
  }

  function bgmUrl(path = '/', utmContent, baseUrl) {
    const origin = baseUrl ? normalizeBaseUrl(baseUrl) : lastKnownBaseUrl;
    const rawPath = String(path || '/');
    const cleanPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    if (!utmContent) {
      return `${origin}${cleanPath}`;
    }
    const hashIdx = cleanPath.indexOf('#');
    const basePart = hashIdx >= 0 ? cleanPath.slice(0, hashIdx) : cleanPath;
    const hashPart = hashIdx >= 0 ? cleanPath.slice(hashIdx) : '';
    const sep = basePart.includes('?') ? '&' : '?';
    return (
      `${origin}${basePart}${sep}` +
      `utm_source=extension&utm_medium=companion&utm_content=${encodeURIComponent(utmContent)}${hashPart}`
    );
  }

  function gameUrl(slug, utmContent, baseUrl) {
    return bgmUrl(`/game/${encodeURIComponent(slug)}`, utmContent, baseUrl);
  }

  function userProfileUrl(username, utmContent, baseUrl) {
    return bgmUrl(`/u/${encodeURIComponent(username)}`, utmContent, baseUrl);
  }

  function tasteCardUrl(username, utmContent, baseUrl) {
    return bgmUrl(`/u/${encodeURIComponent(username)}?share=taste-card`, utmContent, baseUrl);
  }

  function resetCsrfToken() {
    csrfToken = null;
    csrfPromise = null;
  }

  async function getCsrfToken(forceRefresh = false) {
    if (!forceRefresh && csrfToken) return csrfToken;
    if (!forceRefresh && csrfPromise) return csrfPromise;

    const promise = (async () => {
      const baseUrl = await getBaseUrl();
      const res = await doFetch(`${baseUrl}/api/csrf`, {
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error(`CSRF token request failed (HTTP ${res.status}).`);
      }
      const data = await res.json();
      const token = data?.csrftoken;
      if (typeof token !== 'string' || !token.trim()) {
        throw new Error('BGM did not return a CSRF token.');
      }
      csrfToken = token;
      return token;
    })();

    csrfPromise = promise;
    try {
      return await promise;
    } finally {
      if (csrfPromise === promise) {
        csrfPromise = null;
      }
    }
  }

  function hasHeader(headersObj, name) {
    const target = name.toLowerCase();
    return Object.keys(headersObj).some((k) => k.toLowerCase() === target);
  }

  async function request(path, { method = 'GET', body, headers = {}, signal } = {}) {
    const baseUrl = await getBaseUrl();
    const rawPath = String(path || '/');
    const url = /^https?:\/\//i.test(rawPath)
      ? rawPath
      : `${baseUrl}${rawPath.startsWith('/') ? rawPath : `/${rawPath}`}`;

    const upperMethod = String(method || 'GET').toUpperCase();
    const isWrite =
      upperMethod === 'POST' ||
      upperMethod === 'PUT' ||
      upperMethod === 'PATCH' ||
      upperMethod === 'DELETE';

    const reqHeaders = { ...headers };
    let serializedBody;
    if (body !== undefined) {
      serializedBody = typeof body === 'string' ? body : JSON.stringify(body);
    }
    // Always include Content-Type on API write requests (even bodyless POST/DELETE) so
    // Cloudflare's /api/* WAF rule accepts extension Origin headers (BGM-1734).
    if (isWrite && !hasHeader(reqHeaders, 'content-type')) {
      reqHeaders['Content-Type'] = 'application/json';
    }

    const baseOpts = {
      method: upperMethod,
      credentials: 'include',
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      ...(signal !== undefined ? { signal } : {}),
    };

    if (!isWrite) {
      return doFetch(url, { ...baseOpts, headers: reqHeaders });
    }

    const token = await getCsrfToken();
    const res = await doFetch(url, {
      ...baseOpts,
      headers: { ...reqHeaders, 'X-CSRFToken': token },
    });

    if (res.status === 403) {
      resetCsrfToken();
      const freshToken = await getCsrfToken(true);
      return doFetch(url, {
        ...baseOpts,
        headers: { ...reqHeaders, 'X-CSRFToken': freshToken },
      });
    }

    return res;
  }

  function normalizePlayPayload(play, isBga) {
    const payload = {
      gameName: play.gameName,
      played_at: play.played_at ?? play.date,
      player_count: play.player_count ?? play.playerCount,
    };
    if (play.bggId !== undefined) {
      payload.bgg_id = play.bggId;
    } else if (typeof play.boardgame_id === 'number') {
      payload.bgg_id = play.boardgame_id;
    } else if (play.boardgame_id !== undefined) {
      payload.boardgame_id = play.boardgame_id;
    }
    if (play.outcome === 'win' || play.outcome === 'loss' || play.outcome === 'draw') {
      payload.outcome = play.outcome;
    }
    if (isBga) {
      if (!Number.isSafeInteger(play.bga_table_id) || play.bga_table_id <= 0) {
        throw new Error('BGA table ID is missing or invalid.');
      }
      payload.bga_table_id = play.bga_table_id;
    } else if (typeof play.external_play_id === 'string' && play.external_play_id.trim()) {
      payload.external_play_id = play.external_play_id.trim();
    }
    return payload;
  }

  async function postPlays(
    plays,
    source,
    {
      batchSize = 100,
      onProgress,
      platformSlug,
      endpoint,
      bgaPlayerId,
      bgaUsername,
      sourceUsername,
    } = {}
  ) {
    const normalizedSource = source ? PLAY_SOURCE_MAP[source] || source : undefined;
    const resolvedPlatformSlug =
      platformSlug || (source ? PLATFORM_SLUG_MAP[source] || source : undefined);
    const isBgaKeyed = platformSlug === 'board-game-arena' || source === 'board-game-arena';
    const targetEndpoint = endpoint || (isBgaKeyed ? '/api/plays/bga/batch' : '/api/plays/batch');

    const allPlays = (Array.isArray(plays) ? plays : []).map((p) =>
      normalizePlayPayload(p, isBgaKeyed)
    );
    const total = allPlays.length;
    const chunkSize = Math.max(1, Number(batchSize) || 100);

    const posted = [];
    const skippedGames = [];
    const legacyReviewTableIds = [];
    const errors = [];
    let imported = 0;
    let duplicates = 0;
    let skipped = 0;
    let nextUrl = null;
    let success = true;

    if (total === 0) {
      return {
        success: true,
        imported: 0,
        duplicates: 0,
        skipped: 0,
        total: 0,
        errors: [],
        posted: [],
        skippedGames: [],
        legacyReviewTableIds: [],
        nextUrl: null,
      };
    }

    const trimmedSourceUsername =
      typeof sourceUsername === 'string' && sourceUsername.trim() ? sourceUsername.trim() : null;
    let sentSourceUsername = false;

    for (let i = 0; i < total; i += chunkSize) {
      const chunk = allPlays.slice(i, i + chunkSize);
      const body = { plays: chunk };
      if (resolvedPlatformSlug) body.digital_platform_slug = resolvedPlatformSlug;
      if (normalizedSource) body.source = normalizedSource;
      if (!isBgaKeyed) body.skip_duplicates = true;
      if (isBgaKeyed && i === 0 && bgaPlayerId) {
        body.bga_player_id = String(bgaPlayerId);
        if (bgaUsername) body.bga_username = String(bgaUsername);
      }
      if (!sentSourceUsername && trimmedSourceUsername) {
        body.source_username = trimmedSourceUsername;
      }

      const res = await request(targetEndpoint, {
        method: 'POST',
        headers: { 'X-BGM-Source': 'toolbox' },
        body,
      });

      if (res.status === 401) {
        success = false;
        errors.push('Not logged in to BGM');
        break;
      }

      if (res.status === 429) {
        success = false;
        errors.push('Rate limited by BGM');
        break;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        success = false;
        errors.push(`API error ${res.status}: ${text}`);
        continue;
      }

      if (body.source_username) sentSourceUsername = true;

      const result = await res.json();
      const postedBatch = Array.isArray(result.play_sessions) ? result.play_sessions : [];
      const skippedBatch = Array.isArray(result.skipped_games) ? result.skipped_games : [];

      posted.push(...postedBatch);
      skippedGames.push(...skippedBatch);
      if (Array.isArray(result.legacy_review_table_ids)) {
        legacyReviewTableIds.push(...result.legacy_review_table_ids);
      }
      if (!nextUrl && typeof result.next_url === 'string' && result.next_url.trim()) {
        nextUrl = result.next_url.trim();
      }

      imported += typeof result.imported === 'number' ? result.imported : postedBatch.length;
      duplicates +=
        typeof result.skipped_duplicates === 'number'
          ? result.skipped_duplicates
          : typeof result.duplicates === 'number'
            ? result.duplicates
            : 0;
      skipped += typeof result.skipped === 'number' ? result.skipped : skippedBatch.length;

      if (typeof onProgress === 'function') {
        onProgress({ sent: Math.min(i + chunk.length, total), total });
      }
    }

    return {
      success,
      imported,
      duplicates,
      skipped,
      total,
      errors,
      posted,
      skippedGames,
      legacyReviewTableIds,
      nextUrl,
    };
  }

  async function getAllowedTournamentGroups() {
    const res = await request('/api/tournaments/groups/allowed', { method: 'GET' });
    if (!res.ok) {
      throw new Error(`API error ${res.status}`);
    }
    const data = await res.json();
    return Array.isArray(data?.group_ids) ? data.group_ids.map(String) : [];
  }

  async function postTournament(payload) {
    const res = await request('/api/tournaments', {
      method: 'POST',
      body: payload,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`API error ${res.status}: ${text}`);
    }
    const data = await res.json();
    return data.inserted === true;
  }

  async function setCollectionType(gameId, collectionType, add) {
    const res = await request(
      `/api/collections/${encodeURIComponent(gameId)}/${encodeURIComponent(collectionType)}`,
      {
        method: add ? 'POST' : 'DELETE',
        headers: { 'X-BGM-Source': 'toolbox' },
        ...(add ? { body: {} } : {}),
      }
    );
    if (!res.ok) {
      throw new Error(`status ${res.status}`);
    }
    return res.json().catch(() => ({}));
  }

  async function setGameRating(gameId, rating) {
    const hasRating = rating != null && Number(rating) > 0;
    const res = await request(`/api/ratings/${encodeURIComponent(gameId)}`, {
      method: hasRating ? 'POST' : 'DELETE',
      headers: { 'X-BGM-Source': 'toolbox' },
      ...(hasRating
        ? {
            body: {
              score: Math.min(Number(rating), RATING_MAX),
              max: RATING_MAX,
            },
          }
        : {}),
    });
    if (!res.ok) {
      return { success: false, status: res.status };
    }
    return { success: true };
  }

  async function previewExtraction(games, { signal } = {}) {
    const res = await request('/api/extract/preview', {
      method: 'POST',
      body: { games },
      signal,
    });
    if (!res.ok) return null;
    return res.json();
  }

  async function submitExtraction({ source, url, games }) {
    const res = await request('/api/extract/extension', {
      method: 'POST',
      body: { source, url, games },
    });
    if (!res.ok) {
      throw new Error(`API error ${res.status}`);
    }
    return res.json();
  }

  async function updatePreferences(prefs) {
    const res = await request('/api/me/preferences', {
      method: 'POST',
      body: prefs,
    });
    if (!res.ok) {
      throw new Error(`API error ${res.status}`);
    }
    return res.json().catch(() => ({}));
  }

  async function submitGtinObservation(payload) {
    const baseUrl = await getBaseUrl();
    return doFetch(`${baseUrl}/api/gtins/observations`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  function normalizeShopDomain(rawDomain) {
    if (typeof rawDomain !== 'string') return null;
    let cleaned = rawDomain.trim().toLowerCase();
    if (cleaned.startsWith('www.')) cleaned = cleaned.slice(4);
    return RESOLVE_DOMAIN_RE.test(cleaned) ? cleaned : null;
  }

  function normalizeResolvePageType(rawPageType) {
    if (typeof rawPageType !== 'string') return 'unknown';
    const cleaned = rawPageType.trim().toLowerCase();
    return RESOLVE_PAGE_TYPES.has(cleaned) ? cleaned : 'unknown';
  }

  function buildResolveCandidate(raw) {
    const item = raw && typeof raw === 'object' ? raw : {};
    const name =
      typeof item.name === 'string' && item.name.trim()
        ? item.name.trim().slice(0, 500)
        : typeof item.title === 'string' && item.title.trim()
          ? item.title.trim().slice(0, 500)
          : '';
    const out = { name, is_expansion: Boolean(item.is_expansion ?? item.isExpansion) };

    const rawBgg = item.bgg_id ?? item.bggId;
    const bggNum = typeof rawBgg === 'number' ? rawBgg : Number(rawBgg);
    if (rawBgg != null && rawBgg !== '' && Number.isSafeInteger(bggNum) && bggNum > 0) {
      out.bgg_id = bggNum;
    }

    const gtinSet = new Set();
    if (Array.isArray(item.gtins)) {
      for (const g of item.gtins) {
        if (typeof g === 'string' && g.trim()) gtinSet.add(g.trim());
      }
    }
    for (const single of [item.gtin14, item.gtin, item.ean, item.isbn]) {
      if (typeof single === 'string' && single.trim()) gtinSet.add(single.trim());
    }
    if (gtinSet.size > 0) out.gtins = [...gtinSet];

    const rawVariants = item.title_variants ?? item.titleVariants;
    const normVariantsFn =
      typeof normalizeTitleVariants === 'function'
        ? normalizeTitleVariants
        : typeof module !== 'undefined' && typeof module.require === 'function'
          ? module.require('./normalize.js').normalizeTitleVariants
          : null;
    if (Array.isArray(rawVariants) && rawVariants.length > 0) {
      const variants = normVariantsFn
        ? normVariantsFn(rawVariants, MAX_TITLE_VARIANTS)
        : rawVariants
            .filter((v) => typeof v === 'string' && v.trim())
            .map((v) => v.trim().slice(0, 500))
            .slice(0, MAX_TITLE_VARIANTS);
      if (variants.length > 0) out.title_variants = variants;
    }

    const rawBundle = item.is_bundle ?? item.isBundle;
    if (rawBundle !== undefined) {
      out.is_bundle = Boolean(rawBundle);
    }

    const rawBgCategory = item.is_boardgame_category ?? item.isBoardgameCategory;
    if (typeof rawBgCategory === 'boolean') {
      out.is_boardgame_category = rawBgCategory;
    }

    const ext = item.external_id ?? item.externalId ?? item.asin;
    if (typeof ext === 'number' && Number.isSafeInteger(ext) && ext > 0) {
      out.external_id = String(ext);
    } else if (typeof ext === 'string' && ext.trim()) {
      out.external_id = ext.trim().slice(0, 128);
    }

    const sku = item.sku ?? item.mpn;
    if (typeof sku === 'string' && sku.trim()) {
      out.sku = sku.trim().slice(0, 128);
    }

    if (typeof item.publisher === 'string' && item.publisher.trim()) {
      out.publisher = item.publisher.trim().slice(0, 255);
    }

    if (typeof item.designer === 'string' && item.designer.trim()) {
      out.designer = item.designer.trim().slice(0, 255);
    }

    const range = item.player_range ?? item.playerRange;
    if (range && typeof range === 'object') {
      const pMin = Number(range.min);
      const pMax = Number(range.max);
      const playerRange = {};
      if (Number.isSafeInteger(pMin) && pMin > 0) playerRange.min = pMin;
      if (Number.isSafeInteger(pMax) && pMax > 0) playerRange.max = pMax;
      if (playerRange.min != null || playerRange.max != null) {
        out.player_range = playerRange;
      }
    }

    const itemDomain = normalizeShopDomain(item.shop_domain ?? item.shopDomain);
    if (itemDomain) out.shop_domain = itemDomain;
    if (item.page_type || item.pageType) {
      out.page_type = normalizeResolvePageType(item.page_type ?? item.pageType);
    }

    return out;
  }

  async function resolveShopItems(
    items,
    { shopDomain, pageType = 'unknown', signal, batchSize = MAX_RESOLVE_BATCH_SIZE } = {}
  ) {
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) return { items: [] };

    const baseUrl = await getBaseUrl();
    const chunkLimit = Math.max(
      1,
      Math.min(MAX_RESOLVE_BATCH_SIZE, Number(batchSize) || MAX_RESOLVE_BATCH_SIZE)
    );
    const normalizedDomain = normalizeShopDomain(shopDomain);
    const normalizedPageType = normalizeResolvePageType(pageType);
    const allResolved = [];

    for (let i = 0; i < list.length; i += chunkLimit) {
      const chunk = list.slice(i, i + chunkLimit).map(buildResolveCandidate);
      const body = {
        page_type: normalizedPageType,
        items: chunk,
        ...(normalizedDomain ? { shop_domain: normalizedDomain } : {}),
      };
      const res = await doFetch(`${baseUrl}/api/companion/resolve`, {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-BGM-Source': 'toolbox',
        },
        body: JSON.stringify(body),
        ...(signal !== undefined ? { signal } : {}),
      });
      if (!res.ok) {
        const err = new Error(`Resolve API error ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const batchItems = Array.isArray(data?.items) ? data.items : [];
      for (let j = 0; j < chunk.length; j += 1) {
        allResolved.push(batchItems[j] || { matched: false, resolved_by: 'miss' });
      }
    }

    return { items: allResolved };
  }

  async function submitStoreLinkObservation(payload) {
    const baseUrl = await getBaseUrl();
    return doFetch(`${baseUrl}/api/store-links/observations`, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  async function submitMatchReport(payload) {
    const baseUrl = await getBaseUrl();
    const res = await doFetch(`${baseUrl}/api/companion/match-reports`, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async function submitCompanionMiss(payload) {
    const baseUrl = await getBaseUrl();
    const sanitizeFn =
      typeof sanitizeMissTitle === 'function'
        ? sanitizeMissTitle
        : typeof module !== 'undefined' && typeof module.require === 'function'
          ? module.require('./normalize.js').sanitizeMissTitle
          : (s) =>
              String(s || '')
                .replace(/https?:\/\/\S+/gi, '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 500);
    const cleanPayload = {
      shop_domain: normalizeShopDomain(payload?.shop_domain) || String(payload?.shop_domain || ''),
      external_id: String(payload?.external_id || '').trim(),
      cleaned_title: sanitizeFn(payload?.cleaned_title),
      is_expansion: Boolean(payload?.is_expansion),
      is_boardgame_category: payload?.is_boardgame_category === true,
    };
    const res = await doFetch(`${baseUrl}/api/companion/misses`, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cleanPayload),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async function listPlayInvitations() {
    const res = await request('/api/play-invitations', { method: 'GET' });
    if (!res.ok) {
      return { ok: false, status: res.status, incoming: [], outgoing: [], accepted: [] };
    }
    const data = await res.json().catch(() => ({}));
    return {
      ok: true,
      status: res.status,
      incoming: Array.isArray(data?.incoming) ? data.incoming : [],
      outgoing: Array.isArray(data?.outgoing) ? data.outgoing : [],
      accepted: Array.isArray(data?.accepted) ? data.accepted : [],
    };
  }

  async function createPlayInvitation(payload) {
    const res = await request('/api/play-invitations', {
      method: 'POST',
      body: payload,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async function sharePlayInvitationTableLink(invitationId, tableUrl) {
    const res = await request(
      `/api/play-invitations/${encodeURIComponent(invitationId)}/table-link`,
      {
        method: 'POST',
        body: { table_url: tableUrl },
      }
    );
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async function postYucataOpponents(opponents) {
    const res = await request('/api/me/yucata-opponents', {
      method: 'POST',
      headers: { 'X-BGM-Source': 'toolbox' },
      body: { opponents: Array.isArray(opponents) ? opponents : [] },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `API error ${res.status}`);
    }
    return data;
  }

  async function reportYucataUnmappedGames(games) {
    const list = Array.isArray(games) ? games.slice(0, 50) : [];
    if (list.length === 0) return { recorded: 0 };
    const res = await request('/api/platforms/yucata/unmapped-games', {
      method: 'POST',
      headers: { 'X-BGM-Source': 'toolbox' },
      body: { games: list },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `API error ${res.status}`);
    }
    return data;
  }

  return {
    getBaseUrl,
    bgmUrl,
    gameUrl,
    userProfileUrl,
    tasteCardUrl,
    request,
    resetCsrfToken,
    getAllowedTournamentGroups,
    postPlays,
    postYucataOpponents,
    reportYucataUnmappedGames,
    postTournament,
    setCollectionType,
    setGameRating,
    previewExtraction,
    submitExtraction,
    resolveShopItems,
    submitGtinObservation,
    submitStoreLinkObservation,
    submitMatchReport,
    submitCompanionMiss,
    updatePreferences,
    listPlayInvitations,
    createPlayInvitation,
    sharePlayInvitationTableLink,
  };
}

const BgmClient = createBgmClient();
globalThis.createBgmClient = createBgmClient;
globalThis.BgmClient = BgmClient;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createBgmClient, BgmClient };
}
