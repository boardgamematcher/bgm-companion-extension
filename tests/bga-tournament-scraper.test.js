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
});
