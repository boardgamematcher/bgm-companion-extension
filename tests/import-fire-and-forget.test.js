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

    // Collapsible notice (zero emojis)
    expect(document.getElementById('import-notice-body')).toBeNull();
    document.getElementById('import-notice-toggle').click();
    expect(document.getElementById('import-notice-body')).not.toBeNull();
    expect(document.getElementById('import-panel').textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);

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
  });
});
