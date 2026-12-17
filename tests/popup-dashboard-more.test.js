/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach, afterEach } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const {
  createPopupState,
  classifyTabUrl,
  detectSiteContext,
} = require('../src/popup/popup-state.js');
const { rateUrl, createDashboardMoreWorkflow } = require('../src/popup/dashboard-more.js');

const popupHtml = fs.readFileSync(path.resolve(__dirname, '../src/popup/popup.html'), 'utf8');
const enMessages = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../_locales/en/messages.json'), 'utf8')
);

function makeI18n() {
  return {
    getMessage(key, substitutions) {
      const entry = enMessages[key];
      if (!entry || typeof entry.message !== 'string') return '';
      const args = Array.isArray(substitutions)
        ? substitutions
        : substitutions != null
          ? [substitutions]
          : [];
      let out = entry.message;
      if (entry.placeholders) {
        for (const [name, def] of Object.entries(entry.placeholders)) {
          const resolved = (def.content || '').replace(/\$(\d+)/g, (_, n) => {
            const idx = parseInt(n, 10) - 1;
            return idx >= 0 && idx < args.length ? args[idx] : '';
          });
          out = out.split(`$${name}$`).join(resolved);
        }
      }
      return out.replace(/\$(\d+)/g, (_, n) => {
        const idx = parseInt(n, 10) - 1;
        return idx >= 0 && idx < args.length ? args[idx] : '';
      });
    },
  };
}

function createHarness({ initialState = {}, localStore = {}, userAgent, fetchImpl } = {}) {
  document.documentElement.innerHTML = popupHtml;

  const localData = { ...localStore };
  const createdTabs = [];
  const localeCalls = [];
  let optionsOpened = 0;

  const state = createPopupState(initialState);

  const bgmClient = createBgmClient({
    defaultBaseUrl: 'https://boardgamematcher.com',
    fetchImpl: async (url) => {
      if (fetchImpl) return fetchImpl(url);
      if (url.endsWith('/api/me')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 7,
            username: 'alice',
            display_name: 'Alice',
            preferred_language: 'fr',
          }),
        };
      }
      if (url.endsWith('/api/plays/summary')) {
        return { ok: true, status: 200, json: async () => ({ total_plays: 14, win_rate: 50 }) };
      }
      if (url.endsWith('/api/matches/new')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ matches: [{ username: 'bob' }, { username: 'carol' }, { username: 'dan' }] }),
        };
      }
      if (url.endsWith('/api/notifications/count')) {
        return { ok: true, status: 200, text: async () => '5' };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });

  const chromeApi = {
    i18n: makeI18n(),
    tabs: {
      create: (opts) => createdTabs.push(opts),
    },
    runtime: {
      getManifest: () => ({ version: '1.2.3' }),
      openOptionsPage: () => {
        optionsOpened += 1;
      },
    },
    storage: {
      local: {
        get: async (key) => (typeof key === 'string' ? { [key]: localData[key] } : { ...localData }),
        set: async (obj) => {
          Object.assign(localData, obj);
        },
      },
    },
  };

  const bgmI18n = {
    setLocale: async (locale) => {
      localeCalls.push(locale);
    },
  };

  const workflow = createDashboardMoreWorkflow({
    state,
    bgmClient,
    i18n: bgmI18n,
    doc: document,
    chromeApi,
    nav: userAgent ? { userAgent } : undefined,
  });

  return {
    state,
    workflow,
    localData,
    createdTabs,
    localeCalls,
    getOptionsOpened: () => optionsOpened,
  };
}

describe('rateUrl (src/popup/dashboard-more.js)', () => {
  test('returns Firefox AMO URL for Firefox UA', () => {
    expect(rateUrl('Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0')).toBe(
      'https://addons.mozilla.org/firefox/addon/bgm-toolbox/'
    );
  });

  test('returns Edge addons URL for Edge UA', () => {
    expect(
      rateUrl(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36 Edg/120.0'
      )
    ).toBe('https://microsoftedge.microsoft.com/addons/detail/bgm-toolbox/');
  });

  test('returns Chrome Web Store URL for Chrome and unknown UAs', () => {
    expect(
      rateUrl('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36')
    ).toBe('https://chromewebstore.google.com/detail/bgm-toolbox/');
    expect(rateUrl('SomeBrowser/1.0')).toBe('https://chromewebstore.google.com/detail/bgm-toolbox/');
  });
});

describe('popup-state & detectSiteContext (src/popup/popup-state.js)', () => {
  test('encapsulates state snapshots, subscriptions, and non-empty collection types', () => {
    const state = createPopupState();
    const events = [];
    const unsub = state.subscribe((next) => events.push(next));

    state.setUser({ id: 1, username: 'alice' });
    state.setSelectedTypes(['own', 'played']);
    // Empty/invalid selection is ignored (keeps >= 1 type)
    state.setSelectedTypes([]);

    expect(state.getUser()).toEqual({ id: 1, username: 'alice' });
    expect(state.getSelectedTypes()).toEqual(['own', 'played']);
    expect(events).toHaveLength(2);

    unsub();
    state.setUser(null);
    expect(events).toHaveLength(2);
  });

  test('classifies BGG game URLs (with page title), play sites, shops, and neutral tabs', async () => {
    expect(classifyTabUrl('https://boardgamearena.com/player?id=1')).toMatchObject({
      context: 'bga',
    });
    expect(classifyTabUrl('https://www.yucata.de/en/GameHistory')).toMatchObject({
      context: 'yucata',
    });

    const state = createPopupState();
    await detectSiteContext({
      state,
      tabsApi: {
        query: async () => [
          { id: 9, url: 'https://boardgamegeek.com/boardgame/266192/wingspan' },
        ],
      },
      scriptingApi: {
        executeScript: async () => [{ result: 'Wingspan | Board Game | BoardGameGeek' }],
      },
    });
    expect(state.getState()).toMatchObject({
      siteContext: 'bgg-game',
      bggGameName: 'Wingspan',
      bggGameAutoSelect: true,
    });

    await detectSiteContext({
      state,
      tabsApi: { query: async () => [{ id: 10, url: 'https://www.knapix.com/list' }] },
      runtimeApi: {
        sendMessage: (_msg, cb) => cb({ supported: true, pattern: { name: 'Knapix' } }),
      },
    });
    expect(state.getState()).toMatchObject({
      siteContext: 'shop',
      domain: 'www.knapix.com',
      matchedPattern: { name: 'Knapix' },
      bggGameAutoSelect: false,
    });
  });
});

describe('dashboard-more workflow (src/popup/dashboard-more.js)', () => {
  let activeWorkflow = null;

  beforeEach(() => {
    activeWorkflow = null;
  });

  afterEach(() => {
    activeWorkflow?.destroy();
    jest.useRealTimers();
  });

  test('checkAuth syncs user, bgmI18n.setLocale(preferred_language), unread banner, and dashboard', async () => {
    const h = createHarness({
      localStore: { unreadMessages: { count: 3, senders: ['Bob', 'Carol', 'Dan'] } },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();

    await h.workflow.checkAuth();
    await new Promise((r) => setTimeout(r, 0));

    expect(h.state.getUser()).toMatchObject({ username: 'alice', preferred_language: 'fr' });
    expect(h.localeCalls).toEqual(['fr']);

    // Header avatar
    const avatar = document.getElementById('user-avatar');
    expect(avatar.style.display).toBe('');
    expect(avatar.textContent).toBe('A');
    expect(avatar.dataset.profileUrl).toBe(
      'https://boardgamematcher.com/u/alice?utm_source=extension&utm_medium=companion&utm_content=profile'
    );

    // Unread banner
    const banner = document.getElementById('msg-banner');
    expect(banner.style.display).toBe('');
    expect(document.getElementById('msg-banner-text').textContent).toContain('Bob, Carol');

    // Dashboard rows + quick links
    expect(document.getElementById('dash-logged-in').style.display).toBe('');
    expect(document.getElementById('dash-logged-out').style.display).toBe('none');
    expect(document.getElementById('dash-messages-badge').textContent).toBe('3');
    expect(document.getElementById('dash-matches-badge').textContent).toBe('3');
    expect(document.getElementById('dash-matches-sub').textContent).toBe('bob, carol +1');
    expect(document.getElementById('dash-notifs-badge').textContent).toBe('5');
    expect(document.getElementById('dash-link-want-to-play').dataset.href).toContain(
      '/collections/me/want-to-play'
    );
    expect(document.getElementById('bgaStatsRow').style.display).toBe('');
    expect(document.getElementById('bgaStatText').textContent).toContain('14');
  });

  test('checkAuth on 401 clears locale override and renders logged-out dashboard + BGA teaser', async () => {
    const h = createHarness({
      fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    });
    activeWorkflow = h.workflow;
    h.workflow.init();

    await h.workflow.checkAuth();

    expect(h.state.getUser()).toBeNull();
    expect(h.localeCalls).toEqual([null]);
    expect(document.getElementById('user-avatar').style.display).toBe('none');
    expect(document.getElementById('msg-banner').style.display).toBe('none');
    expect(document.getElementById('dash-logged-out').style.display).toBe('');
    expect(document.getElementById('bgaTeaserRow').style.display).toBe('');
  });

  test('toggles dark <-> light theme and persists selection to storage.local', async () => {
    const h = createHarness({ localStore: { theme: 'light' } });
    activeWorkflow = h.workflow;
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    expect(document.body.classList.contains('light')).toBe(true);

    document.getElementById('theme-toggle-btn').click();
    expect(document.body.classList.contains('light')).toBe(false);
    expect(h.localData.theme).toBe('dark');
  });

  test('More tab actions: Import plays switches tab & flashes strip-play; Rate opens UA store URL; Settings opens options', () => {
    jest.useFakeTimers();
    const h = createHarness({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0',
    });
    activeWorkflow = h.workflow;
    h.workflow.init();

    expect(document.getElementById('more-version').textContent).toBe(
      'BGM Companion v1.2.3 · open source'
    );

    // Switch to More tab first
    document.getElementById('bn-more').click();
    expect(document.getElementById('tab-more').classList.contains('active')).toBe(true);

    // Import plays -> switches to extract tab and flashes #strip-play
    document.getElementById('more-import-plays-btn').click();
    expect(document.getElementById('tab-extract').classList.contains('active')).toBe(true);

    jest.advanceTimersByTime(50);
    const stripPlay = document.getElementById('strip-play');
    expect(stripPlay.classList.contains('flash-highlight')).toBe(true);

    jest.advanceTimersByTime(1600);
    expect(stripPlay.classList.contains('flash-highlight')).toBe(false);

    // Rate extension -> Firefox AMO URL
    document.getElementById('more-rate-btn').click();
    // What's new -> release tag URL
    document.getElementById('more-whats-new-btn').click();
    expect(h.createdTabs).toEqual([
      { url: 'https://addons.mozilla.org/firefox/addon/bgm-toolbox/' },
      {
        url: 'https://boardgamematcher.com/news?tag=extension-release&utm_source=extension&utm_medium=companion&utm_content=extension-whatsnew',
      },
    ]);

    // Settings
    document.getElementById('settings-more-btn').click();
    expect(h.getOptionsOpened()).toBe(1);
  });

  test('More tab DOM exposes all expected action controls', () => {
    createHarness();
    const tab = document.getElementById('tab-more');
    expect(tab).not.toBeNull();
    for (const id of [
      'more-import-plays-btn',
      'more-suggest-site-btn',
      'more-rate-btn',
      'more-whats-new-btn',
      'more-feedback-btn',
      'more-help-btn',
      'settings-more-btn',
      'more-privacy-btn',
    ]) {
      expect(tab.querySelector(`#${id}`)).not.toBeNull();
    }
    expect(document.getElementById('more-rate-btn').tagName.toLowerCase()).toBe('button');
    expect(document.getElementById('more-whats-new-btn').tagName.toLowerCase()).toBe('button');
  });
});
