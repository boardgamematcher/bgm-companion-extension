/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach, afterEach } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const { createPopupState } = require('../src/popup/popup-state.js');
const { createShopExtractionWorkflow } = require('../src/popup/shop-extraction.js');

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

function createHarness({
  initialState = {},
  fetchImpl,
  sendMessageImpl,
  executeScriptImpl,
  runtimeSendMessageImpl,
  tabsUpdateImpl,
} = {}) {
  document.documentElement.innerHTML = popupHtml;

  const createdTabs = [];
  const runtimeMessages = [];
  const scriptingCalls = [];
  const updatedTabs = [];
  const tabUpdatedListeners = new Set();
  let windowClosed = false;
  const toasts = [];

  const state = createPopupState({
    siteContext: 'shop',
    domain: 'www.philibertnet.com',
    activeTab: { id: 42, url: 'https://www.philibertnet.com/fr/boardgames' },
    matchedPattern: {
      name: 'Philibert',
      selector: '.product-title',
      pagination: { next_selector: 'a.next', max_pages: 5 },
    },
    ...initialState,
  });

  const bgmClient = createBgmClient({
    defaultBaseUrl: 'https://boardgamematcher.com',
    fetchImpl:
      fetchImpl ||
      (async (url) => {
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'csrf-tok' }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }),
  });

  const chromeApi = {
    i18n: makeI18n(),
    tabs: {
      query: async () => (state.getState().activeTab ? [state.getState().activeTab] : []),
      create: (opts) => {
        createdTabs.push(opts);
      },
      sendMessage: (tabId, msg, cb) => {
        Promise.resolve(sendMessageImpl ? sendMessageImpl(tabId, msg) : { success: false }).then(
          (res) => cb(res)
        );
      },
      update: async (tabId, props) => {
        updatedTabs.push({ tabId, props });
        if (tabsUpdateImpl) {
          await tabsUpdateImpl(tabId, props, tabUpdatedListeners);
        }
      },
      onUpdated: {
        addListener: (fn) => tabUpdatedListeners.add(fn),
        removeListener: (fn) => tabUpdatedListeners.delete(fn),
      },
    },
    scripting: {
      executeScript: async (args) => {
        scriptingCalls.push(args);
        if (executeScriptImpl) return executeScriptImpl(args);
        return [{ result: null }];
      },
    },
    runtime: {
      lastError: null,
      sendMessage: (msg, cb) => {
        runtimeMessages.push(msg);
        const res = runtimeSendMessageImpl ? runtimeSendMessageImpl(msg) : { success: true };
        if (cb) cb(res);
        return Promise.resolve(res);
      },
    },
  };

  const workflow = createShopExtractionWorkflow({
    state,
    bgmClient,
    doc: document,
    chromeApi,
    win: {
      close: () => {
        windowClosed = true;
      },
    },
    showToast: (text, type) => {
      toasts.push({ text, type });
    },
  });

  return {
    state,
    workflow,
    createdTabs,
    runtimeMessages,
    scriptingCalls,
    updatedTabs,
    tabUpdatedListeners,
    toasts,
    isWindowClosed: () => windowClosed,
  };
}

describe('shop-extraction workflow (src/popup/shop-extraction.js)', () => {
  let activeWorkflow = null;

  beforeEach(() => {
    activeWorkflow = null;
  });

  afterEach(() => {
    activeWorkflow?.destroy();
  });

  test('1-product confident BGG match skips review panel and opens /game/<slug> directly', async () => {
    const h = createHarness({
      sendMessageImpl: (_id, msg) => {
        if (msg.action === 'countGames') return { success: true, count: 1 };
        if (msg.action === 'extractGames') {
          return {
            success: true,
            games: [{ name: 'Wingspan', bgg_id: 266192 }],
          };
        }
        return { success: false };
      },
      fetchImpl: async (url) => {
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'csrf-tok' }) };
        }
        if (url.endsWith('/api/extract/preview')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              games: [{ name: 'Wingspan', status: 'known', bgm_name: 'Wingspan', slug: 'wingspan' }],
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();

    await h.workflow.handleExtract();

    expect(h.createdTabs).toEqual([
      {
        url: 'https://boardgamematcher.com/game/wingspan?utm_source=extension&utm_medium=companion&utm_content=open-on-bgm',
      },
    ]);
    expect(h.isWindowClosed()).toBe(true);
    expect(document.getElementById('card-review').style.display).toBe('none');
    expect(document.querySelectorAll('.review-game-row')).toHaveLength(0);
  });

  test.each(['fr', 'de', 'com', 'com.be', 'in', 'sg'])(
    'Amazon.%s reviews even a single linked item',
    async (domain) => {
    const h = createHarness({
      initialState: { domain: 'www.amazon.' + domain },
      fetchImpl: async (url) => {
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'csrf-tok' }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            games: [{ name: 'Azul', status: 'new', bgm_name: 'Azul', slug: 'azul' }],
          }),
        };
      },
    });
    await h.workflow.showReviewPanel([{ name: 'Asmodee | Azul | Jeu de société', bgg_id: 230802 }]);
    expect(h.createdTabs).toEqual([]);
    expect(document.querySelector('.review-game-cb').checked).toBe(false);
    expect(document.getElementById('review-confirm').disabled).toBe(true);
  });

  test('Amazon previews cleaned titles and requires explicit confirmation', async () => {
    const requests = [];
    const h = createHarness({
      initialState: {
        domain: 'www.amazon.de',
        activeTab: { id: 42, url: 'https://www.amazon.de/s?k=gesellschaftsspiele' },
      },
      sendMessageImpl: (_id, msg) =>
        msg.action === 'extractGames'
          ? {
              success: true,
              games: [
                {
                  name: 'Ravensburger Gesellschaftsspiel 27515 - Scotland Yard - Familienspiel, Brettspiel für Kinder',
                  price: '10,00 €',
                },
                { name: 'Brass: Birmingham - Spielmatte' },
              ],
            }
          : { success: false },
      fetchImpl: async (url, opts) => {
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'csrf-tok' }) };
        }
        requests.push({ url, body: JSON.parse(opts.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            games: [
              {
                name: 'Scotland Yard',
                status: 'new',
                bgm_name: 'Scotland Yard',
                slug: 'scotland-yard',
              },
            ],
          }),
        };
      },
    });

    await h.workflow.handleExtract();

    expect(requests).toEqual([
      {
        url: 'https://boardgamematcher.com/api/extract/preview',
        body: { games: [{ name: 'Scotland Yard', price: '10,00 €' }] },
      },
    ]);
    expect(document.querySelectorAll('.review-game-row')).toHaveLength(1);
    expect(document.querySelector('.review-game-cb').checked).toBe(false);
    expect(document.getElementById('review-confirm').disabled).toBe(true);
    expect(h.createdTabs).toEqual([]);
  });

  test('multi-game preview with recognized "new" games auto-submits extraction job', async () => {
    let submittedPayload = null;
    const h = createHarness({
      sendMessageImpl: (_id, msg) => {
        if (msg.action === 'countGames') return { success: true, count: 2 };
        if (msg.action === 'extractGames') {
          return {
            success: true,
            games: [{ name: 'Catan' }, { name: 'Azul' }],
          };
        }
        return { success: false };
      },
      fetchImpl: async (url, opts) => {
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'csrf-tok' }) };
        }
        if (url.endsWith('/api/extract/preview')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              games: [
                { name: 'Catan', status: 'new', bgm_name: 'Catan' },
                { name: 'Azul', status: 'known', bgm_name: 'Azul' },
              ],
            }),
          };
        }
        if (url.endsWith('/api/extract/extension')) {
          submittedPayload = JSON.parse(opts.body);
          return { ok: true, status: 200, json: async () => ({ job_id: 'job_99' }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();

    await h.workflow.handleExtract();

    expect(submittedPayload).toEqual({
      source: 'www.philibertnet.com',
      url: 'https://www.philibertnet.com/fr/boardgames',
      games: [{ name: 'Catan' }],
    });
    expect(h.runtimeMessages.some((m) => m.action === 'updateStats' && m.stats.lastExtraction.count === 1)).toBe(
      true
    );
    expect(h.createdTabs).toEqual([
      {
        url: 'https://boardgamematcher.com/extract?job=job_99&utm_source=extension&utm_medium=companion&utm_content=extract-result',
      },
    ]);
    expect(h.isWindowClosed()).toBe(true);
  });

  test('falls back to review checklist when auto-extract fails and supports select toggles + confirm', async () => {
    let extractCalls = 0;
    const h = createHarness({
      sendMessageImpl: (_id, msg) => {
        if (msg.action === 'countGames') return { success: true, count: 3 };
        if (msg.action === 'extractGames') {
          extractCalls += 1;
          return {
            success: true,
            games: [{ name: 'Catan' }, { name: 'Azul' }, { name: 'Mystery Box' }],
          };
        }
        return { success: false };
      },
      fetchImpl: async (url) => {
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'csrf-tok' }) };
        }
        if (url.endsWith('/api/extract/preview')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              games: [
                { name: 'Catan', status: 'new', bgm_name: 'Catan' },
                { name: 'Azul', status: 'known', bgm_name: 'Azul', slug: 'azul' },
                { name: 'Mystery Box', status: 'unrecognised', bgm_name: null },
              ],
            }),
          };
        }
        if (url.endsWith('/api/extract/extension')) {
          if (extractCalls === 1 && !document.querySelectorAll('.review-game-row').length) {
            return { ok: false, status: 500, json: async () => ({}) };
          }
          return { ok: true, status: 200, json: async () => ({ job_id: 'job_manual_1' }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();

    await h.workflow.handleExtract();

    expect(document.getElementById('card-review').style.display).toBe('');
    expect(document.querySelectorAll('.review-game-row')).toHaveLength(3);
    expect(document.querySelectorAll('.review-game-cb:checked')).toHaveLength(1);
    expect(document.getElementById('review-confirm').disabled).toBe(false);

    // Select all -> 3 checked
    document.getElementById('review-select-all').click();
    expect(document.querySelectorAll('.review-game-cb:checked')).toHaveLength(3);

    // New only -> back to 1 checked
    document.getElementById('review-select-new').click();
    expect(document.querySelectorAll('.review-game-cb:checked')).toHaveLength(1);

    // None -> disabled
    document.getElementById('review-deselect-all').click();
    expect(document.querySelectorAll('.review-game-cb:checked')).toHaveLength(0);
    expect(document.getElementById('review-confirm').disabled).toBe(true);

    // Check only the known game with slug -> single-match label & direct game URL
    const knownCb = document.querySelector('.review-game-row[data-status="known"] .review-game-cb');
    knownCb.checked = true;
    knownCb.dispatchEvent(new Event('change'));
    expect(document.getElementById('review-confirm').textContent).toBe('Open on BGM');

    await h.workflow.confirmExtract();
    expect(h.createdTabs).toEqual([
      {
        url: 'https://boardgamematcher.com/game/azul?utm_source=extension&utm_medium=companion&utm_content=open-on-bgm',
      },
    ]);
    expect(h.isWindowClosed()).toBe(true);
  });

  test('injects content script on transport error and opens fallback URL when no games extracted', async () => {
    let attempts = 0;
    const h = createHarness({
      sendMessageImpl: (_id, msg) => {
        if (msg.action === 'countGames') return { success: true, count: 0 };
        if (msg.action === 'extractGames') {
          attempts += 1;
          return attempts === 1 ? { error: 'Receiving end does not exist' } : { success: true, games: [] };
        }
        return { success: false };
      },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();

    await h.workflow.handleExtract();

    expect(h.scriptingCalls).toHaveLength(1);
    expect(h.scriptingCalls[0].files).toEqual([
      'src/lib/profile-engine.js',
      'src/lib/profile-extractor.js',
      'src/lib/pattern-matcher.js',
      'src/content/content-script.js',
    ]);
    expect(h.createdTabs).toEqual([
      {
        url:
          'https://boardgamematcher.com/extract?url=' +
          encodeURIComponent('https://www.philibertnet.com/fr/boardgames') +
          '&utm_source=extension&utm_medium=companion&utm_content=extract-fallback',
      },
    ]);
    expect(h.isWindowClosed()).toBe(true);
  });

  test('bulk crawl paginates, deduplicates games, and cancels cleanly mid-crawl', async () => {
    let currentPage = 1;
    let triggerCancelOnSecondPageLoad = false;

    const h = createHarness({
      sendMessageImpl: (_id, msg) => {
        if (msg.action === 'countGames') return { success: true, count: 2 };
        if (msg.action === 'extractGames') {
          if (currentPage === 1) {
            return { success: true, games: [{ name: 'Catan' }, { name: 'Azul' }] };
          }
          if (currentPage === 2) {
            return { success: true, games: [{ name: 'Azul!' }, { name: 'Wingspan' }] };
          }
          return { success: true, games: [{ name: 'Should Not Reach Page 3' }] };
        }
        return { success: false };
      },
      executeScriptImpl: () => {
        if (currentPage === 1) return [{ result: 'https://www.philibertnet.com/fr/boardgames?page=2' }];
        if (currentPage === 2) return [{ result: 'https://www.philibertnet.com/fr/boardgames?page=3' }];
        return [{ result: null }];
      },
      tabsUpdateImpl: async (tabId, props, listeners) => {
        currentPage = props.url.includes('page=2') ? 2 : 3;
        if (triggerCancelOnSecondPageLoad && currentPage === 2) {
          document.getElementById('bulk-cancel-btn').click();
          return;
        }
        for (const fn of [...listeners]) {
          fn(tabId, { status: 'complete' });
        }
      },
      fetchImpl: async (url, opts) => {
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'csrf-tok' }) };
        }
        if (url.endsWith('/api/extract/preview')) {
          const payload = JSON.parse(opts.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              games: payload.games.map((g) => ({ name: g.name, status: 'known' })),
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();

    // Cancel mid-crawl while navigating from page 1 to page 2 -> stops before page 2 extraction
    triggerCancelOnSecondPageLoad = true;
    await h.workflow.handleBulkExtract();

    expect(h.updatedTabs).toHaveLength(1);
    expect(document.getElementById('card-bulk-progress').style.display).toBe('none');
    expect(document.getElementById('card-review').style.display).toBe('');
    const rowsAfterCancel = [...document.querySelectorAll('.review-game-name')].map(
      (el) => el.textContent
    );
    expect(rowsAfterCancel).toEqual(['Catan', 'Azul']);

    // Full multi-page crawl without cancel -> deduplicates 'Azul' vs 'Azul!' via normalizeName
    currentPage = 1;
    triggerCancelOnSecondPageLoad = false;
    h.updatedTabs.length = 0;
    h.state.setSiteContext({
      matchedPattern: {
        name: 'Philibert',
        selector: '.product-title',
        pagination: { next_selector: 'a.next', max_pages: 2 },
      },
    });
    await h.workflow.handleBulkExtract();

    expect(h.updatedTabs).toHaveLength(1);
    const rowsFull = [...document.querySelectorAll('.review-game-name')].map((el) => el.textContent);
    expect(rowsFull).toEqual(['Catan', 'Azul', 'Wingspan']);
  });

  test('displays shop wishlist match count badge when signed in on a supported shop', async () => {
    const h = createHarness({
      initialState: { user: { id: 1, username: 'alice' } },
      sendMessageImpl: (_id, msg) => {
        if (msg.action === 'countGames') return { success: true, count: 12 };
        if (msg.action === 'extractPageNames') {
          return { success: true, names: ['Wingspan', 'Azul!', 'Monopoly'] };
        }
        return { success: false };
      },
      runtimeSendMessageImpl: (msg) => {
        if (msg.action === 'getWishlist') {
          return { wishlist: [{ title: 'Wingspan' }, { title: 'Azul' }] };
        }
        if (msg.action === 'getStats') {
          return {
            success: true,
            stats: { lastExtraction: { count: 7, domain: 'www.philibertnet.com' } },
          };
        }
        return { success: true };
      },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();

    await new Promise((r) => setTimeout(r, 0));

    expect(document.getElementById('ctx-shop-name').textContent).toBe('Philibert');
    expect(document.getElementById('extract-btn').disabled).toBe(false);
    expect(document.getElementById('extract-btn').textContent).toBe('Extract 12 games');
    expect(document.getElementById('shop-wishlist-count').style.display).toBe('');
    expect(document.getElementById('shop-wishlist-count').textContent).toBe(
      '2 wishlist games on this page'
    );
    expect(document.getElementById('shop-last-extraction').textContent).toContain('7 games');
  });
});
