/**
 * bga-tournament-scraper.js (BGM-1567)
 *
 * Runs on BGA group pages (/group?id=*) and tournament pages (/tournament?id=*).
 * 1. Enforces strict allowlist via GET /api/tournaments/groups/allowed (cached 1h
 *    in chrome.storage.local) — zero BGA calls and zero leaks for unapproved groups.
 * 2. Replaces permanent known-ID Set with a TTL map { [id]: { status, lastSyncedAt, hasPodium } }:
 *    - open / full / ongoing tournaments refresh every 20 minutes
 *    - finished tournaments with podium synced are never re-fetched (unless forced)
 * 3. Extracts final top-3 / ranked results on finished tournaments and sends `results`
 *    in POST /api/tournaments.
 * 4. Listens for { action: 'forceSyncBgaTournaments' } from the popup "Sync now" button.
 */

'use strict';

(function (root) {
  if (typeof module === 'undefined' && root.__bgmTournamentScraperLoaded) {
    return;
  }
  if (typeof module === 'undefined') {
    root.__bgmTournamentScraperLoaded = true;
  }

  const STORAGE_KEY = 'bga_known_tournaments';
  const GAME_MAP_KEY = 'bga_game_map';
  const GAME_MAP_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const ACTIVE_REFRESH_TTL_MS = 20 * 60 * 1000; // 20 minutes
  const STAGGER_DELAY_MS = 500;

  function getBgaOrigin(loc = typeof window !== 'undefined' ? window.location : null) {
    return loc?.origin || 'https://boardgamearena.com';
  }

  function getGroupId(loc = typeof window !== 'undefined' ? window.location : null) {
    if (!loc) return null;
    return new URLSearchParams(loc.search).get('id');
  }

  function getTournamentIdFromUrl(loc = typeof window !== 'undefined' ? window.location : null) {
    if (!loc) return null;
    return new URLSearchParams(loc.search).get('id');
  }

  function isBgaHost(loc = typeof window !== 'undefined' ? window.location : null) {
    const host = String(loc?.hostname || '').toLowerCase();
    return host === 'boardgamearena.com' || host.endsWith('.boardgamearena.com');
  }

  function isGroupPage(loc = typeof window !== 'undefined' ? window.location : null) {
    return isBgaHost(loc) && loc.pathname === '/group' && getGroupId(loc) !== null;
  }

  function isTournamentPage(loc = typeof window !== 'undefined' ? window.location : null) {
    return isBgaHost(loc) && loc.pathname === '/tournament' && getTournamentIdFromUrl(loc) !== null;
  }

  function scrapeTournamentIds(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc) return [];
    const links = doc.querySelectorAll('a[href*="/tournament?id="]');
    const ids = new Set();
    for (const link of links) {
      const m = (link.getAttribute('href') || '').match(/[?&]id=(\d+)/);
      if (m) ids.add(m[1]);
    }
    return Array.from(ids);
  }

  // ── BGA game-id → { name, bggId } map (cached) ──────────────────────────────

  function parseGameList(html) {
    const map = {};
    const re =
      /"id":(\d+),"name":"[^"]*","display_name_en":"([^"]*)"([\s\S]{0,1500}?)(?="id":\d+,"name"|$)/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const id = m[1];
      const name = m[2];
      const bggMatch = m[3].match(/"bgg_id":(\d+)/);
      map[id] = { name, bggId: bggMatch ? Number(bggMatch[1]) : null };
    }
    return map;
  }

  async function getGameMap(origin = getBgaOrigin()) {
    const cached = (await chrome.storage.local.get(GAME_MAP_KEY))[GAME_MAP_KEY];
    if (cached && cached.map && Date.now() - cached.fetchedAt < GAME_MAP_TTL_MS) {
      return cached.map;
    }

    try {
      const res = await fetch(`${origin}/gamelist?section=all`, { credentials: 'include' });
      if (!res.ok) throw new Error(`gamelist → ${res.status}`);
      const map = parseGameList(await res.text());
      if (Object.keys(map).length > 0) {
        await chrome.storage.local.set({ [GAME_MAP_KEY]: { map, fetchedAt: Date.now() } });
        return map;
      }
    } catch (err) {
      console.debug('[BGM] could not load BGA game list:', err?.message || String(err));
    }
    return cached?.map || {};
  }

  // ── Allowlist & Storage ─────────────────────────────────────────────────────

  /**
   * Migrate legacy Array<string> storage into { [id]: { status, lastSyncedAt, hasPodium } }.
   */
  function normalizeKnownMap(raw) {
    if (!raw) return {};
    if (Array.isArray(raw)) {
      const migrated = {};
      for (const id of raw) {
        migrated[String(id)] = { status: 'open', lastSyncedAt: 0, hasPodium: false };
      }
      return migrated;
    }
    if (typeof raw === 'object') {
      return { ...raw };
    }
    return {};
  }

  /**
   * Decide whether a tournament ID should be fetched and synced now.
   */
  function shouldSyncTournament(
    entry,
    { force = false, now = Date.now(), ttlMs = ACTIVE_REFRESH_TTL_MS } = {}
  ) {
    if (force || !entry) return true;
    if (entry.status === 'finished' && entry.hasPodium) return false;
    if (entry.status === 'finished' && !entry.hasPodium) {
      return now - (entry.lastSyncedAt || 0) >= ttlMs;
    }
    return now - (entry.lastSyncedAt || 0) >= ttlMs;
  }

  async function getKnownMap() {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    return normalizeKnownMap(result[STORAGE_KEY]);
  }

  async function saveKnownMap(map) {
    await chrome.storage.local.set({ [STORAGE_KEY]: map });
  }

  async function getAllowedGroupIds({ force = false } = {}) {
    try {
      const res = await chrome.runtime.sendMessage({
        action: 'getAllowedTournamentGroups',
        force,
      });
      if (!res || !res.success || !Array.isArray(res.groupIds)) return [];
      return res.groupIds.map(String);
    } catch (err) {
      console.debug('[BGM] could not load allowed tournament groups:', err?.message || String(err));
      return [];
    }
  }

  // ── BGA tournament API & Podium extraction ──────────────────────────────────

  function extractInlineRequestToken(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc) return null;
    const scripts =
      typeof doc.querySelectorAll === 'function' ? doc.querySelectorAll('script:not([src])') : [];
    for (const script of scripts) {
      const m = (script.textContent || '').match(/requestToken\s*[:=]\s*["']([^"']+)["']/);
      if (m && m[1]) return m[1];
    }
    if (typeof doc.cookie === 'string') {
      const cookieMatch = doc.cookie.match(/TournoiEnLigneidt=([^;]+)/);
      if (cookieMatch && cookieMatch[1]) return cookieMatch[1];
    }
    return null;
  }

  async function getBgaRequestToken(
    doc = typeof document !== 'undefined' ? document : null,
    origin = getBgaOrigin()
  ) {
    const inlineToken = extractInlineRequestToken(doc);
    if (inlineToken) return inlineToken;
    try {
      const res = await chrome.runtime.sendMessage({
        action: 'getCookie',
        url: origin,
        name: 'TournoiEnLigneidt',
      });
      return res?.value || null;
    } catch {
      return null;
    }
  }

  async function getTournamentDetail(tournamentId, requestToken, origin = getBgaOrigin()) {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    if (requestToken) headers['X-Request-Token'] = requestToken;
    const res = await fetch(`${origin}/tournament/view/getTournament.html?id=${tournamentId}`, {
      credentials: 'include',
      headers,
    });
    if (!res.ok) {
      const err = new Error(`getTournament ${tournamentId} → ${res.status}`);
      if (res.status === 401 || res.status === 403) err.bgaCode = 806;
      throw err;
    }
    const json = await res.json();
    if (Number(json.status) !== 1 || !json.data?.tournament) {
      const code = json.code != null ? Number(json.code) : null;
      const err = new Error(
        `getTournament ${tournamentId} → status ${json.status}${code ? ` (code ${code})` : ''}`
      );
      err.bgaCode = code;
      throw err;
    }
    return json.data.tournament;
  }

  function normalizeStatus(bgaStatus, filled, total) {
    const s = (bgaStatus || '').toLowerCase();
    if (/archive|ended|finished|closed/.test(s)) return 'finished';
    if (/running|playing|launch|progress/.test(s)) return 'ongoing';
    if (total > 0 && filled >= total) return 'full';
    return 'open';
  }

  function normalizeFormat(t) {
    const raw = String(t?.type || t?.speed || t?.mode || '').toLowerCase();
    if (/real|live/.test(raw)) return 'realtime';
    if (/turn|async/.test(raw)) return 'turn_based';
    return 'turn_based';
  }

  /**
   * Extract ranked podium / player results from BGA's getTournament.html payload.
   * Handles the common shapes BGA returns across tournament formats:
   * `t.rankings`, `t.standings`, `t.results`, or `t.players` (array or map).
   */
  function extractTournamentResults(t) {
    if (!t || typeof t !== 'object') return [];
    const rawSource = t.rankings || t.standings || t.results || t.players || null;
    if (!rawSource) return [];

    const list = Array.isArray(rawSource) ? rawSource : Object.values(rawSource);
    const parsed = [];

    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const username = String(
        item.name || item.player_name || item.playerName || item.fullname || ''
      ).trim();
      if (!username) continue;

      const rawId = item.id ?? item.player_id ?? item.playerId ?? null;
      const bgaPlayerId = rawId !== null && String(rawId).trim() ? String(rawId).trim() : null;

      const rawRank = item.rank ?? item.position ?? item.place ?? null;
      const rankNum = rawRank !== null && rawRank !== '' ? Number(rawRank) : null;
      const rank = Number.isFinite(rankNum) && rankNum > 0 ? Math.floor(rankNum) : null;

      const rawPoints = item.score ?? item.points ?? null;
      const pointsNum = rawPoints !== null && rawPoints !== '' ? Number(rawPoints) : null;
      const points = Number.isFinite(pointsNum) ? pointsNum : null;

      const isWinner = Boolean(item.is_winner || item.winner || rank === 1);
      parsed.push({
        bga_username: username,
        bga_player_id: bgaPlayerId,
        rank,
        points,
        is_winner: isWinner,
      });
    }

    parsed.sort((a, b) => {
      if (a.is_winner !== b.is_winner) return a.is_winner ? -1 : 1;
      const ra = a.rank ?? 9999;
      const rb = b.rank ?? 9999;
      if (ra !== rb) return ra - rb;
      return a.bga_username.localeCompare(b.bga_username);
    });

    // Only keep entries that carry rank or winner info (avoid treating unregistered rosters as podiums)
    const ranked = parsed.filter((r) => r.rank !== null || r.is_winner);
    return ranked.slice(0, 10);
  }

  async function buildPayload(
    tournamentId,
    groupIdOverride,
    gameMap,
    requestToken,
    origin = getBgaOrigin()
  ) {
    let t;
    try {
      t = await getTournamentDetail(tournamentId, requestToken, origin);
    } catch (err) {
      console.debug(
        `[BGM] could not load tournament ${tournamentId}:`,
        err?.message || String(err)
      );
      if (err?.bgaCode === 806) {
        return { abortSession: true };
      }
      return null;
    }

    const resolvedGroupId = String(
      groupIdOverride || t.groupId || t.group_id || t.championship_group_id || ''
    ).trim();
    if (!resolvedGroupId) return null;

    const game = gameMap[String(t.gameId)] || null;
    const spotsTotal = t.maxPlayers ?? null;
    const spotsFilled = t.registeredPlayers ?? null;
    const status = normalizeStatus(t.status, spotsFilled, spotsTotal);
    const results = status === 'finished' ? extractTournamentResults(t) : [];

    return {
      bga_tournament_id: String(t.id),
      bga_group_id: resolvedGroupId,
      title: t.name || `Tournament ${game?.name || t.id}`,
      game_name: game?.name || null,
      bgg_id: game?.bggId ?? null,
      bga_url: `${origin}/tournament?id=${t.id}`,
      format: normalizeFormat(t),
      status,
      spots_total: spotsTotal,
      spots_filled: spotsFilled,
      start_date: t.baseDate || null,
      end_date: t.endDate || t.end_date || null,
      results,
    };
  }

  async function postTournament(tournament) {
    try {
      const res = await chrome.runtime.sendMessage({ action: 'syncTournament', tournament });
      if (!res || !res.success) {
        console.debug('[BGM] tournament sync failed:', res && res.error);
        return { success: false, inserted: false };
      }
      return { success: true, inserted: res.inserted === true };
    } catch (err) {
      console.debug('[BGM] tournament sync error:', err?.message || String(err));
      return { success: false, inserted: false };
    }
  }

  // ── Main ─────────────────────────────────────────────────────────────────────

  let activeRunPromise = null;
  let runningForced = false;

  async function runTournamentScraper(options = {}) {
    const force = options.force === true;
    const loc = options.location || (typeof window !== 'undefined' ? window.location : null);
    if (!isGroupPage(loc) && !isTournamentPage(loc)) {
      return { success: false, reason: 'unsupported_page', syncedCount: 0 };
    }
    if (activeRunPromise) {
      if (!force || runningForced) {
        return { success: false, reason: 'already_running', syncedCount: 0 };
      }
      try {
        await activeRunPromise;
      } catch {
        // Ignore passive run failure before forced retry
      }
    }
    runningForced = force;
    const runPromise = scrapeAndSync(options).finally(() => {
      if (activeRunPromise === runPromise) {
        activeRunPromise = null;
        runningForced = false;
      }
    });
    activeRunPromise = runPromise;
    return runPromise;
  }

  async function scrapeAndSync({ force = false, location = null } = {}) {
    const loc = location || (typeof window !== 'undefined' ? window.location : null);
    const origin = getBgaOrigin(loc);
    const allowedIds = new Set(await getAllowedGroupIds({ force }));
    if (allowedIds.size === 0) {
      return { success: false, reason: 'no_allowed_groups', syncedCount: 0 };
    }

    let groupId = null;
    let candidateIds = [];

    if (isGroupPage(loc)) {
      groupId = getGroupId(loc);
      // Strict allowlist check: zero BGA network calls for non-approved groups
      if (!groupId || !allowedIds.has(String(groupId))) {
        return { success: false, reason: 'group_not_allowed', syncedCount: 0, groupId };
      }
      candidateIds = scrapeTournamentIds();
    } else if (isTournamentPage(loc)) {
      const tid = getTournamentIdFromUrl(loc);
      if (tid) candidateIds = [tid];
    }

    if (candidateIds.length === 0) {
      return { success: true, reason: 'no_tournaments', syncedCount: 0, groupId };
    }

    const knownMap = await getKnownMap();
    const now = Date.now();
    const toSync = candidateIds.filter((id) => shouldSyncTournament(knownMap[id], { force, now }));

    if (toSync.length === 0) {
      return { success: true, reason: 'up_to_date', syncedCount: 0, groupId };
    }

    const gameMap = await getGameMap(origin);
    const requestToken = await getBgaRequestToken(
      typeof document !== 'undefined' ? document : null,
      origin
    );
    const updatedMap = { ...knownMap };
    let syncedCount = 0;
    let failedCount = 0;
    let disallowedGroupCount = 0;

    for (const [i, id] of toSync.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, STAGGER_DELAY_MS));

      const payload = await buildPayload(id, groupId, gameMap, requestToken, origin);
      if (payload?.abortSession) {
        if (syncedCount > 0) await saveKnownMap(updatedMap);
        return { success: false, reason: 'invalid_request_token', syncedCount, groupId };
      }
      if (!payload || !payload.game_name) {
        failedCount++;
        continue;
      }
      // Double-check allowlist on /tournament?id=* visits where groupId comes from BGA JSON
      if (!allowedIds.has(String(payload.bga_group_id))) {
        disallowedGroupCount++;
        continue;
      }

      const { success } = await postTournament(payload);
      if (success) {
        syncedCount++;
        updatedMap[id] = {
          status: payload.status,
          lastSyncedAt: Date.now(),
          hasPodium: payload.status === 'finished' && payload.results.length > 0,
        };
      } else {
        failedCount++;
      }
    }

    if (syncedCount > 0) {
      await saveKnownMap(updatedMap);
      return { success: true, reason: 'synced', syncedCount, groupId };
    }
    if (disallowedGroupCount > 0 && failedCount === 0) {
      return { success: false, reason: 'group_not_allowed', syncedCount: 0, groupId };
    }
    if (failedCount > 0) {
      return { success: false, reason: 'sync_failed', syncedCount: 0, groupId };
    }
    await saveKnownMap(updatedMap);
    return { success: true, reason: 'up_to_date', syncedCount: 0, groupId };
  }

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.action === 'forceSyncBgaTournaments') {
        runTournamentScraper({ force: true })
          .then(sendResponse)
          .catch((err) =>
            sendResponse({ success: false, reason: 'error', error: err.message, syncedCount: 0 })
          );
        return true;
      }
      return false;
    });
  }

  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => runTournamentScraper());
    } else {
      runTournamentScraper();
    }

    let observerFired = false;
    if (typeof MutationObserver !== 'undefined' && document.body) {
      const observer = new MutationObserver(() => {
        if (observerFired) return;
        if (document.querySelector('a[href*="/tournament?id="]')) {
          observerFired = true;
          observer.disconnect();
          runTournamentScraper();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      ACTIVE_REFRESH_TTL_MS,
      normalizeKnownMap,
      shouldSyncTournament,
      normalizeStatus,
      normalizeFormat,
      extractTournamentResults,
      extractInlineRequestToken,
      parseGameList,
      isGroupPage,
      isTournamentPage,
      runTournamentScraper,
      scrapeAndSync,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
