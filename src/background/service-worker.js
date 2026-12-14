// Background service worker for managing patterns
const PROFILES_URL =
  'https://raw.githubusercontent.com/boardgamematcher/site-profiles/main/profiles.json';
const PROFILES_CACHE_KEY = 'cachedProfiles';
const PROFILES_REVALIDATE_AFTER = 15 * 60 * 1000; // ask GitHub again after 15 minutes
const WISHLIST_CACHE_KEY = 'cachedWishlist';
const WISHLIST_CACHE_TTL = 10 * 60 * 1000; // 10 minutes
const BGM_BASE_URL = 'https://boardgamematcher.com';
const NEWS_POLL_ALARM = 'bgm-news-poll';
const MSG_POLL_ALARM = 'bgm-messages-poll';
const FRIEND_REQ_POLL_ALARM = 'bgm-friend-req-poll';
const MATCH_POLL_ALARM = 'bgm-match-poll';
const SESSION_INVITE_POLL_ALARM = 'bgm-session-invite-poll';

// Verbose service-worker logs are off in shipped builds. Flip to `true`
// locally when debugging pattern loading or cache behaviour. Errors and
// warnings are always emitted regardless of this flag.
const DEBUG = false;
const debug = DEBUG ? console.log.bind(console) : () => {};

let cachedPatterns = [];
let reloadingPromise = null;
let patternsReady = false;

// Load patterns eagerly on service worker start
reloadPatterns();

// Clear profile cache on install/update so new profiles take effect
chrome.runtime.onInstalled.addListener(async () => {
  debug('BGM Toolbox installed/updated — clearing profile cache');
  await chrome.storage.local.remove(PROFILES_CACHE_KEY);
  await reloadPatterns();

  chrome.alarms.create(NEWS_POLL_ALARM, { periodInMinutes: 60 });
  chrome.alarms.create(MSG_POLL_ALARM, { periodInMinutes: 1 });
  chrome.alarms.create(FRIEND_REQ_POLL_ALARM, { periodInMinutes: 5 });
  chrome.alarms.create(MATCH_POLL_ALARM, { periodInMinutes: 60 });
  chrome.alarms.create(SESSION_INVITE_POLL_ALARM, { periodInMinutes: 5 });
  pollNews();
  pollUnreadMessages();
  pollFriendRequests();
  pollNewMatches();
  pollSessionInvites();

  // Create context menus (removeAll first to avoid duplicate-ID errors on reload)
  chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: 'bgm-extract-page',
    title: 'Extract Board Games from this page',
    contexts: ['page'],
  });
  chrome.contextMenus.create({
    id: 'bgm-extract-link',
    title: 'Extract Board Games from this link',
    contexts: ['link'],
  });
  chrome.contextMenus.create({
    id: 'bgm-search-game',
    title: 'Search "%s" on BoardGameMatcher',
    contexts: ['selection'],
  });
  chrome.contextMenus.create({
    id: 'bgm-extract-url-selection',
    title: 'Extract Board Games from this URL',
    contexts: ['selection'],
    visible: false,
  });
  chrome.contextMenus.create({
    id: 'bgm-search-game-popup',
    title: 'Find "%s" in BGM extension',
    contexts: ['selection'],
  });
});

// Show URL-extract item only when the selection is an actual URL.
// onShown / refresh() are Firefox-only — guard so Chromium SW doesn't crash.
// On Chromium the URL-extract item simply stays hidden (visible: false), and
// the click handler ignores non-URL selections defensively.
if (chrome.contextMenus.onShown && chrome.contextMenus.refresh) {
  chrome.contextMenus.onShown.addListener((info) => {
    if (!info.contexts.includes('selection')) return;
    const t = (info.selectionText ?? '').trim();
    const isUrl = t.startsWith('http://') || t.startsWith('https://');
    chrome.contextMenus.update('bgm-extract-url-selection', { visible: isUrl });
    chrome.contextMenus.refresh();
  });
}

// Handle context menu clicks
chrome.contextMenus.onClicked.addListener((info, tab) => {
  let extractUrl;

  if (info.menuItemId === 'bgm-extract-link' && info.linkUrl) {
    extractUrl = BGM_BASE_URL + '/extract?url=' + encodeURIComponent(info.linkUrl);
  } else if (info.menuItemId === 'bgm-extract-page') {
    const pageUrl = info.pageUrl || tab?.url;
    if (pageUrl) {
      extractUrl = BGM_BASE_URL + '/extract?url=' + encodeURIComponent(pageUrl);
    }
  }

  if (info.menuItemId === 'bgm-search-game' && info.selectionText) {
    chrome.tabs.create({
      url: BGM_BASE_URL + '/search?q=' + encodeURIComponent(info.selectionText.trim()),
    });
    return;
  }

  if (info.menuItemId === 'bgm-extract-url-selection' && info.selectionText) {
    const trimmed = info.selectionText.trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      chrome.tabs.create({ url: BGM_BASE_URL + '/extract?url=' + encodeURIComponent(trimmed) });
    }
    return;
  }

  if (info.menuItemId === 'bgm-search-game-popup' && info.selectionText) {
    const query = info.selectionText.trim();
    chrome.storage.session.set({ pendingPopupSearch: query }).then(() => {
      chrome.action.openPopup().catch(() => {
        // openPopup() not available in this browser/version — fall back to website search
        chrome.tabs.create({ url: BGM_BASE_URL + '/search?q=' + encodeURIComponent(query) });
      });
    });
    return;
  }

  if (extractUrl) {
    chrome.tabs.create({ url: extractUrl });
  }
});

// Where the profiles last came from: 'github' | 'cache' | 'bundled'
let profilesSource = 'bundled';
let forceProfilesFetch = false;

// Fetch shared profiles from GitHub. The saved copy is trusted for 15 minutes,
// then GitHub is asked again; the browser's HTTP cache revalidates with the
// ETag, so an unchanged file costs a 304 and no body. When GitHub is
// unreachable the saved copy is used, then the bundled fallback.
async function fetchSharedProfiles() {
  const force = forceProfilesFetch;
  forceProfilesFetch = false;

  let entry;
  try {
    entry = (await chrome.storage.local.get(PROFILES_CACHE_KEY))[PROFILES_CACHE_KEY];
  } catch (_e) {
    // Cache read failed, continue to fetch
  }
  if (!force && entry && Date.now() - entry.timestamp < PROFILES_REVALIDATE_AFTER) {
    debug('Using cached profiles (%d profiles)', entry.profiles.length);
    profilesSource = 'cache';
    return entry.profiles;
  }

  try {
    // A manual refresh skips GitHub's 5-minute edge cache with a fresh URL
    const url = force ? `${PROFILES_URL}?t=${Date.now()}` : PROFILES_URL;
    const response = await fetch(url, { cache: 'no-cache' });
    if (response.ok) {
      const data = await response.json();
      const profiles = data.profiles || [];
      await chrome.storage.local.set({
        [PROFILES_CACHE_KEY]: { profiles, timestamp: Date.now() },
      });
      debug('Fetched %d profiles from GitHub', profiles.length);
      profilesSource = 'github';
      return profiles;
    }
  } catch (_e) {
    console.warn('Failed to fetch profiles from GitHub, using fallback');
  }

  // A stale saved copy still beats the bundled one
  if (entry?.profiles) {
    profilesSource = 'cache';
    return entry.profiles;
  }

  // Fall back to bundled file
  profilesSource = 'bundled';
  try {
    const response = await fetch(chrome.runtime.getURL('patterns/built-in.json'));
    const data = await response.json();
    return data.profiles || [];
  } catch (_e) {
    return [];
  }
}

// Manual refresh (options page): skip the saved copy and report the source.
async function refreshProfiles() {
  await reloadingPromise;
  forceProfilesFetch = true;
  await reloadPatterns();
  return {
    success: profilesSource === 'github',
    source: profilesSource,
    count: cachedPatterns.length,
  };
}

// Load patterns from shared profiles + custom patterns
function reloadPatterns() {
  if (reloadingPromise) return reloadingPromise;
  reloadingPromise = (async () => {
    try {
      const sharedProfiles = await fetchSharedProfiles();

      const result = await chrome.storage.local.get('customPatterns');
      const custom = result.customPatterns || [];

      // Merge: shared profiles first, custom overrides by domain+name
      const patternMap = new Map();
      sharedProfiles.forEach((p) => patternMap.set(p.domain + ':' + p.name, p));
      custom.forEach((p) => patternMap.set(p.domain + ':' + (p.name || 'custom'), p));

      cachedPatterns = Array.from(patternMap.values());
      patternsReady = true;
      debug('Loaded patterns:', cachedPatterns.length);
    } catch (error) {
      console.error('Error loading patterns:', error);
      cachedPatterns = [];
      patternsReady = false;
    } finally {
      reloadingPromise = null;
    }
  })();
  return reloadingPromise;
}

// Find pattern for domain (simple) or full URL (precise via url_pattern)
function findPatternForDomain(domain, url) {
  // Try URL pattern match first (more specific, first match wins)
  if (url) {
    for (const p of cachedPatterns) {
      if (p.url_pattern) {
        try {
          if (new RegExp(p.url_pattern).test(url)) {
            return p;
          }
        } catch (_e) {
          // Invalid regex, skip
        }
      }
    }
  }
  // Fall back to domain match
  return cachedPatterns.find((p) => domain === p.domain || domain.endsWith('.' + p.domain)) || null;
}

// Message handler
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'checkSiteSupport') {
    const respond = () => {
      const pattern = findPatternForDomain(message.domain, message.url);
      sendResponse({ supported: pattern !== null, pattern });
    };
    if (!patternsReady) {
      reloadPatterns().then(respond);
      return true;
    }
    respond();
    return false;
  }

  if (message.action === 'updateStats') {
    updateStats(message.stats);
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'refreshProfiles') {
    refreshProfiles()
      .then(sendResponse)
      .catch(() => sendResponse({ success: false, source: profilesSource, count: 0 }));
    return true;
  }

  if (message.action === 'reloadPatterns') {
    reloadPatterns().then(() => {
      sendResponse({ success: true, count: cachedPatterns.length });
    });
    return true;
  }

  if (message.action === 'postPlays') {
    postPlays(message.plays, { platformSlug: message.platformSlug })
      .then((results) => sendResponse({ success: true, results }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === 'syncTournament') {
    postTournament(message.tournament)
      .then((inserted) => sendResponse({ success: true, inserted }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === 'getStats') {
    getStats().then((stats) => {
      sendResponse({ success: true, stats });
    });
    return true;
  }

  if (message.action === 'pollMessages') {
    pollUnreadMessages();
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'pollNews') {
    pollNews();
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'pollFriendRequests') {
    pollFriendRequests();
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'pollMatches') {
    pollNewMatches();
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'pollSessionInvites') {
    pollSessionInvites();
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'getWishlist') {
    fetchWishlist().then((wishlist) => sendResponse({ wishlist }));
    return true;
  }

  if (message.action === 'resolveGameOverlay') {
    (async () => {
      try {
        const data = await resolveGameOverlay(message.title);
        let coverInjected = false;
        if (data.imageDataUrl && sender.tab?.id) {
          try {
            // The overlay has one cover; the catalog tooltip is per game, so
            // its rule is keyed by game id (hovering several cards in a row).
            await chrome.scripting.insertCSS({
              target: { tabId: sender.tab.id },
              css: `#bgm-overlay .bgm-overlay-cover,#bgm-cat-tooltip .bgm-ct-cover[data-game-id="${data.game.id}"],#bgm-ct-product-card .bgm-ct-cover[data-game-id="${data.game.id}"]{background-image:url("${data.imageDataUrl}") !important}`,
            });
            coverInjected = true;
          } catch (_) {
            /* insertCSS can fail if the tab navigated away or has no host permission */
          }
        }
        sendResponse({
          ...data,
          imageDataUrl: null,
          imageFetched: !!data.imageDataUrl,
          coverInjected,
        });
      } catch (_) {
        sendResponse({ error: 'resolve_failed' });
      }
    })();
    return true;
  }

  // Which BGM game does each retailer title resolve to? Search only (no
  // collection/rating/cover fetches), a few requests at a time.
  if (message.action === 'findKnownGames' && Array.isArray(message.titles)) {
    (async () => {
      const titles = message.titles.filter((t) => typeof t === 'string');
      const matches = [];
      let next = 0;
      const worker = async () => {
        while (next < titles.length) {
          const title = titles[next++];
          const res = await searchGameByTitle(title);
          if (res.game)
            matches.push({ title, name: res.game.name, game: res.game, related: res.related });
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      sendResponse({ matches });
    })().catch(() => sendResponse({ matches: [] }));
    return true;
  }

  if (message.action === 'setCollectionType') {
    setCollectionType(message.gameId, message.collectionType, message.add)
      .then(() => sendResponse({ success: true }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (message.action === 'setGameRating') {
    setGameRating(message.gameId, message.rating)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ success: false, status: 0 }));
    return true;
  }

  // Open a URL in a new tab. Used by the overlay's links so host-page
  // global click handlers (e.g. Philibert's) can't swallow them.
  if (message.action === 'openTab' && typeof message.url === 'string') {
    if (message.url.startsWith('https://') || message.url.startsWith('http://')) {
      chrome.tabs.create({ url: message.url });
    }
    sendResponse({ success: true });
    return false;
  }

  // Read a cookie value on behalf of a content script. BGA's ajaxcall CSRF
  // token (TournoiEnLigneidt) is HttpOnly, so document.cookie can't see it —
  // the SW reads it via chrome.cookies and the content script echoes it back
  // as the X-Request-Token header.
  if (message.action === 'getCookie' && message.url && message.name) {
    chrome.cookies
      .get({ url: message.url, name: message.name })
      .then((c) => sendResponse({ value: c?.value || null }))
      .catch(() => sendResponse({ value: null }));
    return true;
  }
});

// Update extraction stats
async function updateStats(stats) {
  try {
    await chrome.storage.local.set({ stats });
  } catch (error) {
    console.error('Error updating stats:', error);
  }
}

// POST plays to BGM API in chunks to avoid server timeouts.
// platformSlug tags the batch with its source (e.g. "yucata", "board-game-arena").
async function postPlays(plays, { platformSlug } = {}) {
  const storage = await chrome.storage.local.get('apiUrl');
  const apiUrl = storage.apiUrl || BGM_BASE_URL;
  const CHUNK_SIZE = 200;

  // Build the per-play payload. The game identifier coming from the mapping
  // files is either a BGG integer id (most games) or a BGM-native boardgame
  // UUID string (for BGA/Yucata-exclusive games that have no BGG entry — see
  // BGM-812). The batch endpoint accepts either `bgg_id` or `boardgame_id`.
  //
  // Omit outcome when the scraper couldn't determine it — the server records
  // NULL rather than a bogus 'loss'. See BGM-812 / BGM-810.
  const isBga = platformSlug === 'board-game-arena';
  const allPlays = plays.map((play) => {
    const payload = {
      gameName: play.gameName,
      played_at: play.played_at,
      player_count: play.player_count,
    };
    if (typeof play.boardgame_id === 'number') {
      payload.bgg_id = play.boardgame_id;
    } else {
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
    }
    return payload;
  });

  // The dedicated BGA endpoint fails closed on servers predating keyed imports.
  const endpoint = isBga ? '/api/plays/bga/batch' : '/api/plays/batch';
  const headers = { 'Content-Type': 'application/json', 'X-BGM-Source': 'toolbox' };
  if (isBga && allPlays.length) {
    const bootstrap = await fetch(`${apiUrl}/api/csrf`, {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!bootstrap.ok) throw new Error(`CSRF token request failed (HTTP ${bootstrap.status}).`);
    const { csrftoken } = await bootstrap.json();
    if (typeof csrftoken !== 'string' || !csrftoken.trim()) {
      throw new Error('BGM did not return a CSRF token.');
    }
    headers['x-csrftoken'] = csrftoken;
  }
  const allPosted = [];
  const allSkipped = [];
  let duplicates = 0;
  const legacyReviewTableIds = [];

  for (let i = 0; i < allPlays.length; i += CHUNK_SIZE) {
    const chunk = allPlays.slice(i, i + CHUNK_SIZE);

    // Broadcast progress
    chrome.runtime
      .sendMessage({
        action: 'playsImportProgress',
        current: Math.min(i + CHUNK_SIZE, allPlays.length),
        total: allPlays.length,
      })
      .catch(() => {});

    const body = { plays: chunk };
    if (platformSlug) body.digital_platform_slug = platformSlug;

    const response = await fetch(`${apiUrl}${endpoint}`, {
      method: 'POST',
      headers,
      credentials: isBga ? 'include' : 'same-origin',
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`API error ${response.status}: ${body}`);
    }

    const result = await response.json();
    duplicates += result.skipped_duplicates || 0;
    legacyReviewTableIds.push(...(result.legacy_review_table_ids || []));
    allPosted.push(...(result.play_sessions || []));
    allSkipped.push(...(result.skipped_games || []));
  }

  if (allSkipped.length > 0) {
    console.warn('Play import: games not found on BGM:', allSkipped.join(', '));
  }

  return {
    posted: allPosted,
    skipped: allSkipped,
    duplicates,
    legacyReviewTableIds,
  };
}

// POST a scraped BGA tournament to BGM. Runs in the service worker (not the BGA
// content script) so the request is first-party to BGM and carries the session
// cookie: a POST from the content script is cross-origin, so the cross-site
// session cookie isn't attached and the sync 401s. With host_permissions for
// BGM, the worker's fetch authenticates — same path as postPlays. See BGM-1233.
async function postTournament(tournament) {
  const storage = await chrome.storage.local.get('apiUrl');
  const apiUrl = storage.apiUrl || BGM_BASE_URL;
  const response = await fetch(`${apiUrl}/api/tournaments`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tournament),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`API error ${response.status}: ${text}`);
  }
  const data = await response.json();
  return data.inserted === true;
}

// Get extraction stats
async function getStats() {
  try {
    const result = await chrome.storage.local.get('stats');
    return result.stats || { lastExtraction: null };
  } catch (error) {
    console.error('Error getting stats:', error);
    return { lastExtraction: null };
  }
}

// ── Notification polling ──

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === NEWS_POLL_ALARM) pollNews();
  if (alarm.name === MSG_POLL_ALARM) pollUnreadMessages();
  if (alarm.name === FRIEND_REQ_POLL_ALARM) pollFriendRequests();
  if (alarm.name === MATCH_POLL_ALARM) pollNewMatches();
  if (alarm.name === SESSION_INVITE_POLL_ALARM) pollSessionInvites();
});

chrome.notifications.onClicked.addListener((notifId) => {
  if (notifId.startsWith('bgm-news-')) {
    const slug = notifId.slice('bgm-news-'.length);
    chrome.tabs.create({ url: `${BGM_BASE_URL}/news/${slug}` });
    chrome.notifications.clear(notifId);
  }
  if (notifId.startsWith('bgm-friend-')) {
    chrome.tabs.create({ url: `${BGM_BASE_URL}/friends` });
    chrome.notifications.clear(notifId);
  }
  if (notifId.startsWith('bgm-match-')) {
    chrome.tabs.create({ url: `${BGM_BASE_URL}/play` });
    chrome.notifications.clear(notifId);
  }
  if (notifId.startsWith('bgm-session-')) {
    const gameNightId = notifId.slice('bgm-session-'.length).split('_')[0];
    chrome.tabs.create({ url: `${BGM_BASE_URL}/play/sessions/${gameNightId}` });
    chrome.notifications.clear(notifId);
  }
  if (notifId.startsWith('bgm-game-')) {
    const slug = notifId.slice('bgm-game-'.length);
    chrome.tabs.create({ url: `${BGM_BASE_URL}/game/${slug}` });
    chrome.notifications.clear(notifId);
  }
});

async function pollNews() {
  try {
    const { newsNotifEnabled = true } = await chrome.storage.local.get('newsNotifEnabled');
    if (!newsNotifEnabled) return;

    const res = await fetch(`${BGM_BASE_URL}/api/news/latest`);
    if (!res.ok) return;

    const item = await res.json();
    if (!item || !item.id) return;

    const { lastSeenNewsId } = await chrome.storage.local.get('lastSeenNewsId');

    // First run: just record the current latest item without notifying
    if (!lastSeenNewsId) {
      await chrome.storage.local.set({ lastSeenNewsId: item.id });
      return;
    }

    if (item.id !== lastSeenNewsId) {
      chrome.notifications.create(`bgm-news-${item.slug}`, {
        type: 'basic',
        iconUrl: '/icons/icon128.png',
        title: chrome.i18n.getMessage('notifNewsTitle'),
        message: item.title,
      });
      await chrome.storage.local.set({ lastSeenNewsId: item.id });
    }
  } catch (_e) {
    // Network failure — silently skip
  }
}

async function pollFriendRequests() {
  try {
    const { friendReqNotifEnabled = true } =
      await chrome.storage.local.get('friendReqNotifEnabled');
    if (!friendReqNotifEnabled) return;

    const res = await fetch(`${BGM_BASE_URL}/api/friends/pending-summary`, {
      credentials: 'include',
    });
    if (!res.ok) return;

    const { requests } = await res.json();
    if (!requests || requests.length === 0) return;

    const { notifiedFriendReqIds = [] } = await chrome.storage.local.get('notifiedFriendReqIds');
    const seenSet = new Set(notifiedFriendReqIds);

    const newRequests = requests.filter((r) => !seenSet.has(r.id));
    if (newRequests.length === 0) return;

    const names = newRequests.map((r) => r.username);
    let message;
    if (names.length === 1) {
      message = chrome.i18n.getMessage('notifFriendReqOne', [names[0]]);
    } else if (names.length === 2) {
      message = chrome.i18n.getMessage('notifFriendReqTwo', [names[0], names[1]]);
    } else {
      message = chrome.i18n.getMessage('notifFriendReqMany', [names[0], String(names.length - 1)]);
    }

    chrome.notifications.create(`bgm-friend-${Date.now()}`, {
      type: 'basic',
      iconUrl: '/icons/icon128.png',
      title: chrome.i18n.getMessage('notifFriendReqTitle'),
      message,
    });

    // Store all currently-pending IDs (prunes accepted/declined ones automatically)
    const allCurrentIds = requests.map((r) => r.id);
    await chrome.storage.local.set({ notifiedFriendReqIds: allCurrentIds });
  } catch (_e) {
    // Network failure — silently skip
  }
}

async function pollNewMatches() {
  try {
    const { matchNotifEnabled = true } = await chrome.storage.local.get('matchNotifEnabled');
    if (!matchNotifEnabled) return;

    const res = await fetch(`${BGM_BASE_URL}/api/matches/new`, { credentials: 'include' });
    if (!res.ok) return;

    const { matches } = await res.json();
    if (!matches || matches.length === 0) return;

    const { notifiedMatchIds = [] } = await chrome.storage.local.get('notifiedMatchIds');
    const seenSet = new Set(notifiedMatchIds);

    const newMatches = matches.filter((m) => !seenSet.has(m.user_id));
    if (newMatches.length === 0) return;

    const top = newMatches[0];
    const message =
      newMatches.length === 1
        ? chrome.i18n.getMessage('notifMatchOne', [top.username, String(top.score)])
        : chrome.i18n.getMessage('notifMatchMany', [top.username, String(newMatches.length - 1)]);

    chrome.notifications.create(`bgm-match-${Date.now()}`, {
      type: 'basic',
      iconUrl: '/icons/icon128.png',
      title: chrome.i18n.getMessage('notifMatchTitle'),
      message,
    });

    // Store all current match IDs so we don't re-notify on the next poll
    await chrome.storage.local.set({ notifiedMatchIds: matches.map((m) => m.user_id) });
  } catch (_e) {
    // Network failure — silently skip
  }
}

async function pollSessionInvites() {
  try {
    const { sessionInviteNotifEnabled = true } = await chrome.storage.local.get(
      'sessionInviteNotifEnabled'
    );
    if (!sessionInviteNotifEnabled) return;

    const res = await fetch(`${BGM_BASE_URL}/api/sessions/invites/pending`, {
      credentials: 'include',
    });
    if (!res.ok) return;

    const { invites } = await res.json();
    if (!invites || invites.length === 0) return;

    const { notifiedInviteIds = [] } = await chrome.storage.local.get('notifiedInviteIds');
    const seenSet = new Set(notifiedInviteIds);

    const newInvites = invites.filter((inv) => !seenSet.has(inv.id));
    if (newInvites.length === 0) return;

    const top = newInvites[0];
    const message =
      newInvites.length === 1
        ? chrome.i18n.getMessage('notifSessionInviteOne', [top.host_username, top.title])
        : chrome.i18n.getMessage('notifSessionInviteMany', [
            top.host_username,
            String(newInvites.length - 1),
          ]);

    chrome.notifications.create(`bgm-session-${top.game_night_id}_${Date.now()}`, {
      type: 'basic',
      iconUrl: '/icons/icon128.png',
      title: chrome.i18n.getMessage('notifSessionInviteTitle'),
      message,
    });

    // Store all current invite IDs (removes accepted/declined ones automatically)
    await chrome.storage.local.set({ notifiedInviteIds: invites.map((inv) => inv.id) });
  } catch (_e) {
    // Network failure — silently skip
  }
}

async function pollUnreadMessages() {
  try {
    const { msgBadgeEnabled = true } = await chrome.storage.local.get('msgBadgeEnabled');
    if (!msgBadgeEnabled) {
      chrome.action.setBadgeText({ text: '' });
      await chrome.storage.local.remove('unreadMessages');
      return;
    }
    const res = await fetch(`${BGM_BASE_URL}/api/messages/unread-summary`, {
      credentials: 'include',
    });
    if (!res.ok) {
      chrome.action.setBadgeText({ text: '' });
      await chrome.storage.local.remove('unreadMessages');
      return;
    }
    const { count, senders } = await res.json();
    if (count > 0) {
      chrome.action.setBadgeText({ text: String(count) });
      chrome.action.setBadgeBackgroundColor({ color: '#f5a623' });
      await chrome.storage.local.set({ unreadMessages: { count, senders } });
    } else {
      chrome.action.setBadgeText({ text: '' });
      await chrome.storage.local.remove('unreadMessages');
    }
  } catch (_e) {
    chrome.action.setBadgeText({ text: '' });
    await chrome.storage.local.remove('unreadMessages');
  }
}

// Fetch the user's wishlist from BGM, cached for 10 minutes.
// Returns null when the user is not logged in or on network failure.
async function fetchWishlist() {
  try {
    const cached = await chrome.storage.local.get(WISHLIST_CACHE_KEY);
    const entry = cached[WISHLIST_CACHE_KEY];
    if (entry && Date.now() - entry.timestamp < WISHLIST_CACHE_TTL) {
      return entry.wishlist;
    }
  } catch (_e) {
    // Cache read failed, continue to fetch
  }

  try {
    const res = await fetch(`${BGM_BASE_URL}/api/me/wishlist`, { credentials: 'include' });
    if (!res.ok) return null;
    const data = await res.json();
    const wishlist = data.wishlist || [];
    await chrome.storage.local.set({
      [WISHLIST_CACHE_KEY]: { wishlist, timestamp: Date.now() },
    });
    return wishlist;
  } catch (_e) {
    return null;
  }
}

// ── Game overlay (BGM-976) ────────────────────────────────────────────────

const OVERLAY_GAME_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours
const OVERLAY_RATING_MAX = 5; // all ratings displayed on 0–5 scale

function normalizeForMatch(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Look up the BGM game for a retailer title (session-cached by normalized
// title). Returns { game, related } or { error }. Shared by the overlay and the
// catalog badges' known-games check.
async function searchGameByTitle(title) {
  if (!title || typeof title !== 'string') return { error: 'invalid_title' };

  // Per-tab session cache keyed by normalized title
  const cacheKey = `bgmOverlayGame:${normalizeForMatch(title)}`;
  let game;
  let related = [];
  try {
    const cached = await chrome.storage.session.get(cacheKey);
    const entry = cached[cacheKey];
    if (entry && Date.now() - entry.timestamp < OVERLAY_GAME_CACHE_TTL) {
      game = entry.game;
      related = entry.related || [];
    }
  } catch (_) {
    // ignore
  }

  if (!game) {
    try {
      const url = `${BGM_BASE_URL}/api/games/search?q=${encodeURIComponent(title)}`;
      debug('[BGM overlay] fetching', url);
      const res = await fetch(url, { credentials: 'include' });
      debug('[BGM overlay] search status', res.status);
      if (!res.ok) return { error: `search_${res.status}` };
      const data = await res.json();
      const games = data.games || [];
      debug('[BGM overlay] search returned', games.length, 'games');
      if (games.length === 0) return { error: 'not_found' };

      // Prefer exact normalized match; otherwise fall back to first result
      const wanted = normalizeForMatch(title);
      game = games.find((g) => normalizeForMatch(g.name) === wanted) || games[0];
      related = games
        .filter((g) => g !== game)
        .slice(0, 5)
        .map((g) => g.name);

      try {
        await chrome.storage.session.set({
          [cacheKey]: { game, related, timestamp: Date.now() },
        });
      } catch (_) {
        // ignore
      }
    } catch (e) {
      console.warn('[BGM overlay] search failed:', e.message);
      return { error: 'network: ' + e.message };
    }
  }

  return { game, related };
}

// Resolve a retailer page title to a BGM game + the user's collection types.
// Returns { game: {id, name, slug, display_rating, users_rated,
//   image_url}, collectionTypes: [], userRating } or { error }. The web API
// exposes display_rating + users_rated since BGM-1230.
async function resolveGameOverlay(title) {
  const found = await searchGameByTitle(title);
  if (found.error) return { error: found.error };
  const game = found.game;

  // Fetch collection types and personal rating in parallel (both require login)
  let collectionTypes = [];
  let userRating = null;
  try {
    const [collRes, ratingRes] = await Promise.all([
      fetch(`${BGM_BASE_URL}/api/collections/${game.id}`, { credentials: 'include' }),
      fetch(`${BGM_BASE_URL}/api/ratings/${game.id}/summary`, { credentials: 'include' }),
    ]);
    if (collRes.ok) {
      const data = await collRes.json();
      collectionTypes = data.collection_types || [];
    }
    if (ratingRes.ok) {
      const data = await ratingRes.json();
      if (data.user_score) {
        userRating = data.user_score > OVERLAY_RATING_MAX ? data.user_score / 2 : data.user_score;
      }
    }
  } catch (_) {
    // ignore
  }

  // Fetch cover as a data URI — the SW has host_permissions for
  // images.boardgamematcher.com, so the fetch succeeds; the data URI is then
  // injected via chrome.scripting.insertCSS (which bypasses the page's CSP).
  let imageDataUrl = null;
  if (game.image_url) {
    try {
      const imgRes = await fetch(game.image_url);
      if (imgRes.ok) {
        const buffer = await imgRes.arrayBuffer();
        const ct = imgRes.headers.get('content-type') || 'image/jpeg';
        const bytes = new Uint8Array(buffer);
        let binary = '';
        const CHUNK = 8192;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
        }
        imageDataUrl = `data:${ct};base64,${btoa(binary)}`;
      }
    } catch (_) {
      /* image fetch failure is non-fatal; overlay renders without cover */
    }
  }

  return { game, collectionTypes, userRating, imageDataUrl };
}

// Fetch the CSRF token from the BGM homepage (needed for rating POST/DELETE).
// Cached in-memory for the SW lifetime; cleared on 403 so it refreshes.
let _csrfToken = null;
async function getCsrfToken() {
  if (_csrfToken) return _csrfToken;
  try {
    const res = await fetch(`${BGM_BASE_URL}/`, { credentials: 'include' });
    if (!res.ok) return null;
    const html = await res.text();
    const m = html.match(/<meta[^>]+name="csrf-token"[^>]+content="([^"]+)"/);
    _csrfToken = m ? m[1] : null;
  } catch (_) {
    /* network failure — proceed without CSRF token */
  }
  return _csrfToken;
}

// Add or remove a collection type for a game.
async function setCollectionType(gameId, collectionType, add) {
  const url = `${BGM_BASE_URL}/api/collections/${gameId}/${collectionType}`;
  const res = await fetch(url, {
    method: add ? 'POST' : 'DELETE',
    credentials: 'include',
    headers: { 'X-BGM-Source': 'toolbox' },
  });
  if (!res.ok) throw new Error(`status ${res.status}`);
}

// Set (or clear) a personal 0.5–5 star rating for a game.
async function setGameRating(gameId, stars) {
  const csrfToken = await getCsrfToken();
  const url = `${BGM_BASE_URL}/api/ratings/${gameId}`;
  const headers = { 'Content-Type': 'application/json', 'X-BGM-Source': 'toolbox' };
  if (csrfToken) headers['x-csrftoken'] = csrfToken;
  const res = await fetch(url, {
    method: stars ? 'POST' : 'DELETE',
    credentials: 'include',
    headers,
    ...(stars
      ? {
          body: JSON.stringify({
            score: Math.min(stars, OVERLAY_RATING_MAX),
            max: OVERLAY_RATING_MAX,
          }),
        }
      : {}),
  });
  if (res.status === 403) {
    // CSRF token expired — clear cache and retry once with a fresh token
    _csrfToken = null;
    const fresh = await getCsrfToken();
    if (fresh) {
      headers['x-csrftoken'] = fresh;
      const retry = await fetch(url, {
        method: stars ? 'POST' : 'DELETE',
        credentials: 'include',
        headers,
        ...(stars
          ? {
              body: JSON.stringify({
                score: Math.min(stars, OVERLAY_RATING_MAX),
                max: OVERLAY_RATING_MAX,
              }),
            }
          : {}),
      });
      if (!retry.ok) return { success: false, status: retry.status };
      return { success: true };
    }
  }
  if (!res.ok) return { success: false, status: res.status };
  return { success: true };
}
