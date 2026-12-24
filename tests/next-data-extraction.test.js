const { describe, test, expect, beforeEach } = require('@jest/globals');
const { extractGames, extractFromNextData } = require('../src/content/content-script.js');

// Helper to install a __NEXT_DATA__ payload into the jsdom document.
function setNextData(payload) {
  document.body.innerHTML = '';
  const script = document.createElement('script');
  script.id = '__NEXT_DATA__';
  script.type = 'application/json';
  script.textContent = JSON.stringify(payload);
  document.body.appendChild(script);
}

describe('extractFromNextData (interface via ProfileEngine)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  const veepeePattern = {
    data_source: 'next_data',
    next_data: {
      items_path: 'props.initialState.CatalogItems.result.items',
      fields: {
        name: 'name',
        price: 'pricing.price.value',
        sale_price: 'pricing.retailPrice.value',
        currency: 'pricing.currency.symbol',
        image: 'medias[0].url',
      },
      name_cleanup: {
        strip_suffix_pattern: '(\\s*[-–]\\s*(?:\\d+\\s*pi[eè]ces?|d[eè]s?\\s+\\d+\\s*ans?))+\\s*$',
      },
    },
    filters: { deduplicate: true },
  };

  test('extracts items from a Veepee-shaped payload and filters unstripped puzzle piece counts', () => {
    setNextData({
      props: {
        initialState: {
          CatalogItems: {
            result: {
              items: [
                {
                  name: 'Schmidt - Puzzle Mer - 1000 pièces - dès 12 ans',
                  pricing: {
                    price: { value: 9.99 },
                    retailPrice: { value: 17.6 },
                    currency: { symbol: '€' },
                  },
                  medias: [{ url: 'https://example.com/img.jpg' }],
                },
                {
                  name: 'Winning Moves - Puzzle Mario Kart World - 1000 pièces - à partir de 8 ans',
                  pricing: {
                    price: { value: 12.99 },
                    retailPrice: { value: 18.99 },
                    currency: { symbol: '€' },
                  },
                  medias: [{ url: 'https://example.com/mk.jpg' }],
                },
                {
                  name: 'Azul - dès 8 ans',
                  pricing: {
                    price: { value: 29.99 },
                    retailPrice: { value: 39.99 },
                    currency: { symbol: '€' },
                  },
                  medias: [{ url: 'https://example.com/azul.jpg' }],
                },
              ],
            },
          },
        },
      },
    });

    const games = extractFromNextData(veepeePattern);
    expect(games).toHaveLength(2);
    expect(games[0]).toMatchObject({
      name: 'Schmidt - Puzzle Mer',
      image: 'https://example.com/img.jpg',
      price: '9.99 €',
      sale_price: '17.6 €',
    });
    expect(games[1]).toMatchObject({
      name: 'Azul',
      image: 'https://example.com/azul.jpg',
      price: '29.99 €',
      sale_price: '39.99 €',
    });
  });

  test('returns empty array when __NEXT_DATA__ is absent', () => {
    expect(extractFromNextData(veepeePattern)).toEqual([]);
  });

  test('returns empty array when items path resolves to non-array', () => {
    setNextData({ props: { initialState: { CatalogItems: { result: {} } } } });
    expect(extractFromNextData(veepeePattern)).toEqual([]);
  });

  test('skips items with missing or non-string name', () => {
    setNextData({
      props: {
        initialState: {
          CatalogItems: {
            result: {
              items: [
                { pricing: { price: { value: 1 } } },
                { name: '', pricing: { price: { value: 1 } } },
                { name: 'Catan', pricing: { price: { value: 1 } } },
              ],
            },
          },
        },
      },
    });
    const games = extractFromNextData(veepeePattern);
    expect(games).toHaveLength(1);
    expect(games[0].name).toBe('Catan');
  });

  test('deduplicates by cleaned name', () => {
    setNextData({
      props: {
        initialState: {
          CatalogItems: {
            result: {
              items: [
                { name: 'Schmidt - Puzzle Mer - 1000 pièces' },
                { name: 'Schmidt - Puzzle Mer - 1000 pièces - dès 12 ans' },
              ],
            },
          },
        },
      },
    });
    const games = extractFromNextData(veepeePattern);
    expect(games).toHaveLength(1);
    expect(games[0].name).toBe('Schmidt - Puzzle Mer');
  });

  test('applies exclude filter against cleaned name', () => {
    setNextData({
      props: {
        initialState: {
          CatalogItems: {
            result: {
              items: [{ name: 'Schmidt - Puzzle Mer - 1000 pièces' }, { name: 'Hasbro - Catan' }],
            },
          },
        },
      },
    });
    const games = extractFromNextData({
      ...veepeePattern,
      filters: { exclude: ['^Schmidt'] },
    });
    expect(games).toHaveLength(1);
    expect(games[0].name).toBe('Hasbro - Catan');
  });

  test('supports multiple items_paths (in-stock + out-of-stock)', () => {
    setNextData({
      props: {
        initialState: {
          CatalogItems: { result: { items: [{ name: 'Catan' }] } },
          OutOfStockItems: { result: { items: [{ name: 'Azul' }] } },
        },
      },
    });
    const pattern = {
      ...veepeePattern,
      next_data: {
        ...veepeePattern.next_data,
        items_path: [
          'props.initialState.CatalogItems.result.items',
          'props.initialState.OutOfStockItems.result.items',
        ],
      },
    };
    const games = extractFromNextData(pattern);
    expect(games.map((g) => g.name)).toEqual(['Catan', 'Azul']);
  });

  test('survives malformed JSON in __NEXT_DATA__', () => {
    document.body.innerHTML = '';
    const script = document.createElement('script');
    script.id = '__NEXT_DATA__';
    script.type = 'application/json';
    script.textContent = '{ not json';
    document.body.appendChild(script);
    expect(extractFromNextData(veepeePattern)).toEqual([]);
  });

  test('handles missing pricing/media fields gracefully', () => {
    setNextData({
      props: {
        initialState: {
          CatalogItems: { result: { items: [{ name: 'Catan' }] } },
        },
      },
    });
    const games = extractFromNextData(veepeePattern);
    expect(games[0]).toMatchObject({
      name: 'Catan',
      image: null,
      price: null,
      sale_price: null,
    });
  });
});

describe('extractGames dispatch', () => {
  test('routes data_source=next_data through ProfileEngine', () => {
    setNextData({
      props: {
        initialState: {
          CatalogItems: { result: { items: [{ name: 'Brass Birmingham' }] } },
        },
      },
    });
    const games = extractGames({
      data_source: 'next_data',
      next_data: {
        items_path: 'props.initialState.CatalogItems.result.items',
        fields: { name: 'name' },
      },
    });
    expect(games).toMatchObject([
      { name: 'Brass Birmingham', image: null, price: null, sale_price: null },
    ]);
  });

  test('returns empty array for null pattern', () => {
    expect(extractGames(null)).toEqual([]);
  });

  test('returns empty array for pattern with no selector and no data_source', () => {
    expect(extractGames({ name: 'broken' })).toEqual([]);
  });
});

describe('extractFromNextData — SPA navigation Redux fallback', () => {
  const veepeePattern = {
    data_source: 'next_data',
    next_data: {
      items_path: 'props.initialState.CatalogItems.result.items',
      fields: { name: 'name' },
    },
    filters: { deduplicate: true },
  };

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  test('falls back to Redux store when __NEXT_DATA__ has no items (SPA navigation)', () => {
    const script = document.createElement('script');
    script.id = '__NEXT_DATA__';
    script.type = 'application/json';
    script.textContent = JSON.stringify({ props: { initialState: {} }, buildId: 'abc' });
    document.body.appendChild(script);

    const next = document.createElement('div');
    next.id = '__next';
    document.body.appendChild(next);
    const fakeState = { CatalogItems: { result: { items: [{ name: 'Brass Birmingham' }] } } };
    next.__reactFiber$spa = {
      memoizedProps: { store: { getState: () => fakeState } },
      return: null,
    };

    const games = extractFromNextData(veepeePattern);
    expect(games).toHaveLength(1);
    expect(games[0].name).toBe('Brass Birmingham');

    delete next.__reactFiber$spa;
  });

  test('falls back to Redux store via context value.store when __NEXT_DATA__ is absent', () => {
    const next = document.createElement('div');
    next.id = '__next';
    document.body.appendChild(next);
    const fakeState = { CatalogItems: { result: { items: [{ name: 'Azul' }] } } };
    next.__reactFiber$ctx = {
      memoizedProps: {},
      return: {
        pendingProps: { value: { store: { getState: () => fakeState } } },
        return: null,
      },
    };

    const games = extractFromNextData(veepeePattern);
    expect(games).toHaveLength(1);
    expect(games[0].name).toBe('Azul');

    delete next.__reactFiber$ctx;
  });

  test('uses __NEXT_DATA__ when it already has items (direct page load)', () => {
    const script = document.createElement('script');
    script.id = '__NEXT_DATA__';
    script.type = 'application/json';
    script.textContent = JSON.stringify({
      props: {
        initialState: {
          CatalogItems: { result: { items: [{ name: 'Wingspan' }] } },
        },
      },
    });
    document.body.appendChild(script);

    const next = document.createElement('div');
    next.id = '__next';
    document.body.appendChild(next);
    const fakeState = { CatalogItems: { result: { items: [{ name: 'Azul' }] } } };
    next.__reactFiber$spa = {
      memoizedProps: { store: { getState: () => fakeState } },
      return: null,
    };

    const games = extractFromNextData(veepeePattern);
    expect(games).toHaveLength(1);
    expect(games[0].name).toBe('Wingspan');

    delete next.__reactFiber$spa;
  });
});
