// Table-driven notification poller & MV3 suspension-safe click router.
// Loaded in service-worker (importScripts), gen-supported-sites.mjs (ESM import),
// and Jest (CommonJS).

const MAX_PENDING_NOTIFICATION_URLS = 50;
const PENDING_NOTIFICATION_URLS_KEY = 'pendingNotificationUrls';

function resolveMatchHelpers() {
  if (
    typeof globalThis.normalizeMatchScorePercent === 'function' &&
    typeof globalThis.getMatchConfidence === 'function'
  ) {
    return {
      normalizeMatchScorePercent: globalThis.normalizeMatchScorePercent,
      getMatchConfidence: globalThis.getMatchConfidence,
    };
  }
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    const mod = module.require('../lib/normalize.js');
    if (typeof mod?.normalizeMatchScorePercent === 'function') {
      return {
        normalizeMatchScorePercent: mod.normalizeMatchScorePercent,
        getMatchConfidence: mod.getMatchConfidence,
      };
    }
  }
  return {
    normalizeMatchScorePercent: (rawScore) => {
      if (rawScore === null || rawScore === undefined || rawScore === '') return null;
      const num = Number(rawScore);
      if (!Number.isFinite(num) || num < 0) return null;
      if (num > 0 && num < 1) return Math.round(num * 100);
      return Math.min(100, Math.round(num));
    },
    getMatchConfidence: (match) => match?.confidence ?? match?.taste_similarity?.confidence ?? null,
  };
}

function isNotifiableMatch(match) {
  if (!match || match.cold_start === true) return false;
  const { normalizeMatchScorePercent, getMatchConfidence } = resolveMatchHelpers();
  const score = normalizeMatchScorePercent(match.score);
  if (score === null) return false;
  if (score >= 70) return true;
  return score >= 55 && getMatchConfidence(match) === 'high';
}

function formatMatchScoreForNotif(match) {
  const { normalizeMatchScorePercent, getMatchConfidence } = resolveMatchHelpers();
  const score = normalizeMatchScorePercent(match?.score);
  if (score === null) return '';
  return getMatchConfidence(match) === 'moderate' ? `~${score}` : String(score);
}

const POLL_FEEDS = [
  {
    id: 'news',
    alarmName: 'bgm-news-poll',
    periodInMinutes: 60,
    toggleKey: 'newsNotifEnabled',
    seenStorageKey: 'lastSeenNewsId',
    maxSeenIds: 50,
    endpoint: '/api/news/latest',
    mode: 'id-diff',
    extractItems: (data) => (data && data.id != null ? [data] : []),
    getItemId: (item) => item.id,
    buildNotificationId: (newItems) => `bgm-news-${newItems[0].slug}`,
    buildNotification: (newItems, i18nApi) => ({
      type: 'basic',
      iconUrl: '/icons/icon128.png',
      title: i18nApi.getMessage('notifNewsTitle'),
      message: newItems[0].title,
    }),
    buildTargetUrl: (newItems, bgmClient) =>
      bgmClient.bgmUrl(`/news/${encodeURIComponent(newItems[0].slug)}`),
  },
  {
    id: 'friendRequests',
    alarmName: 'bgm-friend-req-poll',
    periodInMinutes: 5,
    toggleKey: 'friendReqNotifEnabled',
    seenStorageKey: 'notifiedFriendReqIds',
    maxSeenIds: 100,
    endpoint: '/api/friends/pending-summary',
    mode: 'id-diff',
    extractItems: (data) => (Array.isArray(data?.requests) ? data.requests : []),
    getItemId: (item) => item.id,
    buildNotificationId: (_newItems, now) => `bgm-friend-${now()}`,
    buildNotification: (newItems, i18nApi) => {
      const names = newItems.map((r) => r.username);
      let message;
      if (names.length === 1) {
        message = i18nApi.getMessage('notifFriendReqOne', [names[0]]);
      } else if (names.length === 2) {
        message = i18nApi.getMessage('notifFriendReqTwo', [names[0], names[1]]);
      } else {
        message = i18nApi.getMessage('notifFriendReqMany', [names[0], String(names.length - 1)]);
      }
      return {
        type: 'basic',
        iconUrl: '/icons/icon128.png',
        title: i18nApi.getMessage('notifFriendReqTitle'),
        message,
      };
    },
    buildTargetUrl: (_newItems, bgmClient) => bgmClient.bgmUrl('/friends'),
  },
  {
    id: 'newMatches',
    alarmName: 'bgm-match-poll',
    periodInMinutes: 60,
    toggleKey: 'matchNotifEnabled',
    seenStorageKey: 'notifiedMatchIds',
    maxSeenIds: 100,
    endpoint: '/api/matches/new',
    mode: 'id-diff',
    extractItems: (data) => {
      if (data?.is_cold_start === true) return [];
      const list = Array.isArray(data?.matches) ? data.matches : [];
      return list.filter(isNotifiableMatch);
    },
    getItemId: (item) => item.user_id,
    buildNotificationId: (_newItems, now) => `bgm-match-${now()}`,
    buildNotification: (newItems, i18nApi) => {
      const top = newItems[0];
      const message =
        newItems.length === 1
          ? i18nApi.getMessage('notifMatchOne', [top.username, formatMatchScoreForNotif(top)])
          : i18nApi.getMessage('notifMatchMany', [top.username, String(newItems.length - 1)]);
      return {
        type: 'basic',
        iconUrl: '/icons/icon128.png',
        title: i18nApi.getMessage('notifMatchTitle'),
        message,
      };
    },
    buildTargetUrl: (_newItems, bgmClient) => bgmClient.bgmUrl('/play'),
  },
  {
    id: 'playInvitations',
    alarmName: 'bgm-play-invite-poll',
    periodInMinutes: 5,
    toggleKey: 'playInviteNotifEnabled',
    seenStorageKey: 'notifiedPlayInviteIds',
    maxSeenIds: 100,
    endpoint: '/api/play-invitations',
    mode: 'id-diff',
    extractItems: (data) => {
      const items = [];
      const incoming = Array.isArray(data?.incoming) ? data.incoming : [];
      for (const inv of incoming) {
        if (inv && inv.id != null) {
          items.push({ ...inv, _kind: 'incoming', _notifKey: `inv:${inv.id}` });
        }
      }
      const accepted = Array.isArray(data?.accepted) ? data.accepted : [];
      for (const inv of accepted) {
        if (inv && inv.id != null && inv.table_url && inv.table_shared_at) {
          items.push({
            ...inv,
            _kind: 'table_shared',
            _notifKey: `table:${inv.id}:${inv.table_shared_at}`,
          });
        }
      }
      return items;
    },
    getItemId: (item) => item._notifKey,
    buildNotificationId: (_newItems, now) => `bgm-play-invite-${now()}`,
    buildNotification: (newItems, i18nApi) => {
      const first = newItems[0];
      const actor = first.sender_display_name || first.sender_username || '';
      const game = first.boardgame_name || '';
      let message;
      if (newItems.length === 1) {
        message =
          first._kind === 'table_shared'
            ? i18nApi.getMessage('notifPlayInviteTableShared', [game || actor])
            : i18nApi.getMessage('notifPlayInviteOne', [actor, game]);
      } else {
        message = i18nApi.getMessage('notifPlayInviteMany', [String(newItems.length)]);
      }
      return {
        type: 'basic',
        iconUrl: '/icons/icon128.png',
        title: i18nApi.getMessage('notifPlayInviteTitle'),
        message,
      };
    },
    buildTargetUrl: (_newItems, bgmClient) => bgmClient.bgmUrl('/play'),
  },
  {
    id: 'unreadMessages',
    alarmName: 'bgm-messages-poll',
    periodInMinutes: 1,
    toggleKey: 'msgBadgeEnabled',
    seenStorageKey: 'unreadMessages',
    maxSeenIds: 0,
    endpoint: '/api/messages/unread-summary',
    mode: 'badge-count',
  },
];

function createNotificationPoller({
  bgmClient,
  storageLocal = globalThis.chrome?.storage?.local,
  storageSession = globalThis.chrome?.storage?.session,
  notificationsApi = globalThis.chrome?.notifications,
  actionApi = globalThis.chrome?.action,
  tabsApi = globalThis.chrome?.tabs,
  i18nApi = globalThis.chrome?.i18n,
  alarmsApi = globalThis.chrome?.alarms,
  now = Date.now,
  feeds = POLL_FEEDS,
} = {}) {
  const client = bgmClient || globalThis.BgmClient;
  const i18n = i18nApi || { getMessage: (key) => key };
  const feedsById = new Map(feeds.map((f) => [f.id, f]));
  const feedsByAlarm = new Map(feeds.map((f) => [f.alarmName, f]));
  const pendingUrls = new Map();

  async function safeStorageGet(area, key) {
    if (!area || typeof area.get !== 'function') return {};
    try {
      return (await area.get(key)) || {};
    } catch {
      return {};
    }
  }

  async function safeStorageSet(area, obj) {
    if (!area || typeof area.set !== 'function') return;
    try {
      await area.set(obj);
    } catch {
      // Ignore transient storage errors
    }
  }

  async function safeStorageRemove(area, key) {
    if (!area || typeof area.remove !== 'function') return;
    try {
      await area.remove(key);
    } catch {
      // Ignore transient storage errors
    }
  }

  async function persistPendingUrl(notificationId, targetUrl) {
    pendingUrls.delete(notificationId);
    pendingUrls.set(notificationId, targetUrl);

    const sessionData = await safeStorageGet(storageSession, PENDING_NOTIFICATION_URLS_KEY);
    const existing =
      sessionData[PENDING_NOTIFICATION_URLS_KEY] &&
      typeof sessionData[PENDING_NOTIFICATION_URLS_KEY] === 'object'
        ? sessionData[PENDING_NOTIFICATION_URLS_KEY]
        : {};

    const merged = { ...existing, ...Object.fromEntries(pendingUrls) };
    const trimmedEntries = Object.entries(merged).slice(-MAX_PENDING_NOTIFICATION_URLS);
    const trimmed = Object.fromEntries(trimmedEntries);

    pendingUrls.clear();
    for (const [k, v] of trimmedEntries) {
      pendingUrls.set(k, v);
    }

    await safeStorageSet(storageSession, { [PENDING_NOTIFICATION_URLS_KEY]: trimmed });
  }

  async function consumePendingUrl(notificationId) {
    let targetUrl = pendingUrls.get(notificationId) || null;
    pendingUrls.delete(notificationId);

    if (storageSession && typeof storageSession.get === 'function') {
      const sessionData = await safeStorageGet(storageSession, PENDING_NOTIFICATION_URLS_KEY);
      const mapObj = sessionData[PENDING_NOTIFICATION_URLS_KEY];
      if (mapObj && typeof mapObj === 'object') {
        if (!targetUrl && typeof mapObj[notificationId] === 'string') {
          targetUrl = mapObj[notificationId];
        }
        if (Object.prototype.hasOwnProperty.call(mapObj, notificationId)) {
          const next = { ...mapObj };
          delete next[notificationId];
          await safeStorageSet(storageSession, { [PENDING_NOTIFICATION_URLS_KEY]: next });
        }
      }
    }

    return targetUrl;
  }

  async function clearUnreadBadge(feed) {
    actionApi?.setBadgeText?.({ text: '' });
    await safeStorageRemove(storageLocal, feed.seenStorageKey);
  }

  async function isNotificationMasterEnabled() {
    const masterData = await safeStorageGet(storageLocal, 'chromeNotificationsEnabled');
    return masterData.chromeNotificationsEnabled !== false;
  }

  async function pollBadgeFeed(feed) {
    const masterEnabled = await isNotificationMasterEnabled();
    const toggleData = await safeStorageGet(storageLocal, feed.toggleKey);
    const enabled = masterEnabled && toggleData[feed.toggleKey] !== false;
    if (!enabled) {
      await clearUnreadBadge(feed);
      return { status: 'disabled' };
    }

    try {
      const res = await client.request(feed.endpoint);
      if (!res.ok) {
        await clearUnreadBadge(feed);
        return { status: 'http_error', httpStatus: res.status };
      }

      const { count, senders } = await res.json();
      if (count > 0) {
        actionApi?.setBadgeText?.({ text: String(count) });
        actionApi?.setBadgeBackgroundColor?.({ color: '#f5a623' });
        await safeStorageSet(storageLocal, { [feed.seenStorageKey]: { count, senders } });
        return { status: 'updated', count };
      }

      await clearUnreadBadge(feed);
      return { status: 'cleared', count: 0 };
    } catch {
      await clearUnreadBadge(feed);
      return { status: 'error' };
    }
  }

  async function pollIdDiffFeed(feed) {
    const masterEnabled = await isNotificationMasterEnabled();
    const toggleData = await safeStorageGet(storageLocal, feed.toggleKey);
    const enabled = masterEnabled && toggleData[feed.toggleKey] !== false;
    if (!enabled) {
      return { status: 'disabled' };
    }

    try {
      const res = await client.request(feed.endpoint);
      if (!res.ok) {
        return { status: 'http_error', httpStatus: res.status };
      }

      const data = await res.json();
      const items = feed.extractItems(data);
      const uniqueCurrentIds = [];
      const currentSet = new Set();
      for (const item of items) {
        const id = feed.getItemId(item);
        if (id != null && !currentSet.has(id)) {
          currentSet.add(id);
          uniqueCurrentIds.push(id);
        }
      }

      const seenData = await safeStorageGet(storageLocal, feed.seenStorageKey);
      const rawSeen = seenData[feed.seenStorageKey];

      // First run: seed current baseline without firing a notification storm
      if (rawSeen === undefined || rawSeen === null) {
        const baseline = uniqueCurrentIds.slice(-feed.maxSeenIds);
        await safeStorageSet(storageLocal, { [feed.seenStorageKey]: baseline });
        return { status: 'seeded', count: baseline.length };
      }

      const previousSeen = Array.isArray(rawSeen) ? rawSeen : [rawSeen];
      const seenSet = new Set(previousSeen);
      const newItems = items.filter((item) => !seenSet.has(feed.getItemId(item)));
      if (newItems.length === 0) {
        return { status: 'unchanged', count: 0 };
      }

      const notificationId = feed.buildNotificationId(newItems, now);
      const notifOptions = feed.buildNotification(newItems, i18n);
      const targetUrl = feed.buildTargetUrl(newItems, client);

      await persistPendingUrl(notificationId, targetUrl);
      notificationsApi?.create?.(notificationId, notifOptions);

      // Keep active IDs freshest so long-lived items aren't evicted before stale ones
      const nextSeen = [
        ...previousSeen.filter((id) => !currentSet.has(id)),
        ...uniqueCurrentIds,
      ].slice(-feed.maxSeenIds);
      await safeStorageSet(storageLocal, { [feed.seenStorageKey]: nextSeen });

      return { status: 'notified', notificationId, count: newItems.length, targetUrl };
    } catch {
      return { status: 'error' };
    }
  }

  function registerAlarms(targetAlarmsApi = alarmsApi) {
    if (!targetAlarmsApi || typeof targetAlarmsApi.create !== 'function') return;
    for (const feed of feeds) {
      targetAlarmsApi.create(feed.alarmName, { periodInMinutes: feed.periodInMinutes });
    }
  }

  async function pollFeed(feedId) {
    const feed = feedsById.get(feedId);
    if (!feed) return { status: 'unknown_feed' };
    if (feed.mode === 'badge-count') {
      return pollBadgeFeed(feed);
    }
    return pollIdDiffFeed(feed);
  }

  async function handleAlarm(alarmOrName) {
    const name = typeof alarmOrName === 'string' ? alarmOrName : alarmOrName?.name;
    const feed = feedsByAlarm.get(name);
    if (!feed) return null;
    return pollFeed(feed.id);
  }

  async function pollAll() {
    return Promise.all(feeds.map((feed) => pollFeed(feed.id)));
  }

  function fallbackTargetUrl(notificationId) {
    if (typeof notificationId !== 'string') return null;
    if (notificationId.startsWith('bgm-news-')) {
      return client.bgmUrl(`/news/${notificationId.slice('bgm-news-'.length)}`);
    }
    if (notificationId.startsWith('bgm-friend-')) {
      return client.bgmUrl('/friends');
    }
    if (notificationId.startsWith('bgm-match-')) {
      return client.bgmUrl('/play');
    }
    if (notificationId.startsWith('bgm-play-invite-')) {
      return client.bgmUrl('/play');
    }
    if (notificationId.startsWith('bgm-game-')) {
      return client.gameUrl(notificationId.slice('bgm-game-'.length));
    }
    return null;
  }

  async function handleNotificationClick(notificationId) {
    let targetUrl = await consumePendingUrl(notificationId);
    if (!targetUrl) {
      await client?.getBaseUrl?.().catch(() => {});
      targetUrl = fallbackTargetUrl(notificationId);
    }
    if (!targetUrl) return { opened: false, url: null };

    await tabsApi?.create?.({ url: targetUrl });
    notificationsApi?.clear?.(notificationId);
    return { opened: true, url: targetUrl };
  }

  return {
    registerAlarms,
    handleAlarm,
    pollFeed,
    pollAll,
    handleNotificationClick,
  };
}

globalThis.POLL_FEEDS = POLL_FEEDS;
globalThis.createNotificationPoller = createNotificationPoller;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    POLL_FEEDS,
    MAX_PENDING_NOTIFICATION_URLS,
    PENDING_NOTIFICATION_URLS_KEY,
    createNotificationPoller,
  };
}
