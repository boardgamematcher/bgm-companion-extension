// Pure anti-spam guardrails & BGA /table* endgame detection (BGM-1675).
// Loaded by content scripts (globalThis.BgmPostGameGuardrails) and Jest (CommonJS).
(function (root) {
  const POST_GAME_STORAGE_KEYS = {
    overlaysEnabled: 'bgmOverlaysEnabled',
    enabled: 'postGamePromptEnabled',
    optOutGameIds: 'bgmPostGameOptOutGameIds',
    dismissedByGame: 'bgmPostGameDismissedByGame',
    lastShownAt: 'bgmPostGameLastShownAt',
  };

  const DISMISS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days per game
  const GLOBAL_COOLDOWN_MS = 24 * 60 * 60 * 1000; // max 1 prompt per 24h globally

  function isBgaHost(hostname) {
    const host = String(hostname || '').toLowerCase();
    return host === 'boardgamearena.com' || host.endsWith('.boardgamearena.com');
  }

  const ENDGAME_CONTENT_SELECTORS = [
    '#game_result',
    '#endgame_result',
    '#table_stats',
    '.table_stats',
    '#ranking_result',
  ];

  const ENDGAME_MARKER_SELECTORS = [
    '.endgame_panel',
    '.game_result_box',
    '.bga-endgame',
    '[data-table-status="finished"]',
    '[data-table-status="ended"]',
    '[data-table-status="archive"]',
    '[data-table-status="archived"]',
    '.table_status_finished',
    '.table_finished',
    '.board-score-entry',
    'table.statstable',
  ];

  const ACTIVE_STATUS_SELECTORS = [
    '#table_status.in_progress',
    '#table_status.open',
    '[data-table-status="play"]',
    '[data-table-status="open"]',
  ];

  const GAME_TITLE_SELECTORS = [
    'a#table_name',
    '#table_name',
    'a#game_name',
    'span#game_name',
    '#table_game_name',
    '.table_game_name',
    '.gamename',
    'a[href*="/gamepanel?game="]',
  ];

  const GAME_SLUG_LINK_SELECTORS = [
    'a#table_name[href*="gamepanel?game="]',
    'a#game_name[href*="gamepanel?game="]',
    'a[href*="/gamepanel?game="]',
    'a[href*="gamepanel?game="]',
  ];

  /**
   * Evaluate all 7 strict anti-spam guardrails in order.
   * Returns { allowed: true, reason: null } or { allowed: false, reason }.
   */
  function evaluatePostGameGuardrails({
    authenticated = false,
    overlaysEnabled = true,
    postGamePromptEnabled = true,
    game = null,
    userRating = null,
    optOutGameIds = [],
    dismissedByGame = {},
    lastShownAt = null,
    now = Date.now(),
  } = {}) {
    // 1. User must be logged into BGM
    if (!authenticated) {
      return { allowed: false, reason: 'not_authenticated' };
    }

    // 2. Master overlay toggle ("Infos BGM sur vos sites") must be enabled
    if (overlaysEnabled === false) {
      return { allowed: false, reason: 'overlays_disabled' };
    }

    // 3. Dedicated Options toggle ("Prompt de notation post-partie") must be enabled
    if (postGamePromptEnabled === false) {
      return { allowed: false, reason: 'prompt_disabled' };
    }

    // 4. Game must be resolved on BGM and unrated (userRating == null)
    if (!game || game.id == null || String(game.id).trim() === '') {
      return { allowed: false, reason: 'game_not_resolved' };
    }
    if (userRating !== null && userRating !== undefined) {
      return { allowed: false, reason: 'already_rated' };
    }

    const gameId = String(game.id);

    // 5. Game must not be in permanent local opt-out list
    const optOutList = Array.isArray(optOutGameIds) ? optOutGameIds.map(String) : [];
    if (optOutList.includes(gameId)) {
      return { allowed: false, reason: 'game_opted_out' };
    }

    // 6. Game must not have been dismissed in the last 7 days
    const dismissedMap =
      dismissedByGame && typeof dismissedByGame === 'object' ? dismissedByGame : {};
    const dismissedAt = Number(dismissedMap[gameId]);
    if (
      Number.isFinite(dismissedAt) &&
      dismissedAt > 0 &&
      now - dismissedAt < DISMISS_COOLDOWN_MS
    ) {
      return { allowed: false, reason: 'game_dismissed_cooldown' };
    }

    // 7. Global daily cap: at most 1 prompt shown per 24h across all games
    const lastShown = Number(lastShownAt);
    if (Number.isFinite(lastShown) && lastShown > 0 && now - lastShown < GLOBAL_COOLDOWN_MS) {
      return { allowed: false, reason: 'daily_cap_reached' };
    }

    return { allowed: true, reason: null };
  }

  /**
   * Cheap pre-flight check using only local storage preferences (zero network calls).
   */
  function canCheckPostGamePromptLocally(prefs, now = Date.now()) {
    if (!prefs) return true;
    if (prefs.overlaysEnabled === false) return false;
    if (prefs.postGamePromptEnabled === false) return false;
    const lastShown = Number(prefs.lastShownAt);
    if (Number.isFinite(lastShown) && lastShown > 0 && now - lastShown < GLOBAL_COOLDOWN_MS) {
      return false;
    }
    return true;
  }

  async function readGuardrailPrefs(storageLocal) {
    const keys = Object.values(POST_GAME_STORAGE_KEYS);
    let raw = {};
    try {
      raw = (await storageLocal?.get?.(keys)) || {};
    } catch {
      raw = {};
    }
    const optOutRaw = raw[POST_GAME_STORAGE_KEYS.optOutGameIds];
    const dismissedRaw = raw[POST_GAME_STORAGE_KEYS.dismissedByGame];
    const lastShownRaw = raw[POST_GAME_STORAGE_KEYS.lastShownAt];

    return {
      overlaysEnabled: raw[POST_GAME_STORAGE_KEYS.overlaysEnabled] !== false,
      postGamePromptEnabled: raw[POST_GAME_STORAGE_KEYS.enabled] !== false,
      optOutGameIds: Array.isArray(optOutRaw) ? optOutRaw.map(String) : [],
      dismissedByGame:
        dismissedRaw && typeof dismissedRaw === 'object' && !Array.isArray(dismissedRaw)
          ? { ...dismissedRaw }
          : {},
      lastShownAt: Number.isFinite(Number(lastShownRaw)) ? Number(lastShownRaw) : null,
    };
  }

  async function recordPromptShown(storageLocal, now = Date.now()) {
    if (!storageLocal || typeof storageLocal.set !== 'function') return;
    await storageLocal.set({ [POST_GAME_STORAGE_KEYS.lastShownAt]: now });
  }

  async function recordGameDismissed(storageLocal, gameId, now = Date.now()) {
    if (!storageLocal || typeof storageLocal.set !== 'function' || gameId == null) return;
    const prefs = await readGuardrailPrefs(storageLocal);
    const nextMap = {};
    // Prune expired cooldowns while persisting the new dismiss timestamp
    for (const [id, ts] of Object.entries(prefs.dismissedByGame)) {
      if (Number.isFinite(Number(ts)) && now - Number(ts) < DISMISS_COOLDOWN_MS) {
        nextMap[id] = Number(ts);
      }
    }
    nextMap[String(gameId)] = now;
    await storageLocal.set({ [POST_GAME_STORAGE_KEYS.dismissedByGame]: nextMap });
  }

  async function recordGameOptOut(storageLocal, gameId) {
    if (!storageLocal || typeof storageLocal.set !== 'function' || gameId == null) return;
    const prefs = await readGuardrailPrefs(storageLocal);
    const id = String(gameId);
    const next = prefs.optOutGameIds.includes(id)
      ? prefs.optOutGameIds
      : [...prefs.optOutGameIds, id];
    await storageLocal.set({ [POST_GAME_STORAGE_KEYS.optOutGameIds]: next });
  }

  function isBgaTablePage(loc = typeof location !== 'undefined' ? location : null) {
    if (!loc || !isBgaHost(loc.hostname)) return false;
    const path = String(loc.pathname || '');
    return path === '/table' || path.startsWith('/table/');
  }

  function extractBgaTableId(loc = typeof location !== 'undefined' ? location : null) {
    if (!loc || typeof loc.search !== 'string') return null;
    const raw = new URLSearchParams(loc.search).get('table');
    if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
    const num = Number(raw);
    return Number.isSafeInteger(num) ? num : null;
  }

  function isElementVisible(el, doc) {
    if (!el) return false;
    const view = doc?.defaultView;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden === true) return false;
      if (cur.style && cur.style.display === 'none') return false;
      if (view && typeof view.getComputedStyle === 'function') {
        if (view.getComputedStyle(cur).display === 'none') return false;
      }
      cur = cur.parentElement;
    }
    return true;
  }

  function hasElementContent(el) {
    return Boolean(el && (el.children?.length > 0 || el.textContent?.trim()));
  }

  function isBgaEndgameDom(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return false;

    for (const sel of ACTIVE_STATUS_SELECTORS) {
      if (isElementVisible(doc.querySelector(sel), doc)) return false;
    }

    const resultPanel = doc.querySelector('#game_result_panel');
    if (isElementVisible(resultPanel, doc)) {
      const resultContent = doc.querySelector('#game_result_content');
      if (resultContent) {
        if (hasElementContent(resultContent)) return true;
      } else {
        const gameResult = doc.querySelector('#game_result');
        if (isElementVisible(gameResult, doc) && hasElementContent(gameResult)) return true;
      }
    }

    const endLinks = doc.querySelector('#game_end_links');
    if (isElementVisible(endLinks, doc)) return true;

    for (const sel of ENDGAME_CONTENT_SELECTORS) {
      const el = doc.querySelector(sel);
      if (isElementVisible(el, doc) && hasElementContent(el)) return true;
    }

    for (const sel of ENDGAME_MARKER_SELECTORS) {
      const el = doc.querySelector(sel);
      if (isElementVisible(el, doc)) return true;
    }
    return false;
  }

  function cleanBgaDocTitle(raw) {
    if (!raw || typeof raw !== 'string') return null;
    let cleaned = raw
      .replace(/\s*[•·\-|–]\s*Board\s*Game\s*Arena.*$/i, '')
      .replace(/^Table\s*#?\d+\s*[•·\-|–:]\s*/i, '')
      .trim();
    const victoryMatch = cleaned.match(/^(.+?):\s+[^:]+\s+victory!$/i);
    if (victoryMatch) {
      cleaned = victoryMatch[1].trim();
    }
    return cleaned || null;
  }

  function extractBgaTableGameSlug(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    for (const sel of GAME_SLUG_LINK_SELECTORS) {
      const el = doc.querySelector(sel);
      const href = el?.getAttribute?.('href') || el?.href || '';
      if (!href) continue;
      try {
        const parsed = new URL(href, 'https://boardgamearena.com');
        const slug = (parsed.searchParams.get('game') || '').trim().toLowerCase();
        if (slug && /^[a-z0-9_-]+$/.test(slug)) return slug;
      } catch {
        // Ignore malformed href
      }
    }
    return null;
  }

  function extractBgaTableGameTitle(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc) return null;
    if (typeof doc.querySelector === 'function') {
      for (const sel of GAME_TITLE_SELECTORS) {
        const el = doc.querySelector(sel);
        const text = el?.textContent?.trim();
        if (text) return text;
      }
      const og = doc.querySelector('meta[property="og:title"]');
      const ogTitle = cleanBgaDocTitle(og?.content || og?.getAttribute?.('content') || '');
      if (ogTitle) return ogTitle;
    }
    return cleanBgaDocTitle(doc.title || '');
  }

  function formatIsoDate(ms) {
    const d = new Date(ms);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function extractBgaPlayerCount(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const scoreEntries = doc.querySelectorAll('.board-score-entry');
    if (scoreEntries.length > 0) return scoreEntries.length;

    const resultPlayers = doc.querySelectorAll(
      '#game_result_content .playername, #game_result .playername'
    );
    if (resultPlayers.length > 0) {
      const unique = new Set();
      for (const el of resultPlayers) {
        const key = el.getAttribute?.('href') || el.textContent?.trim();
        if (key) unique.add(key);
      }
      return unique.size > 0 ? unique.size : resultPlayers.length;
    }

    const fallbackRows = doc.querySelectorAll(
      '#game_result .score-entry, .table_player, .player_score_row'
    );
    return fallbackRows.length > 0 ? fallbackRows.length : null;
  }

  function extractBgaTablePlayMetadata(
    doc = typeof document !== 'undefined' ? document : null,
    loc = typeof location !== 'undefined' ? location : null,
    { now = Date.now() } = {}
  ) {
    const bgaTableId = extractBgaTableId(loc);
    const gameName = extractBgaTableGameTitle(doc);
    const playerCount = extractBgaPlayerCount(doc);

    return {
      bgaTableId,
      gameName,
      playedAt: formatIsoDate(now),
      playerCount,
    };
  }

  const api = {
    POST_GAME_STORAGE_KEYS,
    DISMISS_COOLDOWN_MS,
    GLOBAL_COOLDOWN_MS,
    evaluatePostGameGuardrails,
    canCheckPostGamePromptLocally,
    readGuardrailPrefs,
    recordPromptShown,
    recordGameDismissed,
    recordGameOptOut,
    isBgaTablePage,
    extractBgaTableId,
    isBgaEndgameDom,
    extractBgaTableGameTitle,
    extractBgaTableGameSlug,
    extractBgaTablePlayMetadata,
  };

  root.BgmPostGameGuardrails = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
