/**
 * @jest-environment jsdom
 */
const { describe, test, expect } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const { createPopupState } = require('../src/popup/popup-state.js');
const {
  createPlayersPanelWorkflow,
  parseNotificationsHtml,
  normalizeScorePercent,
  formatPlayerExplanationItem,
} = require('../src/popup/players-panel.js');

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

const SAMPLE_NOTIF_HTML = `
<div class="notif-list">
  <div class="notif-item unread" onclick="fetch('/api/notifications/42/read',{method:'POST'});window.location.href='/u/sophie';">
    <div class="notif-body">
      <div class="notif-text"><strong>Sophie started following you</strong></div>
      <div class="notif-time">5m ago</div>
    </div>
  </div>
  <div class="notif-item unread" onclick="fetch('/api/notifications/43/read',{method:'POST'});window.location.href='/game/wingspan#comments';">
    <div class="notif-body">
      <div class="notif-text"><strong>Marc commented on Wingspan</strong> — Great engine builder!</div>
      <div class="notif-time">1h ago</div>
    </div>
  </div>
</div>
`;

function createHarness({
  user = { id: 1, username: 'julien', languages_spoken: [], timezone: null },
  sendStatus = 200,
  matches = null,
  isColdStart = false,
  notifsHtml = SAMPLE_NOTIF_HTML,
  i18nBundle = enMessages,
} = {}) {
  document.documentElement.innerHTML = popupHtml;

  const calls = [];
  const createdTabs = [];
  const toasts = [];

  const bgmClient = createBgmClient({
    defaultBaseUrl: 'https://boardgamematcher.com',
    fetchImpl: async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET', body: opts.body, headers: opts.headers });
      if (url.endsWith('/api/csrf')) {
        return { ok: true, status: 200, json: async () => ({ csrftoken: 'tok-123' }) };
      }
      if (url.endsWith('/api/messages/unread-summary')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ count: 1, senders: ['claire'] }),
        };
      }
      if (url.endsWith('/api/notifications')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/html' },
          text: async () => notifsHtml,
        };
      }
      if (url.endsWith('/api/matches/new')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            is_cold_start: isColdStart,
            matches: matches || [
              {
                username: 'lucas',
                display_name: 'Lucas',
                score: 0.92,
                top_shared_game: 'Ark Nova',
                explanations: ['Both love heavy euros'],
                availability_slots: ['Evenings'],
              },
            ],
          }),
        };
      }
      if (url.endsWith('/api/notifications/mark-read')) {
        return { ok: true, status: 200, text: async () => '' };
      }
      if (url.includes('/api/notifications/') && url.endsWith('/read')) {
        return { ok: true, status: 200, text: async () => '' };
      }
      if (url.includes('/api/users/') && url.endsWith('/follow')) {
        return { ok: true, status: 200, text: async () => '<button>Following</button>' };
      }
      if (url.includes('/api/messages/') && url.endsWith('/send')) {
        return {
          ok: sendStatus >= 200 && sendStatus < 300,
          status: sendStatus,
          text: async () => '',
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });

  const state = createPopupState({ user });
  const chromeApi = {
    i18n: makeI18n(i18nBundle),
    tabs: { create: (opts) => createdTabs.push(opts) },
    storage: { local: { get: async () => ({}), set: async () => {} } },
  };

  const workflow = createPlayersPanelWorkflow({
    state,
    bgmClient,
    doc: document,
    chromeApi,
    showToast: (text, type) => toasts.push({ text, type }),
  });

  return { workflow, state, calls, createdTabs, toasts };
}

describe('players-panel workflow (src/popup/players-panel.js, BGM-1579)', () => {
  test('parses HTMX notification HTML and normalizes match scores', () => {
    const parsed = parseNotificationsHtml(SAMPLE_NOTIF_HTML, document);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      id: 42,
      actor_username: 'sophie',
      type: 'follow',
      is_read: false,
      url: '/u/sophie',
    });
    expect(parsed[1]).toMatchObject({
      id: 43,
      type: 'comment',
      body: 'Great engine builder!',
      url: '/game/wingspan#comments',
    });

    expect(normalizeScorePercent(0.87)).toBe(87);
    expect(normalizeScorePercent(92)).toBe(92);
    expect(normalizeScorePercent(1)).toBe(1);
    expect(normalizeScorePercent(null)).toBeNull();
  });

  test('renders Activity sub-tab with unread messages, notifications, Mark all read, and follow-back', async () => {
    const h = createHarness();
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    // Badges populated (1 unread msg + 2 unread notifs = 3 activity, 1 affinity, 1 message)
    expect(document.getElementById('players-sub-activity-badge').textContent).toBe('3');
    expect(document.getElementById('players-sub-affinities-badge').textContent).toBe('1');
    expect(document.getElementById('players-sub-messages-badge').textContent).toBe('1');

    // Follow-back button calls POST /api/users/sophie/follow
    const followBtn = document.querySelector('[data-follow-user="sophie"]');
    expect(followBtn).not.toBeNull();
    followBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(
      h.calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/users/sophie/follow'))
    ).toBe(true);
    expect(document.querySelector('[data-follow-user="sophie"]').textContent).toBe('Following');

    // Mark all read calls POST /api/notifications/mark-read and hides button
    const markAllBtn = document.getElementById('players-mark-all-read');
    expect(markAllBtn).not.toBeNull();
    markAllBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(
      h.calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/notifications/mark-read'))
    ).toBe(true);
    expect(document.getElementById('players-mark-all-read')).toBeNull();
    expect(document.getElementById('players-sub-activity-badge').textContent).toBe('1');
  });

  test('opens inline quick-reply thread from unread message and sends form-encoded body_md', async () => {
    const h = createHarness();
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    // Click unread sender row -> opens thread
    document.querySelector('[data-username="claire"]').click();
    expect(document.getElementById('players-subbar').style.display).toBe('none');
    const input = document.getElementById('players-thread-input');
    expect(input).not.toBeNull();

    // Tap quick-reply chip -> populates input
    document.querySelector('.pl-quick-chip').click();
    expect(input.value).toBe('Free tonight?');

    // Submit form -> POST /api/messages/claire/send with URL-encoded body_md
    document.getElementById('players-thread-form').dispatchEvent(new Event('submit'));
    await new Promise((r) => setTimeout(r, 0));

    const sendCall = h.calls.find(
      (c) => c.method === 'POST' && c.url.endsWith('/api/messages/claire/send')
    );
    expect(sendCall).toBeDefined();
    expect(sendCall.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(sendCall.body).toBe('body_md=Free+tonight%3F');

    // Sent bubble rendered & unread badge cleared
    expect(document.querySelector('.pl-bubble--out').textContent).toBe('Free tonight?');
    expect(document.getElementById('players-sub-messages-badge').style.display).toBe('none');

    // Back button returns to sub-tabs
    document.getElementById('players-thread-back').click();
    expect(document.getElementById('players-subbar').style.display).toBe('');
  });

  test('renders Affinities sub-tab with incomplete profile nudge and pre-filled Invite composer', async () => {
    const h = createHarness();
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    document.getElementById('players-tab-affinities').click();

    // Nudge shown because languages_spoken & timezone are missing
    expect(document.getElementById('players-profile-nudge')).not.toBeNull();

    // Match row shows Lucas + 92% + Ark Nova
    const matchRow = document.querySelector('[data-match-username="lucas"]');
    expect(matchRow).not.toBeNull();
    expect(matchRow.textContent).toContain('Lucas');
    expect(matchRow.textContent).toContain('92%');
    expect(matchRow.textContent).toContain('Ark Nova');

    // Invite opens pre-filled composer
    matchRow.querySelector('.pl-invite-btn').click();
    expect(document.getElementById('players-thread-input').value).toContain('Ark Nova');
  });

  test('shows friendly inline error when server returns 403 NotFriendsError', async () => {
    const h = createHarness({ sendStatus: 403 });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    h.workflow.openThread({ username: 'lucas', displayName: 'Lucas', prefill: 'Hello!' });
    document.getElementById('players-thread-form').dispatchEvent(new Event('submit'));
    await new Promise((r) => setTimeout(r, 0));

    expect(document.querySelector('.pl-thread-error').textContent).toContain('friends');
    expect(document.getElementById('players-thread-input').value).toBe('Hello!');
  });

  test('renders object-shaped top_shared_game without [object Object] and avoids duplicate game name', async () => {
    const h = createHarness({
      matches: [
        {
          username: 'claire',
          display_name: 'Claire',
          score: 0.88,
          top_shared_game: { name: 'Azul', my_rating: 4, their_rating: 4 },
          explanations: ['4★ on Azul like you'],
        },
      ],
    });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    document.getElementById('players-tab-affinities').click();
    const row = document.querySelector('[data-match-username="claire"]');
    expect(row).not.toBeNull();
    expect(row.textContent).not.toContain('[object Object]');
    expect(row.textContent).toContain('4★ on Azul like you');

    row.querySelector('.pl-invite-btn').click();
    expect(document.getElementById('players-thread-input').value).toContain('Azul');
    expect(document.getElementById('players-thread-input').value).not.toContain('[object Object]');
  });

  test('renders confidence (~% moderate vs high tooltip), hides % below 55, localizes explanation_items, and shows pedagogical catchphrase', async () => {
    const h = createHarness({
      i18nBundle: frMessages,
      user: { id: 1, username: 'julien', languages_spoken: ['fr'], timezone: 'Europe/Paris' },
      matches: [
        {
          username: 'alice',
          display_name: 'Alice',
          score: 78,
          confidence: 'moderate',
          taste_similarity: { score: 78, shared_rated_count: 4, confidence: 'moderate' },
          shared_game_count: 4,
          top_shared_game: { name: 'Wingspan', my_rating: 4.5, their_rating: 4.5 },
          explanation_items: [
            {
              code: 'shared_rated_boardgame',
              params: { boardgame: 'Wingspan', rating: '4.5', my_rating: 4.5, their_rating: 4.5 },
            },
            { code: 'shared_availability', params: { slot: 'fri_evening' } },
          ],
          explanations: ['4.5★ on Wingspan like you', 'Plays Friday evenings'],
        },
        {
          username: 'bob',
          display_name: 'Bob',
          score: 84,
          confidence: 'high',
          taste_similarity: { score: 84, shared_rated_count: 10, confidence: 'high' },
          shared_game_count: 10,
          explanation_items: [
            { code: 'shared_interest', params: { boardgame: 'Terraforming Mars' } },
            { code: 'mutual_friends', params: { count: 2 } },
          ],
        },
        {
          username: 'charlie',
          display_name: 'Charlie',
          score: 48,
          confidence: 'moderate',
          taste_similarity: { score: 48, shared_rated_count: 4, confidence: 'moderate' },
          shared_game_count: 4,
          explanation_items: [{ code: 'play_pace_turn_based', params: {} }],
        },
      ],
    });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    document.getElementById('players-tab-affinities').click();

    // Pedagogical catchphrase present in Matches subtab
    const catchEl = document.querySelector('.pl-matches-catch');
    expect(catchEl).not.toBeNull();
    expect(catchEl.textContent).toContain('3');

    // Moderate confidence -> ~78% + French tooltip
    const aliceRow = document.querySelector('[data-match-username="alice"]');
    const aliceScore = aliceRow.querySelector('.pl-score');
    expect(aliceScore.textContent).toBe('~78%');
    expect(aliceScore.title).toContain('4');
    expect(aliceScore.title).toContain('8');
    expect(aliceRow.textContent).toContain('4.5★ sur Wingspan comme vous');
    expect(aliceRow.textContent).toContain('vendredi soir');

    // High confidence -> 84% + French tooltip + localized explanation_items
    const bobRow = document.querySelector('[data-match-username="bob"]');
    const bobScore = bobRow.querySelector('.pl-score');
    expect(bobScore.textContent).toBe('84%');
    expect(bobScore.title).toContain('10');
    expect(bobRow.textContent).toContain('Terraforming Mars');
    expect(bobRow.textContent).toContain('2 amis en commun');

    // Below 55% -> score hidden, practical explanation still shown in French
    const charlieRow = document.querySelector('[data-match-username="charlie"]');
    expect(charlieRow.querySelector('.pl-score')).toBeNull();
    expect(charlieRow.textContent).toContain('Tour par tour');
  });

  test('formatPlayerExplanationItem translates structured player explanation codes and slots in French', () => {
    const frI18n = makeI18n(frMessages);
    const tFr = (key, subs, fallback) => frI18n.getMessage(key, subs) || fallback;

    expect(
      formatPlayerExplanationItem(
        { code: 'shared_play_session', params: { boardgame: 'Root' } },
        tFr
      )
    ).toBe('Vous avez tous les deux joué à Root');
    expect(formatPlayerExplanationItem({ code: 'mutual_friends', params: { count: 1 } }, tFr)).toBe(
      '1 ami en commun'
    );
    expect(
      formatPlayerExplanationItem(
        { code: 'shared_platforms', params: { platforms: ['BGA', 'Yucata'] } },
        tFr
      )
    ).toBe('BGA, Yucata');
    expect(
      formatPlayerExplanationItem(
        { code: 'shared_languages', params: { languages: ['FR', 'EN'] } },
        tFr
      )
    ).toBe('FR, EN');
    expect(formatPlayerExplanationItem({ code: 'play_pace_realtime', params: {} }, tFr)).toBe(
      'Temps réel'
    );
    expect(formatPlayerExplanationItem({ code: 'similar_taste', params: {} }, tFr)).toBe(
      'Goûts similaires'
    );
    expect(
      formatPlayerExplanationItem(
        { code: 'cold_start_reason', params: { reason: 'Friend of a friend' } },
        tFr
      )
    ).toBe("Ami d'un ami");
    expect(
      formatPlayerExplanationItem(
        { code: 'shared_availability', params: { slot: 'sun_morning' } },
        tFr
      )
    ).toBe('Joue le dimanche matin');
  });

  test('hides % when shared_rated_count < 3 or cold_start is true or score is 1, shows cold-start banner, and formats top_shared_game ratings fallback', async () => {
    const h = createHarness({
      i18nBundle: frMessages,
      isColdStart: true,
      user: { id: 1, username: 'julien', languages_spoken: ['fr'], timezone: 'Europe/Paris' },
      matches: [
        {
          username: 'few_shared',
          display_name: 'Few Shared',
          score: 75,
          confidence: null,
          taste_similarity: { score: 75, shared_rated_count: 2, confidence: null },
          shared_game_count: 2,
          top_shared_game: { name: 'Azul', my_rating: 4.5, their_rating: 4 },
        },
        {
          username: 'cold_item',
          display_name: 'Cold Item',
          score: 82,
          confidence: 'high',
          cold_start: true,
          explanations: ['Plateformes communes'],
        },
        {
          username: 'one_pct',
          display_name: 'One Pct',
          score: 1,
          confidence: 'moderate',
          taste_similarity: { score: 1, shared_rated_count: 3, confidence: 'moderate' },
        },
      ],
    });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 0));

    document.getElementById('players-tab-affinities').click();

    const banner = document.querySelector('.pl-coldstart-banner');
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain('Démarrage à froid');

    const fewRow = document.querySelector('[data-match-username="few_shared"]');
    expect(fewRow.querySelector('.pl-score')).toBeNull();
    expect(fewRow.textContent).toContain('Azul (4.5★ / 4★)');

    const coldRow = document.querySelector('[data-match-username="cold_item"]');
    expect(coldRow.querySelector('.pl-score')).toBeNull();

    const oneRow = document.querySelector('[data-match-username="one_pct"]');
    expect(oneRow.querySelector('.pl-score')).toBeNull();
  });

  test('wires Invite on matches with user_id to POST /api/play-invitations, handles 422 platform_alias_required, and falls back to DM if game cleared', async () => {
    let inviteAttempt = 0;
    const requests = [];
    document.documentElement.innerHTML = popupHtml;

    const bgmClient = createBgmClient({
      defaultBaseUrl: 'https://boardgamematcher.com',
      fetchImpl: async (url, opts = {}) => {
        requests.push({ url, method: opts.method || 'GET', body: opts.body });
        if (url.endsWith('/api/csrf')) {
          return { ok: true, status: 200, json: async () => ({ csrftoken: 'tok' }) };
        }
        if (url.endsWith('/api/messages/unread-summary')) {
          return { ok: true, status: 200, json: async () => ({ count: 0, senders: [] }) };
        }
        if (url.endsWith('/api/notifications')) {
          return { ok: true, status: 200, json: async () => ({ notifications: [] }) };
        }
        if (url.endsWith('/api/matches/new')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              matches: [
                {
                  user_id: '00000000-0000-0000-0000-000000000002',
                  username: 'camille',
                  display_name: 'Camille',
                  score: 88,
                  confidence: 'high',
                  top_shared_game: { name: "Can't Stop", my_rating: 4.5, their_rating: 4 },
                },
              ],
            }),
          };
        }
        if (url.includes('/api/search/games?q=')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              games: [{ id: '11111111-1111-1111-1111-111111111111', name: "Can't Stop" }],
            }),
          };
        }
        if (url.endsWith('/api/play-invitations') && opts.method === 'POST') {
          inviteAttempt += 1;
          if (inviteAttempt === 1) {
            return {
              ok: false,
              status: 422,
              json: async () => ({
                error: 'platform_alias_required',
                platform_name: 'Board Game Arena',
                platform_slug: 'board-game-arena',
              }),
            };
          }
          return {
            ok: true,
            status: 201,
            json: async () => ({ invitation: { id: 'inv-99' } }),
          };
        }
        if (url.endsWith('/api/messages/camille/send')) {
          return { ok: true, status: 200, text: async () => '' };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    const toasts = [];
    const state = createPopupState({
      user: { id: '00000000-0000-0000-0000-000000000001', username: 'julien' },
    });
    const wf = createPlayersPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi: {
        i18n: makeI18n(enMessages),
        tabs: { create: () => {} },
        storage: { local: { get: async () => ({}), set: async () => {} } },
      },
      showToast: (text, type) => toasts.push({ text, type }),
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 20));

    document.getElementById('players-tab-affinities').click();
    document.querySelector('[data-match-username="camille"] .pl-invite-btn').click();
    await new Promise((r) => setTimeout(r, 20));

    // Game auto-resolved from top_shared_game
    expect(document.querySelector('.pl-invite-selected')?.textContent).toContain("Can't Stop");

    // First submit returns 422 platform_alias_required -> inline alias input shown
    document.getElementById('players-invite-form').dispatchEvent(new Event('submit'));
    await new Promise((r) => setTimeout(r, 20));
    const aliasInput = document.getElementById('players-invite-alias-input');
    expect(aliasInput).not.toBeNull();
    expect(document.querySelector('.pl-thread-error').textContent).toContain('Board Game Arena');

    // Fill alias and resubmit -> 201 Created
    aliasInput.value = 'julien_bga';
    aliasInput.dispatchEvent(new Event('input'));
    document.getElementById('players-invite-form').dispatchEvent(new Event('submit'));
    await new Promise((r) => setTimeout(r, 20));

    const postInvites = requests.filter(
      (r) => r.method === 'POST' && r.url.endsWith('/api/play-invitations')
    );
    expect(postInvites).toHaveLength(2);
    expect(JSON.parse(postInvites[1].body)).toMatchObject({
      recipient_id: '00000000-0000-0000-0000-000000000002',
      boardgame_id: '11111111-1111-1111-1111-111111111111',
      platform_alias: 'julien_bga',
    });
    expect(toasts.some((t) => t.type === 'success' && t.text.includes('Camille'))).toBe(true);

    // Reopen invite, clear game -> falls back to DM
    document.querySelector('[data-match-username="camille"] .pl-invite-btn').click();
    await new Promise((r) => setTimeout(r, 20));
    document.getElementById('players-invite-clear-game').click();
    expect(document.getElementById('players-invite-submit').textContent).toContain('DM');
    document.getElementById('players-invite-form').dispatchEvent(new Event('submit'));
    await new Promise((r) => setTimeout(r, 20));
    expect(
      requests.some((r) => r.method === 'POST' && r.url.endsWith('/api/messages/camille/send'))
    ).toBe(true);
  });

  test('Cold-start Rate games CTA opens /rate with utm_content=popup-rate-games', async () => {
    const h = createHarness({ isColdStart: true });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 20));

    document.getElementById('players-tab-affinities').click();
    const csBtn = document.querySelector('.pl-coldstart-banner .ed-cta-btn');
    expect(csBtn).not.toBeNull();
    csBtn.click();

    expect(h.createdTabs).toHaveLength(1);
    expect(h.createdTabs[0].url).toBe(
      'https://boardgamematcher.com/rate?utm_source=extension&utm_medium=companion&utm_content=popup-rate-games'
    );
  });

  test('BGM-1878: omits redundant View button, renders discrete chevron, and deep-links badge_code', async () => {
    const htmlWithBadge = `<div class="notif-list">
      <div class="notif-item unread" data-badge-code="underdog_lover" onclick="fetch('/api/notifications/91/read',{method:'POST'});window.location.href='/badges';">
        <div class="notif-body">
          <div class="notif-text"><strong>🏆 Vous avez débloqué Underdog Lover</strong> — Argent · Notez une pépite (+30 XP)</div>
          <div class="notif-time">il y a 2 h</div>
        </div>
      </div>
      <div class="notif-item unread" data-badge-code="first_review" onclick="fetch('/api/notifications/92/read',{method:'POST'});window.location.href='/badges#badge-first_review';">
        <div class="notif-body">
          <div class="notif-text"><strong>🏆 Vous avez débloqué Two Cents</strong> — Bronze (+50 XP)</div>
          <div class="notif-time">il y a 3 h</div>
        </div>
      </div>
    </div>`;

    const parsed = parseNotificationsHtml(htmlWithBadge, document);
    expect(parsed[0].metadata).toEqual({ badge_code: 'underdog_lover' });
    expect(parsed[1].metadata).toEqual({ badge_code: 'first_review' });

    const h = createHarness({ notifsHtml: htmlWithBadge });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 20));

    // No redundant "View ↗" button inside notification rows
    expect(document.querySelectorAll('.pl-actions .pl-inline-btn')).toHaveLength(0);
    // Discrete chevron rendered on clickable notification rows
    const chevrons = document.querySelectorAll('.pl-row .pl-row-chevron');
    expect(chevrons).toHaveLength(2);
    const notifRows = Array.from(chevrons).map((c) => c.closest('.pl-row'));

    // Clicking legacy /badges row with data-badge-code routes to trophy-case anchor
    notifRows[0].click();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.createdTabs[0].url).toBe(
      'https://boardgamematcher.com/badges?tab=trophy-case&utm_source=extension&utm_medium=companion&utm_content=players-panel#badge-underdog_lover'
    );

    // Clicking row that already has #badge-first_review preserves its explicit anchor
    document.querySelectorAll('.pl-row .pl-row-chevron')[1].closest('.pl-row').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.createdTabs[1].url).toBe(
      'https://boardgamematcher.com/badges?utm_source=extension&utm_medium=companion&utm_content=players-panel#badge-first_review'
    );
  });
});
