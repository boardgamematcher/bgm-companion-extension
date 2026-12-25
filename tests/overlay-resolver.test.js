const { describe, test, expect } = require('@jest/globals');
const { createBgmClient } = require('../src/lib/bgm-client.js');
const {
  COLLECTIONS_CACHE_TTL,
  buildTitleCandidates,
  createOverlayResolver,
} = require('../src/background/overlay-resolver.js');

function createBgmHarness(searchMap = {}, { collectionResponse, ratingResponse } = {}) {
  const requestedPaths = [];
  const bgmClient = createBgmClient({
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      requestedPaths.push(parsed.pathname + parsed.search);

      if (parsed.pathname === '/api/games/search') {
        const q = parsed.searchParams.get('q') || '';
        const entry = searchMap[q];
        if (entry instanceof Error) throw entry;
        if (entry && typeof entry.status === 'number') {
          return {
            ok: entry.status >= 200 && entry.status < 300,
            status: entry.status,
            json: async () => entry.body || { games: [] },
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ games: Array.isArray(entry) ? entry : [] }),
        };
      }

      if (parsed.pathname.startsWith('/api/collections/')) {
        const res =
          typeof collectionResponse === 'function'
            ? collectionResponse(parsed.pathname)
            : collectionResponse || { status: 200, body: { collection_types: ['own'] } };
        return {
          ok: (res.status ?? 200) >= 200 && (res.status ?? 200) < 300,
          status: res.status ?? 200,
          json: async () => res.body,
        };
      }

      if (parsed.pathname.endsWith('/my-stats')) {
        const res =
          typeof ratingResponse === 'function'
            ? ratingResponse(parsed.pathname)
            : ratingResponse || { status: 200, body: { my_rating: 4 } };
        return {
          ok: (res.status ?? 200) >= 200 && (res.status ?? 200) < 300,
          status: res.status ?? 200,
          json: async () => res.body,
        };
      }

      return { ok: false, status: 404, json: async () => ({}) };
    },
  });

  return { bgmClient, requestedPaths };
}

describe('OverlayResolver', () => {
  test('buildTitleCandidates progressively strips rightmost subtitles and parentheticals', () => {
    expect(buildTitleCandidates('Ark Nova: Marine Worlds - Expansion')).toEqual([
      'Ark Nova: Marine Worlds - Expansion',
      'Ark Nova: Marine Worlds',
      'Ark Nova',
    ]);
    expect(buildTitleCandidates('Dune: Imperium (French Edition)')).toEqual([
      'Dune: Imperium (French Edition)',
      'Dune: Imperium',
      'Dune',
    ]);
  });

  test('searchGameByTitle resolves via progressive title truncation', async () => {
    const { bgmClient, requestedPaths } = createBgmHarness({
      'Ark Nova': [
        { id: 42, name: 'Ark Nova', slug: 'ark-nova', display_rating: 4.3 },
        { id: 99, name: 'Ark Nova: Marine Worlds', slug: 'ark-nova-marine-worlds' },
      ],
    });

    const resolver = createOverlayResolver({ bgmClient });
    const result = await resolver.searchGameByTitle('Ark Nova: Marine Worlds - Expansion');

    expect(result.game).toMatchObject({ id: 42, name: 'Ark Nova' });
    expect(result.related).toEqual(['Ark Nova: Marine Worlds']);
    expect(requestedPaths).toEqual([
      '/api/games/search?q=Ark%20Nova%3A%20Marine%20Worlds%20-%20Expansion',
      '/api/games/search?q=Ark%20Nova%3A%20Marine%20Worlds',
      '/api/games/search?q=Ark%20Nova',
    ]);
  });

  test('searchGameByTitle stops immediately on HTTP error or invalid title', async () => {
    const { bgmClient, requestedPaths } = createBgmHarness({
      'Ark Nova: Expansion': { status: 503 },
    });
    const resolver = createOverlayResolver({ bgmClient });

    expect(await resolver.searchGameByTitle('')).toEqual({ error: 'invalid_title' });
    expect(await resolver.searchGameByTitle('Ark Nova: Expansion')).toEqual({
      error: 'search_503',
    });
    expect(requestedPaths).toHaveLength(1);
  });

  test('caches collections & rating for 60s and invalidates immediately on mutation or TTL expiry', async () => {
    let clock = 100_000;
    let collectionTypes = ['wishlist'];
    let userScore = 3.5;

    const { bgmClient, requestedPaths } = createBgmHarness(
      {
        Catan: [{ id: 13, name: 'Catan', slug: 'catan', display_rating: 3.6 }],
      },
      {
        collectionResponse: () => ({ status: 200, body: { collection_types: collectionTypes } }),
        ratingResponse: () => ({ status: 200, body: { my_rating: userScore } }),
      }
    );

    const resolver = createOverlayResolver({
      bgmClient,
      now: () => clock,
    });

    const first = await resolver.resolveOverlay({ title: 'Catan' });
    expect(first.collectionTypes).toEqual(['wishlist']);
    expect(first.userRating).toBe(3.5);
    expect(
      requestedPaths.filter((p) => p.startsWith('/api/collections/') || p.endsWith('/my-stats'))
    ).toHaveLength(2);

    // Within 60s TTL: collections & rating served from cache
    clock += COLLECTIONS_CACHE_TTL - 1000;
    collectionTypes = ['own'];
    const cached = await resolver.resolveOverlay({ title: 'Catan' });
    expect(cached.collectionTypes).toEqual(['wishlist']);
    expect(
      requestedPaths.filter((p) => p.startsWith('/api/collections/') || p.endsWith('/my-stats'))
    ).toHaveLength(2);

    // Mutation invalidation forces fresh fetch immediately
    collectionTypes = ['own', 'played'];
    userScore = 4.5;
    resolver.invalidateCollectionsCache(13);
    const afterMutation = await resolver.resolveOverlay({ title: 'Catan' });
    expect(afterMutation.collectionTypes).toEqual(['own', 'played']);
    expect(afterMutation.userRating).toBe(4.5);
    expect(
      requestedPaths.filter((p) => p.startsWith('/api/collections/') || p.endsWith('/my-stats'))
    ).toHaveLength(4);

    // TTL expiry after 60s also triggers fresh fetch
    clock += COLLECTIONS_CACHE_TTL;
    collectionTypes = ['wanttoplay'];
    const expired = await resolver.resolveOverlay({ title: 'Catan' });
    expect(expired.collectionTypes).toEqual(['wanttoplay']);
    expect(
      requestedPaths.filter((p) => p.startsWith('/api/collections/') || p.endsWith('/my-stats'))
    ).toHaveLength(6);
  });

  test('uses the encoded game slug for personal stats even if collections fail', async () => {
    const { bgmClient, requestedPaths } = createBgmHarness(
      { Catan: [{ id: 13, name: 'Catan', slug: 'catan #1' }] },
      {
        collectionResponse: () => {
          throw new Error('offline');
        },
        ratingResponse: { body: { my_rating: 4.5, avg_score: 3 } },
      }
    );
    const result = await createOverlayResolver({ bgmClient }).resolveOverlay('Catan');
    expect(requestedPaths).toContain('/api/games/catan%20%231/my-stats');
    expect(requestedPaths.some((path) => path.startsWith('/api/ratings/'))).toBe(false);
    expect(result).toMatchObject({ collectionTypes: [], userRating: 4.5 });
  });

  test('keeps wishlist when personal stats fail and retries on next lookup', async () => {
    let offline = true;
    const { bgmClient } = createBgmHarness(
      { Catan: [{ id: 13, name: 'Catan', slug: 'catan' }] },
      {
        collectionResponse: { body: { collection_types: ['wishlist'] } },
        ratingResponse: () => {
          if (offline) throw new Error('offline');
          return { body: { my_rating: 5 } };
        },
      }
    );
    const resolver = createOverlayResolver({ bgmClient });
    expect(await resolver.resolveOverlay('Catan')).toMatchObject({
      collectionTypes: ['wishlist'],
      userRating: null,
    });
    offline = false;
    expect((await resolver.resolveOverlay('Catan')).userRating).toBe(5);
  });

  test('omits the personal stats request when a game has no slug', async () => {
    const { bgmClient, requestedPaths } = createBgmHarness({ Catan: [{ id: 13, name: 'Catan' }] });
    const result = await createOverlayResolver({ bgmClient }).resolveOverlay('Catan');
    expect(requestedPaths).toEqual(['/api/games/search?q=Catan', '/api/collections/13']);
    expect(result).toMatchObject({ collectionTypes: ['own'], userRating: null });
  });

  test('injects CSP-safe Base64 cover CSS and degrades gracefully when image fetch or insertCSS fails', async () => {
    const { bgmClient } = createBgmHarness({
      Wingspan: [
        {
          id: 55,
          name: 'Wingspan',
          slug: 'wingspan',
          image_url: 'https://images.boardgamematcher.com/wingspan.png',
        },
      ],
    });

    const cssCalls = [];
    let imageMode = 'ok';
    const resolver = createOverlayResolver({
      bgmClient,
      fetchImpl: async () => {
        if (imageMode === 'error') throw new Error('image network error');
        if (imageMode === '404') return { ok: false, status: 404 };
        const bytes = new Uint8Array([137, 80, 78, 71]);
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/png' },
          arrayBuffer: async () => bytes.buffer,
        };
      },
      scriptingApi: {
        insertCSS: async (arg) => {
          cssCalls.push(arg);
          if (imageMode === 'css-fail') throw new Error('no host permission');
        },
      },
    });

    const okRes = await resolver.resolveOverlay({
      title: 'Wingspan',
      tabId: 12,
      coverSelector: '.custom-cover',
    });
    expect(okRes.imageFetched).toBe(true);
    expect(okRes.coverInjected).toBe(true);
    expect(okRes.imageDataUrl).toBeNull();
    expect(cssCalls).toHaveLength(1);
    expect(cssCalls[0].target).toEqual({ tabId: 12 });
    expect(cssCalls[0].css).toBe(
      `.custom-cover{background-image:url("data:image/png;base64,${btoa('\x89PNG')}") !important}`
    );

    // Default selector sets --bgm-cover-bg on Shadow DOM hosts
    const defaultRes = await resolver.resolveOverlay({ title: 'Wingspan', tabId: 12 });
    expect(defaultRes.coverInjected).toBe(true);
    expect(cssCalls[1].css).toBe(
      `#bgm-overlay,#bgm-post-game-prompt,#bgm-cat-tooltip[data-game-id="55"],#bgm-ct-product-card[data-game-id="55"]{--bgm-cover-bg:url("data:image/png;base64,${btoa('\x89PNG')}") !important}`
    );

    // Image fetch throws -> non-fatal, no CSS injected
    imageMode = 'error';
    const errRes = await resolver.resolveOverlay({ title: 'Wingspan', tabId: 12 });
    expect(errRes).toMatchObject({
      game: { id: 55, name: 'Wingspan' },
      imageFetched: false,
      coverInjected: false,
      imageDataUrl: null,
    });
    expect(cssCalls).toHaveLength(2);

    // Image 404 -> non-fatal, no CSS injected
    imageMode = '404';
    const notFoundImgRes = await resolver.resolveOverlay({ title: 'Wingspan', tabId: 12 });
    expect(notFoundImgRes).toMatchObject({ imageFetched: false, coverInjected: false });

    // insertCSS rejects -> imageFetched true, coverInjected false
    imageMode = 'css-fail';
    const cssFailRes = await resolver.resolveOverlay({ title: 'Wingspan', tabId: 12 });
    expect(cssFailRes).toMatchObject({ imageFetched: true, coverInjected: false });
  });

  test('searchGameByTitle prefers exact matched_name without collapsing + variants and includes secondary matched_name in related', async () => {
    const { bgmClient } = createBgmHarness({
      '6 qui prend !': [
        {
          id: 'c6b30743',
          name: '6 nimmt! 25 Jahre',
          slug: '6-nimmt-25-jahre',
          matched_name: '6 qui prend +',
        },
        {
          id: '869ab2fe',
          name: 'Take 5',
          slug: 'take-5',
          matched_name: '6 qui prend!',
        },
        {
          id: '13c810b2',
          name: "6 qui prend!: L'extension vachement bien",
          slug: '6-qui-prend-lextension-vachement-bien',
          matched_name: "6 qui prend!: L'extension vachement bien",
        },
      ],
    });

    const resolver = createOverlayResolver({ bgmClient });
    const result = await resolver.searchGameByTitle('6 qui prend !');

    expect(result.game).toMatchObject({
      id: '869ab2fe',
      name: 'Take 5',
      matched_name: '6 qui prend!',
    });
    expect(result.related).toEqual([
      '6 nimmt! 25 Jahre',
      '6 qui prend +',
      "6 qui prend!: L'extension vachement bien",
    ]);
  });
});

describe('Catalog candidate identity', () => {
  const { catalogSearchTitle } = require('../src/lib/normalize.js');
  const cases = require('./fixtures/catalog-candidate-identity.json');

  test.each(cases)('$shop resolves $title to an expected catalog ID', async (entry) => {
    const responses = new Map(
      Object.entries(entry.responses).map(([query, games]) => [query.toLowerCase(), games])
    );
    const resolver = createOverlayResolver({
      bgmClient: {
        async request(path) {
          const query = new URL(path, 'https://boardgamematcher.com').searchParams.get('q');
          return {
            ok: true,
            json: async () => ({ games: responses.get(query.toLowerCase()) || [] }),
          };
        },
      },
    });

    const query = catalogSearchTitle(entry.title, new URL(entry.source).hostname);
    const match = query
      ? await resolver.searchGameByTitle(query, { catalog: true })
      : { error: 'not_found' };
    if (entry.expectedId) {
      expect(match.game?.id).toBe(entry.expectedId);
    } else {
      expect(match).toEqual({ error: 'not_found' });
    }
  });
});

test('catalog accepts the localized Parkage expansion alias while rejecting the base game', async () => {
  const title = 'Root - Maraude - Retour prévu en Décembre 2026';
  const query = require('../src/lib/normalize.js').catalogSearchTitle(title, 'www.parkage.com');
  expect(query).toBe('Root - Maraude');
  const root = { id: 'base-game', name: 'Root' };
  const expectedId = '84b72668-9b34-4d61-bbe8-9b87cf122c95';
  const expansion = {
    id: expectedId,
    name: 'Root: The Marauder Expansion',
    matched_name: 'Root: Extension Maraude',
  };
  const matching = createOverlayResolver(createBgmHarness({ [query]: [root, expansion] }));
  expect((await matching.searchGameByTitle(query, { catalog: true })).game.id).toBe(expectedId);

  const baseOnly = createOverlayResolver(createBgmHarness({ [query]: [root] }));
  expect(await baseOnly.searchGameByTitle(query, { catalog: true })).toEqual({
    error: 'not_found',
  });
});

test('catalog accepts the parenthesized romanized title of a CJK listing', async () => {
  const game = { id: 'compress', name: 'コンプレス (Compress)' };
  const resolver = createOverlayResolver(createBgmHarness({ Compress: [game] }));
  expect((await resolver.searchGameByTitle('Compress', { catalog: true })).game).toEqual(game);
});

describe('catalog title variants', () => {
  async function match(title, games) {
    const { bgmClient } = createBgmHarness({ [title]: games });
    return createOverlayResolver({ bgmClient }).searchGameByTitle(title, { catalog: true });
  }

  test.each([
    ['Arkwright Anniversary', 'Arkwright: Anniversary Edition'],
    ['Solstis - Édition Collector', 'Solstis Collector'],
    ['Chess 2v2: Faceoff & Surrounded', 'Chess 2vs2: Faceoff & Surrounded'],
    ['Flamme Rouge - Edition Champion', 'Flamme Rouge: Champion Edition'],
    ['Children of Morta', 'Children of Morta: The Board Game'],
    ['Deep Rock Galactic - Shockwyrm', 'Deep Rock Galactic: The Board Game – Shockwyrm'],
    ['Galèrapagos Double Extension : A & B', 'Galèrapagos: A & B'],
    [
      'Magic: The Gathering Final Fantasy Commander-Deck Revival-Trance',
      'Magic: The Gathering – Commander Deck: Revival Trance – Final Fantasy',
    ],
  ])('%s matches a unique variant', async (title, name) => {
    const result = await match(title, [
      { id: 1, name },
      { id: 1, name },
    ]);
    expect(result.game?.id).toBe(1);
  });

  test.each([
    ['Solstis - Edition Collector', 'Solstis'],
    ['Galèrapagos Double Extension : A & B', 'Galèrapagos: A'],
    ['Galèrapagos Double Extension A', 'Galèrapagos: A'],
    ['Deep Rock Galactic - Shockwyrm', 'Deep Rock Galactic: The Board Game'],
    ['Final Fantasy Commander Deck A A B', 'Commander Deck A B B Final Fantasy'],
    ['Commander Deck A B', 'Commander Deck B A'],
  ])('%s keeps distinctive words', async (title, name) => {
    expect(await match(title, [{ id: 1, name }])).toEqual({ error: 'not_found' });
  });

  test('rejects competing variants unless an exact match exists', async () => {
    const games = [
      { id: 1, name: 'Solstis Collector' },
      { id: 2, name: 'Alternative', matched_name: 'Solstis Collector' },
    ];
    const title = 'Solstis - Edition Collector';
    expect(await match(title, games)).toEqual({ error: 'not_found' });
    expect((await match(title, [...games, { id: 3, name: title }])).game.id).toBe(3);
  });
});

test.each([
  [
    'Deep Rock Galactic - Shockwyrm',
    'Deep Rock Galactic: The Board Game – Shockwyrm Mini Expansion',
    true,
  ],
  ['Deep Rock Galactic', 'Deep Rock Galactic: The Board Game – Shockwyrm Mini Expansion', false],
  [
    'Oui, Seigneur des Ténèbres - Boite Verte',
    'Oui, Seigneur des Ténèbres ! Set de base Vert',
    true,
  ],
  [
    'Oui, Seigneur des Ténèbres - Boite Rouge',
    'Oui, Seigneur des Ténèbres ! Set de base Vert',
    false,
  ],
  ["Clank! - Dans l'espace !", "Clank! Dans l'espace!: Les Aventuriers du Deck-Building", true],
  ['Solstis - Edition Collector', "Solstis: Collector's Edition", true],
  [
    'Star Wars: Legion - Pyke Syndicate Foot Soldiers',
    'Star Wars: Legion – Pyke Syndicate Foot Soldiers Unit Expansion',
    true,
  ],
  ['Star Wars: Legion', 'Star Wars: Legion – Pyke Syndicate Foot Soldiers Unit Expansion', false],
  ['Gloomhaven Mercenary - Anaphi', 'Gloomhaven: Mercenary Pack – Anaphi', true],
  ['Gloomhaven Mercenary - Anaphi', 'Gloomhaven: Mercenary Pack – Hail', false],
])('retailer variant %s compared with %s', async (title, matched_name, expected) => {
  const resolver = createOverlayResolver(
    createBgmHarness({ [title]: [{ id: 1, name: 'Other', matched_name }] })
  );
  const result = await resolver.searchGameByTitle(title, { catalog: true });
  expect(Boolean(result.game)).toBe(expected);
});

describe('catalog player counts for homonyms', () => {
  const original = { id: 1, name: 'Heat', min_players: 3, max_players: 5 };
  const racing = {
    id: 2,
    name: 'Heat: Pedal to the Metal',
    matched_name: 'Heat',
    min_players: 1,
    max_players: 6,
  };
  const options = { title: 'Heat', catalog: true, playerRange: { min: 1, max: 6 } };

  test('resolves the exact localized name without sharing cache across ranges', async () => {
    const cache = {};
    const harness = createBgmHarness({ Heat: [original, racing, racing] });
    const resolver = createOverlayResolver({
      ...harness,
      storageSession: { get: async () => cache, set: async (data) => Object.assign(cache, data) },
    });
    const lookup = (playerRange) => resolver.resolveOverlay({ ...options, playerRange });
    expect((await lookup()).game.id).toBe(1);
    expect((await lookup(options.playerRange)).game.id).toBe(2);
    expect((await lookup({ min: 3, max: 5 })).game.id).toBe(1);
    expect((await lookup(options.playerRange)).game.id).toBe(2);
    expect((await lookup({ min: 6, max: 1 })).game.id).toBe(1);
    expect(harness.requestedPaths.filter((p) => p.startsWith('/api/games/search'))).toHaveLength(3);
  });

  test.each([
    [original, { ...racing, max_players: 4 }, { ...racing, id: 3, matched_name: 'Heat Wave' }],
    [original, racing, { ...racing, id: 3 }],
  ])('abstains when no single exact identity has the given range', async (...games) => {
    const resolver = createOverlayResolver(createBgmHarness({ Heat: games }));
    expect(await resolver.resolveOverlay(options)).toEqual({ error: 'not_found' });
  });

  test('a range alone cannot replace a unique exact title', async () => {
    const resolver = createOverlayResolver(
      createBgmHarness({ Heat: [original, { ...racing, matched_name: 'Heat Wave' }] })
    );
    expect((await resolver.resolveOverlay(options)).game.id).toBe(1);
  });
});

describe('GTIN-14 resolution and title fallback', () => {
  test('resolves via previewExtraction when GTIN is known, and falls back to title when unknown', async () => {
    const targetGame = {
      id: 42,
      name: 'War Chest: Nobility',
      slug: 'war-chest-nobility',
    };
    const previewCalls = [];
    const bgmClient = {
      async previewExtraction(games) {
        previewCalls.push(games);
        if (games[0].gtin === '03421272126521') {
          return {
            games: [
              {
                name: games[0].name,
                status: 'new',
                bgm_name: 'War Chest: Nobility',
                slug: 'war-chest-nobility',
              },
            ],
          };
        }
        return {
          games: [{ name: games[0].name, status: 'unrecognised', bgm_name: null, slug: null }],
        };
      },
      async request(path) {
        if (path.includes('War%20Chest')) {
          return { ok: true, json: async () => ({ games: [targetGame] }) };
        }
        if (path.includes('Azul')) {
          return {
            ok: true,
            json: async () => ({ games: [{ id: 7, name: 'Azul', slug: 'azul' }] }),
          };
        }
        return { ok: true, json: async () => ({ games: [] }) };
      },
    };
    const resolver = createOverlayResolver({ bgmClient });

    // Known GTIN resolves localized French title that wouldn't match by title alone
    const byGtin = await resolver.searchGameByTitle("Champ d'honneur extension : Noblesse", {
      gtin: '03421272126521',
      catalog: true,
    });
    expect(byGtin.game).toEqual(targetGame);
    expect(previewCalls[0]).toEqual([
      { name: "Champ d'honneur extension : Noblesse", gtin: '03421272126521' },
    ]);

    // Unknown GTIN falls back cleanly to catalog title search
    const fallback = await resolver.searchGameByTitle('Azul', {
      gtin: '03770023051064',
      catalog: true,
    });
    expect(fallback.game).toEqual({ id: 7, name: 'Azul', slug: 'azul' });
  });
});

describe('Organic GTIN observation via OverlayResolver (BGM-1514)', () => {
  test('fires anonymized GTIN observation on high-certainty unknown GTIN and skips when known', async () => {
    const observations = [];
    const storageLocal = {
      data: {},
      async get(key) {
        return key in this.data ? { [key]: this.data[key] } : {};
      },
      async set(entries) {
        Object.assign(this.data, entries);
      },
    };
    const bgmClient = {
      async previewExtraction(games) {
        if (games[0].gtin === '03421272126521') {
          return {
            games: [
              {
                name: games[0].name,
                status: 'new',
                bgm_name: 'War Chest',
                slug: 'war-chest',
                gtin_matched: true,
              },
            ],
          };
        }
        if (games[0].bgg_id === 342942) {
          return {
            games: [
              {
                name: games[0].name,
                status: 'new',
                bgm_name: 'Ark Nova',
                slug: 'ark-nova',
                gtin_matched: false,
              },
            ],
          };
        }
        return {
          games: [
            {
              name: games[0].name,
              status: 'new',
              bgm_name: 'Ark Nova',
              slug: 'ark-nova',
              gtin_matched: false,
            },
          ],
        };
      },
      async request(path) {
        if (path.includes('War%20Chest')) {
          return {
            ok: true,
            json: async () => ({
              games: [
                { id: 10, name: 'War Chest', slug: 'war-chest', min_players: 2, max_players: 4 },
              ],
            }),
          };
        }
        if (path.includes('Ark%20Nova')) {
          return {
            ok: true,
            json: async () => ({
              games: [
                { id: 42, name: 'Ark Nova', slug: 'ark-nova', min_players: 1, max_players: 4 },
              ],
            }),
          };
        }
        if (path.startsWith('/api/collections/')) {
          return { ok: true, json: async () => ({ collection_types: [] }) };
        }
        if (path.endsWith('/my-stats')) {
          return { ok: true, json: async () => ({ my_rating: null }) };
        }
        return { ok: true, json: async () => ({ games: [] }) };
      },
      async submitGtinObservation(payload) {
        observations.push(payload);
        return { ok: true, status: 202 };
      },
    };

    const resolver = createOverlayResolver({ bgmClient, storageLocal });

    // Unknown GTIN + exact title + designer + matching playerRange -> observes
    await resolver.resolveOverlay({
      title: 'Ark Nova',
      gtin: '03770023051064',
      catalog: true,
      shopDomain: 'www.philibertnet.com',
      designer: 'Mathias Wigge',
      playerRange: { min: 1, max: 4 },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(observations).toEqual([
      {
        gtin14: '03770023051064',
        boardgame_id: '42',
        confidence_signal: 'strict_title_designer_players',
        shop_domain: 'philibertnet.com',
        evidence: {
          title: 'Ark Nova',
          designer: 'Mathias Wigge',
          min_players: 1,
          max_players: 4,
        },
      },
    ]);

    // Known GTIN resolved via game_gtins -> does NOT submit observation
    await resolver.resolveOverlay({
      title: 'War Chest',
      gtin: '03421272126521',
      catalog: true,
      shopDomain: 'philibertnet.com',
      designer: 'Trevor Benjamin',
      playerRange: { min: 2, max: 4 },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(observations).toHaveLength(1);

    // Direct BGG link with unknown GTIN -> submits direct_bgg_link; known GTIN -> skips
    await resolver.resolveOverlay({
      title: 'Ark Nova',
      bggId: 342942,
      gtin: '00841333140229',
      shopDomain: 'www.ludiprix.fr',
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(observations).toHaveLength(2);
    expect(observations[1]).toEqual({
      gtin14: '00841333140229',
      bgg_id: 342942,
      boardgame_id: '42',
      confidence_signal: 'direct_bgg_link',
      shop_domain: 'ludiprix.fr',
    });
  });
});
