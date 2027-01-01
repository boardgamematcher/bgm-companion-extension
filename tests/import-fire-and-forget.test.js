/**
 * @jest-environment jsdom
 */
const { describe, test, expect } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createImportRunner, JOBS_STORAGE_KEY } = require('../src/background/import-runner.js');
const { createImportPanelWorkflow } = require('../src/popup/import-panel.js');
const { createPopupState } = require('../src/popup/popup-state.js');
const { createBgmClient } = require('../src/lib/bgm-client.js');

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
          const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          out = out.replace(new RegExp(`\\$${escaped}\\$`, 'gi'), () => resolved);
        }
      }
      return out.replace(/\$(\d+)/g, (_, n) => {
        const idx = parseInt(n, 10) - 1;
        return idx >= 0 && idx < args.length ? args[idx] : '';
      });
    },
  };
}

describe('background import-runner (src/background/import-runner.js, BGM-1580)', () => {
  test('opens inactive tab, injects scripts, imports plays, persists importedGames, and auto-closes tab', async () => {
    const store = {};
    const removedTabs = [];
    const createdTabs = [];
    const injected = [];

    const runner = createImportRunner({
      tabLoadTimeoutMs: 50,
      storageLocal: {
        get: async (k) => ({ [k]: store[k] }),
        set: async (obj) => Object.assign(store, obj),
      },
      tabsApi: {
        query: async () => [],
        create: async (opts) => {
          createdTabs.push(opts);
          return { id: 99, url: opts.url };
        },
        remove: async (id) => removedTabs.push(id),
        sendMessage: async () => ({
          success: true,
          imported: 4,
          duplicates: 10,
          skipped: 0,
          posted: [
            { boardgame_id: 266192, gameName: 'Wingspan' },
            { boardgame_id: 342942, gameName: 'Ark Nova' },
          ],
        }),
        onUpdated: {
          addListener: (fn) => setTimeout(() => fn(99, { status: 'complete' }), 0),
          removeListener: () => {},
        },
      },
      scriptingApi: {
        executeScript: async (opts) => injected.push(opts),
      },
    });

    const startRes = await runner.startImport('bga');
    expect(startRes.accepted).toBe(true);
    expect(startRes.status).toBe('running');
    await startRes.jobPromise;

    expect(createdTabs).toEqual([{ url: 'https://boardgamearena.com/player', active: false }]);
    expect(injected[0].files).toContain('src/content/bga-scraper.js');
    expect(removedTabs).toEqual([99]);

    const jobs = await runner.getJobs();
    expect(jobs.bga).toMatchObject({
      status: 'done',
      imported: 4,
      duplicates: 10,
      needsLogin: false,
    });
    expect(jobs.bga.importedGames).toHaveLength(2);
    expect(jobs.bga.importedGames[0].name).toBe('Wingspan');
  });

  test('marks expired session errors with needsLogin=true and closes temp tab', async () => {
    const store = {};
    const removedTabs = [];
    const runner = createImportRunner({
      tabLoadTimeoutMs: 20,
      storageLocal: {
        get: async (k) => ({ [k]: store[k] }),
        set: async (obj) => Object.assign(store, obj),
      },
      tabsApi: {
        query: async () => [],
        create: async () => ({ id: 77 }),
        remove: async (id) => removedTabs.push(id),
        sendMessage: async () => ({ success: false, code: 'NOT_LOGGED_IN_BGA' }),
        onUpdated: {
          addListener: (fn) => setTimeout(() => fn(77, { status: 'complete' }), 0),
          removeListener: () => {},
        },
      },
      scriptingApi: { executeScript: async () => {} },
    });

    const started = await runner.startImport('bga');
    await started.jobPromise;

    expect(removedTabs).toEqual([77]);
    expect(store[JOBS_STORAGE_KEY].bga).toMatchObject({
      status: 'error',
      errorCode: 'NOT_LOGGED_IN_BGA',
      needsLogin: true,
      needsBgmLogin: false,
    });
  });

  test('reuses an existing BGA tab, waits if loading, and keeps it open after import', async () => {
    const store = {};
    const createdTabs = [];
    const removedTabs = [];
    const events = [];
    let onUpdatedListener = null;

    const runner = createImportRunner({
      tabLoadTimeoutMs: 500,
      storageLocal: {
        get: async (k) => ({ [k]: store[k] }),
        set: async (obj) => Object.assign(store, obj),
      },
      tabsApi: {
        query: async () => [
          { id: 42, url: 'https://boardgamearena.com/gamestats?player=123', status: 'loading' },
        ],
        create: async (opts) => {
          createdTabs.push(opts);
          return { id: 99, url: opts.url };
        },
        remove: async (id) => removedTabs.push(id),
        sendMessage: async (tabId, msg) => {
          if (msg.action === 'pingPlayImportBridge') {
            return { pong: false, ready: false };
          }
          events.push(`send:${tabId}:${msg.platform}`);
          return { success: true, imported: 2, duplicates: 1, skipped: 0 };
        },
        onUpdated: {
          addListener: (fn) => {
            onUpdatedListener = fn;
            setTimeout(() => {
              events.push('tab-complete');
              fn(42, { status: 'complete' });
            }, 10);
          },
          removeListener: (fn) => {
            if (onUpdatedListener === fn) onUpdatedListener = null;
          },
        },
      },
      scriptingApi: {
        executeScript: async ({ target }) => {
          events.push(`inject:${target.tabId}`);
        },
      },
    });

    const started = await runner.startImport('bga');
    await started.jobPromise;

    expect(createdTabs).toEqual([]);
    expect(removedTabs).toEqual([]);
    expect(events).toEqual(['tab-complete', 'inject:42', 'send:42:bga']);
    expect(store[JOBS_STORAGE_KEY].bga).toMatchObject({
      status: 'done',
      imported: 2,
      duplicates: 1,
      needsLogin: false,
      needsBgmLogin: false,
    });
  });

  test('marks BGM_AUTH_REQUIRED with needsBgmLogin=true and needsLogin=false', async () => {
    const store = {};
    const runner = createImportRunner({
      tabLoadTimeoutMs: 20,
      storageLocal: {
        get: async (k) => ({ [k]: store[k] }),
        set: async (obj) => Object.assign(store, obj),
      },
      tabsApi: {
        query: async () => [
          { id: 55, url: 'https://boardgamearena.com/player', status: 'complete' },
        ],
        create: async () => ({ id: 88 }),
        remove: async () => {},
        sendMessage: async () => ({
          success: false,
          errorCode: 'BGM_AUTH_REQUIRED',
          error: 'Not logged in to BGM (401)',
        }),
        onUpdated: { addListener: () => {}, removeListener: () => {} },
      },
      scriptingApi: { executeScript: async () => {} },
    });

    const started = await runner.startImport('bga');
    await started.jobPromise;

    expect(store[JOBS_STORAGE_KEY].bga).toMatchObject({
      status: 'error',
      errorCode: 'BGM_AUTH_REQUIRED',
      needsBgmLogin: true,
      needsLogin: false,
    });
  });
});

describe('popup import-panel workflow (src/popup/import-panel.js, BGM-1580)', () => {
  test('renders notice toggle, amber CTAs, expired-session actions, post-import 5-star strip, and diary link', async () => {
    document.documentElement.innerHTML = popupHtml;

    const runtimeMessages = [];
    const createdTabs = [];
    const ratingCalls = [];
    let storageChangeCb = null;

    const initialJobs = {
      bga: {
        status: 'error',
        errorCode: 'NOT_LOGGED_IN_BGA',
        needsLogin: true,
      },
      yucata: {
        status: 'done',
        imported: 3,
        duplicates: 5,
        importedGames: [{ id: 266192, name: 'Wingspan', user_rating: null }],
      },
    };

    const state = createPopupState({ user: { id: 1, username: 'julien' } });
    const bgmClient = createBgmClient({
      defaultBaseUrl: 'https://boardgamematcher.com',
      fetchImpl: async (url, opts) => {
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'tok' }) };
        }
        if (url.includes('/rating')) {
          ratingCalls.push({ url, body: opts?.body });
          return { ok: true, status: 200, json: async () => ({ success: true }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });

    const chromeApi = {
      i18n: makeI18n(),
      tabs: { create: (opts) => createdTabs.push(opts) },
      runtime: {
        sendMessage: (msg, cb) => {
          runtimeMessages.push(msg);
          cb?.({ accepted: true });
        },
      },
      storage: {
        local: {
          get: async () => ({ [JOBS_STORAGE_KEY]: initialJobs }),
          set: async () => {},
        },
        onChanged: {
          addListener: (cb) => {
            storageChangeCb = cb;
          },
          removeListener: () => {},
        },
      },
    };

    const wf = createImportPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi,
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    // Pedagogical header + (i) info tooltip replace legacy double accordion (BGM-1815)
    expect(document.getElementById('import-notice-toggle')).toBeNull();
    expect(document.getElementById('import-more-platforms-toggle')).toBeNull();
    const infoBtn = document.getElementById('import-info-btn');
    const infoTip = document.getElementById('import-info-tooltip');
    expect(infoBtn).not.toBeNull();
    expect(infoTip).not.toBeNull();
    expect(infoBtn.getAttribute('aria-expanded')).toBe('false');
    expect(infoTip.hidden).toBe(true);
    infoBtn.click();
    expect(infoBtn.getAttribute('aria-expanded')).toBe('true');
    expect(infoTip.hidden).toBe(false);
    infoBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(infoBtn.getAttribute('aria-expanded')).toBe('false');
    expect(infoTip.hidden).toBe(true);
    expect(document.getElementById('import-panel').textContent).not.toMatch(
      /[\u{1F300}-\u{1FAFF}]/u
    );

    // Unified Plays card exposes all 4 platforms directly without hidden drawer
    const playsCard = document.getElementById('import-plays-card');
    expect(playsCard).not.toBeNull();
    const tabletopiaBtn = playsCard.querySelector('[data-import-action="tabletopia"]');
    expect(tabletopiaBtn).not.toBeNull();
    expect(tabletopiaBtn.getAttribute('aria-label')).toBe('Import my played Tabletopia games');
    expect(playsCard.querySelector('[data-import-action="ludopedia"]')).toBeNull();

    // Expired BGA session has actionable Open BGA ↗ + Retry
    const openBgaBtn = document.querySelector('[data-open-login="bga"]');
    expect(openBgaBtn).not.toBeNull();
    openBgaBtn.click();
    expect(createdTabs[0].url).toContain('boardgamearena.com');

    // Sync all triggers background message
    document.getElementById('import-sync-all-btn').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(runtimeMessages.some((m) => m.action === 'startBackgroundSyncAll')).toBe(true);

    // Live storage update renders progress bar
    storageChangeCb(
      {
        [JOBS_STORAGE_KEY]: {
          newValue: {
            ...initialJobs,
            bga: { status: 'running', current: 40, total: 100 },
          },
        },
      },
      'local'
    );
    expect(document.querySelector('.imp-bar-fill').style.width).toBe('40%');

    // Post-import 5-star quick-rate strip is rendered for Wingspan
    const rateStrip = document.getElementById('import-post-rate-strip');
    expect(rateStrip).not.toBeNull();
    expect(rateStrip.textContent).toContain('Wingspan');
    const starBtns = rateStrip.querySelectorAll('.bgm-star-half');
    expect(starBtns.length).toBe(10); // 0.5 -> 5.0 half-stars

    // Strict separation diary link opens /u/julien?tab=diary
    document.getElementById('import-bgm-diary-link').click();
    expect(createdTabs.some((t) => t.url.includes('/u/julien?tab=diary'))).toBe(true);
    wf.destroy();
  });

  test('renders dedicated 1-click BGA hero CTA and handles BGM_AUTH_REQUIRED separately from BGA login (BGM-1551)', async () => {
    document.documentElement.innerHTML = popupHtml;

    const runtimeMessages = [];
    const createdTabs = [];
    let storageChangeCb = null;

    const state = createPopupState({ user: { id: 1, username: 'julien' } });
    const bgmClient = createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' });

    const chromeApi = {
      i18n: makeI18n(),
      tabs: { create: (opts) => createdTabs.push(opts) },
      runtime: {
        sendMessage: (msg, cb) => {
          runtimeMessages.push(msg);
          cb?.({ accepted: true });
        },
      },
      storage: {
        local: {
          get: async () => ({ [JOBS_STORAGE_KEY]: {} }),
          set: async () => {},
        },
        onChanged: {
          addListener: (cb) => {
            storageChangeCb = cb;
          },
          removeListener: () => {},
        },
      },
    };

    const wf = createImportPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi,
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    // Dedicated BGA 1-click button appears once inside the unified Plays card
    expect(document.querySelectorAll('[data-import-platform="bga"]')).toHaveLength(1);
    const bgaHeroBtn = document.getElementById('import-bga-hero-btn');
    expect(bgaHeroBtn).not.toBeNull();
    expect(bgaHeroBtn.textContent).toBe('Import');

    bgaHeroBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(runtimeMessages).toContainEqual({ action: 'startBackgroundImport', platform: 'bga' });

    // BGM session expired renders Sign in to BGM ↗ (not Open BGA ↗)
    storageChangeCb(
      {
        [JOBS_STORAGE_KEY]: {
          newValue: {
            bga: {
              status: 'error',
              errorCode: 'BGM_AUTH_REQUIRED',
              needsLogin: false,
              needsBgmLogin: true,
            },
          },
        },
      },
      'local'
    );

    expect(document.querySelector('[data-open-login="bga"]')).toBeNull();
    const bgmLoginBtn = document.querySelector('[data-open-bgm-login="bga"]');
    expect(bgmLoginBtn).not.toBeNull();
    bgmLoginBtn.click();
    expect(createdTabs).toContainEqual({
      url: 'https://boardgamematcher.com/auth/login?utm_source=extension&utm_medium=companion&utm_content=import-bga',
    });

    wf.destroy();
  });

  test('renders clear BGM sign-in guidance for 1-click BGA import when signed out (BGM-1551)', async () => {
    document.documentElement.innerHTML = popupHtml;

    const createdTabs = [];
    const state = createPopupState({ user: null });
    const bgmClient = createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' });

    const chromeApi = {
      i18n: makeI18n(),
      tabs: { create: (opts) => createdTabs.push(opts) },
      runtime: { sendMessage: (_m, cb) => cb?.({ accepted: true }) },
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
    };

    const wf = createImportPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi,
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    const rootEl = document.getElementById('import-panel');
    expect(rootEl.style.display).not.toBe('none');

    const signedOutCard = document.getElementById('import-signedout-card');
    expect(signedOutCard).not.toBeNull();
    expect(signedOutCard.textContent).toMatch(/BGA/i);

    const signInBtn = document.getElementById('import-signedout-bgm-btn');
    expect(signInBtn).not.toBeNull();
    signInBtn.click();
    expect(createdTabs).toEqual([
      {
        url: 'https://boardgamematcher.com/auth/login?utm_source=extension&utm_medium=companion&utm_content=import-bga',
      },
    ]);

    wf.destroy();
  });

  test('unwraps play-import-bridge data envelope and boardgame_name metadata (BGM-1550)', async () => {
    const store = {};
    const runner = createImportRunner({
      tabLoadTimeoutMs: 50,
      storageLocal: {
        get: async (k) => ({ [k]: store[k] }),
        set: async (obj) => Object.assign(store, obj),
      },
      tabsApi: {
        query: async () => [],
        create: async (opts) => ({ id: 88, url: opts.url }),
        remove: async () => {},
        sendMessage: async () => ({
          success: true,
          platform: 'bga',
          mode: 'plays',
          data: {
            imported: 2,
            posted: 2,
            duplicates: 1,
            skipped: 0,
            importedGames: [
              { id: 'uuid-1', name: 'Ark Nova', slug: 'ark-nova' },
              { id: 'uuid-2', boardgame_name: 'Azul', boardgame_slug: 'azul' },
            ],
          },
        }),
        onUpdated: {
          addListener: (fn) => setTimeout(() => fn(88, { status: 'complete' }), 0),
          removeListener: () => {},
        },
      },
      scriptingApi: { executeScript: async () => {} },
    });

    const started = await runner.startImport('bga');
    await started.jobPromise;

    const jobs = await runner.getJobs();
    expect(jobs.bga).toMatchObject({
      status: 'done',
      imported: 2,
      duplicates: 1,
      skipped: 0,
      needsLogin: false,
      needsBgmLogin: false,
    });
    expect(jobs.bga.importedGames).toEqual([
      { id: 'uuid-1', name: 'Ark Nova', slug: 'ark-nova', image: '', user_rating: null },
      { id: 'uuid-2', name: 'Azul', slug: 'azul', image: '', user_rating: null },
    ]);
  });

  test('manifest.json grants host_permissions for Yucata, BGG, and *.boardgamearena.com and harmonizes BGA content_scripts (BGM-1814)', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../manifest.json'), 'utf8')
    );
    expect(manifest.host_permissions).toEqual(
      expect.arrayContaining([
        'https://www.yucata.de/*',
        'https://yucata.de/*',
        'https://boardgamegeek.com/*',
        'https://www.boardgamegeek.com/*',
        'https://boardgamearena.com/*',
        'https://*.boardgamearena.com/*',
      ])
    );

    const byScript = (scriptPath) =>
      manifest.content_scripts.find((cs) => cs.js?.includes(scriptPath));

    expect(byScript('src/content/bga-scraper.js').matches).toContain(
      'https://*.boardgamearena.com/*'
    );
    expect(byScript('src/content/bga-tournament-scraper.js').matches).toEqual(
      expect.arrayContaining([
        'https://*.boardgamearena.com/group*',
        'https://*.boardgamearena.com/tournament*',
      ])
    );
    expect(byScript('src/content/bga-post-game-prompt.js').matches).toContain(
      '*://*.boardgamearena.com/table*'
    );
    expect(byScript('src/content/game-overlay.js').matches).toContain(
      '*://*.boardgamearena.com/gamepanel*'
    );
    expect(byScript('src/content/yucata-scraper.js').matches).toEqual(
      expect.arrayContaining(['https://www.yucata.de/*', 'https://yucata.de/*'])
    );

    const bgaResource = manifest.web_accessible_resources.find((r) =>
      r.resources?.includes('patterns/bga-mapping.json')
    );
    expect(bgaResource.matches).toContain('https://*.boardgamearena.com/*');
  });

  test('renders Sync tournaments now button on *.boardgamearena.com/group* and /tournament* tabs only (BGM-1814)', async () => {
    document.documentElement.innerHTML = popupHtml;
    const state = createPopupState({
      user: { id: 1, username: 'julien' },
      activeTab: { id: 101, url: 'https://fr.boardgamearena.com/group?id=17757439' },
    });
    const wf = createImportPanelWorkflow({
      state,
      bgmClient: createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' }),
      doc: document,
      chromeApi: {
        i18n: makeI18n(),
        tabs: { create: () => {} },
        runtime: { sendMessage: (_m, cb) => cb?.({ accepted: true }) },
        storage: {
          local: { get: async () => ({}), set: async () => {} },
          onChanged: { addListener: () => {}, removeListener: () => {} },
        },
      },
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));
    expect(document.getElementById('sync-bga-tournaments-btn')).not.toBeNull();

    state.setSiteContext({
      context: 'neutral',
      domain: 'evilboardgamearena.com',
      tab: { id: 102, url: 'https://evilboardgamearena.com/group?id=17757439' },
    });
    expect(document.getElementById('sync-bga-tournaments-btn')).toBeNull();
    wf.destroy();
  });

  test('import-runner pings existing content script to skip executeScript and maps Chromium errors cleanly (BGM-1814)', async () => {
    // 1. Ping succeeds -> executeScript is NOT called
    const store1 = {};
    const injected1 = [];
    const runnerPingHit = createImportRunner({
      tabLoadTimeoutMs: 20,
      storageLocal: {
        get: async (k) => ({ [k]: store1[k] }),
        set: async (obj) => Object.assign(store1, obj),
      },
      tabsApi: {
        query: async () => [
          { id: 11, url: 'https://www.yucata.de/en/GameHistory', status: 'complete' },
        ],
        create: async () => ({ id: 12 }),
        remove: async () => {},
        sendMessage: async (_tabId, msg) => {
          if (msg.action === 'pingPlayImportBridge') {
            return { pong: true, ready: true };
          }
          return { success: true, imported: 2, duplicates: 0, skipped: 0 };
        },
        onUpdated: { addListener: () => {}, removeListener: () => {} },
      },
      scriptingApi: {
        executeScript: async (opts) => injected1.push(opts),
      },
    });
    const r1 = await runnerPingHit.startImport('yucata');
    await r1.jobPromise;
    expect(injected1).toEqual([]);
    expect(store1[JOBS_STORAGE_KEY].yucata.status).toBe('done');

    // 2. executeScript throws Chromium host_permissions error -> HOST_PERMISSION_DENIED
    const store2 = {};
    const runnerPermErr = createImportRunner({
      tabLoadTimeoutMs: 20,
      storageLocal: {
        get: async (k) => ({ [k]: store2[k] }),
        set: async (obj) => Object.assign(store2, obj),
      },
      tabsApi: {
        query: async () => [
          { id: 21, url: 'https://www.yucata.de/en/GameHistory', status: 'complete' },
        ],
        create: async () => ({ id: 22 }),
        remove: async () => {},
        sendMessage: async () => {
          throw new Error('Could not establish connection. Receiving end does not exist.');
        },
        onUpdated: { addListener: () => {}, removeListener: () => {} },
      },
      scriptingApi: {
        executeScript: async () => {
          throw new Error(
            'Cannot access contents of the page. Extension manifest must request permission to access the respective host.'
          );
        },
      },
    });
    const r2 = await runnerPermErr.startImport('yucata');
    await r2.jobPromise;
    expect(store2[JOBS_STORAGE_KEY].yucata).toMatchObject({
      status: 'error',
      errorCode: 'HOST_PERMISSION_DENIED',
    });

    // 3. Tab closed -> TAB_CLOSED
    const store3 = {};
    const runnerClosed = createImportRunner({
      tabLoadTimeoutMs: 20,
      storageLocal: {
        get: async (k) => ({ [k]: store3[k] }),
        set: async (obj) => Object.assign(store3, obj),
      },
      tabsApi: {
        query: async () => [{ id: 31, url: 'https://boardgamegeek.com/', status: 'complete' }],
        create: async () => ({ id: 32 }),
        remove: async () => {},
        sendMessage: async (_id, msg) => {
          if (msg.action === 'pingPlayImportBridge') return null;
          throw new Error('No tab with id: 31.');
        },
        onUpdated: { addListener: () => {}, removeListener: () => {} },
      },
      scriptingApi: { executeScript: async () => {} },
    });
    const r3 = await runnerClosed.startImport('bgg');
    await r3.jobPromise;
    expect(store3[JOBS_STORAGE_KEY].bgg).toMatchObject({
      status: 'error',
      errorCode: 'TAB_CLOSED',
    });

    // 4. Bridge returns raw timeout error without code -> TAB_TIMEOUT
    const store4 = {};
    const runnerTimeout = createImportRunner({
      tabLoadTimeoutMs: 20,
      storageLocal: {
        get: async (k) => ({ [k]: store4[k] }),
        set: async (obj) => Object.assign(store4, obj),
      },
      tabsApi: {
        query: async () => [
          { id: 41, url: 'https://www.yucata.de/en/GameHistory', status: 'complete' },
        ],
        create: async () => ({ id: 42 }),
        remove: async () => {},
        sendMessage: async (_id, msg) => {
          if (msg.action === 'pingPlayImportBridge') return { pong: true, ready: true };
          return {
            success: false,
            errorCode: null,
            error: 'Timed out waiting for Yucata DataTable data',
          };
        },
        onUpdated: { addListener: () => {}, removeListener: () => {} },
      },
      scriptingApi: { executeScript: async () => {} },
    });
    const r4 = await runnerTimeout.startImport('yucata');
    await r4.jobPromise;
    expect(store4[JOBS_STORAGE_KEY].yucata).toMatchObject({
      status: 'error',
      errorCode: 'TAB_TIMEOUT',
    });
  });

  test('import-panel never displays raw Chromium English exception text and localizes errorCode (BGM-1814)', async () => {
    document.documentElement.innerHTML = popupHtml;
    const state = createPopupState({ user: { id: 1, username: 'julien' } });
    const initialJobs = {
      yucata: {
        status: 'error',
        errorCode: 'HOST_PERMISSION_DENIED',
        errorMessage:
          'Cannot access contents of the page. Extension manifest must request permission to access the respective host.',
      },
      bgg: {
        status: 'error',
        errorCode: 'IMPORT_FAILED',
        errorMessage: 'Some raw Chromium internal stack error',
      },
    };
    const wf = createImportPanelWorkflow({
      state,
      bgmClient: createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' }),
      doc: document,
      chromeApi: {
        i18n: makeI18n(),
        tabs: { create: () => {} },
        runtime: { sendMessage: (_m, cb) => cb?.({ accepted: true }) },
        storage: {
          local: { get: async () => ({ [JOBS_STORAGE_KEY]: initialJobs }), set: async () => {} },
          onChanged: { addListener: () => {}, removeListener: () => {} },
        },
      },
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    const yucataStatus = document.querySelector(
      '[data-import-platform="yucata"] .imp-status'
    ).textContent;
    const bggStatus = document.querySelector(
      '[data-import-platform="bgg"] .imp-status'
    ).textContent;
    expect(yucataStatus).not.toContain('Cannot access contents');
    expect(yucataStatus).toContain('Yucata');
    expect(bggStatus).not.toContain('Chromium internal stack');
    expect(bggStatus).toBe('Sync failed');
    wf.destroy();
  });

  test('forceSyncBgaTournaments distinguishes synced, up_to_date, no_tournaments, group_not_allowed, auth_required/806, and recovers cleanly (BGM-1814)', async () => {
    document.documentElement.innerHTML = popupHtml;
    const toasts = [];
    const injectedScripts = [];
    let nextTabResponse = null;
    let simulateMissingReceiverOnce = false;

    const state = createPopupState({
      user: { id: 1, username: 'julien' },
      activeTab: { id: 177, url: 'https://fr.boardgamearena.com/group?id=17757439' },
    });

    const chromeApi = {
      i18n: makeI18n(),
      tabs: {
        create: () => {},
        sendMessage: (_tabId, _msg, cb) => {
          if (simulateMissingReceiverOnce) {
            simulateMissingReceiverOnce = false;
            chromeApi.runtime.lastError = {
              message: 'Could not establish connection. Receiving end does not exist.',
            };
            cb?.(undefined);
            chromeApi.runtime.lastError = null;
            return;
          }
          cb?.(nextTabResponse);
        },
      },
      scripting: {
        executeScript: async (opts) => {
          injectedScripts.push(opts);
        },
      },
      runtime: {
        lastError: null,
        sendMessage: (_m, cb) => cb?.({ accepted: true }),
      },
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
    };

    const wf = createImportPanelWorkflow({
      state,
      bgmClient: createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' }),
      doc: document,
      chromeApi,
      showToast: (text, type) => toasts.push({ text, type }),
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    const clickAndWait = async (res, { missingFirst = false } = {}) => {
      nextTabResponse = res;
      simulateMissingReceiverOnce = missingFirst;
      document.getElementById('sync-bga-tournaments-btn').click();
      await new Promise((r) => setTimeout(r, 20));
      return {
        toast: toasts.at(-1),
        inline: document.getElementById('sync-bga-tournaments-status')?.textContent || '',
        disabled: document.getElementById('sync-bga-tournaments-btn').disabled,
      };
    };

    // 1. syncedCount > 0 (also exercises missing receiver -> executeScript fallback!)
    const s1 = await clickAndWait(
      { success: true, reason: 'synced', syncedCount: 3 },
      { missingFirst: true }
    );
    expect(injectedScripts[0]?.files).toContain('src/content/bga-tournament-scraper.js');
    expect(s1.toast).toEqual({ text: 'Synced 3 tournament(s)', type: 'success' });
    expect(s1.inline).toBe('Synced 3 tournament(s)');
    expect(s1.disabled).toBe(false);

    // 2. up_to_date
    const s2 = await clickAndWait({ success: true, reason: 'up_to_date', syncedCount: 0 });
    expect(s2.toast).toEqual({ text: 'Tournaments up to date', type: 'success' });
    expect(s2.inline).toBe('Tournaments up to date');
    expect(s2.disabled).toBe(false);

    // 3. no_tournaments
    const s3 = await clickAndWait({ success: true, reason: 'no_tournaments', syncedCount: 0 });
    expect(s3.toast).toEqual({ text: 'No tournaments found on this page', type: 'success' });
    expect(s3.inline).toBe('No tournaments found on this page');
    expect(s3.disabled).toBe(false);

    // 4. group_not_allowed
    const s4 = await clickAndWait({ success: false, reason: 'group_not_allowed', syncedCount: 0 });
    expect(s4.toast).toEqual({
      text: 'This BGA group is not approved on BGM',
      type: 'error',
    });
    expect(s4.inline).toBe('This BGA group is not approved on BGM');
    expect(s4.disabled).toBe(false);

    // 5. invalid_request_token (BGA 806) & auth_required
    const s5 = await clickAndWait({
      success: false,
      reason: 'invalid_request_token',
      syncedCount: 0,
    });
    expect(s5.toast).toEqual({ text: 'Sign in to BGA to sync tournaments', type: 'error' });
    expect(s5.inline).toBe('Sign in to BGA to sync tournaments');
    expect(s5.disabled).toBe(false);

    const s6 = await clickAndWait({ success: false, reason: 'auth_required', syncedCount: 0 });
    expect(s6.toast).toEqual({ text: 'Sign in to BGA to sync tournaments', type: 'error' });
    expect(s6.disabled).toBe(false);

    // 6. already_running
    const s7 = await clickAndWait({ success: false, reason: 'already_running', syncedCount: 0 });
    expect(s7.toast).toEqual({ text: 'Tournament sync already in progress', type: 'success' });
    expect(s7.disabled).toBe(false);

    // 7. sync_failed / null
    const s8 = await clickAndWait({ success: false, reason: 'sync_failed', syncedCount: 0 });
    expect(s8.toast).toEqual({ text: 'Tournament sync failed', type: 'error' });
    expect(s8.inline).toBe('Tournament sync failed');
    expect(s8.disabled).toBe(false);

    // 8. Persistent CONTENT_SCRIPT_UNAVAILABLE even after fallback -> localized reload-tab hint
    chromeApi.scripting.executeScript = async () => {
      throw new Error('Could not establish connection. Receiving end does not exist.');
    };
    const s9 = await clickAndWait(null, { missingFirst: true });
    expect(s9.toast).toEqual({
      text: 'Could not reach the BGA tab — reload the page and retry',
      type: 'error',
    });
    expect(s9.inline).toBe('Could not reach the BGA tab — reload the page and retry');
    expect(s9.disabled).toBe(false);
    wf.destroy();
  });

  test('renders contextual BGA group/tournament card on *.boardgamearena.com with single primary amber CTA and localized sync states (BGM-1815)', async () => {
    document.documentElement.innerHTML = popupHtml;

    const createdTabs = [];
    const toasts = [];
    let nextSyncResponse = { success: true, reason: 'synced', syncedCount: 14 };

    const state = createPopupState({
      user: { id: 1, username: 'julien' },
      activeTab: {
        id: 77,
        url: 'https://fr.boardgamearena.com/group?id=17757439',
        title: 'Alexia Tournaments • Board Game Arena',
      },
    });
    const bgmClient = createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' });

    const chromeApi = {
      i18n: makeI18n(),
      tabs: {
        create: (opts) => createdTabs.push(opts),
        sendMessage: (_tabId, msg, cb) => {
          if (msg.action === 'forceSyncBgaTournaments') {
            setTimeout(() => cb?.(nextSyncResponse), 10);
          }
        },
      },
      runtime: { sendMessage: (_m, cb) => cb?.({ accepted: true }) },
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
    };

    const wf = createImportPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi,
      showToast: (text, type) => toasts.push({ text, type }),
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    // Contextual card appears at top with clean group title and single primary amber CTA
    const tournCard = document.getElementById('import-tournament-card');
    expect(tournCard).not.toBeNull();
    expect(tournCard.textContent).toContain('Alexia Tournaments');
    const tournBtn = document.getElementById('sync-bga-tournaments-btn');
    expect(tournBtn).not.toBeNull();
    expect(tournBtn.classList.contains('imp-btn-primary')).toBe(true);
    expect(
      document.getElementById('import-sync-all-btn').classList.contains('imp-btn-primary')
    ).toBe(false);
    expect(document.querySelectorAll('#import-panel .imp-btn-primary')).toHaveLength(1);

    // Clicking sync shows progress bar, then synced count
    tournBtn.click();
    expect(
      document.getElementById('import-tournament-card').querySelector('.imp-bar-fill')
    ).not.toBeNull();
    expect(document.getElementById('sync-bga-tournaments-btn').disabled).toBe(true);
    await new Promise((r) => setTimeout(r, 25));
    expect(document.getElementById('import-tournament-card').textContent).toContain('14');
    expect(toasts[0].type).toBe('success');

    // Group not allowed state
    nextSyncResponse = { success: false, reason: 'group_not_allowed', syncedCount: 0 };
    document.getElementById('sync-bga-tournaments-btn').click();
    await new Promise((r) => setTimeout(r, 25));
    expect(document.getElementById('import-tournament-card').textContent).toMatch(
      /approved|listed/i
    );

    // Auth required state shows login CTA
    nextSyncResponse = { success: false, reason: 'auth_required', syncedCount: 0 };
    document.getElementById('sync-bga-tournaments-btn').click();
    await new Promise((r) => setTimeout(r, 25));
    const tournLoginBtn = document.querySelector('[data-open-tourn-login="bga"]');
    expect(tournLoginBtn).not.toBeNull();
    tournLoginBtn.click();
    expect(createdTabs.some((t) => t.url.includes('boardgamearena.com'))).toBe(true);

    // Leaving BGA group page hides contextual card and promotes Sync All to primary amber CTA
    state.setSiteContext({
      context: 'neutral',
      tab: { id: 88, url: 'https://boardgamematcher.com/', title: 'BGM' },
    });
    expect(document.getElementById('import-tournament-card')).toBeNull();
    expect(
      document.getElementById('import-sync-all-btn').classList.contains('imp-btn-primary')
    ).toBe(true);

    // Bare /group without ?id= does not trigger contextual tournament card
    state.setSiteContext({
      context: 'bga',
      tab: { id: 89, url: 'https://boardgamearena.com/group', title: 'Groups' },
    });
    expect(document.getElementById('import-tournament-card')).toBeNull();

    wf.destroy();
  });

  test('falls back to scripting.executeScript when tournament content script is missing and localizes HOST_PERMISSION_DENIED (BGM-1814/1815)', async () => {
    document.documentElement.innerHTML = popupHtml;

    const injected = [];
    let sendAttempt = 0;

    const state = createPopupState({
      user: { id: 1, username: 'julien' },
      activeTab: {
        id: 77,
        url: 'https://fr.boardgamearena.com/group?id=17757439',
        title: 'Alexia Tournaments • Board Game Arena',
      },
    });
    const bgmClient = createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' });

    const chromeApi = {
      i18n: makeI18n(),
      tabs: {
        create: () => {},
        sendMessage: (_tabId, msg, cb) => {
          if (msg.action === 'forceSyncBgaTournaments') {
            sendAttempt += 1;
            if (sendAttempt === 1) {
              return Promise.reject(
                new Error('Could not establish connection. Receiving end does not exist.')
              );
            }
            cb?.({ success: true, reason: 'synced', syncedCount: 2 });
          }
          return undefined;
        },
      },
      scripting: {
        executeScript: async (opts) => {
          injected.push(opts);
        },
      },
      runtime: { sendMessage: (_m, cb) => cb?.({ accepted: true }) },
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
    };

    const wf = createImportPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi,
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    document.getElementById('sync-bga-tournaments-btn').click();
    await new Promise((r) => setTimeout(r, 25));

    expect(injected).toEqual([
      { target: { tabId: 77 }, files: ['src/content/bga-tournament-scraper.js'] },
    ]);
    expect(document.getElementById('import-tournament-card').textContent).toContain('2');

    // Simulate raw Chromium host_permissions error on next click -> never leaked in UI
    chromeApi.tabs.sendMessage = () =>
      Promise.reject(
        new Error('Cannot access contents of the page. Extension manifest must request permission.')
      );
    document.getElementById('sync-bga-tournaments-btn').click();
    await new Promise((r) => setTimeout(r, 25));
    const cardText = document.getElementById('import-tournament-card').textContent;
    expect(cardText).not.toContain('Cannot access contents');
    expect(cardText).toMatch(/permission/i);

    wf.destroy();
  });

  test('renders status dots, localized errorCode messages without leaking raw Chromium errors, and 5-star quick-rate readout (BGM-1815)', async () => {
    document.documentElement.innerHTML = popupHtml;

    const initialJobs = {
      bga: {
        status: 'done',
        imported: 3,
        duplicates: 1,
        importedGames: [{ id: 10, name: 'Ark Nova', user_rating: 4.5 }],
      },
      bgg: {
        status: 'error',
        errorCode: 'HOST_PERMISSION_DENIED',
        errorMessage:
          'Cannot access contents of the page. Extension manifest must request permission to access the respective host.',
        needsLogin: false,
      },
      yucata: {
        status: 'error',
        errorCode: 'NOT_LOGGED_IN_YUCATA',
        errorMessage: 'Not logged in',
        needsLogin: true,
      },
    };

    const state = createPopupState({ user: { id: 1, username: 'julien', ratings_count: 3 } });
    const bgmClient = createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' });
    const chromeApi = {
      i18n: makeI18n(),
      tabs: { create: () => {} },
      runtime: { sendMessage: (_m, cb) => cb?.({ accepted: true }) },
      storage: {
        local: { get: async () => ({ [JOBS_STORAGE_KEY]: initialJobs }), set: async () => {} },
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
    };

    const wf = createImportPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi,
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    // Never leak raw Chromium exception text
    const panelText = document.getElementById('import-panel').textContent;
    expect(panelText).not.toContain('Cannot access contents');
    expect(panelText).not.toContain('Extension manifest');

    // Status dots per platform
    expect(document.querySelector('[data-import-platform="bga"] .imp-dot--done')).not.toBeNull();
    expect(document.querySelector('[data-import-platform="bgg"] .imp-dot--error')).not.toBeNull();
    expect(document.querySelector('[data-import-platform="yucata"] .imp-dot--warn')).not.toBeNull();

    // Post-import 5-star strip is placed above Plays card and shows 4.5/5 readout (never /10)
    const rateStrip = document.getElementById('import-post-rate-strip');
    const playsCard = document.getElementById('import-plays-card');
    expect(
      rateStrip.compareDocumentPosition(playsCard) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(rateStrip.textContent).toContain('4.5');
    expect(rateStrip.textContent).not.toContain('/10');

    wf.destroy();
  });

  test('importRunner skips hibernated/non-HTTPS tabs and falls back to a fresh tab on reused-tab HOST_PERMISSION_DENIED', async () => {
    const createdUrls = [];
    const removedTabIds = [];
    let scriptCalls = 0;

    const tabsApi = {
      query: async () => [
        {
          id: 10,
          url: 'https://boardgamegeek.com/user/alice',
          status: 'unloaded',
          discarded: true,
        },
        { id: 11, url: 'http://boardgamegeek.com/', status: 'complete', discarded: false },
        { id: 12, url: 'https://cf.boardgamegeek.com/', status: 'complete', discarded: false },
      ],
      create: async ({ url }) => {
        createdUrls.push(url);
        return { id: 99, url, status: 'complete' };
      },
      get: async (id) => ({ id, url: 'https://boardgamegeek.com/', status: 'complete' }),
      remove: async (id) => {
        removedTabIds.push(id);
      },
      onUpdated: { addListener: () => {}, removeListener: () => {} },
      sendMessage: async (tabId, msg) => {
        if (msg.action === 'pingPlayImportBridge') return { pong: false, ready: false };
        if (tabId === 99 && msg.action === 'runPlatformImport') {
          return { success: true, imported: 3, duplicates: 1, skipped: 0 };
        }
        return null;
      },
    };

    const scriptingApi = {
      executeScript: async ({ target }) => {
        scriptCalls += 1;
        if (target.tabId === 12) {
          throw new Error(
            'Cannot access contents of url "https://cf.boardgamegeek.com/". Extension manifest must request permission to access this host.'
          );
        }
      },
    };

    const runner = createImportRunner({
      tabsApi,
      scriptingApi,
      storageLocal: { get: async () => ({}), set: async () => {} },
    });

    const { jobPromise } = await runner.startImport('bgg');
    const result = await jobPromise;

    expect(result.status).toBe('done');
    expect(result.imported).toBe(3);
    expect(scriptCalls).toBe(2);
    expect(createdUrls).toEqual(['https://boardgamegeek.com/']);
    expect(removedTabIds).toEqual([99]);
  });

  test('importRunner forwards HttpOnly bggusername cookie to BGG runPlatformImport options', async () => {
    let sentMsg = null;
    const runner = createImportRunner({
      tabsApi: {
        query: async () => [
          { id: 77, url: 'https://boardgamegeek.com/', status: 'complete', discarded: false },
        ],
        onUpdated: { addListener: () => {}, removeListener: () => {} },
        sendMessage: async (_tabId, msg) => {
          if (msg.action === 'pingPlayImportBridge') return { pong: true, ready: true };
          sentMsg = msg;
          return { success: true, imported: 2, duplicates: 0, skipped: 0 };
        },
      },
      scriptingApi: { executeScript: async () => {} },
      storageLocal: { get: async () => ({}), set: async () => {} },
      cookiesApi: {
        get: async ({ name }) =>
          name === 'bggusername' ? { name: 'bggusername', value: 'julien_bgm' } : null,
      },
    });

    const { jobPromise } = await runner.startImport('bgg');
    const result = await jobPromise;

    expect(result.status).toBe('done');
    expect(result.imported).toBe(2);
    expect(sentMsg).toMatchObject({
      action: 'runPlatformImport',
      platform: 'bgg',
      mode: 'plays',
      options: { username: 'julien_bgm' },
    });
  });

  test('importRunner reuses an open Yucata /en tab without forcing legacy 404 /en/GameHistory', async () => {
    const createdUrls = [];
    const runner = createImportRunner({
      tabsApi: {
        query: async () => [
          { id: 55, url: 'https://www.yucata.de/en', status: 'complete', discarded: false },
        ],
        create: async ({ url }) => {
          createdUrls.push(url);
          return { id: 56, url, status: 'complete' };
        },
        get: async (id) => ({ id, url: 'https://www.yucata.de/en', status: 'complete' }),
        remove: async () => {},
        onUpdated: { addListener: () => {}, removeListener: () => {} },
        sendMessage: async (tabId, msg) => {
          if (msg.action === 'pingPlayImportBridge') return { pong: true, ready: true };
          if (tabId === 55 && msg.action === 'runPlatformImport') {
            return { success: true, imported: 4, duplicates: 0, skipped: 0 };
          }
          return { success: false, errorCode: 'NOT_LOGGED_IN_YUCATA' };
        },
      },
      scriptingApi: { executeScript: async () => {} },
      storageLocal: { get: async () => ({}), set: async () => {} },
    });

    const { jobPromise } = await runner.startImport('yucata');
    const result = await jobPromise;

    expect(result.status).toBe('done');
    expect(result.imported).toBe(4);
    expect(createdUrls).toEqual([]);
  });

  test('renders Yucata opponents opt-in checkbox in import-panel and forwards includeOpponents in importRunner', async () => {
    document.documentElement.innerHTML = popupHtml;

    const stored = { yucataOpponentsOptIn: false };
    const state = createPopupState({ user: { id: 1, username: 'julien' } });
    const bgmClient = createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' });
    const wf = createImportPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi: {
        i18n: makeI18n(),
        tabs: { create: () => {} },
        runtime: { sendMessage: (_m, cb) => cb?.({ accepted: true }) },
        storage: {
          local: {
            get: async () => ({ ...stored }),
            set: async (patch) => Object.assign(stored, patch),
          },
          onChanged: { addListener: () => {}, removeListener: () => {} },
        },
      },
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    const cb = document.getElementById('import-yucata-opponents-optin');
    expect(cb).not.toBeNull();
    expect(cb.checked).toBe(false);
    cb.checked = true;
    cb.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 0));
    expect(stored.yucataOpponentsOptIn).toBe(true);
    wf.destroy();

    let sentMsg = null;
    const runner = createImportRunner({
      tabsApi: {
        query: async () => [
          { id: 55, url: 'https://www.yucata.de/en', status: 'complete', discarded: false },
        ],
        onUpdated: { addListener: () => {}, removeListener: () => {} },
        sendMessage: async (_tabId, msg) => {
          if (msg.action === 'pingPlayImportBridge') return { pong: true, ready: true };
          sentMsg = msg;
          return { success: true, imported: 1, duplicates: 0, skipped: 0 };
        },
      },
      scriptingApi: { executeScript: async () => {} },
      storageLocal: { get: async () => ({ ...stored }), set: async () => {} },
    });

    await (
      await runner.startImport('yucata')
    ).jobPromise;
    expect(sentMsg).toMatchObject({
      action: 'runPlatformImport',
      platform: 'yucata',
      mode: 'plays',
      options: { includeOpponents: true },
    });
  });

  test('guard: legacy #yucataPanel opt-in control has an active counterpart inside #import-panel', async () => {
    document.documentElement.innerHTML = popupHtml;
    expect(document.getElementById('yucataOpponentsOptIn')).not.toBeNull();

    const state = createPopupState({ user: { id: 1, username: 'julien' } });
    const bgmClient = createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' });
    const wf = createImportPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi: {
        i18n: makeI18n(),
        tabs: { create: () => {} },
        runtime: { sendMessage: (_m, cb) => cb?.({ accepted: true }) },
        storage: {
          local: { get: async () => ({}), set: async () => {} },
          onChanged: { addListener: () => {}, removeListener: () => {} },
        },
      },
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 0));

    expect(document.getElementById('import-panel').innerHTML.trim()).not.toBe('');
    expect(document.getElementById('import-yucata-opponents-optin')).not.toBeNull();
    wf.destroy();
  });
});
