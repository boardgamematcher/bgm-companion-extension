/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach, afterEach } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const {
  PLAY_SITE_CONTEXTS,
  createPopupState,
  classifyTabUrl,
  detectSiteContext,
  resolveInitialPopupTab,
} = require('../src/popup/popup-state.js');
const { createDashboardMoreWorkflow } = require('../src/popup/dashboard-more.js');

const popupHtml = fs.readFileSync(path.resolve(__dirname, '../src/popup/popup.html'), 'utf8');
const enMessages = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../_locales/en/messages.json'), 'utf8')
);

function makeI18n(getMessages = () => enMessages) {
  return {
    getMessage(key, substitutions) {
      const messages = typeof getMessages === 'function' ? getMessages() : getMessages;
      const entry = messages[key];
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

function createHarness({ initialState = {}, localStore = {}, fetchImpl } = {}) {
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
          json: async () => ({
            matches: [{ username: 'bob' }, { username: 'carol' }, { username: 'dan' }],
          }),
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
        get: async (key) =>
          typeof key === 'string' ? { [key]: localData[key] } : { ...localData },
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
        query: async () => [{ id: 9, url: 'https://boardgamegeek.com/boardgame/266192/wingspan' }],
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

  test('resolveInitialPopupTab opens Import for all PLAY_SITE_CONTEXTS and preserves Discover/Dashboard defaults elsewhere (BGM-1551, BGM-2007)', () => {
    for (const siteContext of PLAY_SITE_CONTEXTS) {
      expect(resolveInitialPopupTab({ siteContext, user: { id: 1 } })).toBe('extract');
      expect(resolveInitialPopupTab({ siteContext, user: null })).toBe('extract');
    }
    expect(resolveInitialPopupTab({ siteContext: 'bgg', user: { id: 1 } })).toBe('extract');
    expect(resolveInitialPopupTab({ siteContext: 'tabletopia', user: null })).toBe('extract');
    expect(resolveInitialPopupTab({ siteContext: 'bgg-game', user: { id: 1 } })).toBe('discover');
    expect(resolveInitialPopupTab({ siteContext: 'bgg-game', user: null })).toBe('dashboard');
    expect(resolveInitialPopupTab({ siteContext: 'neutral', user: { id: 1 } })).toBe('discover');
    expect(resolveInitialPopupTab({ siteContext: 'neutral', user: null })).toBe('dashboard');
    expect(resolveInitialPopupTab({ siteContext: 'shop', user: { id: 1 } })).toBe('discover');
    expect(resolveInitialPopupTab()).toBe('dashboard');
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
    expect(document.getElementById('dash-link-plays').dataset.href).toBe(
      'https://boardgamematcher.com/u/alice?tab=diary&utm_source=extension&utm_medium=companion&utm_content=dash-plays'
    );
    expect(document.getElementById('dash-link-plays').classList.contains('platform-chip')).toBe(
      true
    );
    expect(document.getElementById('dash-import-sub').textContent).toContain('14');
    expect(document.querySelectorAll('.dash-links-grid .dash-link-card')).toHaveLength(4);
    expect(document.getElementById('bgaStatsRow').style.display).toBe('');
    expect(document.getElementById('bgaStatText').textContent).toContain('14');
    expect(document.getElementById('bgaPlaysLink').href).toBe(
      'https://boardgamematcher.com/u/alice?tab=diary&utm_source=extension&utm_medium=companion&utm_content=bga-plays-history'
    );
    expect(document.getElementById('extract-signin-card').style.display).toBe('none');

    // External footer, BGA plays, and 1-click platform links open via chrome.tabs.create
    document.querySelector('.ext-footer-link').click();
    document.getElementById('bgaPlaysLink').click();
    document.getElementById('dash-link-plays').click();
    document.getElementById('dash-import-bga-btn').click();
    document.getElementById('dash-chip-bgg').click();
    document.getElementById('dash-chip-yucata').click();
    document.getElementById('dash-chip-tabletopia').click();
    document.getElementById('extract-chip-tabletopia').click();
    document.getElementById('strip-shop-browse-link').click();
    expect(h.createdTabs).toEqual([
      { url: 'https://boardgamematcher.com/contact?subject=%5BCompanion%5D+Site+Request' },
      {
        url: 'https://boardgamematcher.com/u/alice?tab=diary&utm_source=extension&utm_medium=companion&utm_content=bga-plays-history',
      },
      {
        url: 'https://boardgamematcher.com/u/alice?tab=diary&utm_source=extension&utm_medium=companion&utm_content=dash-plays',
      },
      { url: 'https://boardgamearena.com/player' },
      { url: 'https://boardgamegeek.com/' },
      { url: 'https://www.yucata.de/en' },
      { url: 'https://tabletopia.com/' },
      { url: 'https://tabletopia.com/' },
      {
        url: 'https://boardgamematcher.com/companion?utm_source=extension&utm_medium=companion&utm_content=shop-list',
      },
    ]);
  });

  test('defaults to Dashboard on neutral tab and auto-switches to Extract on shop/play sites', () => {
    const h = createHarness();
    activeWorkflow = h.workflow;
    h.workflow.init();

    // Neutral tab -> Dashboard active by default; display mode strip hidden
    expect(document.getElementById('tab-dashboard').classList.contains('active')).toBe(true);
    expect(document.getElementById('bn-dashboard').classList.contains('active')).toBe(true);
    expect(document.getElementById('strip-display-mode').style.display).toBe('none');
    expect(document.getElementById('display-mode-hint').style.display).toBe('none');
    expect(document.getElementById('extract-open-bga-btn').style.display).toBe('');
    expect(document.getElementById('extract-platform-chips').style.display).toBe('');

    // Compatible shop -> switches to Extract and shows display mode strip
    h.state.setSiteContext({ context: 'shop', domain: 'www.philibertnet.com' });
    expect(document.getElementById('tab-extract').classList.contains('active')).toBe(true);
    expect(document.getElementById('strip-display-mode').style.display).toBe('');

    // Play site (BGA) -> stays on Extract, hides display mode strip and neutral BGA opener
    h.state.setSiteContext({ context: 'bga', domain: 'boardgamearena.com' });
    expect(document.getElementById('tab-extract').classList.contains('active')).toBe(true);
    expect(document.getElementById('strip-display-mode').style.display).toBe('none');
    expect(document.getElementById('extract-open-bga-btn').style.display).toBe('none');
    expect(document.getElementById('extract-platform-chips').style.display).toBe('none');

    // Back to neutral -> switches back to Dashboard
    h.state.setSiteContext({ context: 'neutral', domain: 'example.com' });
    expect(document.getElementById('tab-dashboard').classList.contains('active')).toBe(true);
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

    const signinCard = document.getElementById('extract-signin-card');
    expect(signinCard).not.toBeNull();
    expect(signinCard.style.display).toBe('');
    expect(signinCard.textContent).toMatch(/collection|rating/i);

    document.getElementById('extract-signin-btn').click();
    document.getElementById('extract-signup-link').click();
    document.getElementById('dash-out-chip-tabletopia').click();
    expect(h.createdTabs).toEqual([
      {
        url: 'https://boardgamematcher.com/auth/login?utm_source=extension&utm_medium=companion&utm_content=auth-login',
      },
      {
        url: 'https://boardgamematcher.com/auth/register?utm_source=extension&utm_medium=companion&utm_content=auth-signup',
      },
      { url: 'https://tabletopia.com/' },
    ]);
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

  test('More tab actions: Import plays switches tab & flashes strip-play; Settings opens options', () => {
    jest.useFakeTimers();
    const h = createHarness({});
    activeWorkflow = h.workflow;
    h.workflow.init();

    expect(document.getElementById('more-version').textContent).toBe(
      'BGM Companion v1.2.3 · open source'
    );

    // Direction A removed #bn-more from bottom nav (4 pillar tabs only)
    expect(document.getElementById('bn-more')).toBeNull();

    // Import plays -> switches to extract tab and flashes #strip-play
    document.getElementById('more-import-plays-btn').click();
    expect(document.getElementById('tab-extract').classList.contains('active')).toBe(true);

    jest.advanceTimersByTime(50);
    const stripPlay = document.getElementById('strip-play');
    expect(stripPlay.classList.contains('flash-highlight')).toBe(true);

    jest.advanceTimersByTime(1600);
    expect(stripPlay.classList.contains('flash-highlight')).toBe(false);

    // Settings
    document.getElementById('settings-more-btn').click();
    expect(h.getOptionsOpened()).toBe(1);
  });

  test('display mode strip shows on shop tabs with first-use hint, switches badge <-> inline, and persists dismissal', async () => {
    const h = createHarness({ initialState: { siteContext: 'shop' } });
    activeWorkflow = h.workflow;
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    const strip = document.getElementById('strip-display-mode');
    const badgeBtn = document.getElementById('display-mode-badge');
    const inlineBtn = document.getElementById('display-mode-inline');
    const hint = document.getElementById('display-mode-hint');
    const sub = document.getElementById('display-mode-sub');

    expect(strip.style.display).toBe('');
    expect(badgeBtn.classList.contains('active')).toBe(true);
    expect(badgeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(inlineBtn.classList.contains('active')).toBe(false);
    expect(hint.style.display).toBe('');
    expect(sub.textContent).toContain('hover');

    // Switching to inline persists mode + dismisses first-use hint
    inlineBtn.click();
    expect(h.localData.catalogDisplayMode).toBe('inline');
    expect(h.localData.bgmDisplayModeHintDismissed).toBe(true);
    expect(inlineBtn.classList.contains('active')).toBe(true);
    expect(inlineBtn.getAttribute('aria-pressed')).toBe('true');
    expect(badgeBtn.classList.contains('active')).toBe(false);
    expect(hint.style.display).toBe('none');
    expect(sub.textContent).toContain('See more');

    // Switching back to badge persists mode
    badgeBtn.click();
    expect(h.localData.catalogDisplayMode).toBe('badge');
    expect(badgeBtn.classList.contains('active')).toBe(true);

    // Reopening on shop tab with hint already dismissed keeps hint hidden and loads stored mode
    const h2 = createHarness({
      initialState: { siteContext: 'shop' },
      localStore: { catalogDisplayMode: 'inline', bgmDisplayModeHintDismissed: true },
    });
    activeWorkflow = h2.workflow;
    h2.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    expect(document.getElementById('display-mode-inline').classList.contains('active')).toBe(true);
    expect(document.getElementById('display-mode-hint').style.display).toBe('none');
  });

  test('dismissing first-use display mode hint hides it and persists bgmDisplayModeHintDismissed', async () => {
    const h = createHarness({ initialState: { siteContext: 'shop' } });
    activeWorkflow = h.workflow;
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    const hint = document.getElementById('display-mode-hint');
    expect(hint.style.display).toBe('');

    document.getElementById('display-mode-hint-dismiss').click();
    expect(hint.style.display).toBe('none');
    expect(h.localData.bgmDisplayModeHintDismissed).toBe(true);
    expect(h.localData.catalogDisplayMode).toBeUndefined();
  });

  test('More tab DOM exposes all expected action controls', () => {
    createHarness();
    const tab = document.getElementById('tab-more');
    expect(tab).not.toBeNull();
    for (const id of [
      'more-import-plays-btn',
      'more-suggest-site-btn',
      'more-feedback-btn',
      'more-help-btn',
      'settings-more-btn',
      'more-privacy-btn',
    ]) {
      expect(tab.querySelector(`#${id}`)).not.toBeNull();
    }
    expect(tab.querySelector('#more-rate-btn')).toBeNull();
    expect(tab.querySelector('#more-whats-new-btn')).toBeNull();
  });

  test('renders manifest version dynamically and refreshes it after locale sync', async () => {
    const esMessages = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../_locales/es/messages.json'), 'utf8')
    );
    document.documentElement.innerHTML = popupHtml;
    const state = createPopupState();
    let activeMsgs = enMessages;

    const bgmClient = createBgmClient({
      defaultBaseUrl: 'https://boardgamematcher.com',
      fetchImpl: async (url) => {
        if (url.endsWith('/api/me')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ id: 7, username: 'alice', preferred_language: 'es' }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    const chromeApi = {
      i18n: makeI18n(() => activeMsgs),
      runtime: {
        getManifest: () => ({ version: '2.4.1' }),
      },
      storage: {
        local: {
          get: async () => ({}),
          set: async () => {},
        },
      },
    };

    const bgmI18n = {
      setLocale: async (locale) => {
        activeMsgs = locale === 'es' ? esMessages : enMessages;
      },
    };

    const workflow = createDashboardMoreWorkflow({
      state,
      bgmClient,
      i18n: bgmI18n,
      doc: document,
      chromeApi,
    });
    activeWorkflow = workflow;
    workflow.init();

    expect(document.getElementById('more-version').textContent).toBe(
      'BGM Companion v2.4.1 · open source'
    );

    await workflow.checkAuth();
    expect(document.getElementById('more-version').textContent).toBe(
      'BGM Companion v2.4.1 · código abierto'
    );
  });

  test('keeps default open-source footer when manifest version is unavailable', () => {
    document.documentElement.innerHTML = popupHtml;
    const workflow = createDashboardMoreWorkflow({
      state: createPopupState(),
      bgmClient: createBgmClient({
        defaultBaseUrl: 'https://boardgamematcher.com',
        fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
      }),
      doc: document,
      chromeApi: {
        runtime: {},
        storage: { local: { get: async () => ({}), set: async () => {} } },
      },
    });
    activeWorkflow = workflow;
    workflow.init();

    expect(document.getElementById('more-version').textContent).toBe('BGM Companion · open source');
  });

  test('flashElement honors prefers-reduced-motion: reduce on scrollIntoView (BGM-1738)', async () => {
    document.documentElement.innerHTML = popupHtml;
    const scrollCalls = [];
    const strip = document.getElementById('strip-play');
    strip.scrollIntoView = (opts) => scrollCalls.push(opts);

    const workflow = createDashboardMoreWorkflow({
      state: createPopupState(),
      bgmClient: createBgmClient({
        defaultBaseUrl: 'https://boardgamematcher.com',
        fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
      }),
      i18n: makeI18n(),
      doc: document,
      chromeApi: {
        runtime: {},
        storage: { local: { get: async () => ({}), set: async () => {} } },
      },
      switchTab: () => {},
      win: {
        ...window,
        matchMedia: (q) => ({ matches: q.includes('prefers-reduced-motion') }),
      },
    });
    activeWorkflow = workflow;
    workflow.init();

    document.getElementById('more-import-plays-btn').click();
    await new Promise((r) => setTimeout(r, 70));

    expect(scrollCalls).toEqual([{ behavior: 'auto', block: 'center' }]);
  });
});
