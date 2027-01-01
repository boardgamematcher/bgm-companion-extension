/**
 * @jest-environment jsdom
 */
const { describe, test, expect } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const { createPopupState } = require('../src/popup/popup-state.js');
const { normalizeFiveStar, createStarRatingWidget } = require('../src/popup/star-rating.js');
const {
  createDiscoverPlaylistWorkflow,
  formatRecommendationExplanation,
} = require('../src/popup/discover-playlist.js');

const popupHtml = fs.readFileSync(path.resolve(__dirname, '../src/popup/popup.html'), 'utf8');
const enMessages = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../_locales/en/messages.json'), 'utf8')
);
const frMessages = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../_locales/fr/messages.json'), 'utf8')
);

function makeI18n(bundle = enMessages) {
  return {
    getMessage(key, substitutions) {
      const entry = bundle[key];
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
          out = out.replace(new RegExp(`\\$${name}\\$`, 'gi'), () => resolved);
        }
      }
      return out.replace(/\$(\d+)/g, (_, n) => {
        const idx = parseInt(n, 10) - 1;
        return idx >= 0 && idx < args.length ? args[idx] : '';
      });
    },
  };
}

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

  test('implements ARIA radiogroup with roving tabindex, arrow keys, and preserves focused button node', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const calls = [];
    const widget = createStarRatingWidget({
      doc: document,
      value: 2,
      onRate: (v) => calls.push(v),
    });
    container.appendChild(widget);

    expect(widget.getAttribute('role')).toBe('radiogroup');
    const buttons = [...widget.querySelectorAll('button.bgm-star-half')];
    expect(buttons).toHaveLength(10);

    // Value 2.0 => index 3 (4th half-star) is checked and tabbable; others have tabindex="-1"
    expect(buttons[3].getAttribute('aria-checked')).toBe('true');
    expect(buttons[3].getAttribute('tabindex')).toBe('0');
    expect(buttons[0].getAttribute('tabindex')).toBe('-1');

    // Focus button 3 and click it to toggle off -> button DOM node must NOT be replaced
    buttons[3].focus();
    const focusedBefore = document.activeElement;
    buttons[3].click();
    expect(calls).toEqual([0]);
    expect(document.activeElement).toBe(focusedBefore);
    expect([...widget.querySelectorAll('button.bgm-star-half')][3]).toBe(buttons[3]);

    // ArrowRight moves focus to next half-star (0.5 -> 1.0 ...) and invokes onRate
    buttons[0].focus();
    buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(buttons[1]);
    expect(buttons[1].getAttribute('tabindex')).toBe('0');
    expect(buttons[1].getAttribute('aria-checked')).toBe('true');
    expect(buttons[0].getAttribute('tabindex')).toBe('-1');
    expect(calls).toEqual([0, 1]);

    // ArrowLeft moves focus back to buttons[0] (0.5★)
    buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(buttons[0]);
    expect(calls).toEqual([0, 1, 0.5]);

    // End jumps to 5.0★ (index 9), Delete clears to 0 without losing focus
    buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(buttons[9]);
    expect(calls).toEqual([0, 1, 0.5, 5]);

    buttons[9].dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(document.activeElement).toBe(buttons[9]);
    expect(calls).toEqual([0, 1, 0.5, 5, 0]);
  });
});

describe('Direction A Discover, Playlist, Settings & Account workflow (BGM-1578)', () => {
  function setup({ fetchImpl, localStore = {}, i18nBundle = enMessages } = {}) {
    document.documentElement.innerHTML = popupHtml;
    const state = createPopupState();
    const openedUrls = [];
    const store = { ...localStore };
    const requests = [];
    const toasts = [];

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
      i18n: makeI18n(i18nBundle),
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
      showToast: (msg, type) => toasts.push({ msg, type }),
    });
    wf.init();
    return { state, wf, openedUrls, store, requests, toasts };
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
    expect(
      document.querySelector('#discover-list .ed-btn-pl--added')?.getAttribute('aria-pressed')
    ).toBe('true');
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

  test('For me renders qualitative match_tier badges with tooltips, zero %, and localizes structured explanations', async () => {
    const { state, wf } = setup({
      i18nBundle: frMessages,
      fetchImpl: async (url) => {
        if (url.includes('/api/me/recommendations')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ratings_count: 12,
              fallback_mode: 'personalized',
              items: [
                {
                  boardgame_id: 'g-strong',
                  name: 'Dune: Imperium',
                  slug: 'dune-imperium',
                  display_rating: 4.4,
                  match_tier: 'strong',
                  is_fallback: false,
                  explanation: {
                    code: 'liked_mechanics',
                    params: {
                      anchor: 'Ark Nova',
                      m1: 'Hand Management',
                      m2: 'Worker Placement',
                    },
                  },
                  explanation_text:
                    'Because you liked Ark Nova · Hand Management & Worker Placement',
                },
                {
                  boardgame_id: 'g-good',
                  name: 'Cascadia',
                  slug: 'cascadia',
                  display_rating: 4.1,
                  match_tier: 'good',
                  is_fallback: false,
                  explanation: {
                    code: 'interest_category',
                    params: { anchor: 'Azul', category: 'Abstract' },
                  },
                },
                {
                  boardgame_id: 'g-none',
                  name: 'Heat',
                  slug: 'heat',
                  display_rating: 4.2,
                  match_tier: null,
                  is_fallback: false,
                  explanation_text: 'Legacy plain explanation',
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

    const recoList = document.getElementById('reco-list');
    const rows = recoList.querySelectorAll('.ed-row');
    expect(rows).toHaveLength(3);

    // Zero numeric % anywhere in For me
    expect(recoList.textContent).not.toMatch(/\d+\s*%/);

    // Row 0: Strong match in French + tooltip + localized explanation
    const strongBadge = rows[0].querySelector('.ed-tier-badge--strong');
    expect(strongBadge).not.toBeNull();
    expect(strongBadge.textContent).toBe('Forte affinité');
    expect(strongBadge.title).toContain('4,0★');
    expect(rows[0].querySelector('.ed-meta').textContent).toBe(
      'Parce que vous avez aimé Ark Nova · Hand Management & Worker Placement'
    );

    // Row 1: Good match in French + tooltip + localized explanation
    const goodBadge = rows[1].querySelector('.ed-tier-badge--good');
    expect(goodBadge).not.toBeNull();
    expect(goodBadge.textContent).toBe('Bon match');
    expect(goodBadge.title.length).toBeGreaterThan(10);
    expect(rows[1].querySelector('.ed-meta').textContent).toBe(
      "D'après votre intérêt pour Azul · Abstract"
    );

    // Row 2: null match_tier -> no badge, falls back to explanation_text
    expect(rows[2].querySelector('.ed-tier-badge')).toBeNull();
    expect(rows[2].querySelector('.ed-meta').textContent).toBe('Legacy plain explanation');
  });

  test('For me renders explicit fallback banner and fallback badges when fallback_mode is platform_top_fallback', async () => {
    const { state, wf } = setup({
      fetchImpl: async (url) => {
        if (url.includes('/api/me/recommendations')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ratings_count: 0,
              fallback_mode: 'platform_top_fallback',
              items: [
                {
                  boardgame_id: 'g-fb',
                  name: 'Catan',
                  slug: 'catan',
                  display_rating: 3.6,
                  match_tier: null,
                  is_fallback: true,
                  explanation: { code: 'platform_top_fallback', params: {} },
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

    const recoList = document.getElementById('reco-list');
    const banner = recoList.querySelector('.ed-fallback-banner');
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain('Top on your platforms');
    expect(banner.textContent).toContain('Rate 3+ games');

    const fbBadge = recoList.querySelector('.ed-tier-badge--fallback');
    expect(fbBadge).not.toBeNull();
    expect(fbBadge.textContent).toBe('Top on your platforms');
    expect(fbBadge.title).toContain('Popular on your selected platforms');
    expect(recoList.querySelector('.ed-meta').textContent).toBe('Top rated on your platforms');
  });

  function sampleRecommendationsPayload() {
    return {
      ratings_count: 8,
      fallback_mode: 'personalized',
      items: [
        {
          boardgame_id: 'uuid-1',
          name: 'Brass: Birmingham',
          slug: 'brass-birmingham',
          display_rating: 4.5,
          match_tier: 'strong',
          is_fallback: false,
          explanation_text: 'Strong fit',
        },
        {
          boardgame_id: 'uuid-2',
          name: '7 Wonders Duel',
          slug: '7-wonders-duel',
          display_rating: 4.2,
          match_tier: 'good',
          is_fallback: false,
          explanation_text: 'Good fit',
        },
      ],
    };
  }

  test('For me Not interested button dismisses recommendation via POST and restores on error', async () => {
    let dismissOk = true;
    const { state, wf, requests } = setup({
      fetchImpl: async (url, init) => {
        if (url.includes('/api/me/recommendations/') && url.endsWith('/dismiss')) {
          return dismissOk
            ? { ok: true, status: 200, json: async () => ({ dismissed: true }) }
            : { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
        }
        if (url.includes('/api/me/recommendations')) {
          return { ok: true, status: 200, json: async () => sampleRecommendationsPayload() };
        }
        return { ok: true, status: 200, json: async () => ({ items: [] }) };
      },
    });

    state.setUser({ id: 'u1', username: 'julien', display_name: 'Julien' });
    wf.openRecommendationsTab();
    await new Promise((r) => setTimeout(r, 20));

    const firstDismiss = document.querySelector('[data-dismiss-game-id="uuid-1"]');
    expect(firstDismiss).not.toBeNull();
    firstDismiss.click();
    await new Promise((r) => setTimeout(r, 20));

    expect(
      requests.some(
        (r) => r.method === 'POST' && r.url.endsWith('/api/me/recommendations/uuid-1/dismiss')
      )
    ).toBe(true);
    expect(document.getElementById('reco-list').textContent).not.toContain('Brass: Birmingham');
    expect(document.getElementById('reco-list').textContent).toContain('7 Wonders Duel');

    // Failure restores item
    dismissOk = false;
    document.querySelector('[data-dismiss-game-id="uuid-2"]').click();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('reco-list').textContent).toContain('7 Wonders Duel');
  });

  test('BGM-1734: clicking X does not propagate to open card and satisfies API Content-Type so card stays dismissed', async () => {
    const dismissRequests = [];
    const { state, wf, openedUrls } = setup({
      fetchImpl: async (url, init) => {
        const method = (init?.method || 'GET').toUpperCase();
        const headers = init?.headers || {};
        const ct =
          Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';

        if (url.includes('/api/me/recommendations/') && url.endsWith('/dismiss')) {
          dismissRequests.push({ url, method, contentType: ct });
          // Mirror Cloudflare WAF rule: block non-GET /api/* without Content-Type from extension Origin
          if (
            method !== 'GET' &&
            !ct.includes('application/json') &&
            !ct.includes('application/x-www-form-urlencoded') &&
            !ct.includes('multipart/form-data')
          ) {
            return {
              ok: false,
              status: 403,
              json: async () => {
                throw new Error('Unexpected HTML from WAF');
              },
            };
          }
          return { ok: true, status: 200, json: async () => ({ dismissed: true }) };
        }
        if (url.includes('/api/me/recommendations')) {
          return { ok: true, status: 200, json: async () => sampleRecommendationsPayload() };
        }
        return { ok: true, status: 200, json: async () => ({ items: [] }) };
      },
    });

    let bubbledToList = false;
    document.getElementById('reco-list').addEventListener('click', () => {
      bubbledToList = true;
    });

    state.setUser({ id: 'u1', username: 'julien', display_name: 'Julien' });
    wf.openRecommendationsTab();
    await new Promise((r) => setTimeout(r, 20));

    const dismissBtn = document.querySelector('[data-dismiss-game-id="uuid-1"]');
    expect(dismissBtn).not.toBeNull();
    expect(dismissBtn.closest('a')).toBeNull();

    dismissBtn.click();
    await new Promise((r) => setTimeout(r, 30));

    expect(bubbledToList).toBe(false);
    expect(openedUrls).toEqual([]);
    expect(dismissRequests).toHaveLength(1);
    expect(dismissRequests[0].contentType).toContain('application/json');
    expect(document.getElementById('reco-list').textContent).not.toContain('Brass: Birmingham');
    expect(document.getElementById('reco-list').textContent).toContain('7 Wonders Duel');

    // Re-rendering For You tab keeps card dismissed without reappearing
    wf.openRecommendationsTab();
    expect(document.getElementById('reco-list').textContent).not.toContain('Brass: Birmingham');
  });

  test('formatRecommendationExplanation translates all 13 structured explanation codes across locales', () => {
    const frI18n = makeI18n(frMessages);
    const tFr = (key, subs, fallback) => frI18n.getMessage(key, subs) || fallback;

    const samples = [
      [{ code: 'platform_top_fallback', params: {} }, 'Les mieux notés sur vos plateformes'],
      [
        { code: 'imported_play_platform', params: { anchor: 'Azul', platform: 'BGA' } },
        "D'après vos parties de Azul sur BGA",
      ],
      [{ code: 'imported_play', params: { anchor: 'Azul' } }, "D'après vos parties de Azul"],
      [
        { code: 'interest_mechanics', params: { anchor: 'Dune', m1: 'Deck', m2: 'Area' } },
        "D'après votre intérêt pour Dune · Deck & Area",
      ],
      [
        { code: 'interest_mechanic_depth', params: { anchor: 'Dune', m1: 'Deck' } },
        "D'après votre intérêt pour Dune · Deck & complexité similaire",
      ],
      [
        { code: 'interest_mechanic_playtime', params: { anchor: 'Dune', m1: 'Deck' } },
        "D'après votre intérêt pour Dune · Deck & durée similaire",
      ],
      [
        { code: 'interest_category', params: { anchor: 'Dune', category: 'Sci-Fi' } },
        "D'après votre intérêt pour Dune · Sci-Fi",
      ],
      [{ code: 'interest_similar', params: { anchor: 'Dune' } }, "D'après votre intérêt pour Dune"],
      [
        { code: 'liked_mechanics', params: { anchor: 'Root', m1: 'Area', m2: 'Hand' } },
        'Parce que vous avez aimé Root · Area & Hand',
      ],
      [
        { code: 'liked_mechanic_depth', params: { anchor: 'Root', m1: 'Area' } },
        'Parce que vous avez aimé Root · Area & complexité similaire',
      ],
      [
        { code: 'liked_mechanic_playtime', params: { anchor: 'Root', m1: 'Area' } },
        'Parce que vous avez aimé Root · Area & durée similaire',
      ],
      [
        { code: 'liked_category', params: { anchor: 'Root', category: 'Wargame' } },
        'Parce que vous avez aimé Root · Wargame',
      ],
      [{ code: 'liked_similar_style', params: { anchor: 'Root' } }, 'Style similaire à Root'],
    ];

    for (const [explanation, expected] of samples) {
      expect(formatRecommendationExplanation({ explanation }, tFr)).toBe(expected);
    }
  });

  test('Account drawer exposes Taste Card shortcut (?share=taste-card) and copies direct Taste Card link', async () => {
    const h = setup();
    let copiedText = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          copiedText = text;
        },
      },
    });

    h.state.setUser({
      id: 'u1',
      username: 'julien',
      display_name: 'Julien',
      ratings_count: 24,
      plays_count: 142,
      platforms: [],
      languages_spoken: ['fr'],
      timezone: 'Europe/Paris',
    });
    await new Promise((r) => setTimeout(r, 20));

    h.wf.setOverlayView('account');
    expect(document.getElementById('account-taste-card-sub').textContent).toContain('24');

    document.getElementById('account-taste-card-btn').click();
    expect(h.openedUrls[0]).toContain('/u/julien?share=taste-card');

    document.getElementById('account-copy-profile-btn').click();
    await new Promise((r) => setTimeout(r, 10));
    expect(copiedText).toBe('https://boardgamematcher.com/u/julien?share=taste-card');
    expect(h.toasts).toContainEqual({ msg: 'Taste Card link copied', type: 'success' });
  });

  test('Rate games CTAs (#account-rate-btn and recommendations nudge) open /rate with utm_content=popup-rate-games', async () => {
    const h = setup();
    const expectedUrl =
      'https://boardgamematcher.com/rate?utm_source=extension&utm_medium=companion&utm_content=popup-rate-games';

    h.state.setUser({
      id: 'u1',
      username: 'julien',
      display_name: 'Julien',
      ratings_count: 1,
      plays_count: 0,
      platforms: [],
      languages_spoken: ['fr'],
      timezone: 'Europe/Paris',
    });
    await new Promise((r) => setTimeout(r, 20));

    h.wf.setOverlayView('account');
    document.getElementById('account-rate-btn').click();
    expect(h.openedUrls[0]).toBe(expectedUrl);

    h.wf.setOverlayView(null);
    h.wf.openRecommendationsTab();
    await new Promise((r) => setTimeout(r, 20));
    const nudgeBtn = document.querySelector('#reco-list .ed-nudge .ed-cta-btn');
    expect(nudgeBtn).not.toBeNull();
    nudgeBtn.click();
    expect(h.openedUrls[1]).toBe(expectedUrl);
  });
});
