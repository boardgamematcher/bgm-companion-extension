const { describe, test, expect } = require('@jest/globals');
const YucataScraper = require('../src/content/yucata-scraper.js');

describe('YucataScraper', () => {
  const mockDataTableRows = [
    {
      GameTypeId: 57,
      GameTypeName: 'Maori',
      FinishedOnString: '09.04.2026',
      NumPlayers: 2,
      FinalPosition: 1,
    },
    {
      GameTypeId: 1,
      GameTypeName: 'Carcassonne',
      FinishedOnString: '08.04.2026',
      NumPlayers: 3,
      FinalPosition: 2,
    },
  ];

  test('parses DataTable rows into play objects', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows(mockDataTableRows);

    expect(plays).toHaveLength(2);
    expect(plays[0]).toEqual({
      yucataId: '57',
      gameName: 'Maori',
      date: '2026-04-09',
      playerCount: 2,
      outcome: 'win',
    });
    expect(plays[1]).toEqual({
      yucataId: '1',
      gameName: 'Carcassonne',
      date: '2026-04-08',
      playerCount: 3,
      outcome: 'loss',
    });
  });

  test('emits external_play_id when GameId is present', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows([
      {
        GameId: 987654,
        GameTypeId: 57,
        GameTypeName: 'Maori',
        FinishedOnString: '09.04.2026',
        NumPlayers: 2,
        FinalPosition: 1,
      },
    ]);
    expect(plays).toHaveLength(1);
    expect(plays[0].external_play_id).toBe('yucata:987654');
  });

  test('handles empty rows', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows([]);
    expect(plays).toHaveLength(0);
  });

  test('skips rows with missing GameTypeId', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows([
      mockDataTableRows[0],
      { GameTypeName: 'Invalid', FinishedOnString: '01.01.2026', NumPlayers: 2, FinalPosition: 1 },
    ]);
    expect(plays).toHaveLength(1);
  });

  test('skips rows with malformed date', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows([
      mockDataTableRows[0],
      {
        GameTypeId: 2,
        GameTypeName: 'Bad Date',
        FinishedOnString: 'invalid',
        NumPlayers: 2,
        FinalPosition: 1,
      },
    ]);
    expect(plays).toHaveLength(1);
  });

  test('converts FinalPosition 1 to win and other ranks to loss', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows([
      {
        GameTypeId: 1,
        GameTypeName: 'A',
        FinishedOnString: '01.01.2026',
        NumPlayers: 4,
        FinalPosition: 1,
      },
      {
        GameTypeId: 2,
        GameTypeName: 'B',
        FinishedOnString: '01.01.2026',
        NumPlayers: 4,
        FinalPosition: 2,
      },
      {
        GameTypeId: 3,
        GameTypeName: 'C',
        FinishedOnString: '01.01.2026',
        NumPlayers: 4,
        FinalPosition: 3,
      },
    ]);
    expect(plays[0].outcome).toBe('win');
    expect(plays[1].outcome).toBe('loss');
    expect(plays[2].outcome).toBe('loss');
  });

  test('returns null outcome when FinalPosition is missing or 0 (not loss)', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows([
      {
        GameTypeId: 1,
        GameTypeName: 'Solo',
        FinishedOnString: '01.01.2026',
        NumPlayers: 1,
        FinalPosition: 0,
      },
      { GameTypeId: 2, GameTypeName: 'Unknown', FinishedOnString: '01.01.2026', NumPlayers: 2 },
      {
        GameTypeId: 3,
        GameTypeName: 'Null',
        FinishedOnString: '01.01.2026',
        NumPlayers: 2,
        FinalPosition: null,
      },
    ]);
    expect(plays[0].outcome).toBeNull();
    expect(plays[1].outcome).toBeNull();
    expect(plays[2].outcome).toBeNull();
  });

  test('uses RankingResult to distinguish win / draw / loss', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows([
      // Sole first: RankingResult=2, FinalPosition=1 → win
      {
        GameTypeId: 1,
        GameTypeName: 'SoleFirst',
        FinishedOnString: '01.01.2026',
        NumPlayers: 2,
        FinalPosition: 1,
        RankingResult: 2,
      },
      // Shared first: RankingResult=1, FinalPosition=1 → draw
      {
        GameTypeId: 2,
        GameTypeName: 'SharedFirst',
        FinishedOnString: '01.01.2026',
        NumPlayers: 2,
        FinalPosition: 1,
        RankingResult: 1,
      },
      // Not first: RankingResult=0 → loss
      {
        GameTypeId: 3,
        GameTypeName: 'Lost',
        FinishedOnString: '01.01.2026',
        NumPlayers: 2,
        FinalPosition: 2,
        RankingResult: 0,
      },
    ]);
    expect(plays[0].outcome).toBe('win');
    expect(plays[1].outcome).toBe('draw');
    expect(plays[2].outcome).toBe('loss');
  });

  test('RankingResult takes precedence over FinalPosition when both present', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows([
      // FinalPosition alone would say "win", but RankingResult=1 means it was actually a draw
      {
        GameTypeId: 1,
        GameTypeName: 'Tie',
        FinishedOnString: '01.01.2026',
        NumPlayers: 2,
        FinalPosition: 1,
        RankingResult: 1,
      },
    ]);
    expect(plays[0].outcome).toBe('draw');
  });

  test('drops Yucata "Secret Mystery Game" rows (GameTypeId === -1)', () => {
    const scraper = YucataScraper();
    const plays = scraper.parseDataTableRows([
      mockDataTableRows[0],
      {
        GameTypeId: -1,
        GameTypeName: 'Secret Mystery Game',
        FinishedOnString: '10.04.2026',
        NumPlayers: 2,
        FinalPosition: 1,
        RankingResult: 2,
      },
    ]);
    expect(plays).toHaveLength(1);
    expect(plays[0].gameName).toBe('Maori');
  });

  test('scrapeYucataPlays returns sourceUsername from scraper.getLoggedInUsername()', async () => {
    const res = await YucataScraper.scrapeYucataPlays({
      mapper: { mapGameId: () => 266192 },
      scraper: {
        getLoggedInUsername: () => '  YucataPlayer  ',
        extractPlays: async () => [
          {
            yucataId: '57',
            gameName: 'Maori',
            date: '2026-04-09',
            playerCount: 2,
            outcome: 'win',
            external_play_id: 'yucata:123',
          },
        ],
      },
    });
    expect(res.sourceUsername).toBe('YucataPlayer');
    expect(res.opponents).toBeUndefined();
  });

  test('parsePlayedOpponents normalizes, deduplicates, and excludes self/empty', () => {
    const scraper = YucataScraper();
    const opponents = scraper.parsePlayedOpponents(
      [
        { login: 'Alice', gamesCount: 5 },
        { username: 'alice', count: 2 },
        { userName: 'SelfUser', games: 10 },
        { name: '', gamesCount: 3 },
        { login: 'Bob', wins: 2, losses: 1, draws: 1 },
        { login: 'ZeroGuy', gamesCount: 0 },
      ],
      'selfuser'
    );
    expect(opponents).toEqual([
      { username: 'Alice', games_count: 7 },
      { username: 'Bob', games_count: 4 },
    ]);
  });

  test('scrapeYucataPlays fetches /api/user/{userId}/played-opponents only when includeOpponents is true', async () => {
    const fetchMock = jest.fn(async (url) => {
      if (url === '/api/user/by-login/YucataPlayer') {
        return { ok: true, status: 200, json: async () => ({ userId: 42 }) };
      }
      if (url === '/api/datatables/42/ranking-details') {
        return { ok: true, status: 200, json: async () => ({ recordsTotal: 1, data: mockDataTableRows.slice(0, 1) }) };
      }
      if (url === '/api/user/42/played-opponents') {
        return {
          ok: true,
          status: 200,
          json: async () => [{ login: 'FrequentOpp', gamesCount: 6 }],
        };
      }
      return { ok: false, status: 404 };
    });

    const scraper = YucataScraper(fetchMock);
    scraper.getLoggedInUsername = () => 'YucataPlayer';

    const withoutOptIn = await YucataScraper.scrapeYucataPlays({
      mapper: { mapGameId: () => 266192 },
      scraper,
    });
    expect(withoutOptIn.opponents).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/user/42/played-opponents', expect.anything());

    const withOptIn = await YucataScraper.scrapeYucataPlays({
      mapper: { mapGameId: () => 266192 },
      scraper,
      options: { includeOpponents: true },
    });
    expect(withOptIn.opponents).toEqual([{ username: 'FrequentOpp', games_count: 6 }]);
    expect(fetchMock).toHaveBeenCalledWith('/api/user/42/played-opponents', {
      credentials: 'same-origin',
    });
  });

  test('parsePlayedGameTypes normalizes entries, deduplicates, and ignores -1', () => {
    const scraper = YucataScraper();
    const types = scraper.parsePlayedGameTypes([
      { gameTypeId: 57, gameTypeName: 'Maori' },
      { GameTypeId: 57, GameTypeName: 'Maori Duplicate' },
      { id: 999, name: 'New Yucata Game' },
      { GameTypeId: -1, GameTypeName: 'Secret Mystery Game' },
    ]);
    expect(types).toEqual([
      { yucataId: '57', name: 'Maori' },
      { yucataId: '999', name: 'New Yucata Game' },
    ]);
  });

  test('scrapeYucataPlays uses played-game-types for fast sync and collects unmappedGames', async () => {
    const fetchMock = jest.fn(async (url) => {
      if (url === '/api/user/by-login/YucataPlayer') {
        return { ok: true, status: 200, json: async () => ({ userId: 42 }) };
      }
      if (url === '/api/user/42/played-game-types') {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { gameTypeId: 57, gameTypeName: 'Maori' },
            { gameTypeId: 9999, gameTypeName: 'Brand New Game' },
          ],
        };
      }
      if (url === '/api/datatables/42/ranking-details') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ recordsTotal: 1, data: mockDataTableRows.slice(0, 1) }),
        };
      }
      return { ok: false, status: 404 };
    });

    const scraper = YucataScraper(fetchMock);
    scraper.getLoggedInUsername = () => 'YucataPlayer';

    const res = await YucataScraper.scrapeYucataPlays({
      mapper: { mapGameId: (id) => (id === '57' ? 266192 : null) },
      scraper,
    });
    expect(res.plays).toHaveLength(1);
    expect(res.unmappedGames).toEqual([{ yucataId: '9999', name: 'Brand New Game' }]);

    // Short-circuits ranking-details when 0 played game types are mapped
    const fetchNoneMapped = jest.fn(async (url) => {
      if (url === '/api/user/by-login/YucataPlayer') {
        return { ok: true, status: 200, json: async () => ({ userId: 42 }) };
      }
      if (url === '/api/user/42/played-game-types') {
        return {
          ok: true,
          status: 200,
          json: async () => [{ gameTypeId: 9999, gameTypeName: 'Brand New Game' }],
        };
      }
      return { ok: false, status: 404 };
    });
    const scraper2 = YucataScraper(fetchNoneMapped);
    scraper2.getLoggedInUsername = () => 'YucataPlayer';

    await expect(
      YucataScraper.scrapeYucataPlays({
        mapper: { mapGameId: () => null },
        scraper: scraper2,
      })
    ).rejects.toMatchObject({
      code: 'NO_MAPPED_PLAYS',
      unmappedGames: [{ yucataId: '9999', name: 'Brand New Game' }],
    });
    expect(fetchNoneMapped).not.toHaveBeenCalledWith(
      '/api/datatables/42/ranking-details',
      expect.anything()
    );
  });
});
