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
} = require('../src/popup/players-panel.js');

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
          text: async () => SAMPLE_NOTIF_HTML,
        };
      }
      if (url.endsWith('/api/matches/new')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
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
        return { ok: sendStatus >= 200 && sendStatus < 300, status: sendStatus, text: async () => '' };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });

  const state = createPopupState({ user });
  const chromeApi = {
    i18n: makeI18n(),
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
});
