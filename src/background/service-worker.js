/* global createOverlayAnalytics, createProfileRepository, createNotificationPoller, createOverlayResolver, createImportRunner */
// Background service worker (Chrome/Edge MV3) and event-page entrypoint (Firefox MV3).
if (typeof importScripts === 'function') {
  importScripts(
    '../lib/profile-engine.js',
    '../lib/bgm-client.js',
    '../lib/normalize.js',
    '../lib/gtin-observer.js',
    '../lib/shop-title-matcher.js',
    './profile-repository.js',
    './notification-poller.js',
    './overlay-resolver.js',
    './overlay-analytics.js',
    './import-runner.js'
  );
}

BgmClient.getBaseUrl().catch(() => {});

const WISHLIST_CACHE_KEY = 'cachedWishlist';
const WISHLIST_CACHE_TTL = 10 * 60 * 1000;
const SHADOW_CSS_PATH_RE = /^src\/(?:shared|content)\/[a-z0-9-]+\.css$/;
const shadowCssCache = new Map();

async function readShadowCssFiles(files) {
  const result = {};
  const list = Array.isArray(files) ? files : [];
  await Promise.all(
    list.map(async (file) => {
      if (typeof file !== 'string' || !SHADOW_CSS_PATH_RE.test(file)) return;
      if (shadowCssCache.has(file)) {
        result[file] = shadowCssCache.get(file);
        return;
      }
      try {
        const res = await fetch(chrome.runtime.getURL(file));
        if (res.ok) {
          const text = await res.text();
          shadowCssCache.set(file, text);
          result[file] = text;
        }
      } catch {
        // Ignore unavailable extension CSS file
      }
    })
  );
  return result;
}

const profileRepo = createProfileRepository();
const notificationPoller = createNotificationPoller({ bgmClient: BgmClient });
const overlayResolver = createOverlayResolver({
  bgmClient: BgmClient,
  storageSession: chrome.storage.session,
  storageLocal: chrome.storage.local,
});
const overlayAnalytics = createOverlayAnalytics({
  storageLocal: chrome.storage.local,
  getBaseUrl: () => BgmClient.getBaseUrl(),
  fetchFn: (...args) => fetch(...args),
});
const importRunner = createImportRunner({
  tabsApi: chrome.tabs,
  scriptingApi: chrome.scripting,
  storageLocal: chrome.storage.local,
});

// Exposed on globalThis for Playwright E2E specs and scripts/open-test-browser.mjs
globalThis.reloadPatterns = () => profileRepo.reload();
globalThis.refreshProfiles = () => profileRepo.refreshRemote();
globalThis.findPatternForDomain = (domain, url) => profileRepo.findProfile({ domain, url });

profileRepo.reload();

chrome.runtime.onStartup.addListener(() => {
  profileRepo.reload();
  notificationPoller.registerAlarms(chrome.alarms);
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.remove('cachedProfiles');
  await profileRepo.reload();

  notificationPoller.registerAlarms(chrome.alarms);
  notificationPoller.pollAll();

  const t = (key, fallback) => chrome.i18n?.getMessage(key) || fallback;
  chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: 'bgm-extract-page',
    title: t('ctxMenuExtractPage', 'Extract Board Games from this page'),
    contexts: ['page'],
  });
  chrome.contextMenus.create({
    id: 'bgm-extract-link',
    title: t('ctxMenuExtractLink', 'Extract Board Games from this link'),
    contexts: ['link'],
  });
  chrome.contextMenus.create({
    id: 'bgm-search-game',
    title: t('ctxMenuSearchGame', 'Search "%s" on BoardGameMatcher'),
    contexts: ['selection'],
  });
  chrome.contextMenus.create({
    id: 'bgm-extract-url-selection',
    title: t('ctxMenuExtractSelection', 'Extract Board Games from this URL'),
    contexts: ['selection'],
    visible: false,
  });
  chrome.contextMenus.create({
    id: 'bgm-search-game-popup',
    title: t('ctxMenuFindInPopup', 'Find "%s" in BGM extension'),
    contexts: ['selection'],
  });
});

// onShown / refresh() are Firefox-only — guard so Chromium SW doesn't crash
if (chrome.contextMenus.onShown && chrome.contextMenus.refresh) {
  chrome.contextMenus.onShown.addListener((info) => {
    if (!info.contexts.includes('selection')) return;
    const t = (info.selectionText ?? '').trim();
    const isUrl = t.startsWith('http://') || t.startsWith('https://');
    chrome.contextMenus.update('bgm-extract-url-selection', { visible: isUrl });
    chrome.contextMenus.refresh();
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  let extractUrl;

  if (info.menuItemId === 'bgm-extract-link' && info.linkUrl) {
    extractUrl = BgmClient.bgmUrl(`/extract?url=${encodeURIComponent(info.linkUrl)}`);
  } else if (info.menuItemId === 'bgm-extract-page') {
    const pageUrl = info.pageUrl || tab?.url;
    if (pageUrl) {
      extractUrl = BgmClient.bgmUrl(`/extract?url=${encodeURIComponent(pageUrl)}`);
    }
  }

  if (info.menuItemId === 'bgm-search-game' && info.selectionText) {
    chrome.tabs.create({
      url: BgmClient.bgmUrl(`/search?q=${encodeURIComponent(info.selectionText.trim())}`),
    });
    return;
  }

  if (info.menuItemId === 'bgm-extract-url-selection' && info.selectionText) {
    const trimmed = info.selectionText.trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      chrome.tabs.create({ url: BgmClient.bgmUrl(`/extract?url=${encodeURIComponent(trimmed)}`) });
    }
    return;
  }

  if (info.menuItemId === 'bgm-search-game-popup' && info.selectionText) {
    const query = info.selectionText.trim();
    chrome.storage.session.set({ pendingPopupSearch: query }).then(() => {
      chrome.action.openPopup().catch(() => {
        chrome.tabs.create({ url: BgmClient.bgmUrl(`/search?q=${encodeURIComponent(query)}`) });
      });
    });
    return;
  }

  if (extractUrl) {
    chrome.tabs.create({ url: extractUrl });
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  notificationPoller.handleAlarm(alarm.name);
});

chrome.notifications.onClicked.addListener((notifId) => {
  notificationPoller.handleNotificationClick(notifId);
});

const POLL_MESSAGE_TO_FEED = {
  pollMessages: 'unreadMessages',
  pollNews: 'news',
  pollFriendRequests: 'friendRequests',
  pollMatches: 'newMatches',
  pollPlayInvitations: 'playInvitations',
};

function extractShopDomain(message, sender) {
  if (typeof message?.shopDomain === 'string' && message.shopDomain.trim()) {
    return message.shopDomain.trim();
  }
  const rawSenderUrl = sender?.tab?.url || sender?.url;
  if (typeof rawSenderUrl === 'string' && rawSenderUrl) {
    try {
      return new URL(rawSenderUrl).hostname;
    } catch {
      return null;
    }
  }
  return null;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'checkSiteSupport') {
    const respond = () => {
      const pattern = profileRepo.findProfile({ domain: message.domain, url: message.url });
      sendResponse({ supported: pattern !== null, pattern });
    };
    if (!profileRepo.isReady()) {
      profileRepo.reload().then(respond);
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
    profileRepo
      .refreshRemote()
      .then(sendResponse)
      .catch(() => sendResponse({ success: false, source: profileRepo.getSource(), count: 0 }));
    return true;
  }

  if (message.action === 'reloadPatterns') {
    profileRepo.reload().then((res) => {
      sendResponse({ success: true, count: res.count });
    });
    return true;
  }

  if (message.action === 'postPlays') {
    postPlays(message.plays, {
      platformSlug: message.platformSlug,
      bgaPlayerId: message.bgaPlayerId,
      bgaUsername: message.bgaUsername,
      sourceUsername: message.sourceUsername,
    })
      .then((results) => sendResponse({ success: true, results }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === 'postYucataOpponents') {
    BgmClient.postYucataOpponents(message.opponents)
      .then((result) => sendResponse({ success: true, result }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === 'reportYucataUnmappedGames') {
    BgmClient.reportYucataUnmappedGames(message.games)
      .then((result) => sendResponse({ success: true, result }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === 'getAllowedTournamentGroups') {
    getAllowedTournamentGroups({ force: message.force === true })
      .then((groupIds) => sendResponse({ success: true, groupIds }))
      .catch((error) => sendResponse({ success: false, groupIds: [], error: error.message }));
    return true;
  }

  if (message.action === 'syncTournament') {
    BgmClient.postTournament(message.tournament)
      .then((inserted) => sendResponse({ success: true, inserted }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === 'getStats') {
    getStats().then((stats) => sendResponse({ success: true, stats }));
    return true;
  }

  if (Object.prototype.hasOwnProperty.call(POLL_MESSAGE_TO_FEED, message.action)) {
    notificationPoller.pollFeed(POLL_MESSAGE_TO_FEED[message.action]);
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'getWishlist') {
    fetchWishlist().then((wishlist) => sendResponse({ wishlist }));
    return true;
  }

  if (message.action === 'resolvePostGamePrompt') {
    (async () => {
      let meRes;
      try {
        meRes = await BgmClient.request('/api/me');
      } catch {
        sendResponse({ authenticated: false, error: 'auth_check_failed' });
        return;
      }
      if (!meRes || !meRes.ok) {
        sendResponse({ authenticated: false });
        return;
      }
      const me = await meRes.json().catch(() => null);
      if (!me || !me.username) {
        sendResponse({ authenticated: false });
        return;
      }
      const resolved = await overlayResolver.resolveOverlay({
        title: message.title,
        bgaSlug: message.bgaSlug,
        tabId: sender.tab?.id,
      });
      if (!resolved || resolved.error || !resolved.game) {
        sendResponse({
          authenticated: true,
          user: { username: me.username, ratings_count: Number(me.ratings_count || 0) },
          error: resolved?.error || 'no_game',
        });
        return;
      }
      sendResponse({
        authenticated: true,
        user: { username: me.username, ratings_count: Number(me.ratings_count || 0) },
        game: resolved.game,
        userRating: resolved.userRating,
        coverInjected: resolved.coverInjected,
        imageFetched: resolved.imageFetched,
      });
    })().catch(() => sendResponse({ authenticated: false, error: 'resolve_failed' }));
    return true;
  }

  if (message.action === 'resolveGameOverlay') {
    const shopDomain = extractShopDomain(message, sender);
    overlayResolver
      .resolveOverlay({
        title: message.title,
        titleVariants: message.titleVariants,
        bggId: message.bggId,
        gtin: message.gtin,
        gtins: message.gtins,
        externalId: message.externalId,
        sku: message.sku,
        publisher: message.publisher,
        designer: message.designer,
        playerRange: message.playerRange,
        isExpansion: message.isExpansion,
        isBundle: message.isBundle,
        isBoardgameCategory: message.isBoardgameCategory,
        pageType: message.pageType,
        shopDomain,
        catalog: message.catalog === true,
        deferCover: message.deferCover === true,
        preloadedGame: message.preloadedGame,
        tabId: sender.tab?.id,
        coverSelector: message.coverSelector,
      })
      .then(sendResponse)
      .catch(() => sendResponse({ error: 'resolve_failed' }));
    return true;
  }

  if (message.action === 'injectOverlayCover') {
    overlayResolver
      .injectOverlayCover({
        gameId: message.gameId,
        imageUrl: message.imageUrl,
        tabId: sender.tab?.id,
      })
      .then(sendResponse)
      .catch(() => sendResponse({ imageFetched: false, coverInjected: false }));
    return true;
  }

  if (
    message.action === 'findKnownGames' &&
    (Array.isArray(message.items) || Array.isArray(message.titles))
  ) {
    (async () => {
      const shopDomain = extractShopDomain(message, sender);
      const rawItems = Array.isArray(message.items)
        ? message.items.filter(
            (it) =>
              typeof it?.title === 'string' ||
              it?.bggId != null ||
              it?.gtin ||
              it?.gtins?.length ||
              it?.externalId ||
              it?.sku
          )
        : message.titles.filter((t) => typeof t === 'string').map((title) => ({ title }));
      const matches = await overlayResolver.resolveKnownGames(rawItems, {
        catalog: message.catalog === true,
        pageType: message.pageType || (message.catalog === true ? 'catalog' : 'unknown'),
        ...(shopDomain ? { shopDomain, hostname: shopDomain } : {}),
      });
      sendResponse({ matches });
    })().catch(() => sendResponse({ matches: [] }));
    return true;
  }

  if (message.action === 'reportWrongGame') {
    const shopDomain = extractShopDomain(message, sender);
    const cleanDomain = shopDomain ? shopDomain.toLowerCase().replace(/^www\./, '') : '';
    BgmClient.submitMatchReport({
      shop_domain: cleanDomain,
      matched_boardgame_id: String(message.matchedBoardgameId || ''),
      ...(message.externalId ? { external_id: String(message.externalId) } : {}),
      ...(message.gtin14 ? { gtin14: String(message.gtin14) } : {}),
      ...(message.reason ? { reason: String(message.reason) } : {}),
      ...(message.suggestedTitle ? { suggested_title: String(message.suggestedTitle) } : {}),
    })
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, status: 0 }));
    return true;
  }

  if (message.action === 'reportMissingGame') {
    const shopDomain = extractShopDomain(message, sender);
    const cleanDomain = shopDomain ? shopDomain.toLowerCase().replace(/^www\./, '') : '';
    BgmClient.submitCompanionMiss({
      shop_domain: cleanDomain,
      external_id: String(message.externalId || ''),
      cleaned_title: sanitizeMissTitle(message.cleanedTitle),
      is_expansion: Boolean(message.isExpansion),
      is_boardgame_category: message.isBoardgameCategory === true,
    })
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, status: 0 }));
    return true;
  }

  if (message.action === 'setCollectionType') {
    BgmClient.setCollectionType(message.gameId, message.collectionType, message.add)
      .then(() => {
        overlayResolver.invalidateCollectionsCache(message.gameId);
        sendResponse({ success: true });
      })
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (message.action === 'setGameRating') {
    BgmClient.setGameRating(message.gameId, message.rating)
      .then((result) => {
        if (result?.success) {
          overlayResolver.invalidateCollectionsCache(message.gameId);
        }
        sendResponse(result);
      })
      .catch(() => sendResponse({ success: false, status: 0 }));
    return true;
  }

  if (message.action === 'openTab' && typeof message.url === 'string') {
    if (message.url.startsWith('https://') || message.url.startsWith('http://')) {
      chrome.tabs.create({ url: message.url });
    }
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'trackOverlayEvent') {
    overlayAnalytics
      .track({ name: message.name, data: message.data })
      .then(() => sendResponse({ success: true }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (message.action === 'openOptions') {
    const scrollTo = typeof message.scrollTo === 'string' ? message.scrollTo : null;
    Promise.resolve(scrollTo ? chrome.storage.session.set({ optionsScrollTo: scrollTo }) : null)
      .catch(() => {})
      .finally(() => {
        chrome.runtime.openOptionsPage();
      });
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'getShadowCss') {
    readShadowCssFiles(message.files)
      .then((css) => sendResponse({ css }))
      .catch(() => sendResponse({ css: {} }));
    return true;
  }

  if (message.action === 'getCookie' && message.url && message.name) {
    chrome.cookies
      .get({ url: message.url, name: message.name })
      .then((c) => sendResponse({ value: c?.value || null }))
      .catch(() => sendResponse({ value: null }));
    return true;
  }

  if (message.action === 'startBackgroundImport' && message.platform) {
    importRunner
      .startImport(message.platform)
      .then(({ accepted, status, alreadyRunning, error }) =>
        sendResponse({ accepted, status, alreadyRunning: Boolean(alreadyRunning), error })
      )
      .catch((err) => sendResponse({ accepted: false, error: err?.message || 'failed' }));
    return true;
  }

  if (message.action === 'startBackgroundSyncAll') {
    importRunner
      .startSyncAll(message.platforms)
      .then(({ accepted, platforms }) => sendResponse({ accepted, platforms }))
      .catch((err) => sendResponse({ accepted: false, error: err?.message || 'failed' }));
    return true;
  }

  if (message.action === 'getImportJobs') {
    importRunner
      .getJobs()
      .then((jobs) => sendResponse({ jobs }))
      .catch(() => sendResponse({ jobs: {} }));
    return true;
  }

  if (message.action === 'playsImportProgress' && message.platform) {
    importRunner.handleProgress(message).catch(() => {});
    return false;
  }
});

async function updateStats(stats) {
  try {
    await chrome.storage.local.set({ stats });
  } catch (error) {
    console.error('Error updating stats:', error);
  }
}

async function getStats() {
  try {
    const result = await chrome.storage.local.get('stats');
    return result.stats || { lastExtraction: null };
  } catch (error) {
    console.error('Error getting stats:', error);
    return { lastExtraction: null };
  }
}

const ALLOWED_TOURNAMENT_GROUPS_KEY = 'bga_allowed_tournament_groups';
const ALLOWED_TOURNAMENT_GROUPS_TTL_MS = 60 * 60 * 1000; // 1 hour

async function getAllowedTournamentGroups({ force = false } = {}) {
  if (!force) {
    const cached = (await chrome.storage.local.get(ALLOWED_TOURNAMENT_GROUPS_KEY))[
      ALLOWED_TOURNAMENT_GROUPS_KEY
    ];
    if (
      cached &&
      Array.isArray(cached.groupIds) &&
      Date.now() - cached.fetchedAt < ALLOWED_TOURNAMENT_GROUPS_TTL_MS
    ) {
      return cached.groupIds;
    }
  }
  const groupIds = await BgmClient.getAllowedTournamentGroups();
  await chrome.storage.local.set({
    [ALLOWED_TOURNAMENT_GROUPS_KEY]: { groupIds, fetchedAt: Date.now() },
  });
  return groupIds;
}

async function postPlays(plays, { platformSlug, bgaPlayerId, bgaUsername, sourceUsername } = {}) {
  const res = await BgmClient.postPlays(plays, platformSlug, {
    batchSize: 200,
    platformSlug,
    bgaPlayerId,
    bgaUsername,
    sourceUsername,
    onProgress: ({ sent, total }) => {
      chrome.runtime
        .sendMessage({
          action: 'playsImportProgress',
          current: sent,
          total,
        })
        .catch(() => {});
    },
  });

  if (!res.success) {
    throw new Error(res.errors[0] || 'Play import failed');
  }

  if (res.skippedGames.length > 0) {
    console.warn('Play import: games not found on BGM:', res.skippedGames.join(', '));
  }

  return {
    posted: res.posted,
    skipped: res.skippedGames,
    duplicates: res.duplicates,
    legacyReviewTableIds: res.legacyReviewTableIds,
    nextUrl: res.nextUrl || null,
  };
}

async function fetchWishlist() {
  try {
    const cached = await chrome.storage.local.get(WISHLIST_CACHE_KEY);
    const entry = cached[WISHLIST_CACHE_KEY];
    if (entry && Date.now() - entry.timestamp < WISHLIST_CACHE_TTL) {
      return entry.wishlist;
    }
  } catch {
    // Cache read failed, continue to fetch
  }

  try {
    const res = await BgmClient.request('/api/me/wishlist');
    if (!res.ok) return null;
    const data = await res.json();
    const wishlist = data.wishlist || [];
    await chrome.storage.local.set({
      [WISHLIST_CACHE_KEY]: { wishlist, timestamp: Date.now() },
    });
    return wishlist;
  } catch {
    return null;
  }
}
