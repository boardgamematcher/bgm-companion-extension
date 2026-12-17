/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach, afterEach } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const ratingHelpers = require('../src/lib/rating.js');
const { createPopupState } = require('../src/popup/popup-state.js');
const { createGameQuickSearchWorkflow } = require('../src/popup/game-quick-search.js');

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

const WINGSPAN = {
  id: 42,
  name: 'Wingspan',
  slug: 'wingspan',
  year_published: 2019,
  min_players: 1,
  max_players: 5,
  playing_time: 70,
  weight_average: 2.46,
  display_rating: 8.2,
  users_rated: 12400,
  designers: ['Elizabeth Hargrave'],
  image_url: 'https://boardgamematcher.com/static/wingspan.jpg',
};

const AZUL = {
  id: 99,
  name: 'Azul',
  slug: 'azul',
  year_published: 2017,
  min_players: 2,
  max_players: 4,
  playing_time: 45,
  weight_average: 1.76,
  display_rating: 0,
  designers: ['Michael Kiesling'],
};

function createHarness({ initialState = {}, localStore = {}, sessionStore = {}, fetchImpl } = {}) {
  document.documentElement.innerHTML = popupHtml;

  const localData = { ...localStore };
  const sessionData = { ...sessionStore };
  const createdTabs = [];
  const switchedTabs = [];
  const searchSignals = [];
  const requests = [];

  const state = createPopupState(initialState);

  const bgmClient = createBgmClient({
    defaultBaseUrl: 'https://boardgamematcher.com',
    fetchImpl: async (url, opts = {}) => {
      requests.push({ url, method: opts.method || 'GET', signal: opts.signal });
      if (opts.signal && url.includes('/api/games/search')) {
        searchSignals.push(opts.signal);
      }
      if (url.endsWith('/api/csrf')) {
        return { ok: true, status: 200, json: async () => ({ csrftoken: 'csrf-tok' }) };
      }
      if (fetchImpl) {
        return fetchImpl(url, opts);
      }
      if (url.includes('/api/collections/me')) {
        return { ok: true, status: 200, json: async () => ({ collections: { wishlist: [1, 2] } }) };
      }
      if (url.includes('/api/games/search')) {
        return { ok: true, status: 200, json: async () => ({ games: [WINGSPAN, AZUL] }) };
      }
      if (url.includes('/api/collections/42')) {
        return { ok: true, status: 200, json: async () => ({ collection_types: ['wishlist'] }) };
      }
      if (url.includes('/api/games/wingspan/my-stats')) {
        return { ok: true, status: 200, json: async () => ({ plays: 12, win_rate: 58 }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  const chromeApi = {
    i18n: makeI18n(),
    tabs: {
      create: (opts) => createdTabs.push(opts),
    },
    storage: {
      local: {
        get: async (key) => (typeof key === 'string' ? { [key]: localData[key] } : { ...localData }),
        set: async (obj) => {
          Object.assign(localData, obj);
        },
      },
      session: {
        get: async (key) =>
          typeof key === 'string' ? { [key]: sessionData[key] } : { ...sessionData },
        remove: async (key) => {
          delete sessionData[key];
        },
      },
    },
  };

  const workflow = createGameQuickSearchWorkflow({
    state,
    bgmClient,
    ratingHelpers,
    doc: document,
    chromeApi,
    switchTab: (tabId) => switchedTabs.push(tabId),
  });

  return {
    state,
    workflow,
    localData,
    sessionData,
    createdTabs,
    switchedTabs,
    searchSignals,
    requests,
  };
}

async function flushMicrotasks(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

describe('game-quick-search workflow (src/popup/game-quick-search.js)', () => {
  let activeWorkflow = null;

  beforeEach(() => {
    jest.useFakeTimers();
    activeWorkflow = null;
  });

  afterEach(() => {
    activeWorkflow?.destroy();
    jest.useRealTimers();
  });

  test('debounces search at 250ms and aborts in-flight search request on subsequent input', async () => {
    let resolveFirstSearch;
    let callNum = 0;

    const h = createHarness({
      initialState: { user: { id: 1, username: 'alice' } },
      fetchImpl: (url, opts) => {
        if (url.includes('/api/collections/me')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ collections: { wishlist: [] } }),
          });
        }
        if (url.includes('/api/games/search')) {
          callNum += 1;
          if (callNum === 1) {
            return new Promise((resolve, reject) => {
              resolveFirstSearch = resolve;
              opts.signal.addEventListener('abort', () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              });
            });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ games: [WINGSPAN] }),
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();
    await flushMicrotasks();

    const input = document.getElementById('wishlist-input');

    // < 2 chars does not search
    input.value = 'w';
    input.dispatchEvent(new Event('input'));
    jest.advanceTimersByTime(300);
    expect(h.searchSignals).toHaveLength(0);

    // Rapid typing only triggers once after 250ms
    input.value = 'ca';
    input.dispatchEvent(new Event('input'));
    jest.advanceTimersByTime(100);
    input.value = 'catan';
    input.dispatchEvent(new Event('input'));
    expect(h.searchSignals).toHaveLength(0);

    jest.advanceTimersByTime(250);
    await flushMicrotasks();
    expect(h.searchSignals).toHaveLength(1);
    expect(h.searchSignals[0].aborted).toBe(false);

    // Typing while search 1 is still in flight aborts signal 1
    input.value = 'wingspan';
    input.dispatchEvent(new Event('input'));
    expect(h.searchSignals[0].aborted).toBe(true);
    expect(resolveFirstSearch).toBeDefined();

    jest.advanceTimersByTime(250);
    await flushMicrotasks();
    expect(h.searchSignals).toHaveLength(2);
    expect(h.searchSignals[1].aborted).toBe(false);
    expect(document.querySelectorAll('#wishlist-results .wl-result')).toHaveLength(1);
    expect(document.querySelector('.wl-name').textContent).toBe('Wingspan');
  });

  test('keyboard navigation: ArrowDown -> Enter opens detail -> ArrowRight advances -> Escape returns', async () => {
    const h = createHarness({
      initialState: { user: { id: 1, username: 'alice' } },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();
    await flushMicrotasks();

    const input = document.getElementById('wishlist-input');
    input.value = 'board';
    input.dispatchEvent(new Event('input'));
    jest.advanceTimersByTime(250);
    await flushMicrotasks();

    const rows = document.querySelectorAll('#wishlist-results .wl-result');
    expect(rows).toHaveLength(2);

    // ArrowDown highlights first result
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(rows[0].classList.contains('wl-result--highlighted')).toBe(true);

    // Enter opens detail card for Wingspan
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();
    expect(document.getElementById('gd-card').style.display).toBe('');
    expect(document.getElementById('gd-name').textContent).toBe('Wingspan');
    expect(document.getElementById('gd-rating-val').textContent).toBe('4.1');
    expect(document.getElementById('gd-specs').textContent).toContain('1–5');
    expect(document.getElementById('gd-stats-row').textContent).toContain('12');
    expect(document.querySelectorAll('#gd-pills .gd-pill')).toHaveLength(6);
    expect(document.querySelectorAll('#gd-pills .gd-pill.active')).toHaveLength(1);

    // ArrowRight navigates to Azul
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await flushMicrotasks();
    expect(document.getElementById('gd-name').textContent).toBe('Azul');
    expect(document.getElementById('gd-no-rating').style.display).toBe('');

    // ArrowLeft navigates back to Wingspan
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await flushMicrotasks();
    expect(document.getElementById('gd-name').textContent).toBe('Wingspan');

    // Escape closes detail card and restores search list
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('gd-card').style.display).toBe('none');
    expect(document.getElementById('wl-search-view').style.display).toBe('');
  });

  test('BGG /boardgame/<id>/<slug> context pre-fills search and auto-selects first match once', async () => {
    const h = createHarness({
      initialState: { user: { id: 1, username: 'alice' } },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();
    await flushMicrotasks();

    h.state.setSiteContext({
      context: 'bgg-game',
      domain: 'boardgamegeek.com',
      bggGameName: 'Wingspan',
      bggGameAutoSelect: true,
    });

    const input = document.getElementById('wishlist-input');
    expect(input.value).toBe('Wingspan');

    jest.advanceTimersByTime(250);
    await flushMicrotasks();

    expect(document.getElementById('gd-card').style.display).toBe('');
    expect(document.getElementById('gd-name').textContent).toBe('Wingspan');
    expect(h.state.getState().bggGameAutoSelect).toBe(false);

    // Subsequent manual search should list results instead of auto-selecting
    input.value = 'Azul';
    input.dispatchEvent(new Event('input'));
    jest.advanceTimersByTime(250);
    await flushMicrotasks();
    expect(document.getElementById('gd-card').style.display).toBe('none');
    expect(document.querySelectorAll('#wishlist-results .wl-result')).toHaveLength(2);
  });

  test('collection chips persist to storage.local and keep at least 1 chip selected', async () => {
    const h = createHarness({
      initialState: { user: { id: 1, username: 'alice' } },
      localStore: { selectedCollectionTypes: ['own', 'wishlist'] },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();
    await flushMicrotasks();

    expect(h.state.getSelectedTypes()).toEqual(['own', 'wishlist']);
    expect(document.querySelectorAll('#col-chips .col-chip.active')).toHaveLength(2);
    expect(document.getElementById('wishlist-count').textContent).toBe('2 games in your wishlist');

    // Toggle wishlist off -> leaves 'own' active, clears wishlist count, persists
    const wishlistChip = document.querySelector('#col-chips .col-chip[data-type-key="wishlist"]');
    wishlistChip.click();
    expect(h.state.getSelectedTypes()).toEqual(['own']);
    expect(h.localData.selectedCollectionTypes).toEqual(['own']);
    expect(document.getElementById('wishlist-count').textContent).toBe('');

    // Clicking the last remaining active chip ('own') is ignored
    const ownChip = document.querySelector('#col-chips .col-chip[data-type-key="own"]');
    ownChip.click();
    expect(h.state.getSelectedTypes()).toEqual(['own']);
    expect(h.localData.selectedCollectionTypes).toEqual(['own']);
  });

  test('paginates results > 4 and consumes pendingPopupSearch from session storage', async () => {
    const sixGames = Array.from({ length: 6 }, (_, i) => ({
      ...WINGSPAN,
      id: 100 + i,
      name: `Game ${i + 1}`,
      slug: `game-${i + 1}`,
    }));

    const h = createHarness({
      initialState: { user: { id: 1, username: 'alice' } },
      sessionStore: { pendingPopupSearch: 'Game' },
      fetchImpl: async (url) => {
        if (url.includes('/api/collections/me')) {
          return { ok: true, status: 200, json: async () => ({ collections: { wishlist: [] } }) };
        }
        if (url.includes('/api/games/search')) {
          return { ok: true, status: 200, json: async () => ({ games: sixGames }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });
    activeWorkflow = h.workflow;
    h.workflow.init();
    await flushMicrotasks();

    await h.workflow.applyPendingPopupSearch();
    expect(h.switchedTabs).toEqual(['games']);
    expect(h.sessionData.pendingPopupSearch).toBeUndefined();
    expect(document.getElementById('wishlist-input').value).toBe('Game');

    jest.advanceTimersByTime(250);
    await flushMicrotasks();

    expect(document.getElementById('wl-pagination').style.display).toBe('');
    expect(document.getElementById('wl-page-info').textContent).toBe('1 / 2');
    expect(document.querySelectorAll('#wishlist-results .wl-result')).toHaveLength(4);

    document.getElementById('wl-next').click();
    expect(document.getElementById('wl-page-info').textContent).toBe('2 / 2');
    expect(document.querySelectorAll('#wishlist-results .wl-result')).toHaveLength(2);
  });
});
