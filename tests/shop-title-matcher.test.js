const { normalizeName } = require('../src/lib/normalize.js');
const {
  createShopTitleMatcher,
  findCatalogCandidate,
  normalizeForMatch,
} = require('../src/lib/shop-title-matcher.js');

describe('ShopTitleMatcher', () => {
  test('reuses normalizeName instead of duplicating normalizeForMatch', () => {
    expect(normalizeForMatch).toBe(normalizeName);
  });

  test('rejects retail and Amazon accessories before calling BgmClient', async () => {
    const resolveShopItems = jest.fn();
    const matcher = createShopTitleMatcher({ bgmClient: { resolveShopItems } });

    expect(await matcher.match('Brass: Birmingham Sleeves Pack', { catalog: true })).toEqual({
      error: 'not_found',
    });
    expect(
      await matcher.match('Tapis de jeu néoprène', {
        catalog: true,
        hostname: 'www.amazon.fr',
      })
    ).toEqual({ error: 'not_found' });
    expect(resolveShopItems).not.toHaveBeenCalled();
  });

  test('transmits external_id, gtins[], bgg_id, sku, publisher, designer, player_range, is_expansion in a single batch and never falls back to games[0]', async () => {
    const calls = [];
    const matcher = createShopTitleMatcher({
      bgmClient: {
        async resolveShopItems(items, opts) {
          calls.push({ items, opts });
          return {
            items: items.map((it) => {
              if (it.external_id === 'B07FCLL8JB') {
                return {
                  matched: true,
                  id: 'bg-azul',
                  slug: 'azul',
                  name: 'Azul',
                  display_rating: 3.9,
                  users_rated: 90000,
                  digital_platforms: ['board-game-arena', 'steam'],
                  resolved_by: 'store_link',
                  confidence: 0.95,
                  gtin_matched: true,
                };
              }
              return { matched: false, resolved_by: 'miss' };
            }),
          };
        },
      },
    });

    const results = await matcher.matchBatch(
      [
        {
          title: 'Asmodee - Azul',
          externalId: 'B07FCLL8JB',
          gtins: ['00826956610106', '09782378961237'],
          sku: 'ASM-AZUL-01',
          publisher: 'Plan B Games',
          designer: 'Michael Kiesling',
          playerRange: { min: 2, max: 4 },
          isExpansion: false,
        },
        {
          title: 'Unknown Expansion',
          isExpansion: true,
        },
        {
          title: 'Dragon Shield Sleeves Standard',
        },
      ],
      { shopDomain: 'www.amazon.fr', pageType: 'catalog', catalog: true }
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].opts).toMatchObject({ shopDomain: 'amazon.fr', pageType: 'catalog' });
    expect(calls[0].items).toHaveLength(2);
    expect(calls[0].items[0]).toMatchObject({
      name: 'Azul',
      external_id: 'B07FCLL8JB',
      gtins: ['00826956610106', '09782378961237'],
      sku: 'ASM-AZUL-01',
      publisher: 'Plan B Games',
      designer: 'Michael Kiesling',
      player_range: { min: 2, max: 4 },
      is_expansion: false,
    });
    expect(calls[0].items[1].is_expansion).toBe(true);

    expect(results[0]).toMatchObject({
      game: {
        id: 'bg-azul',
        slug: 'azul',
        name: 'Azul',
        digital_platforms: ['board-game-arena', 'steam'],
      },
      resolvedBy: 'store_link',
      gtinKnown: true,
    });
    expect(results[1]).toEqual({ error: 'not_found' });
    expect(results[2]).toEqual({ error: 'not_found' });
  });

  test('disambiguates homonym catalog games by player range', () => {
    const games = [
      { id: 1, name: 'Nova', slug: 'nova-1', min_players: 1, max_players: 2 },
      { id: 2, name: 'Nova', slug: 'nova-2', min_players: 2, max_players: 5 },
    ];
    expect(findCatalogCandidate(games, 'Nova', { min: 2, max: 5 })?.id).toBe(2);
    expect(String(findCatalogCandidate(games, 'Nova', { min: 1, max: 6 }))).toBe(
      'Symbol(ambiguous title)'
    );
  });

  test('separates session cache keys for non-Latin titles and weak SKUs', async () => {
    const cache = {};
    const calls = [];
    const matcher = createShopTitleMatcher({
      bgmClient: {
        async resolveShopItems(items) {
          calls.push(items);
          return {
            items: items.map((it, idx) => ({
              matched: true,
              id: `id-${it.name || idx}`,
              slug: `slug-${it.name || idx}`,
              name: it.name || `SKU-${idx}`,
              resolved_by: it.sku ? 'sku' : 'title_exact',
            })),
          };
        },
      },
      readCache: async (k) => cache[k] || null,
      writeCache: async (k, game, related, resolvedBy, gtinKnown) => {
        cache[k] = { game, related, resolvedBy, gtinKnown };
      },
    });

    await matcher.match('カタン', { shopDomain: 'amazon.co.jp' });
    await matcher.match('ウイングスパン', { shopDomain: 'amazon.co.jp' });
    await matcher.match('Game A', {
      shopDomain: 'philibertnet.com',
      sku: '123',
      publisher: 'PubA',
    });
    await matcher.match('Game B', {
      shopDomain: 'philibertnet.com',
      sku: '123',
      publisher: 'PubB',
    });

    expect(calls).toHaveLength(4);
    expect(Object.keys(cache)).toContain('bgmResolve:title:base:any:カタン');
    expect(Object.keys(cache)).toContain('bgmResolve:title:base:any:ウインクスハン');
  });

  test('does not short-circuit accessory-filtered titles when gtins or externalId is present, and forwards title_variants, is_bundle, is_boardgame_category and ISBN-10', async () => {
    const calls = [];
    const matcher = createShopTitleMatcher({
      bgmClient: {
        async resolveShopItems(items) {
          calls.push(items);
          return {
            items: items.map((it) => {
              if (it.external_id === 'B07FCLL8JB') {
                return {
                  matched: true,
                  id: 'bg-azul',
                  slug: 'azul',
                  name: 'Azul',
                  resolved_by: 'store_link',
                  confidence: 0.95,
                };
              }
              if (it.is_bundle) {
                return { matched: false, resolved_by: 'ignored' };
              }
              return { matched: false, resolved_by: 'miss' };
            }),
          };
        },
      },
    });

    const results = await matcher.matchBatch(
      [
        {
          title: 'Azul - Protège-cartes',
          externalId: 'B07FCLL8JB',
          isbn: '0306406152',
          isBoardgameCategory: true,
        },
        {
          title: 'Catan + Extension 5-6 joueurs',
          externalId: 'B09BUNDLE1',
          isBundle: true,
          isBoardgameCategory: true,
        },
        {
          title: 'Wingspan (French Edition)',
          titleVariants: ['Wingspan', 'Wingspan FR'],
          isBoardgameCategory: true,
        },
      ],
      { shopDomain: 'www.amazon.fr', pageType: 'catalog', catalog: true }
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(3);
    // Accessory-filtered title with strong ID sends empty name + external_id + ISBN-10 converted to GTIN-14
    expect(calls[0][0]).toMatchObject({
      name: '',
      external_id: 'B07FCLL8JB',
      gtins: ['09780306406157'],
      is_boardgame_category: true,
    });
    expect(calls[0][0].title_variants).toBeUndefined();
    expect(calls[0][1]).toMatchObject({
      name: '',
      external_id: 'B09BUNDLE1',
      is_bundle: true,
      is_boardgame_category: true,
    });
    expect(calls[0][2]).toMatchObject({
      name: 'Wingspan',
      title_variants: ['Wingspan', 'Wingspan FR'],
      is_boardgame_category: true,
    });

    expect(results[0].game.slug).toBe('azul');
    expect(results[1]).toEqual({ error: 'not_found', ignored: true });
    expect(results[2]).toEqual({ error: 'not_found' });
  });
});
