const { describe, test, expect } = require('@jest/globals');
const YucataMapper = require('../src/lib/yucata-mapper.js');
const { createBgmClient } = require('../src/lib/bgm-client.js');

describe('Yucata Import Pipeline', () => {
  const mockMappingData = {
    mappings: {
      1: 822,
      2: 9209,
      999: null,
    },
  };

  const mockRawPlays = [
    { yucataId: '1', gameName: 'Carcassonne', date: '2026-04-09', playerCount: 4, outcome: 'win' },
    {
      yucataId: '2',
      gameName: 'Ticket to Ride',
      date: '2026-04-08',
      playerCount: 3,
      outcome: 'loss',
    },
    {
      yucataId: '999',
      gameName: 'Unknown Game',
      date: '2026-04-07',
      playerCount: 2,
      outcome: 'win',
    },
  ];

  test('full import pipeline: scrape -> map -> POST batch via BgmClient', async () => {
    const fetchCalls = [];
    const mockFetch = (url, options) => {
      fetchCalls.push({ url, options });
      if (url.endsWith('/api/csrf')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ csrftoken: 'csrf-yucata-1' }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            play_sessions: [{ id: 1 }, { id: 2 }],
            skipped_games: [],
            skipped_duplicates: 0,
          }),
      });
    };

    // Step 1: Create mapper
    const mapper = YucataMapper(mockMappingData);

    // Step 2: Map games (filtering unmapped)
    const mappedPlays = mockRawPlays
      .map((play) => {
        const boardgame_id = mapper.mapGameId(play.yucataId);
        if (!boardgame_id) return null;
        return {
          gameName: play.gameName,
          boardgame_id,
          played_at: play.date,
          player_count: play.playerCount,
          outcome: play.outcome,
        };
      })
      .filter((play) => play !== null);

    expect(mappedPlays).toHaveLength(2);
    expect(mappedPlays[0].boardgame_id).toBe(822);
    expect(mappedPlays[1].boardgame_id).toBe(9209);

    // Step 3: POST to API via BgmClient
    const client = createBgmClient({
      fetchImpl: mockFetch,
      defaultBaseUrl: 'http://localhost:3000',
    });
    const results = await client.postPlays(mappedPlays, 'yucata');

    expect(results.success).toBe(true);
    expect(results.imported).toBe(2);
    expect(results.total).toBe(2);

    // 1 CSRF bootstrap + 1 batch POST
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0].url).toBe('http://localhost:3000/api/csrf');
    expect(fetchCalls[1].url).toBe('http://localhost:3000/api/plays/batch');
    expect(fetchCalls[1].options.headers['X-CSRFToken']).toBe('csrf-yucata-1');

    const body = JSON.parse(fetchCalls[1].options.body);
    expect(body.source).toBe('yucata_import');
    expect(body.digital_platform_slug).toBe('yucata');
    expect(body.plays).toHaveLength(2);
    expect(body.plays[0].bgg_id).toBe(822);
    expect(body.plays[0].gameName).toBe('Carcassonne');
  });
});
