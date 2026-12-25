const { describe, test, expect } = require('@jest/globals');
const { createBgmClient } = require('../src/lib/bgm-client.js');
const {
  POLL_FEEDS,
  MAX_PENDING_NOTIFICATION_URLS,
  PENDING_NOTIFICATION_URLS_KEY,
  createNotificationPoller,
} = require('../src/background/notification-poller.js');

function createStorageAreaMock(initial = {}) {
  const store = { ...initial };
  return {
    store,
    api: {
      get: async (key) => {
        if (typeof key === 'string') {
          return key in store ? { [key]: store[key] } : {};
        }
        return { ...store };
      },
      set: async (obj) => {
        Object.assign(store, obj);
      },
      remove: async (key) => {
        delete store[key];
      },
    },
  };
}

function createHarness({
  localInit = {},
  sessionInit = {},
  handlers = {},
  nowStart = 10_000,
} = {}) {
  let clock = nowStart;
  const local = createStorageAreaMock(localInit);
  const session = createStorageAreaMock(sessionInit);
  const createdNotifications = [];
  const clearedNotifications = [];
  const createdTabs = [];
  const badgeCalls = [];
  const apiCalls = [];

  const bgmClient = createBgmClient({
    storageLocal: local.api,
    fetchImpl: async (url) => {
      apiCalls.push(url);
      const path = new URL(url).pathname;
      const handler = handlers[path];
      if (!handler) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      const res = await handler(url);
      return {
        ok: (res.status ?? 200) >= 200 && (res.status ?? 200) < 300,
        status: res.status ?? 200,
        json: async () => res.body,
      };
    },
  });

  const poller = createNotificationPoller({
    bgmClient,
    storageLocal: local.api,
    storageSession: session.api,
    now: () => clock,
    notificationsApi: {
      create: (id, opts) => {
        createdNotifications.push({ id, opts });
      },
      clear: (id) => {
        clearedNotifications.push(id);
      },
    },
    actionApi: {
      setBadgeText: (arg) => badgeCalls.push({ fn: 'setBadgeText', arg }),
      setBadgeBackgroundColor: (arg) => badgeCalls.push({ fn: 'setBadgeBackgroundColor', arg }),
    },
    tabsApi: {
      create: async (arg) => {
        createdTabs.push(arg);
        return { id: createdTabs.length };
      },
    },
    i18nApi: {
      getMessage: (key, subs = []) => (subs.length ? `${key}:${subs.join('|')}` : key),
    },
  });

  return {
    poller,
    bgmClient,
    local,
    session,
    createdNotifications,
    clearedNotifications,
    createdTabs,
    badgeCalls,
    apiCalls,
    advanceTime: (ms) => {
      clock += ms;
    },
  };
}

describe('NotificationPoller', () => {
  test('POLL_FEEDS declares all 5 feeds and registerAlarms/handleAlarm dispatch cleanly', async () => {
    expect(POLL_FEEDS.map((f) => f.id)).toEqual([
      'news',
      'friendRequests',
      'newMatches',
      'playInvitations',
      'unreadMessages',
    ]);

    const alarms = [];
    const h = createHarness({
      handlers: {
        '/api/news/latest': () => ({ body: { id: 1, slug: 'a', title: 'Hello' } }),
      },
    });

    h.poller.registerAlarms({
      create: (name, opts) => alarms.push({ name, ...opts }),
    });
    expect(alarms).toEqual([
      { name: 'bgm-news-poll', periodInMinutes: 60 },
      { name: 'bgm-friend-req-poll', periodInMinutes: 5 },
      { name: 'bgm-match-poll', periodInMinutes: 60 },
      { name: 'bgm-play-invite-poll', periodInMinutes: 5 },
      { name: 'bgm-messages-poll', periodInMinutes: 1 },
    ]);

    const res = await h.poller.handleAlarm('bgm-news-poll');
    expect(res.status).toBe('seeded');
    expect(await h.poller.handleAlarm('unknown-alarm')).toBeNull();
    expect(await h.poller.handleAlarm('bgm-session-invite-poll')).toBeNull();
  });

  test('first-run baseline seeding emits 0 notifications across all id-diff feeds and fires on new items', async () => {
    let newsVersion = 1;
    let reqList = [{ id: 10, username: 'alice' }];
    let matchList = [{ user_id: 20, username: 'bob', score: 92 }];

    const h = createHarness({
      handlers: {
        '/api/news/latest': () => ({
          body:
            newsVersion === 1
              ? { id: 1, slug: 'welcome', title: 'Welcome' }
              : { id: 2, slug: 'release-notes', title: 'Big Release' },
        }),
        '/api/friends/pending-summary': () => ({ body: { requests: reqList } }),
        '/api/matches/new': () => ({ body: { matches: matchList } }),
        '/api/messages/unread-summary': () => ({ body: { count: 0, senders: [] } }),
      },
    });

    // First run on install: seeds baselines, 0 notifications fired
    await h.poller.pollAll();
    expect(h.createdNotifications).toHaveLength(0);
    expect(h.local.store.lastSeenNewsId).toEqual([1]);
    expect(h.local.store.notifiedFriendReqIds).toEqual([10]);
    expect(h.local.store.notifiedMatchIds).toEqual([20]);

    // Second run with no changes: still 0 notifications
    await h.poller.pollAll();
    expect(h.createdNotifications).toHaveLength(0);

    // New items arrive on all 3 id-diff feeds
    newsVersion = 2;
    reqList = [
      { id: 10, username: 'alice' },
      { id: 11, username: 'dave' },
      { id: 12, username: 'eve' },
    ];
    matchList = [
      { user_id: 20, username: 'bob', score: 92 },
      { user_id: 21, username: 'frank', score: 88 },
    ];

    await h.poller.pollAll();
    expect(h.createdNotifications).toHaveLength(3);
    expect(h.createdNotifications.map((n) => n.opts.message)).toEqual([
      'Big Release',
      'notifFriendReqTwo:dave|eve',
      'notifMatchOne:frank|88',
    ]);
  });

  test('does not seed baseline on HTTP 401 so post-login poll still avoids notification storm', async () => {
    let authed = false;
    const h = createHarness({
      handlers: {
        '/api/matches/new': () =>
          authed
            ? { body: { matches: [{ user_id: 55, username: 'zoe', score: 95 }] } }
            : { status: 401, body: {} },
      },
    });

    await h.poller.pollFeed('newMatches');
    expect(h.local.store.notifiedMatchIds).toBeUndefined();
    expect(h.createdNotifications).toHaveLength(0);

    authed = true;
    await h.poller.pollFeed('newMatches');
    expect(h.local.store.notifiedMatchIds).toEqual([55]);
    expect(h.createdNotifications).toHaveLength(0);
  });

  test('evicts oldest seen IDs once maxSeenIds cap is exceeded', async () => {
    const initialIds = Array.from({ length: 100 }, (_, i) => i + 1);
    const h = createHarness({
      localInit: { notifiedFriendReqIds: initialIds },
      handlers: {
        '/api/friends/pending-summary': () => ({
          body: { requests: [{ id: 101, username: 'newcomer' }] },
        }),
      },
    });

    await h.poller.pollFeed('friendRequests');
    expect(h.createdNotifications).toHaveLength(1);
    expect(h.local.store.notifiedFriendReqIds).toHaveLength(100);
    expect(h.local.store.notifiedFriendReqIds[0]).toBe(2);
    expect(h.local.store.notifiedFriendReqIds[99]).toBe(101);
  });

  test('skips network when notification toggle is disabled and clears unread badge when disabled or empty', async () => {
    const h = createHarness({
      localInit: {
        newsNotifEnabled: false,
        msgBadgeEnabled: false,
        unreadMessages: { count: 3, senders: ['alice'] },
      },
      handlers: {
        '/api/news/latest': () => ({ body: { id: 9, slug: 'x', title: 'Should not fetch' } }),
        '/api/messages/unread-summary': () => ({ body: { count: 5, senders: ['bob'] } }),
      },
    });

    await h.poller.pollFeed('news');
    await h.poller.pollFeed('unreadMessages');

    expect(h.apiCalls).toHaveLength(0);
    expect(h.createdNotifications).toHaveLength(0);
    expect(h.local.store.unreadMessages).toBeUndefined();
    expect(h.badgeCalls).toEqual([{ fn: 'setBadgeText', arg: { text: '' } }]);
  });

  test('updates unreadMessages badge text, background color, and storage, and clears on zero/error', async () => {
    let summaryResponse = { body: { count: 4, senders: ['alice', 'bob'] } };
    const h = createHarness({
      handlers: {
        '/api/messages/unread-summary': () => summaryResponse,
      },
    });

    await h.poller.pollFeed('unreadMessages');
    expect(h.badgeCalls).toEqual([
      { fn: 'setBadgeText', arg: { text: '4' } },
      { fn: 'setBadgeBackgroundColor', arg: { color: '#f5a623' } },
    ]);
    expect(h.local.store.unreadMessages).toEqual({ count: 4, senders: ['alice', 'bob'] });

    summaryResponse = { body: { count: 0, senders: [] } };
    await h.poller.pollFeed('unreadMessages');
    expect(h.badgeCalls.at(-1)).toEqual({ fn: 'setBadgeText', arg: { text: '' } });
    expect(h.local.store.unreadMessages).toBeUndefined();
  });

  test('recovers notification click destination from storage.session after simulated MV3 worker restart', async () => {
    let newsItem = { id: 1, slug: 'old-news', title: 'Old' };
    const h = createHarness({
      localInit: {
        apiUrl: 'https://staging.boardgamematcher.com',
        lastSeenNewsId: [1],
      },
      handlers: {
        '/api/news/latest': () => ({ body: newsItem }),
      },
    });

    newsItem = { id: 2, slug: 'solo-mode-launch', title: 'Solo Mode Launch' };
    await h.poller.pollFeed('news');

    expect(h.createdNotifications).toHaveLength(1);
    const notifId = h.createdNotifications[0].id;
    expect(h.session.store[PENDING_NOTIFICATION_URLS_KEY][notifId]).toBe(
      'https://staging.boardgamematcher.com/news/solo-mode-launch'
    );

    // Simulate MV3 worker suspension & cold restart: brand-new poller instance
    // with empty in-memory Map, sharing only storage.session and tabs/notifications APIs
    const restartedTabs = [];
    const restartedCleared = [];
    const pollerAfterRestart = createNotificationPoller({
      bgmClient: createBgmClient({ fetchImpl: async () => ({ ok: true, json: async () => ({}) }) }),
      storageLocal: h.local.api,
      storageSession: h.session.api,
      tabsApi: {
        create: async (arg) => {
          restartedTabs.push(arg);
          return { id: 99 };
        },
      },
      notificationsApi: {
        clear: (id) => restartedCleared.push(id),
      },
    });

    const clickRes = await pollerAfterRestart.handleNotificationClick(notifId);
    expect(clickRes).toEqual({
      opened: true,
      url: 'https://staging.boardgamematcher.com/news/solo-mode-launch',
    });
    expect(restartedTabs).toEqual([
      { url: 'https://staging.boardgamematcher.com/news/solo-mode-launch' },
    ]);
    expect(restartedCleared).toEqual([notifId]);
    expect(h.session.store[PENDING_NOTIFICATION_URLS_KEY][notifId]).toBeUndefined();
  });

  test('caps pendingNotificationUrls in storage.session to 50 most recent entries', async () => {
    let currentNews = { id: 0, slug: 'seed', title: 'Seed' };
    const h = createHarness({
      localInit: { lastSeenNewsId: [0] },
      handlers: {
        '/api/news/latest': () => ({ body: currentNews }),
      },
    });

    for (let i = 1; i <= MAX_PENDING_NOTIFICATION_URLS + 5; i += 1) {
      currentNews = { id: i, slug: `item-${i}`, title: `Item ${i}` };
      await h.poller.pollFeed('news');
    }

    const keys = Object.keys(h.session.store[PENDING_NOTIFICATION_URLS_KEY]);
    expect(keys).toHaveLength(MAX_PENDING_NOTIFICATION_URLS);
    expect(keys[0]).toBe('bgm-news-item-6');
    expect(keys[49]).toBe(`bgm-news-item-${MAX_PENDING_NOTIFICATION_URLS + 5}`);
  });

  test('gates newMatches notifications on score >= 70 or (score >= 55 && confidence === high) and ignores cold start / null score', async () => {
    let payload = {
      is_cold_start: false,
      matches: [{ user_id: 1, username: 'seed_user', score: 85, confidence: 'high' }],
    };

    const h = createHarness({
      handlers: {
        '/api/matches/new': () => ({ body: payload }),
      },
    });

    // Seed baseline
    await h.poller.pollFeed('newMatches');
    expect(h.createdNotifications).toHaveLength(0);

    // Non-qualifying candidates: null score, cold_start item, score < 55 with high confidence,
    // score 69 with moderate confidence, score 65 without confidence
    payload = {
      is_cold_start: false,
      matches: [
        { user_id: 1, username: 'seed_user', score: 85, confidence: 'high' },
        { user_id: 2, username: 'no_score', score: null, confidence: null },
        { user_id: 3, username: 'cold_item', score: 88, confidence: 'high', cold_start: true },
        { user_id: 4, username: 'too_low_high', score: 54, confidence: 'high' },
        { user_id: 5, username: 'border_mod', score: 69, confidence: 'moderate' },
        { user_id: 6, username: 'border_unknown', score: 65 },
      ],
    };
    const res1 = await h.poller.pollFeed('newMatches');
    expect(res1.status).toBe('unchanged');
    expect(h.createdNotifications).toHaveLength(0);

    // Viewer-level is_cold_start suppresses even high-score items
    payload = {
      is_cold_start: true,
      matches: [{ user_id: 7, username: 'blocked_by_viewer_cold', score: 92, confidence: 'high' }],
    };
    await h.poller.pollFeed('newMatches');
    expect(h.createdNotifications).toHaveLength(0);

    // Qualifying: border_mod rises to high confidence (55 <= 69) AND new user with score 70 moderate
    payload = {
      is_cold_start: false,
      matches: [
        { user_id: 1, username: 'seed_user', score: 85, confidence: 'high' },
        { user_id: 5, username: 'border_mod', score: 62, confidence: 'high' },
        { user_id: 8, username: 'exact_70_mod', score: 70, confidence: 'moderate' },
      ],
    };
    await h.poller.pollFeed('newMatches');
    expect(h.createdNotifications).toHaveLength(1);
    expect(h.createdNotifications[0].opts.message).toBe('notifMatchMany:border_mod|1');

    // Exact 55 with high confidence triggers notification
    payload = {
      is_cold_start: false,
      matches: [
        { user_id: 1, username: 'seed_user', score: 85, confidence: 'high' },
        { user_id: 9, username: 'exact_55_high', score: 55, confidence: 'high' },
      ],
    };
    await h.poller.pollFeed('newMatches');
    expect(h.createdNotifications).toHaveLength(2);
    expect(h.createdNotifications[1].opts.message).toBe('notifMatchOne:exact_55_high|55');

    // Single moderate >= 70 formats with ~ prefix
    payload = {
      is_cold_start: false,
      matches: [
        { user_id: 1, username: 'seed_user', score: 85, confidence: 'high' },
        { user_id: 10, username: 'mod_75', score: 75, confidence: 'moderate' },
      ],
    };
    await h.poller.pollFeed('newMatches');
    expect(h.createdNotifications).toHaveLength(3);
    expect(h.createdNotifications[2].opts.message).toBe('notifMatchOne:mod_75|~75');
  });

  test('playInvitations feed seeds baseline, notifies incoming & shared table links, respects toggles, and opens /play', async () => {
    let payload = {
      incoming: [{ id: 'inv-1', sender_display_name: 'Camille', boardgame_name: 'Azul' }],
      outgoing: [],
      accepted: [{ id: 'inv-2', sender_display_name: 'Lucas', boardgame_name: 'Wingspan', table_url: null, table_shared_at: null }],
    };

    const h = createHarness({
      handlers: {
        '/api/play-invitations': () => ({ body: payload }),
      },
    });

    // 1. First run: baseline seeding (0 notifications)
    const seedRes = await h.poller.pollFeed('playInvitations');
    expect(seedRes.status).toBe('seeded');
    expect(h.createdNotifications).toHaveLength(0);
    expect(h.local.store.notifiedPlayInviteIds).toEqual(['inv:inv-1']);

    // 2. New incoming invitation arrives
    payload = {
      ...payload,
      incoming: [
        ...payload.incoming,
        { id: 'inv-3', sender_display_name: 'Alice', boardgame_name: "Can't Stop" },
      ],
    };
    const res1 = await h.poller.pollFeed('playInvitations');
    expect(res1.status).toBe('notified');
    expect(h.createdNotifications).toHaveLength(1);
    expect(h.createdNotifications[0].opts.title).toBe('notifPlayInviteTitle');
    expect(h.createdNotifications[0].opts.message).toBe("notifPlayInviteOne:Alice|Can't Stop");

    // Click routes to /play
    const click1 = await h.poller.handleNotificationClick(h.createdNotifications[0].id);
    expect(click1).toEqual({ opened: true, url: 'https://boardgamematcher.com/play' });

    // 3. Table link shared on accepted invitation
    h.advanceTime(1000);
    payload = {
      ...payload,
      accepted: [
        {
          id: 'inv-2',
          sender_display_name: 'Lucas',
          boardgame_name: 'Wingspan',
          table_url: 'https://bga.li/t/48291042',
          table_shared_at: '2026-12-25T21:00:00Z',
        },
      ],
    };
    const res2 = await h.poller.pollFeed('playInvitations');
    expect(res2.status).toBe('notified');
    expect(h.createdNotifications).toHaveLength(2);
    expect(h.createdNotifications[1].opts.message).toBe('notifPlayInviteTableShared:Wingspan');

    // 4. Toggle off skips network
    h.local.store.playInviteNotifEnabled = false;
    const callsBefore = h.apiCalls.length;
    const resOff = await h.poller.pollFeed('playInvitations');
    expect(resOff.status).toBe('disabled');
    expect(h.apiCalls.length).toBe(callsBefore);

    // 5. Master switch chromeNotificationsEnabled=false also disables polling
    h.local.store.playInviteNotifEnabled = true;
    h.local.store.chromeNotificationsEnabled = false;
    const resMasterOff = await h.poller.pollFeed('playInvitations');
    expect(resMasterOff.status).toBe('disabled');
    expect(h.apiCalls.length).toBe(callsBefore);

    // 6. Dead bgm-session- fallback removed; bgm-play-invite- fallback opens /play
    const deadClick = await h.poller.handleNotificationClick('bgm-session-abc_1');
    expect(deadClick).toEqual({ opened: false, url: null });
    const fallbackClick = await h.poller.handleNotificationClick('bgm-play-invite-99999');
    expect(fallbackClick).toEqual({ opened: true, url: 'https://boardgamematcher.com/play' });
  });
});
