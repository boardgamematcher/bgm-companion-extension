/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach } = require('@jest/globals');
const fs = require('node:fs');
const path = require('node:path');
const {
  POST_GAME_STORAGE_KEYS,
  DISMISS_COOLDOWN_MS,
  GLOBAL_COOLDOWN_MS,
  evaluatePostGameGuardrails,
  readGuardrailPrefs,
  recordPromptShown,
  recordGameDismissed,
  recordGameOptOut,
  isBgaTablePage,
  extractBgaTableId,
  isBgaEndgameDom,
  extractBgaTableGameTitle,
  extractBgaTableGameSlug,
  extractBgaTablePlayMetadata,
} = require('../src/lib/post-game-guardrails.js');

const ACTIVE_TABLE_FIXTURE = fs.readFileSync(
  path.resolve(__dirname, 'fixtures/bga-table-active.html'),
  'utf8'
);
const FINISHED_TABLE_FIXTURE = fs.readFileSync(
  path.resolve(__dirname, 'fixtures/bga-table-finished.html'),
  'utf8'
);
const ARCHIVED_TABLE_FIXTURE = fs.readFileSync(
  path.resolve(__dirname, 'fixtures/bga-table-archived.html'),
  'utf8'
);

const NOW = 1_766_700_000_000;
const BASE_GAME = { id: 'game-uuid-1', name: 'Ark Nova', slug: 'ark-nova', bgg_id: 342942 };

function makeBaseContext(overrides = {}) {
  return {
    authenticated: true,
    overlaysEnabled: true,
    postGamePromptEnabled: true,
    game: BASE_GAME,
    userRating: null,
    optOutGameIds: [],
    dismissedByGame: {},
    lastShownAt: null,
    now: NOW,
    ...overrides,
  };
}

function createMemoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get: async (keys) => {
      if (typeof keys === 'string') {
        return keys in data ? { [keys]: data[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) {
          if (k in data) out[k] = data[k];
        }
        return out;
      }
      return { ...data };
    },
    set: async (vals) => {
      Object.assign(data, vals);
    },
  };
}

describe('Post-game BGA anti-spam guardrails (BGM-1675)', () => {
  test('allows prompt when all 7 conditions pass', () => {
    const res = evaluatePostGameGuardrails(makeBaseContext());
    expect(res).toEqual({ allowed: true, reason: null });
  });

  test('Rule 1: blocks when user is not authenticated on BGM', () => {
    const res = evaluatePostGameGuardrails(makeBaseContext({ authenticated: false }));
    expect(res).toEqual({ allowed: false, reason: 'not_authenticated' });
  });

  test('Rule 2: blocks when master overlay toggle (bgmOverlaysEnabled) is false', () => {
    const res = evaluatePostGameGuardrails(makeBaseContext({ overlaysEnabled: false }));
    expect(res).toEqual({ allowed: false, reason: 'overlays_disabled' });
  });

  test('Rule 3: blocks when dedicated Options toggle (postGamePromptEnabled) is false', () => {
    const res = evaluatePostGameGuardrails(makeBaseContext({ postGamePromptEnabled: false }));
    expect(res).toEqual({ allowed: false, reason: 'prompt_disabled' });
  });

  test('Rule 4a: blocks when game is not resolved on BGM', () => {
    const res = evaluatePostGameGuardrails(makeBaseContext({ game: null }));
    expect(res).toEqual({ allowed: false, reason: 'game_not_resolved' });
  });

  test('Rule 4b: blocks when game already has a user rating (userRating != null)', () => {
    expect(evaluatePostGameGuardrails(makeBaseContext({ userRating: 4.5 }))).toEqual({
      allowed: false,
      reason: 'already_rated',
    });
    expect(evaluatePostGameGuardrails(makeBaseContext({ userRating: 0.5 }))).toEqual({
      allowed: false,
      reason: 'already_rated',
    });
  });

  test('Rule 5: blocks when game is in permanent opt-out list', () => {
    const res = evaluatePostGameGuardrails(
      makeBaseContext({ optOutGameIds: ['other-id', 'game-uuid-1'] })
    );
    expect(res).toEqual({ allowed: false, reason: 'game_opted_out' });
  });

  test('Rule 6: blocks when game was dismissed less than 7 days ago, allows after 7 days', () => {
    const sixDaysAgo = NOW - (DISMISS_COOLDOWN_MS - 60_000);
    expect(
      evaluatePostGameGuardrails(
        makeBaseContext({ dismissedByGame: { 'game-uuid-1': sixDaysAgo } })
      )
    ).toEqual({ allowed: false, reason: 'game_dismissed_cooldown' });

    const eightDaysAgo = NOW - (DISMISS_COOLDOWN_MS + 60_000);
    expect(
      evaluatePostGameGuardrails(
        makeBaseContext({ dismissedByGame: { 'game-uuid-1': eightDaysAgo } })
      )
    ).toEqual({ allowed: true, reason: null });

    // Dismissing a different game does not block this game
    expect(
      evaluatePostGameGuardrails(makeBaseContext({ dismissedByGame: { 'other-game': sixDaysAgo } }))
    ).toEqual({ allowed: true, reason: null });
  });

  test('Rule 7: enforces global 1 prompt per day cap across all games', () => {
    const twelveHoursAgo = NOW - GLOBAL_COOLDOWN_MS / 2;
    expect(evaluatePostGameGuardrails(makeBaseContext({ lastShownAt: twelveHoursAgo }))).toEqual({
      allowed: false,
      reason: 'daily_cap_reached',
    });

    const overOneDayAgo = NOW - (GLOBAL_COOLDOWN_MS + 1000);
    expect(evaluatePostGameGuardrails(makeBaseContext({ lastShownAt: overOneDayAgo }))).toEqual({
      allowed: true,
      reason: null,
    });
  });

  test('storage helpers read defaults and persist shown, dismiss, and opt-out state', async () => {
    const storage = createMemoryStorage();
    const defaults = await readGuardrailPrefs(storage);
    expect(defaults).toEqual({
      overlaysEnabled: true,
      postGamePromptEnabled: true,
      optOutGameIds: [],
      dismissedByGame: {},
      lastShownAt: null,
    });

    await recordPromptShown(storage, NOW);
    await recordGameDismissed(storage, 'game-uuid-1', NOW);
    await recordGameOptOut(storage, 'game-uuid-2');
    await recordGameOptOut(storage, 'game-uuid-2'); // idempotent

    const updated = await readGuardrailPrefs(storage);
    expect(updated.lastShownAt).toBe(NOW);
    expect(updated.dismissedByGame).toEqual({ 'game-uuid-1': NOW });
    expect(updated.optOutGameIds).toEqual(['game-uuid-2']);
    expect(storage.data[POST_GAME_STORAGE_KEYS.lastShownAt]).toBe(NOW);
  });
});

describe('BGA /table* endgame detection & metadata extraction (BGM-1675)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    document.title = '';
  });

  test('isBgaTablePage matches boardgamearena.com/table* only', () => {
    expect(
      isBgaTablePage({
        hostname: 'boardgamearena.com',
        pathname: '/table',
        search: '?table=54829103',
      })
    ).toBe(true);
    expect(
      isBgaTablePage({
        hostname: 'en.boardgamearena.com',
        pathname: '/table',
        search: '?table=54829103',
      })
    ).toBe(true);
    expect(
      isBgaTablePage({
        hostname: 'fr.boardgamearena.com',
        pathname: '/table',
        search: '?table=54829103',
      })
    ).toBe(true);
    expect(
      isBgaTablePage({
        hostname: 'evilboardgamearena.com',
        pathname: '/table',
        search: '?table=54829103',
      })
    ).toBe(false);
    expect(
      isBgaTablePage({ hostname: 'boardgamearena.com', pathname: '/gamepanel', search: '?game=a' })
    ).toBe(false);
    expect(isBgaTablePage({ hostname: 'example.com', pathname: '/table', search: '' })).toBe(false);
  });

  test('extractBgaTableId parses positive table ID from query string', () => {
    expect(extractBgaTableId({ search: '?table=54829103' })).toBe(54829103);
    expect(extractBgaTableId({ search: '?foo=1&table=99' })).toBe(99);
    expect(extractBgaTableId({ search: '?table=0' })).toBeNull();
    expect(extractBgaTableId({ search: '?table=abc' })).toBeNull();
    expect(extractBgaTableId({ search: '' })).toBeNull();
  });

  test('isBgaEndgameDom returns false during active/lobby table and true on final scores', () => {
    document.body.innerHTML = '<div id="table_status" class="in_progress">Playing</div>';
    expect(isBgaEndgameDom(document)).toBe(false);

    document.body.innerHTML = `
      <div id="game_result">
        <div class="board-score-entry">1er - <a href="player?id=111" class="playername">Julien</a> - 114</div>
        <div class="board-score-entry">2e - <a href="player?id=222" class="playername">Alice</a> - 98</div>
      </div>
    `;
    expect(isBgaEndgameDom(document)).toBe(true);
  });

  test('extractBgaTableGameTitle resolves game title from DOM or document title', () => {
    document.body.innerHTML = '<a id="game_name" href="/gamepanel?game=arknova">Ark Nova</a>';
    expect(extractBgaTableGameTitle(document)).toBe('Ark Nova');

    document.body.innerHTML = '<span class="gamename">Wingspan</span>';
    expect(extractBgaTableGameTitle(document)).toBe('Wingspan');

    document.body.innerHTML = '';
    document.title = 'Terraforming Mars • Board Game Arena';
    expect(extractBgaTableGameTitle(document)).toBe('Terraforming Mars');
  });

  test('extractBgaTablePlayMetadata extracts tableId, playerCount, and ISO date', () => {
    document.body.innerHTML = `
      <a id="game_name">Ark Nova</a>
      <div id="game_result">
        <div class="board-score-entry">1er - <a href="player?id=111" class="playername">Me</a> - 114</div>
        <div class="board-score-entry">2e - <a href="player?id=222" class="playername">B</a> - 98</div>
        <div class="board-score-entry">3e - <a href="player?id=333" class="playername">C</a> - 84</div>
      </div>
    `;
    const meta = extractBgaTablePlayMetadata(
      document,
      { search: '?table=54829103' },
      { now: new Date('2026-12-25T19:00:00Z').getTime() }
    );
    expect(meta).toEqual({
      bgaTableId: 54829103,
      gameName: 'Ark Nova',
      playedAt: '2026-12-25',
      playerCount: 3,
    });
  });

  test('real BGA /table fixture: active table with display:none #game_result_panel is NOT endgame; finished table IS endgame (BGM-1902)', () => {
    document.documentElement.innerHTML = ACTIVE_TABLE_FIXTURE;
    expect(isBgaEndgameDom(document)).toBe(false);
    expect(extractBgaTableGameTitle(document)).toBe('Solstis');
    expect(extractBgaTableGameSlug(document)).toBe('solstis');

    // Nested endgame selectors inside a hidden ancestor must still return false
    document.getElementById('game_result_content').innerHTML =
      '<div class="board-score-entry">1st - PlayerAlpha</div>';
    expect(isBgaEndgameDom(document)).toBe(false);

    document.documentElement.innerHTML = FINISHED_TABLE_FIXTURE;
    expect(isBgaEndgameDom(document)).toBe(true);
    expect(extractBgaTableGameTitle(document)).toBe('Solstis');
    expect(extractBgaTableGameSlug(document)).toBe('solstis');

    const meta = extractBgaTablePlayMetadata(
      document,
      { search: '?table=965213460&nr=true' },
      { now: new Date('2026-12-30T16:00:00Z').getTime() }
    );
    expect(meta).toEqual({
      bgaTableId: 965213460,
      gameName: 'Solstis',
      playedAt: '2026-12-30',
      playerCount: 2,
    });
  });

  test('archived BGA /table?table=956422431 fixture: detects endgame with hidden #game_end_links, #game_result (.score-entry), and #table_stats (BGM-1959)', () => {
    document.documentElement.innerHTML = ARCHIVED_TABLE_FIXTURE;
    expect(isBgaEndgameDom(document)).toBe(true);
    expect(extractBgaTableGameTitle(document)).toBe('Voyages');
    expect(extractBgaTableGameSlug(document)).toBe('voyages');

    const meta = extractBgaTablePlayMetadata(
      document,
      { search: '?table=956422431' },
      { now: new Date('2026-12-31T14:00:00Z').getTime() }
    );
    expect(meta).toEqual({
      bgaTableId: 956422431,
      gameName: 'Voyages',
      playedAt: '2026-12-31',
      playerCount: 2,
    });

    // When #gametable_box ancestor is still display:none during initial load, endgame must be false
    document.getElementById('gametable_box').style.display = 'none';
    expect(isBgaEndgameDom(document)).toBe(false);
  });

  test('isBgaEndgameDom handles #table_stats visibility, data-table-status, and abandoned #game_result_panel (BGM-1959)', () => {
    // Isolated #table_stats inside #statistics (no #game_result_panel)
    document.body.innerHTML = `
      <div id="statistics" style="display: none;">
        <div id="table_stats"><div class="row-data">16 mn</div></div>
      </div>
    `;
    expect(isBgaEndgameDom(document)).toBe(false);
    document.getElementById('statistics').style.display = 'block';
    expect(isBgaEndgameDom(document)).toBe(true);

    // data-table-status values
    document.body.innerHTML = '<div id="table" data-table-status="play"></div>';
    expect(isBgaEndgameDom(document)).toBe(false);
    document.body.innerHTML = '<div id="table" data-table-status="finished"></div>';
    expect(isBgaEndgameDom(document)).toBe(true);
    document.body.innerHTML = '<div id="table" data-table-status="ended"></div>';
    expect(isBgaEndgameDom(document)).toBe(true);

    // Active status overrides any stale endgame node
    document.body.innerHTML =
      '<div data-table-status="play"></div><div id="table_stats">stats</div>';
    expect(isBgaEndgameDom(document)).toBe(false);

    // Abandoned #game_result_panel without #game_result_content and with empty #game_result is NOT endgame
    document.body.innerHTML = `
      <div id="game_result_panel" style="display: block;">
        <div id="game_abandonned" style="display: block;">Table abandoned</div>
        <div id="game_result"></div>
      </div>
    `;
    expect(isBgaEndgameDom(document)).toBe(false);
  });
});

describe('BGA post-game prompt UI flow & consent (BGM-1675)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  let storage;
  let sentMessages;
  let BgmBadge;
  let BgmPostGamePrompt;

  beforeEach(() => {
    jest.resetModules();
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    storage = createMemoryStorage();
    sentMessages = [];

    globalThis.chrome = {
      i18n: {
        getMessage: (k, subs) => {
          if (k === 'postGameCatchphrase' && subs?.[0]) {
            return `Tu viens de finir ${subs[0]} — note-le pour affiner tes recos et tes matchs.`;
          }
          return '';
        },
      },
      runtime: {
        sendMessage: async (msg) => {
          sentMessages.push(msg);
          return {};
        },
      },
      storage: {
        local: storage,
        onChanged: { addListener: () => {} },
      },
    };

    globalThis.BgmPostGameGuardrails = require('../src/lib/post-game-guardrails.js');
    globalThis.BgmClient = require('../src/lib/bgm-client.js').BgmClient;
    BgmBadge = require('../src/content/bgm-badge.js');
    globalThis.BgmBadge = BgmBadge;
    BgmPostGamePrompt = require('../src/content/bga-post-game-prompt.js');
  });

  function setupEndgameDom() {
    document.body.innerHTML = `
      <a id="game_name" href="/gamepanel?game=arknova">Ark Nova</a>
      <div id="game_result">
        <div class="board-score-entry">1er - <a href="player?id=111" class="playername">Me</a> - 114</div>
        <div class="board-score-entry">2e - <a href="player?id=222" class="playername">B</a> - 98</div>
      </div>
    `;
  }

  const TABLE_LOC = {
    hostname: 'boardgamearena.com',
    pathname: '/table',
    search: '?table=54829103',
  };

  test('makes zero SW network calls when postGamePromptEnabled is false or daily cap is hit', async () => {
    setupEndgameDom();
    storage.data[POST_GAME_STORAGE_KEYS.enabled] = false;

    const sendMock = jest.fn();
    const res1 = await BgmPostGamePrompt.runPostGamePromptFlow({
      doc: document,
      loc: TABLE_LOC,
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });
    expect(res1).toEqual({ shown: false, reason: 'prompt_disabled' });
    expect(sendMock).not.toHaveBeenCalled();

    storage.data[POST_GAME_STORAGE_KEYS.enabled] = true;
    storage.data[POST_GAME_STORAGE_KEYS.lastShownAt] = NOW - 60_000;
    const res2 = await BgmPostGamePrompt.runPostGamePromptFlow({
      doc: document,
      loc: TABLE_LOC,
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });
    expect(res2).toEqual({ shown: false, reason: 'daily_cap_reached' });
    expect(sendMock).not.toHaveBeenCalled();
  });

  test('mounts Prototype A card, sends no silent writes, and logs rating + play on star click', async () => {
    setupEndgameDom();
    const calls = [];
    const sendMock = async (msg) => {
      calls.push(msg);
      if (msg.action === 'resolvePostGamePrompt') {
        return {
          authenticated: true,
          user: { username: 'julien', ratings_count: 2 },
          game: BASE_GAME,
          userRating: null,
          coverInjected: true,
        };
      }
      if (msg.action === 'setGameRating') return { success: true };
      if (msg.action === 'postPlays') return { success: true, results: { posted: [{}] } };
      return {};
    };

    const res = await BgmPostGamePrompt.runPostGamePromptFlow({
      doc: document,
      loc: TABLE_LOC,
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });

    expect(res.shown).toBe(true);
    expect(storage.data[POST_GAME_STORAGE_KEYS.lastShownAt]).toBe(NOW);
    // Only resolvePostGamePrompt was sent — zero silent rating/play writes!
    expect(calls.map((c) => c.action)).toEqual(['resolvePostGamePrompt']);

    const host = document.getElementById('bgm-post-game-prompt');
    expect(host).not.toBeNull();
    const shadow = host.shadowRoot;
    expect(shadow.querySelector('.bgm-pg-catchphrase').textContent).toContain('Ark Nova');

    // Click left half of star 5 → 4.5★
    const star5 = shadow.querySelector('.bgm-pg-star-btn[data-value="5"]');
    Object.defineProperty(star5, 'offsetWidth', { value: 20 });
    const clickEvt = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(clickEvt, 'offsetX', { value: 4 });
    star5.dispatchEvent(clickEvt);
    await new Promise((r) => setTimeout(r, 0));

    const ratingCall = calls.find((c) => c.action === 'setGameRating');
    expect(ratingCall).toEqual({ action: 'setGameRating', gameId: 'game-uuid-1', rating: 4.5 });

    const playCall = calls.find((c) => c.action === 'postPlays');
    expect(playCall).toMatchObject({
      action: 'postPlays',
      platformSlug: 'board-game-arena',
      plays: [
        {
          gameName: 'Ark Nova',
          bggId: 342942,
          bga_table_id: 54829103,
          player_count: 2,
        },
      ],
    });

    // ratings_count was 2 -> now 3 -> Taste Card link appears!
    const tasteLink = shadow.querySelector('.bgm-pg-taste-link');
    expect(tasteLink).not.toBeNull();
    expect(tasteLink.getAttribute('href')).toContain('/u/julien?share=taste-card');
  });

  test('does not call postPlays when diary checkbox is unchecked, and hides Taste Card when ratings < 3', async () => {
    setupEndgameDom();
    const calls = [];
    const sendMock = async (msg) => {
      calls.push(msg);
      if (msg.action === 'resolvePostGamePrompt') {
        return {
          authenticated: true,
          user: { username: 'newuser', ratings_count: 0 },
          game: BASE_GAME,
          userRating: null,
          coverInjected: false,
        };
      }
      if (msg.action === 'setGameRating') return { success: true };
      return {};
    };

    await BgmPostGamePrompt.runPostGamePromptFlow({
      doc: document,
      loc: TABLE_LOC,
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });

    const shadow = document.getElementById('bgm-post-game-prompt').shadowRoot;
    const cb = shadow.querySelector('.bgm-pg-log-checkbox');
    cb.checked = false;

    const star4 = shadow.querySelector('.bgm-pg-star-btn[data-value="4"]');
    star4.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(calls.some((c) => c.action === 'setGameRating')).toBe(true);
    expect(calls.some((c) => c.action === 'postPlays')).toBe(false);
    expect(shadow.querySelector('.bgm-pg-taste-link')).toBeNull();
  });

  test('dismiss and permanent opt-out buttons persist local anti-spam state', async () => {
    setupEndgameDom();
    const sendMock = async (msg) => {
      if (msg.action === 'resolvePostGamePrompt') {
        return {
          authenticated: true,
          user: { username: 'julien', ratings_count: 5 },
          game: BASE_GAME,
          userRating: null,
        };
      }
      return {};
    };

    await BgmPostGamePrompt.runPostGamePromptFlow({
      doc: document,
      loc: TABLE_LOC,
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });

    const host = document.getElementById('bgm-post-game-prompt');
    host.shadowRoot.querySelector('.bgm-pg-later').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(storage.data[POST_GAME_STORAGE_KEYS.dismissedByGame]).toEqual({ 'game-uuid-1': NOW });

    // Remove and test opt-out
    host.remove();
    storage.data[POST_GAME_STORAGE_KEYS.lastShownAt] = null;
    storage.data[POST_GAME_STORAGE_KEYS.dismissedByGame] = {};
    await BgmPostGamePrompt.runPostGamePromptFlow({
      doc: document,
      loc: TABLE_LOC,
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });
    const host2 = document.getElementById('bgm-post-game-prompt');
    host2.shadowRoot.querySelector('.bgm-pg-optout').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(storage.data[POST_GAME_STORAGE_KEYS.optOutGameIds]).toEqual(['game-uuid-1']);
  });

  test('options.html toggle #post-game-prompt-toggle defaults to true and persists changes', async () => {
    const OPTIONS_HTML = fs.readFileSync(
      path.resolve(__dirname, '../src/options/options.html'),
      'utf8'
    );
    document.documentElement.innerHTML = OPTIONS_HTML;
    globalThis.chrome.storage.session = { get: async () => ({}), remove: async () => {} };

    require('../src/options/options.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 0));

    const toggle = document.getElementById('post-game-prompt-toggle');
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(true);

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 0));
    expect(storage.data.postGamePromptEnabled).toBe(false);
  });

  test('keyboard rating supports whole stars (1-5), half-star arrow preview, ARIA alerts/status, and Escape dismiss', async () => {
    setupEndgameDom();
    const calls = [];
    const sendMock = async (msg) => {
      calls.push(msg);
      if (msg.action === 'resolvePostGamePrompt') {
        return {
          authenticated: true,
          user: { username: 'julien', ratings_count: 5 },
          game: BASE_GAME,
          userRating: null,
          coverInjected: false,
        };
      }
      if (msg.action === 'setGameRating') return { success: true };
      return {};
    };

    await BgmPostGamePrompt.runPostGamePromptFlow({
      doc: document,
      loc: TABLE_LOC,
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });

    const host = document.getElementById('bgm-post-game-prompt');
    const shadow = host.shadowRoot;
    expect(shadow.querySelector('.bgm-pg-error').getAttribute('role')).toBe('alert');

    const star4 = shadow.querySelector('.bgm-pg-star-btn[data-value="4"]');
    Object.defineProperty(star4, 'offsetWidth', { value: 24 });
    star4.focus();

    // ArrowLeft from star 4 previews 3.5★ before submitting
    star4.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(shadow.querySelector('.bgm-pg-scale').textContent).toBe('3.5 ★');
    // ArrowRight restores 4.0★
    star4.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(shadow.querySelector('.bgm-pg-scale').textContent).toBe('4.0 ★');

    // Keyboard click with offsetX === 0 submits 4 (or previewed 4.0), NOT 3.5
    const kbClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: 0,
      clientX: 0,
      clientY: 0,
    });
    Object.defineProperty(kbClick, 'offsetX', { value: 0 });
    star4.dispatchEvent(kbClick);
    await new Promise((r) => setTimeout(r, 0));

    expect(calls.find((c) => c.action === 'setGameRating')).toEqual({
      action: 'setGameRating',
      gameId: 'game-uuid-1',
      rating: 4,
    });
    expect(shadow.querySelector('.bgm-pg-done').getAttribute('role')).toBe('status');

    // Escape dismisses the prompt
    shadow.querySelector('.bgm-pg-done-close').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(host.classList.contains('bgm-hidden')).toBe(true);
  });

  test('initPostGameObserver triggers on #game_result_panel unhide + sends bgaSlug in resolvePostGamePrompt (BGM-1902)', async () => {
    document.documentElement.innerHTML = ACTIVE_TABLE_FIXTURE;
    const calls = [];
    const sendMock = async (msg) => {
      calls.push(msg);
      if (msg.action === 'resolvePostGamePrompt') {
        return {
          authenticated: true,
          user: { username: 'julien', ratings_count: 5 },
          game: { id: 'solstis-uuid', name: 'Solstis', slug: 'solstis', bgg_id: 411255 },
          userRating: null,
          coverInjected: false,
        };
      }
      return {};
    };

    const obs = BgmPostGamePrompt.initPostGameObserver({
      doc: document,
      loc: {
        hostname: 'boardgamearena.com',
        pathname: '/table',
        search: '?table=970477301&nr=true',
      },
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });

    // Active state must not fire
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(0);
    expect(document.getElementById('bgm-post-game-prompt')).toBeNull();

    // Simulate BGA finishing the game: unhide #game_result_panel and populate #game_result_content
    const panel = document.getElementById('game_result_panel');
    const content = document.getElementById('game_result_content');
    content.innerHTML =
      '<div class="rank_row"><a class="playername" href="/player?id=1001">PlayerAlpha</a></div>';
    panel.style.display = 'block';

    await new Promise((r) => setTimeout(r, 400));
    obs.disconnect();

    expect(calls).toEqual([{ action: 'resolvePostGamePrompt', title: 'Solstis', bgaSlug: 'solstis' }]);
    expect(document.getElementById('bgm-post-game-prompt')).not.toBeNull();
  });

  test('initPostGameObserver triggers when #gametable_box unhides after #game_result_panel and #table_stats are already populated (BGM-1959)', async () => {
    document.documentElement.innerHTML = ARCHIVED_TABLE_FIXTURE;
    const box = document.getElementById('gametable_box');
    box.style.display = 'none';

    const calls = [];
    const sendMock = async (msg) => {
      calls.push(msg);
      if (msg.action === 'resolvePostGamePrompt') {
        return {
          authenticated: true,
          user: { username: 'julien', ratings_count: 5 },
          game: { id: 'voyages-uuid', name: 'Voyages', slug: 'voyages', bgg_id: 350736 },
          userRating: null,
          coverInjected: false,
        };
      }
      return {};
    };

    const obs = BgmPostGamePrompt.initPostGameObserver({
      doc: document,
      loc: {
        hostname: 'boardgamearena.com',
        pathname: '/table',
        search: '?table=956422431',
      },
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(0);

    // BGA unhides #gametable_box last once Dojo finishes populating panels
    box.style.display = 'block';
    await new Promise((r) => setTimeout(r, 400));
    obs.disconnect();

    expect(calls).toEqual([{ action: 'resolvePostGamePrompt', title: 'Voyages', bgaSlug: 'voyages' }]);
    expect(document.getElementById('bgm-post-game-prompt')).not.toBeNull();
  });

  test('initPostGameObserver triggers when #statistics or ancestor #table-module unhides with #table_stats (BGM-1959)', async () => {
    document.body.innerHTML = `
      <div id="table-module" style="display: none;">
        <h2><a id="table_name" href="/gamepanel?game=voyages">Voyages</a></h2>
        <div id="statistics" style="display: none;">
          <div id="table_stats"><div class="row-data">16 mn</div></div>
        </div>
      </div>
    `;

    const calls = [];
    const sendMock = async (msg) => {
      calls.push(msg);
      if (msg.action === 'resolvePostGamePrompt') {
        return {
          authenticated: true,
          user: { username: 'julien', ratings_count: 5 },
          game: { id: 'voyages-uuid', name: 'Voyages', slug: 'voyages', bgg_id: 350736 },
          userRating: null,
          coverInjected: false,
        };
      }
      return {};
    };

    const obs = BgmPostGamePrompt.initPostGameObserver({
      doc: document,
      loc: { hostname: 'boardgamearena.com', pathname: '/table', search: '?table=956422431' },
      storageLocal: storage,
      sendMessage: sendMock,
      now: () => NOW,
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(0);

    document.getElementById('statistics').style.display = 'block';
    await new Promise((r) => setTimeout(r, 400));
    expect(calls).toHaveLength(0);

    document.getElementById('table-module').style.display = 'block';
    await new Promise((r) => setTimeout(r, 400));
    obs.disconnect();

    expect(calls).toEqual([{ action: 'resolvePostGamePrompt', title: 'Voyages', bgaSlug: 'voyages' }]);
    expect(document.getElementById('bgm-post-game-prompt')).not.toBeNull();
  });

  test('logs console.debug diagnostic when a guardrail silently blocks the prompt (BGM-1959)', async () => {
    document.documentElement.innerHTML = ARCHIVED_TABLE_FIXTURE;
    const debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      const res = await BgmPostGamePrompt.runPostGamePromptFlow({
        doc: document,
        loc: { hostname: 'boardgamearena.com', pathname: '/table', search: '?table=956422431' },
        storageLocal: storage,
        sendMessage: async () => ({
          authenticated: true,
          user: { username: 'julien', ratings_count: 5 },
          game: { id: 'voyages-uuid', name: 'Voyages', slug: 'voyages' },
          userRating: 4.0,
        }),
        now: () => NOW,
      });

      expect(res).toEqual({ shown: false, reason: 'already_rated' });
      expect(debugSpy).toHaveBeenCalledWith(
        '[BGM post-game] skipped:',
        'already_rated',
        expect.objectContaining({ title: 'Voyages', bgaSlug: 'voyages' })
      );
    } finally {
      debugSpy.mockRestore();
    }
  });
});
