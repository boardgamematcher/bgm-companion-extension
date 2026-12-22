const { normalizeName } = require('../src/lib/normalize.js');
const {
  createShopTitleMatcher,
  normalizeForMatch,
} = require('../src/lib/shop-title-matcher.js');

describe('ShopTitleMatcher', () => {
  test('reuses normalizeName instead of duplicating normalizeForMatch', () => {
    expect(normalizeForMatch).toBe(normalizeName);
  });

  test('rejects retail and Amazon accessories before calling BgmClient', async () => {
    const request = jest.fn();
    const matcher = createShopTitleMatcher({ bgmClient: { request } });

    expect(await matcher.match('Brass: Birmingham Sleeves Pack', { catalog: true })).toEqual({
      error: 'not_found',
    });
    expect(
      await matcher.match('Tapis de jeu néoprène', {
        catalog: true,
        hostname: 'www.amazon.fr',
      })
    ).toEqual({ error: 'not_found' });
    expect(request).not.toHaveBeenCalled();
  });

  test('disambiguates homonym catalog games by player range', async () => {
    const request = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        games: [
          { id: 1, name: 'Nova', slug: 'nova-1', min_players: 1, max_players: 2 },
          { id: 2, name: 'Nova', slug: 'nova-2', min_players: 2, max_players: 5 },
        ],
      }),
    });
    const matcher = createShopTitleMatcher({ bgmClient: { request } });

    const matched = await matcher.match('Nova', {
      catalog: true,
      playerRange: { min: 2, max: 5 },
    });
    expect(matched.game.id).toBe(2);

    const ambiguous = await matcher.match('Nova', {
      catalog: true,
      playerRange: { min: 1, max: 6 },
    });
    expect(ambiguous).toEqual({ error: 'not_found' });
  });
});
