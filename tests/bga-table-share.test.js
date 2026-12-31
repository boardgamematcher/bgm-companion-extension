/**
 * @jest-environment jsdom
 */
const { describe, test, expect } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const { createPopupState } = require('../src/popup/popup-state.js');
const {
  isBgaTableUrl,
  isValidBgaTableLink,
  normalizeBgaTableLink,
  extractBgaTableInfoFromPage,
  createBgaTableShareWorkflow,
} = require('../src/popup/bga-table-share.js');

const ACTIVE_TABLE_FIXTURE = fs.readFileSync(
  path.resolve(__dirname, 'fixtures/bga-table-active.html'),
  'utf8'
);
const FINISHED_TABLE_FIXTURE = fs.readFileSync(
  path.resolve(__dirname, 'fixtures/bga-table-finished.html'),
  'utf8'
);

const popupHtml = fs.readFileSync(path.resolve(__dirname, '../src/popup/popup.html'), 'utf8');
const enMessages = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../_locales/en/messages.json'), 'utf8')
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

function setupHarness({
  tabUrl = 'https://boardgamearena.com/table?table=48291042',
  user = { id: 'u-me', username: 'julien', display_name: 'Julien' },
  extracted = { gameName: "Can't Stop", inviteUrl: 'https://bga.li/t/48291042' },
  acceptedInvitations = [],
  unreadSenders = [],
} = {}) {
  document.documentElement.innerHTML = popupHtml;
  const requests = [];
  const openedUrls = [];
  const toasts = [];
  const switchedTabs = [];
  const store = {};

  const bgmClient = createBgmClient({
    defaultBaseUrl: 'https://boardgamematcher.com',
    fetchImpl: async (url, opts = {}) => {
      requests.push({ url, method: opts.method || 'GET', body: opts.body });
      if (url.endsWith('/api/csrf')) {
        return { ok: true, status: 200, json: async () => ({ csrftoken: 'tok' }) };
      }
      if (url.endsWith('/api/play-invitations')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ incoming: [], outgoing: [], accepted: acceptedInvitations }),
        };
      }
      if (url.includes('/table-link') && opts.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'shared',
            table_url: JSON.parse(opts.body).table_url,
            table_shared_at: '2026-12-25T22:00:00Z',
            message_url: '/messages/camille',
          }),
        };
      }
      if (url.endsWith('/api/messages/unread-summary')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ count: unreadSenders.length, senders: unreadSenders }),
        };
      }
      if (url.includes('/api/messages/') && url.endsWith('/send')) {
        return { ok: true, status: 200, text: async () => '' };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });

  const state = createPopupState({
    user,
    siteContext: tabUrl.includes('boardgamearena.com') ? 'bga' : 'neutral',
    activeTab: { id: 77, url: tabUrl },
  });

  const chromeApi = {
    i18n: makeI18n(enMessages),
    tabs: { create: ({ url }) => openedUrls.push(url) },
    scripting: {
      executeScript: async () => [{ result: extracted }],
    },
    storage: {
      local: {
        get: async (key) => (typeof key === 'string' ? { [key]: store[key] } : { ...store }),
        set: async (obj) => Object.assign(store, obj),
      },
    },
  };

  const workflow = createBgaTableShareWorkflow({
    state,
    bgmClient,
    doc: document,
    chromeApi,
    switchTab: (t) => switchedTabs.push(t),
    showToast: (text, type) => toasts.push({ text, type }),
  });

  return { workflow, state, requests, openedUrls, toasts, switchedTabs, store };
}

describe('BGA table share banner (src/popup/bga-table-share.js, BGM-1674)', () => {
  test('validates BGA /table* URLs and strict BGA table link allowlist', () => {
    expect(isBgaTableUrl('https://boardgamearena.com/table?table=48291042')).toBe(true);
    expect(isBgaTableUrl('https://en.boardgamearena.com/table?table=48291042')).toBe(true);
    expect(isBgaTableUrl('https://fr.boardgamearena.com/table?table=48291042')).toBe(true);
    expect(isBgaTableUrl('https://DE.BOARDGAMEARENA.COM/table?table=48291042')).toBe(true);
    expect(isBgaTableUrl('https://evilboardgamearena.com/table?table=48291042')).toBe(false);
    expect(isBgaTableUrl('https://boardgamearena.com/gamepanel?game=cantstop')).toBe(false);
    expect(isBgaTableUrl('https://example.com/table?table=123')).toBe(false);

    expect(isValidBgaTableLink('https://bga.li/t/48291042')).toBe(true);
    expect(isValidBgaTableLink('https://boardgamearena.com/table?table=48291042')).toBe(true);
    expect(isValidBgaTableLink('https://en.boardgamearena.com/table?table=48291042')).toBe(true);
    expect(isValidBgaTableLink('https://fr.boardgamearena.com/table?table=48291042')).toBe(true);
    expect(isValidBgaTableLink('https://evilboardgamearena.com/table?table=48291042')).toBe(false);
    expect(isValidBgaTableLink('https://bga.li/t/0')).toBe(false);
    expect(isValidBgaTableLink('https://evil.com/table?table=123')).toBe(false);
  });

  test('accepts launched-table URLs /<num>/<game>?table=<id> on fr.boardgamearena.com (BGM-1835)', () => {
    const url = 'https://fr.boardgamearena.com/12/solstis?table=970477301';
    expect(isBgaTableUrl(url)).toBe(true);
    expect(isBgaTableUrl('https://fr.boardgamearena.com/12/solstis')).toBe(false);
    expect(isBgaTableUrl('https://evilboardgamearena.com/12/solstis?table=1')).toBe(false);
    expect(normalizeBgaTableLink(url)).toBe('https://boardgamearena.com/table?table=970477301');
    expect(isValidBgaTableLink('https://fr.boardgamearena.com/12/solstis?table=abc')).toBe(false);
  });

  test('extractBgaTableInfoFromPage strips FR "Jouer à" document.title prefix (BGM-1835)', () => {
    document.documentElement.innerHTML = '<head></head><body></body>';
    document.title = 'Jouer à Solstis • Board Game Arena';
    expect(extractBgaTableInfoFromPage().gameName).toBe('Solstis');
    document.title = 'Play Solstis • Board Game Arena';
    expect(extractBgaTableInfoFromPage().gameName).toBe('Solstis');
    document.title = "Jouer à L'Auberge sanglante | Board Game Arena";
    expect(extractBgaTableInfoFromPage().gameName).toBe("L'Auberge sanglante");
  });

  test('State 1: detected bga.li/t/... link enables 1-click share to accepted PlayInvitation & marks seen locally', async () => {
    const h = setupHarness({
      acceptedInvitations: [
        {
          id: 'inv-42',
          sender_id: 'u-me',
          sender_username: 'julien',
          recipient_id: 'u-camille',
          recipient_username: 'camille',
          recipient_display_name: 'Camille',
          boardgame_name: "Can't Stop",
        },
      ],
      unreadSenders: ['lucas'],
    });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 20));

    const banner = document.getElementById('bga-table-share-banner');
    expect(banner.style.display).not.toBe('none');
    expect(document.getElementById('bga-share-detected-pill').textContent).toContain(
      'bga.li/t/48291042'
    );

    const shareBtn = document.querySelector('[data-share-partner="camille"]');
    expect(shareBtn.disabled).toBe(false);
    shareBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    const postCall = h.requests.find(
      (r) => r.method === 'POST' && r.url.endsWith('/api/play-invitations/inv-42/table-link')
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(postCall.body)).toEqual({ table_url: 'https://bga.li/t/48291042' });
    expect(document.getElementById('bga-share-sent-box')).not.toBeNull();
    expect(h.store.notifiedPlayInviteIds).toContain('table:inv-42:2026-12-25T22:00:00Z');
  });

  test('State 2: manual paste keeps CTA disabled until valid BGA link is pasted, then sends DM', async () => {
    const h = setupHarness({
      extracted: { gameName: 'Azul', inviteUrl: '' },
      acceptedInvitations: [],
      unreadSenders: [{ username: 'lucas', display_name: 'Lucas' }],
    });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 20));

    const input = document.getElementById('bga-share-url-input');
    const dmBtn = document.querySelector('[data-share-partner="lucas"]');
    expect(input).not.toBeNull();
    expect(dmBtn.disabled).toBe(true);

    // Invalid URL keeps disabled
    input.value = 'https://not-bga.example/123';
    input.dispatchEvent(new Event('input'));
    expect(dmBtn.disabled).toBe(true);

    // Valid BGA table URL enables CTA
    input.value = 'https://en.boardgamearena.com/table?table=998877';
    input.dispatchEvent(new Event('input'));
    expect(dmBtn.disabled).toBe(false);

    dmBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    const dmCall = h.requests.find(
      (r) => r.method === 'POST' && r.url.endsWith('/api/messages/lucas/send')
    );
    expect(dmCall).toBeDefined();
    expect(dmCall.body).toContain('998877');
  });

  test('State 3: no recipients shows empty state with Pick a player CTA switching to Social tab', async () => {
    const h = setupHarness({
      extracted: { gameName: 'Azul', inviteUrl: 'https://bga.li/t/112233' },
      acceptedInvitations: [],
      unreadSenders: [],
    });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 20));

    expect(document.getElementById('bga-share-empty')).not.toBeNull();
    document.getElementById('bga-share-pick-player-btn').click();
    expect(h.switchedTabs).toEqual(['dashboard']);
  });

  test('stays hidden on non-table tabs or when signed out', async () => {
    const h = setupHarness({
      tabUrl: 'https://boardgamearena.com/gamestats?player=123',
    });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('bga-table-share-banner').style.display).toBe('none');
  });

  test('normalizes &nr=true BGA table URLs to canonical https://boardgamearena.com/table?table=<id> (BGM-1902)', async () => {
    expect(normalizeBgaTableLink('https://boardgamearena.com/table?table=970477301&nr=true')).toBe(
      'https://boardgamearena.com/table?table=970477301'
    );
    expect(
      normalizeBgaTableLink('https://fr.boardgamearena.com/table?nr=true&table=970477301')
    ).toBe('https://boardgamearena.com/table?table=970477301');
    expect(normalizeBgaTableLink('https://bga.li/t/970477301')).toBe('https://bga.li/t/970477301');
    expect(
      normalizeBgaTableLink('https://evilboardgamearena.com/table?table=970477301&nr=true')
    ).toBeNull();

    expect(isValidBgaTableLink('https://boardgamearena.com/table?table=970477301&nr=true')).toBe(
      true
    );

    const h = setupHarness({
      tabUrl: 'https://boardgamearena.com/table?table=970477301&nr=true',
      extracted: { gameName: 'Solstis', bgaSlug: 'solstis', inviteUrl: '', isEndgame: false },
      acceptedInvitations: [
        {
          id: 'inv-99',
          sender_id: 'u-me',
          sender_username: 'julien',
          recipient_id: 'u-camille',
          recipient_username: 'camille',
          recipient_display_name: 'Camille',
          boardgame_name: 'Solstis',
        },
      ],
    });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 20));

    const input = document.getElementById('bga-share-url-input');
    const shareBtn = document.querySelector('[data-share-partner="camille"]');
    input.value = 'https://en.boardgamearena.com/table?table=970477301&nr=true';
    input.dispatchEvent(new Event('input'));
    expect(shareBtn.disabled).toBe(false);

    shareBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    const postCall = h.requests.find(
      (r) => r.method === 'POST' && r.url.endsWith('/api/play-invitations/inv-99/table-link')
    );
    expect(JSON.parse(postCall.body)).toEqual({
      table_url: 'https://boardgamearena.com/table?table=970477301',
    });
  });

  test('extractBgaTableInfoFromPage reads a#table_name, bgaSlug, and endgame state on real BGA DOM (BGM-1902)', () => {
    document.documentElement.innerHTML = ACTIVE_TABLE_FIXTURE;
    expect(extractBgaTableInfoFromPage()).toEqual({
      gameName: 'Solstis',
      bgaSlug: 'solstis',
      inviteUrl: 'https://bga.li/t/970477301',
      isEndgame: false,
    });

    document.documentElement.innerHTML = FINISHED_TABLE_FIXTURE;
    expect(extractBgaTableInfoFromPage()).toEqual({
      gameName: 'Solstis',
      bgaSlug: 'solstis',
      inviteUrl: '',
      isEndgame: true,
    });
  });

  test('hides BGA table share banner without fetching invitations when active /table tab is already finished (BGM-1902)', async () => {
    const h = setupHarness({
      tabUrl: 'https://boardgamearena.com/table?table=965213460',
      extracted: { gameName: 'Solstis', bgaSlug: 'solstis', inviteUrl: '', isEndgame: true },
      acceptedInvitations: [
        {
          id: 'inv-99',
          sender_id: 'u-me',
          sender_username: 'julien',
          recipient_id: 'u-camille',
          recipient_username: 'camille',
          recipient_display_name: 'Camille',
          boardgame_name: 'Solstis',
        },
      ],
    });
    h.workflow.init();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('bga-table-share-banner').style.display).toBe('none');
    expect(h.requests).toHaveLength(0);
  });
});
