const { test, expect } = require('@jest/globals');
const { createOverlayResolver } = require('../src/background/overlay-resolver.js');

const first = { id: 'a', name: 'Arkham Horror', slug: 'arkham-horror' };
const second = { id: 'b', name: 'Arkham Horror: Second Edition', slug: 'arkham-second' };

function setup(resolveImpl) {
  const cache = {};
  const calls = [];
  const resolver = createOverlayResolver({
    bgmClient: {
      async resolveShopItems(items, opts) {
        calls.push({ items, opts });
        return resolveImpl(items, opts);
      },
    },
    storageSession: {
      get: async () => cache,
      set: async (entries) => Object.assign(cache, entries),
    },
  });
  return { resolver, calls };
}

test('Ludiprix uses the BGG edition even when a title-only result is cached (zero preview->search double round-trip)', async () => {
  const { resolver, calls } = setup(async (items) => ({
    items: items.map((it) => {
      const game = it.bgg_id === 2 ? second : first;
      return {
        matched: true,
        ...game,
        resolved_by: it.bgg_id ? 'bgg_id' : 'title_exact',
        confidence: 1.0,
        gtin_matched: false,
      };
    }),
  }));

  const title = ' Arkham Horror ';
  expect((await resolver.searchGameByTitle(title)).game).toEqual(expect.objectContaining(first));
  for (const [bggId, game] of [
    [2, second],
    [1, first],
    [2, second],
  ]) {
    expect((await resolver.searchGameByTitle(title, { bggId })).game).toEqual(
      expect.objectContaining(game)
    );
  }
  // 1 title lookup + bgg_id=2 + bgg_id=1 (4th call served from bggId=2 session cache)
  expect(calls).toHaveLength(3);
  expect(calls[1].items[0]).toMatchObject({ name: 'Arkham Horror', bgg_id: 2 });
  expect(calls[2].items[0]).toMatchObject({ name: 'Arkham Horror', bgg_id: 1 });
});

test.each([
  [{ items: [{ matched: false, resolved_by: 'miss' }] }, 'not_found'],
  [{ items: [{ matched: true, id: null, slug: null }] }, 'not_found'],
])('abstains without a title fallback when resolve returns miss %j', async (response, error) => {
  const { resolver, calls } = setup(async () => response);
  expect(await resolver.searchGameByTitle(first.name, { bggId: 2 })).toEqual({ error });
  expect(calls).toHaveLength(1);
});
