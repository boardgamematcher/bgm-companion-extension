const { test, expect } = require('@jest/globals');
const { createOverlayResolver } = require('../src/background/overlay-resolver.js');

const first = { id: 'a', name: 'Arkham Horror', slug: 'arkham-horror' };
const second = { id: 'b', name: 'Arkham Horror: Second Edition', slug: 'arkham-second' };

function setup(previewExtraction, games = [first, second]) {
  const cache = {};
  const paths = [];
  const resolver = createOverlayResolver({
    bgmClient: {
      previewExtraction,
      async request(path) {
        paths.push(path);
        return { ok: true, json: async () => ({ games }) };
      },
    },
    storageSession: {
      get: async () => cache,
      set: async (entries) => Object.assign(cache, entries),
    },
  });
  return { resolver, paths };
}

test('Ludiprix uses the BGG edition even when a title-only result is cached', async () => {
  const previews = [];
  const { resolver, paths } = setup(async (items) => {
    previews.push(items);
    const game = items[0].bgg_id === 2 ? second : first;
    return { games: [{ slug: game.slug, bgm_name: game.name }] };
  });
  const title = ' Arkham Horror ';
  expect((await resolver.searchGameByTitle(title)).game).toEqual(first);
  for (const [bggId, game] of [
    [2, second],
    [1, first],
    [2, second],
  ]) {
    expect((await resolver.searchGameByTitle(title, { bggId })).game).toEqual(game);
  }
  expect(previews).toEqual([2, 1].map((bgg_id) => [{ name: title.trim(), bgg_id }]));
  expect(paths).toEqual(
    [first, second, first].map((g) => '/api/games/search?q=' + encodeURIComponent(g.name))
  );
});

test.each([
  [null, 'preview_failed'],
  [{ games: [{ bgm_name: second.name, slug: null }] }, 'not_found'],
  [{ games: [{ bgm_name: null, slug: second.slug }] }, 'not_found'],
])('stops without a title fallback for preview %j', async (preview, error) => {
  const { resolver, paths } = setup(async () => preview);
  expect(await resolver.searchGameByTitle(first.name, { bggId: 2 })).toEqual({ error });
  expect(paths).toEqual([]);
});

test('rejects a different edition without truncating the canonical name', async () => {
  const { resolver, paths } = setup(
    async () => ({
      games: [{ slug: second.slug, bgm_name: second.name }],
    }),
    [first]
  );
  expect(await resolver.searchGameByTitle(first.name, { bggId: 2 })).toEqual({
    error: 'not_found',
  });
  expect(paths).toHaveLength(1);
});
