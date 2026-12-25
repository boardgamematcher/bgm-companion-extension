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
    const sep = cleanPath.includes('?') ? '&' : '?';
    return (
      `${origin}${cleanPath}${sep}` +
      `utm_source=extension&utm_medium=companion&utm_content=${encodeURIComponent(utmContent)}`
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
      if (!hasHeader(reqHeaders, 'content-type')) {
        reqHeaders['Content-Type'] = 'application/json';
      }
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
    { batchSize = 100, onProgress, platformSlug, endpoint, bgaPlayerId, bgaUsername } = {}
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
    postTournament,
    setCollectionType,
    setGameRating,
    previewExtraction,
    submitExtraction,
    submitGtinObservation,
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
