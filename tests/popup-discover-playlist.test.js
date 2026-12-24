/**
 * @jest-environment jsdom
 */
const { describe, test, expect } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const { createPopupState } = require('../src/popup/popup-state.js');
const { normalizeFiveStar, createStarRatingWidget } = require('../src/popup/star-rating.js');
const { createDiscoverPlaylistWorkflow } = require('../src/popup/discover-playlist.js');

const popupHtml = fs.readFileSync(path.resolve(__dirname, '../src/popup/popup.html'), 'utf8');

describe('BgmStarRating (0.5★–5.0★ Letterboxd widget)', () => {
  test('normalizes legacy 0–10 and 0–5 ratings to 0.5-step 5-star scale', () => {
    expect(normalizeFiveStar(null)).toBe(0);
    expect(normalizeFiveStar(0)).toBe(0);
    expect(normalizeFiveStar(4.5)).toBe(4.5);
    expect(normalizeFiveStar(8.5)).toBe(4.5);
    expect(normalizeFiveStar(9)).toBe(4.5);
    expect(normalizeFiveStar(10)).toBe(5);
  });

  test('clicking a half-star calls onRate and re-clicking clears to 0', () => {
    const calls = [];
    const widget = createStarRatingWidget({
      doc: document,
      value: 0,
      onRate: (v) => calls.push(v),
    });
    const buttons = widget.querySelectorAll('button.bgm-star-half');
    expect(buttons.length).toBe(10);

    // 4.5 stars = 9th half button (index 8)
    buttons[8].click();
    expect(calls).toEqual([4.5]);

    // Clicking same value again clears rating
    widget.querySelectorAll('button.bgm-star-half')[8].click();
    expect(calls).toEqual([4.5, 0]);
  });
});

describe('Direction A Discover, Playlist, Settings & Account workflow (BGM-1578)', () => {
  function setup({ fetchImpl, localStore = {} } = {}) {
    document.documentElement.innerHTML = popupHtml;
    const state = createPopupState();
    const openedUrls = [];
    const store = { ...localStore };
    const requests = [];

    const bgmClient = createBgmClient({
      defaultBaseUrl: 'https://boardgamematcher.com',
      fetchImpl: async (url, init) => {
        requests.push({ url, method: init?.method || 'GET', body: init?.body });
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'tok' }) };
        }
        if (fetchImpl) return fetchImpl(url, init);
        if (url.includes('/api/me/platform-arrivals')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [
                {
                  boardgame_id: 'g1',
                  name: 'Wingspan',
                  slug: 'wingspan',
                  image: 'https://img/wingspan.jpg',
                  platform_slug: 'board-game-arena',
                  platform_name: 'Board Game Arena',
                  display_rating: 4.1,
                  my_rating: null,
                  in_want_to_play: false,
                  players: '1–5',
                },
              ],
              user_platforms: [{ slug: 'board-game-arena', name: 'Board Game Arena' }],
              filtered_by_user_platforms: true,
            }),
          };
        }
        if (url.includes('/api/me/want-to-play')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [
                {
                  boardgame_id: 'g2',
                  name: 'Ark Nova',
                  slug: 'ark-nova',
                  image: 'https://img/ark-nova.jpg',
                  display_rating: 4.4,
                  my_rating: 4.5,
                  platforms: [
                    {
                      slug: 'board-game-arena',
                      name: 'Board Game Arena',
                      external_url: 'https://boardgamearena.com/gamepanel?game=arknova',
                    },
                  ],
                },
              ],
            }),
          };
        }
        if (url.includes('/api/me/recommendations')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [
                {
                  boardgame_id: 'g3',
                  name: 'Dune: Imperium',
                  slug: 'dune-imperium',
                  image: 'https://img/dune.jpg',
                  display_rating: 4.3,
                  my_rating: null,
                  in_want_to_play: false,
                  explanation_text: 'Because you loved Terraforming Mars',
                  platforms: [{ slug: 'steam', name: 'Steam' }],
                },
              ],
              used_platforms: ['steam'],
              ratings_count: 14,
              fallback_mode: 'personalized',
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });

    const chromeApi = {
      tabs: { create: ({ url }) => openedUrls.push(url) },
      storage: {
        local: {
          get: async () => ({ ...store }),
          set: async (obj) => Object.assign(store, obj),
        },
      },
    };

    const wf = createDiscoverPlaylistWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi,
    });
    wf.init();
    return { state, wf, openedUrls, store, requests };
  }

  test('loads arrivals and playlist on login, toggles wanttoplay, and renders account data', async () => {
    const { state, requests } = setup();
    state.setUser({
      id: 'u1',
      username: 'julien',
      display_name: 'Julien',
      timezone: 'Europe/Paris',
      languages_spoken: ['fr', 'en'],
      platforms: [{ slug: 'board-game-arena', name: 'Board Game Arena' }],
      ratings_count: 14,
      plays_count: 264,
    });

    await new Promise((r) => setTimeout(r, 20));

    expect(document.getElementById('discover-list').textContent).toContain('Wingspan');
    expect(document.getElementById('discover-list').textContent).toContain('★ 4.1');
    expect(document.getElementById('playlist-list').textContent).toContain('Ark Nova');
    expect(document.getElementById('account-display-name').textContent).toBe('Julien');
    expect(document.getElementById('account-timezone-val').textContent).toBe('Europe/Paris');
    expect(document.getElementById('account-languages-val').textContent).toBe('FR · EN');
    expect(document.getElementById('account-platforms-val').textContent).toBe('BGA');

    // Toggle To play bookmark on Wingspan
    const addBtn = document.querySelector('#discover-list .ed-btn-pl--add');
    expect(addBtn.getAttribute('aria-pressed')).toBe('false');
    addBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(requests.some((r) => r.url.includes('/api/collections/g1/wanttoplay'))).toBe(true);
    expect(document.getElementById('playlist-list').textContent).toContain('Wingspan');
    expect(document.querySelector('#discover-list .ed-btn-pl--added')?.getAttribute('aria-pressed')).toBe('true');
  });

  test('loads recommendations into dedicated #reco-list tab when opened', async () => {
    const { state, wf } = setup({
      fetchImpl: async (url) => {
        if (url.includes('/api/me/recommendations')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ratings_count: 14,
              items: [
                {
                  boardgame_id: 'g3',
                  name: 'Terraforming Mars',
                  slug: 'terraforming-mars',
                  display_rating: 4.3,
                  in_want_to_play: false,
                  explanation_text: 'Because you rated Ark Nova 4.5★',
                },
              ],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ items: [] }) };
      },
    });
    state.setUser({ id: 'u1', username: 'julien', display_name: 'Julien' });
    wf.openRecommendationsTab();
    await new Promise((r) => setTimeout(r, 20));

    expect(document.getElementById('reco-list').textContent).toContain('Terraforming Mars');
    expect(document.getElementById('reco-list').textContent).toContain('14');
  });

  test('in-popup Settings and Account views toggle cleanly and persist toggles', async () => {
    const { state, wf, store } = setup();
    state.setUser({ id: 'u1', username: 'julien', display_name: 'Julien' });

    wf.setOverlayView('settings');
    expect(document.getElementById('view-settings').style.display).toBe('flex');
    expect(document.getElementById('tab-panes').style.display).toBe('none');

    document.getElementById('setting-toggle-overlays').click();
    await new Promise((r) => setTimeout(r, 10));
    expect(store.overlaysEnabled).toBe(false);

    wf.setOverlayView('account');
    expect(document.getElementById('view-account').style.display).toBe('flex');
    expect(document.getElementById('view-settings').style.display).toBe('none');

    document.getElementById('account-back-btn').click();
    expect(document.getElementById('view-account').style.display).toBe('none');
    expect(document.getElementById('tab-panes').style.display).toBe('');
  });
});
