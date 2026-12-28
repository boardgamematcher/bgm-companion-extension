const { describe, test, expect } = require('@jest/globals');
const {
  ACTIVE_REFRESH_TTL_MS,
  normalizeKnownMap,
  shouldSyncTournament,
  normalizeStatus,
  normalizeFormat,
  extractTournamentResults,
  extractInlineRequestToken,
  parseGameList,
  isGroupPage,
  isTournamentPage,
  runTournamentScraper,
  scrapeAndSync,
} = require('../src/content/bga-tournament-scraper.js');

describe('bga-tournament-scraper (BGM-1567)', () => {
  test('normalizeKnownMap migrates legacy array into TTL map', () => {
    const map = normalizeKnownMap(['566696', '566697']);
    expect(map['566696']).toEqual({ status: 'open', lastSyncedAt: 0, hasPodium: false });
    expect(map['566697']).toEqual({ status: 'open', lastSyncedAt: 0, hasPodium: false });
  });

  test('shouldSyncTournament enforces TTL for active and stops once finished with podium', () => {
    const now = 1_700_000_000_000;
    // Unknown -> sync
    expect(shouldSyncTournament(undefined, { now })).toBe(true);
    // Open recently synced -> skip
    expect(
      shouldSyncTournament(
        { status: 'open', lastSyncedAt: now - 60_000, hasPodium: false },
        { now }
      )
    ).toBe(false);
    // Open past TTL -> refresh
    expect(
      shouldSyncTournament(
        { status: 'open', lastSyncedAt: now - ACTIVE_REFRESH_TTL_MS - 1, hasPodium: false },
        { now }
      )
    ).toBe(true);
    // Finished with podium -> skip even past TTL unless forced
    expect(
      shouldSyncTournament({ status: 'finished', lastSyncedAt: 0, hasPodium: true }, { now })
    ).toBe(false);
    expect(
      shouldSyncTournament(
        { status: 'finished', lastSyncedAt: 0, hasPodium: true },
        { now, force: true }
      )
    ).toBe(true);
  });

  test('extractTournamentResults extracts ranked podium from BGA payload', () => {
    const results = extractTournamentResults({
      rankings: [
        { player_id: '202', name: 'RunnerUp', rank: 2, score: 95 },
        { player_id: '101', name: 'Champion', rank: 1, score: 120, is_winner: true },
        { player_id: '303', name: 'ThirdPlace', rank: 3, score: 80 },
      ],
    });
    expect(results).toEqual([
      { bga_username: 'Champion', bga_player_id: '101', rank: 1, points: 120, is_winner: true },
      { bga_username: 'RunnerUp', bga_player_id: '202', rank: 2, points: 95, is_winner: false },
      { bga_username: 'ThirdPlace', bga_player_id: '303', rank: 3, points: 80, is_winner: false },
    ]);
  });

  test('normalizeStatus and normalizeFormat map BGA values cleanly', () => {
    expect(normalizeStatus('register', 5, 24)).toBe('open');
    expect(normalizeStatus('register', 24, 24)).toBe('full');
    expect(normalizeStatus('running', 24, 24)).toBe('ongoing');
    expect(normalizeStatus('finished', 24, 24)).toBe('finished');
    expect(normalizeFormat({ speed: 'realtime' })).toBe('realtime');
    expect(normalizeFormat({ speed: 'turnbased' })).toBe('turn_based');
  });

  test('parseGameList parses numeric gameId to name and bggId', () => {
    const html = '{"id":123,"name":"arknova","display_name_en":"Ark Nova","bgg_id":342942}';
    expect(parseGameList(html)).toEqual({
      123: { name: 'Ark Nova', bggId: 342942 },
    });
  });

  test('extractInlineRequestToken extracts 64-hex bgaConfig.requestToken from inline scripts before cookie fallback', () => {
    const fakeDoc = {
      cookie: 'TournoiEnLigneidt=legacy-cookie-token',
      querySelectorAll: () => [
        { textContent: 'window.other = 1;' },
        {
          textContent:
            "var bgaConfig = { requestToken: 'fae1dc956ee9a01a43d5f35d7833913c8a5928f59f5d6fc85e2274198e1c1da7' };",
        },
      ],
    };
    expect(extractInlineRequestToken(fakeDoc)).toBe(
      'fae1dc956ee9a01a43d5f35d7833913c8a5928f59f5d6fc85e2274198e1c1da7'
    );

    const cookieOnlyDoc = {
      cookie: 'foo=1; TournoiEnLigneidt=cookie-fallback-tok; bar=2',
      querySelectorAll: () => [{ textContent: 'var x = 1;' }],
    };
    expect(extractInlineRequestToken(cookieOnlyDoc)).toBe('cookie-fallback-tok');
    expect(extractInlineRequestToken(null)).toBeNull();
  });

  test('isGroupPage and isTournamentPage support all *.boardgamearena.com subdomains and reject lookalikes (BGM-1814)', () => {
    expect(
      isGroupPage({ hostname: 'boardgamearena.com', pathname: '/group', search: '?id=17757439' })
    ).toBe(true);
    expect(
      isGroupPage({
        hostname: 'fr.boardgamearena.com',
        pathname: '/group',
        search: '?id=17757439',
      })
    ).toBe(true);
    expect(
      isTournamentPage({
        hostname: 'DE.BOARDGAMEARENA.COM',
        pathname: '/tournament',
        search: '?id=637754',
      })
    ).toBe(true);
    expect(
      isGroupPage({
        hostname: 'evilboardgamearena.com',
        pathname: '/group',
        search: '?id=17757439',
      })
    ).toBe(false);
    expect(
      isTournamentPage({
        hostname: 'evilboardgamearena.com',
        pathname: '/tournament',
        search: '?id=637754',
      })
    ).toBe(false);
  });

  test('scrapeAndSync distinguishes sync_failed and group_not_allowed on /tournament pages (BGM-1814)', async () => {
    const prevChrome = global.chrome;
    const prevFetch = global.fetch;

    const tournamentLocation = {
      origin: 'https://fr.boardgamearena.com',
      hostname: 'fr.boardgamearena.com',
      pathname: '/tournament',
      search: '?id=777',
    };

    try {
      global.chrome = {
        storage: {
          local: {
            get: async (key) => {
              if (key === 'bga_game_map') {
                return {
                  bga_game_map: {
                    map: { 1: { name: 'Wingspan', bggId: 266192 } },
                    fetchedAt: Date.now(),
                  },
                };
              }
              return {};
            },
            set: async () => {},
          },
        },
        runtime: {
          sendMessage: async (msg) => {
            if (msg.action === 'getAllowedTournamentGroups') {
              return { success: true, groupIds: ['99999'] };
            }
            if (msg.action === 'getCookie') return { value: null };
            if (msg.action === 'syncTournament') return { success: false, error: 'backend_error' };
            return null;
          },
        },
      };

      // Case 1: /tournament?id=777 belongs to non-allowed group 11111 -> group_not_allowed
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: 1,
          data: {
            tournament: { id: 777, groupId: 11111, gameId: 1, name: 'Other Group T', status: 'open' },
          },
        }),
      });
      await expect(scrapeAndSync({ force: true, location: tournamentLocation })).resolves.toMatchObject({
        success: false,
        reason: 'group_not_allowed',
        syncedCount: 0,
      });

      // Case 2: allowed group 99999, but postTournament fails -> sync_failed (not success: true!)
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: 1,
          data: {
            tournament: { id: 777, groupId: 99999, gameId: 1, name: 'Allowed T', status: 'open' },
          },
        }),
      });
      await expect(scrapeAndSync({ force: true, location: tournamentLocation })).resolves.toMatchObject({
        success: false,
        reason: 'sync_failed',
        syncedCount: 0,
      });

      // Case 3: BGA returns 401 -> invalid_request_token
      global.fetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({}),
      });
      await expect(scrapeAndSync({ force: true, location: tournamentLocation })).resolves.toMatchObject({
        success: false,
        reason: 'invalid_request_token',
        syncedCount: 0,
      });

      // Case 4: passive run in flight -> forced run awaits it instead of returning already_running
      let resolveAllowed;
      let callNum = 0;
      global.chrome.runtime.sendMessage = async (msg) => {
        if (msg.action === 'getAllowedTournamentGroups') {
          callNum++;
          if (callNum === 1) {
            return new Promise((r) => {
              resolveAllowed = () => r({ success: true, groupIds: [] });
            });
          }
          return { success: true, groupIds: ['99999'] };
        }
        if (msg.action === 'getCookie') return { value: null };
        if (msg.action === 'syncTournament') return { success: true, inserted: true };
        return null;
      };
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: 1,
          data: {
            tournament: { id: 777, groupId: 99999, gameId: 1, name: 'Allowed T', status: 'open' },
          },
        }),
      });
      const passivePromise = runTournamentScraper({ force: false, location: tournamentLocation });
      const forcedPromise = runTournamentScraper({ force: true, location: tournamentLocation });
      await new Promise((r) => setTimeout(r, 0));
      resolveAllowed();
      await expect(passivePromise).resolves.toMatchObject({
        success: false,
        reason: 'no_allowed_groups',
      });
      await expect(forcedPromise).resolves.toMatchObject({
        success: true,
        reason: 'synced',
        syncedCount: 1,
      });
    } finally {
      global.chrome = prevChrome;
      global.fetch = prevFetch;
    }
  });
});
