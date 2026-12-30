const { describe, test, expect } = require('@jest/globals');
const { createBgmClient } = require('../src/lib/bgm-client.js');
const {
  AMBIGUOUS_TITLE,
  buildTitleCandidates,
  findCatalogCandidate,
} = require('../src/lib/shop-title-matcher.js');
const { catalogSearchTitle, buildCatalogTitleCandidates } = require('../src/lib/normalize.js');
const {
  COLLECTIONS_CACHE_TTL,
  createOverlayResolver,
} = require('../src/background/overlay-resolver.js');

function createBgmHarness(resolveMap = {}, { collectionResponse, ratingResponse } = {}) {
  const requestedPaths = [];
  const resolveBatches = [];
  const bgmClient = createBgmClient({
    fetchImpl: async (url, opts) => {
      const parsed = new URL(url);
      requestedPaths.push(parsed.pathname + parsed.search);

      if (parsed.pathname === '/api/companion/resolve') {
        const body = JSON.parse(opts.body);
        resolveBatches.push(body);
        const items = (body.items || []).map((it) => {
          const entry =
            (it.bgg_id != null && resolveMap[`bgg:${it.bgg_id}`]) ||
            (it.gtins?.[0] && resolveMap[`gtin:${it.gtins[0]}`]) ||
            (it.external_id && resolveMap[`ext:${it.external_id}`]) ||
            resolveMap[it.name];
          if (entry instanceof Error) throw entry;
          if (entry && typeof entry.status === 'number') {
            return { __httpError: entry.status };
          }
          if (!entry) {
            return { matched: false, resolved_by: 'miss' };
          }
          if (typeof entry === 'function') {
            return entry(it, body);
          }
          return {
            matched: true,
            resolved_by: entry.resolved_by || 'title_exact',
            confidence: entry.confidence ?? 0.94,
            gtin_matched: Boolean(entry.gtin_matched),
            ...entry,
          };
        });
        const errItem = items.find((i) => i?.__httpError);
        if (errItem) {
          return { ok: false, status: errItem.__httpError, json: async () => ({ error: 'fail' }) };
        }
        return { ok: true, status: 200, json: async () => ({ items }) };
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

  return { bgmClient, requestedPaths, resolveBatches };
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

  test('searchGameByTitle resolves via single POST /api/companion/resolve call without games[0] fallback', async () => {
    const { bgmClient, requestedPaths, resolveBatches } = createBgmHarness({
      'Ark Nova: Marine Worlds - Expansion': {
        id: 'bg-99',
        name: 'Ark Nova: Marine Worlds',
        slug: 'ark-nova-marine-worlds',
        display_rating: 4.4,
        resolved_by: 'title_variant',
      },
    });

    const resolver = createOverlayResolver({ bgmClient });
    const result = await resolver.searchGameByTitle('Ark Nova: Marine Worlds - Expansion');

    expect(result.game).toMatchObject({ id: 'bg-99', name: 'Ark Nova: Marine Worlds' });
    expect(requestedPaths).toEqual(['/api/companion/resolve']);
    expect(resolveBatches).toHaveLength(1);
  });

  test('searchGameByTitle stops immediately on HTTP error or invalid title', async () => {
    const { bgmClient, requestedPaths } = createBgmHarness({
      'Ark Nova: Expansion': { status: 503 },
    });
    const resolver = createOverlayResolver({ bgmClient });

    expect(await resolver.searchGameByTitle('')).toEqual({ error: 'invalid_title' });
    expect(await resolver.searchGameByTitle('Ark Nova: Expansion')).toEqual({
      error: 'resolve_503',
    });
    expect(requestedPaths).toHaveLength(1);
  });

  test('resolveKnownGames resolves a full catalog grid in 1 batch POST /api/companion/resolve and caches hits in session storage', async () => {
    const cache = {};
    const { bgmClient, resolveBatches } = createBgmHarness({
      'ext:B07FCLL8JB': { id: '1', name: 'Azul', slug: 'azul', resolved_by: 'store_link' },
      'gtin:03770023051064': {
        id: '2',
        name: 'Ark Nova',
        slug: 'ark-nova',
        resolved_by: 'gtin14',
        gtin_matched: true,
      },
      Wingspan: { id: '3', name: 'Wingspan', slug: 'wingspan', resolved_by: 'title_exact' },
    });

    const resolver = createOverlayResolver({
      bgmClient,
      storageSession: {
        get: async (k) => (k in cache ? { [k]: cache[k] } : {}),
        set: async (entries) => Object.assign(cache, entries),
      },
    });

    const matches = await resolver.resolveKnownGames(
      [
        {
          title: 'Azul',
          externalId: 'B07FCLL8JB',
          sku: 'ASM-AZUL',
          publisher: 'Plan B Games',
        },
        {
          title: 'Ark Nova',
          gtins: ['03770023051064'],
          isExpansion: false,
        },
        {
          title: 'Wingspan',
          playerRange: { min: 1, max: 5 },
        },
        {
          title: 'Unknown Board Game',
        },
      ],
      { shopDomain: 'www.amazon.fr', pageType: 'catalog', catalog: true }
    );

    expect(resolveBatches).toHaveLength(1);
    expect(resolveBatches[0].shop_domain).toBe('amazon.fr');
    expect(resolveBatches[0].page_type).toBe('catalog');
    expect(resolveBatches[0].items).toHaveLength(4);
    expect(matches).toHaveLength(3);
    expect(matches.map((m) => m.game.slug)).toEqual(['azul', 'ark-nova', 'wingspan']);

    // Canonical session cache keys exist and serve subsequent overlay hover without re-hitting /api/companion/resolve
    expect(Object.keys(cache)).toEqual(
      expect.arrayContaining([
        'bgmResolve:ext:amazon.fr:B07FCLL8JB',
        'bgmResolve:gtin:03770023051064',
        'bgmResolve:title:base:1-5:wingspan',
      ])
    );

    const hoverRes = await resolver.searchGameByTitle('Azul', {
      externalId: 'B07FCLL8JB',
      shopDomain: 'amazon.fr',
      catalog: true,
    });
    expect(hoverRes.game.slug).toBe('azul');
    expect(resolveBatches).toHaveLength(1);
  });

  test('caches collections & rating for 60s and invalidates immediately on mutation or TTL expiry', async () => {
    let clock = 100_000;
    let collectionTypes = ['wishlist'];
    let userScore = 3.5;

    const { bgmClient, requestedPaths } = createBgmHarness(
      {
        Catan: { id: 13, name: 'Catan', slug: 'catan', display_rating: 3.6 },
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
      { Catan: { id: 13, name: 'Catan', slug: 'catan #1' } },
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
      { Catan: { id: 13, name: 'Catan', slug: 'catan' } },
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
    const { bgmClient, requestedPaths } = createBgmHarness({ Catan: { id: 13, name: 'Catan' } });
    const result = await createOverlayResolver({ bgmClient }).resolveOverlay('Catan');
    expect(result).toEqual({ error: 'not_found' });
    expect(requestedPaths).toEqual(['/api/companion/resolve']);
  });

  test('injects CSP-safe Base64 cover CSS and degrades gracefully when image fetch or insertCSS fails', async () => {
    const { bgmClient } = createBgmHarness({
      Wingspan: {
        id: 55,
        name: 'Wingspan',
        slug: 'wingspan',
        image_url: 'https://images.boardgamematcher.com/wingspan.png',
      },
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
});

describe('Catalog candidate identity helpers', () => {
  const cases = require('./fixtures/catalog-candidate-identity.json');

  test.each(cases)('$shop resolves $title to an expected catalog ID', async (entry) => {
    const responses = new Map(
      Object.entries(entry.responses).map(([query, games]) => [query.toLowerCase(), games])
    );
    const query = catalogSearchTitle(entry.title, new URL(entry.source).hostname);
    let matched = null;
    if (query) {
      const candidates = buildCatalogTitleCandidates(query);
      for (const q of candidates) {
        const games = responses.get(q.toLowerCase()) || [];
        for (const name of candidates) {
          const hit = findCatalogCandidate(games, name, null);
          if (hit === AMBIGUOUS_TITLE) {
            matched = null;
            break;
          }
          if (hit) {
            matched = hit;
            break;
          }
        }
        if (matched) break;
      }
    }
    if (entry.expectedId) {
      expect(matched?.id).toBe(entry.expectedId);
    } else {
      expect(matched).toBeNull();
    }
  });
});

describe('catalog player counts cache separation', () => {
  test('does not share session cache across different playerRanges for homonyms', async () => {
    const cache = {};
    const { bgmClient, resolveBatches } = createBgmHarness({
      Heat: (it) => {
        if (it.player_range?.min === 1 && it.player_range?.max === 6) {
          return {
            matched: true,
            id: 2,
            name: 'Heat: Pedal to the Metal',
            slug: 'heat-2',
            resolved_by: 'title_exact',
          };
        }
        if (it.player_range?.min === 3 && it.player_range?.max === 5) {
          return { matched: true, id: 1, name: 'Heat', slug: 'heat-1', resolved_by: 'title_exact' };
        }
        return { matched: false, resolved_by: 'miss' };
      },
    });
    const resolver = createOverlayResolver({
      bgmClient,
      storageSession: {
        get: async (k) => (k in cache ? { [k]: cache[k] } : {}),
        set: async (data) => Object.assign(cache, data),
      },
    });
    const lookup = (playerRange) =>
      resolver.resolveOverlay({ title: 'Heat', catalog: true, playerRange });

    expect(await lookup()).toEqual({ error: 'not_found' });
    expect((await lookup({ min: 1, max: 6 })).game.id).toBe(2);
    expect((await lookup({ min: 3, max: 5 })).game.id).toBe(1);
    expect((await lookup({ min: 1, max: 6 })).game.id).toBe(2); // served from cache
    expect(resolveBatches).toHaveLength(3);
  });
});

describe('Organic GTIN and store_product_links observations via OverlayResolver', () => {
  test('fires GTIN and store_product_links observations on PDP when high-certainty signals are present', async () => {
    const gtinObservations = [];
    const storeObservations = [];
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
      async resolveShopItems(items) {
        return {
          items: items.map((it) => {
            if (it.gtins?.includes('03421272126521')) {
              return {
                matched: true,
                id: 10,
                name: 'War Chest',
                slug: 'war-chest',
                min_players: 2,
                max_players: 4,
                resolved_by: 'gtin14',
                gtin_matched: true,
                confidence: 0.95,
              };
            }
            if (it.bgg_id === 342942) {
              return {
                matched: true,
                id: 42,
                name: 'Ark Nova',
                slug: 'ark-nova',
                min_players: 1,
                max_players: 4,
                resolved_by: 'bgg_id',
                gtin_matched: false,
                confidence: 1.0,
              };
            }
            return {
              matched: true,
              id: 42,
              name: 'Ark Nova',
              slug: 'ark-nova',
              min_players: 1,
              max_players: 4,
              resolved_by: 'title_exact',
              gtin_matched: false,
              confidence: 0.94,
            };
          }),
        };
      },
      async request(path) {
        if (path.startsWith('/api/collections/')) {
          return { ok: true, json: async () => ({ collection_types: [] }) };
        }
        if (path.endsWith('/my-stats')) {
          return { ok: true, json: async () => ({ my_rating: null }) };
        }
        return { ok: true, json: async () => ({}) };
      },
      async submitGtinObservation(payload) {
        gtinObservations.push(payload);
        return { ok: true, status: 202 };
      },
      async submitStoreLinkObservation(payload) {
        storeObservations.push(payload);
        return { ok: true, status: 200 };
      },
    };

    const resolver = createOverlayResolver({ bgmClient, storageLocal });

    // 1. Unknown GTIN + exact title + designer + matching playerRange + externalId on PDP -> observes BOTH GTIN and store_product_links
    await resolver.resolveOverlay({
      title: 'Ark Nova',
      gtin: '03770023051064',
      externalId: '105162',
      pageType: 'product',
      shopDomain: 'www.philibertnet.com',
      designer: 'Mathias Wigge',
      playerRange: { min: 1, max: 4 },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(gtinObservations).toEqual([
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
    expect(storeObservations).toEqual([
      {
        shop_domain: 'philibertnet.com',
        external_id: '105162',
        gtin14: '03770023051064',
        boardgame_id: '42',
        confidence_signal: 'strict_title_designer_players',
        evidence: {
          title: 'Ark Nova',
          designer: 'Mathias Wigge',
          min_players: 1,
          max_players: 4,
        },
      },
    ]);

    // 2. Known GTIN resolved via game_gtins + Amazon ASIN -> skips GTIN observation, sends verified_gtin14 store_link observation!
    await resolver.resolveOverlay({
      title: 'War Chest',
      gtin: '03421272126521',
      externalId: 'B07FCLL8JB',
      pageType: 'product',
      shopDomain: 'www.amazon.fr',
      designer: 'Trevor Benjamin',
      playerRange: { min: 2, max: 4 },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(gtinObservations).toHaveLength(1);
    expect(storeObservations).toHaveLength(2);
    expect(storeObservations[1]).toEqual({
      shop_domain: 'amazon.fr',
      external_id: 'B07FCLL8JB',
      gtin14: '03421272126521',
      boardgame_id: '10',
      confidence_signal: 'verified_gtin14',
    });

    // 3. Direct BGG link with unknown GTIN -> sends both
    await resolver.resolveOverlay({
      title: 'Ark Nova',
      bggId: 342942,
      gtin: '00841333140229',
      externalId: '9981',
      pageType: 'product',
      shopDomain: 'www.ludiprix.fr',
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(gtinObservations).toHaveLength(2);
    expect(gtinObservations[1]).toEqual({
      gtin14: '00841333140229',
      bgg_id: 342942,
      boardgame_id: '42',
      confidence_signal: 'direct_bgg_link',
      shop_domain: 'ludiprix.fr',
    });
    expect(storeObservations).toHaveLength(3);
    expect(storeObservations[2]).toEqual({
      shop_domain: 'ludiprix.fr',
      external_id: '9981',
      gtin14: '00841333140229',
      bgg_id: 342942,
      boardgame_id: '42',
      confidence_signal: 'direct_bgg_link',
    });
  });

  test('preserves digital_platforms from /api/companion/resolve and refreshes stale cache entries missing digital_platforms', async () => {
    const cache = {
      'bgmResolve:title:base:any:brass': {
        game: { id: '99', name: 'Brass', slug: 'brass' },
        related: [],
        resolvedBy: 'title_exact',
        gtinKnown: false,
        timestamp: Date.now(),
      },
    };
    let resolveCount = 0;
    const resolver = createOverlayResolver({
      bgmClient: {
        async resolveShopItems(items) {
          resolveCount += 1;
          return {
            items: items.map((it) => ({
              matched: true,
              id: it.name === 'Brass' ? '99' : '100',
              slug: it.name.toLowerCase(),
              name: it.name,
              digital_platforms: it.name === 'Brass' ? [] : ['board-game-arena', 'steam'],
              resolved_by: 'title_exact',
              confidence: 0.94,
            })),
          };
        },
        async request() {
          return { ok: false, status: 404, json: async () => ({}) };
        },
      },
      storageSession: {
        get: async (k) => (k in cache ? { [k]: cache[k] } : {}),
        set: async (entries) => Object.assign(cache, entries),
      },
    });

    const brass = await resolver.searchGameByTitle('Brass', { shopDomain: 'philibertnet.com' });
    expect(brass.game.digital_platforms).toEqual([]);
    expect(resolveCount).toBe(1);

    const ark = await resolver.searchGameByTitle('Ark Nova', { shopDomain: 'philibertnet.com' });
    expect(ark.game.digital_platforms).toEqual(['board-game-arena', 'steam']);
    expect(resolveCount).toBe(2);

    const arkCached = await resolver.searchGameByTitle('Ark Nova', {
      shopDomain: 'philibertnet.com',
    });
    expect(arkCached.game.digital_platforms).toEqual(['board-game-arena', 'steam']);
    expect(resolveCount).toBe(2);
  });

  test('emits verified_sku and title_exact_boardgame_category observations and propagates ignored status', async () => {
    const storeObservations = [];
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
      async resolveShopItems(items) {
        return {
          items: items.map((it) => {
            if (it.is_bundle) {
              return { matched: false, resolved_by: 'ignored' };
            }
            if (it.sku === 'SKU-AZUL-1') {
              return {
                matched: true,
                id: '11',
                name: 'Azul',
                slug: 'azul',
                resolved_by: 'sku',
                confidence: 0.9,
                gtin_matched: false,
              };
            }
            return {
              matched: true,
              id: '22',
              name: 'Cascadia',
              slug: 'cascadia',
              resolved_by: 'title_exact',
              confidence: 0.94,
              gtin_matched: false,
            };
          }),
        };
      },
      async request() {
        return { ok: false, status: 404, json: async () => ({}) };
      },
      async submitStoreLinkObservation(payload) {
        storeObservations.push(payload);
        return { ok: true, status: 202 };
      },
    };

    const resolver = createOverlayResolver({ bgmClient, storageLocal });

    await resolver.resolveOverlay({
      title: 'Azul',
      externalId: 'B07FCLL8JB',
      sku: 'SKU-AZUL-1',
      pageType: 'product',
      shopDomain: 'www.amazon.fr',
      isBoardgameCategory: true,
      isBundle: false,
    });
    await resolver.resolveOverlay({
      title: 'Cascadia',
      externalId: 'B08CASCAD1',
      pageType: 'product',
      shopDomain: 'www.amazon.de',
      isBoardgameCategory: true,
      isBundle: false,
    });
    const ignoredRes = await resolver.resolveOverlay({
      title: 'Catan + Seafarers',
      externalId: 'B08BUNDLE1',
      pageType: 'product',
      shopDomain: 'www.amazon.de',
      isBundle: true,
      isBoardgameCategory: true,
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(ignoredRes).toEqual({ error: 'not_found', ignored: true });
    expect(storeObservations).toEqual([
      {
        shop_domain: 'amazon.fr',
        external_id: 'B07FCLL8JB',
        boardgame_id: '11',
        sku: 'SKU-AZUL-1',
        confidence_signal: 'verified_sku',
      },
      {
        shop_domain: 'amazon.de',
        external_id: 'B08CASCAD1',
        boardgame_id: '22',
        confidence_signal: 'title_exact_boardgame_category',
        evidence: {
          title: 'Cascadia',
          page_type: 'product',
          resolved_by: 'title_exact',
          confidence: 0.94,
          is_boardgame_category: true,
          is_bundle: false,
        },
      },
    ]);
  });

  test('deferCover: true returns metadata without waiting for Base64 cover fetch and injectOverlayCover reuses the in-flight fetch (BGM-1876)', async () => {
    const { bgmClient } = createBgmHarness({
      Wingspan: {
        id: 55,
        name: 'Wingspan',
        slug: 'wingspan',
        image_url: 'https://images.boardgamematcher.com/wingspan.png',
      },
      'No Cover Game': {
        id: 56,
        name: 'No Cover Game',
        slug: 'no-cover-game',
        image_url: '',
      },
    });

    let resolveImage;
    let imageFetchCount = 0;
    const cssCalls = [];
    const resolver = createOverlayResolver({
      bgmClient,
      fetchImpl: () => {
        imageFetchCount += 1;
        return new Promise((resolve) => {
          resolveImage = resolve;
        });
      },
      scriptingApi: {
        insertCSS: async (arg) => {
          cssCalls.push(arg);
        },
      },
    });

    // 1. Metadata resolves immediately while cover fetch is still pending
    const metaRes = await resolver.resolveOverlay({
      title: 'Wingspan',
      tabId: 12,
      deferCover: true,
    });
    expect(metaRes).toMatchObject({
      game: { id: 55, name: 'Wingspan', slug: 'wingspan' },
      collectionTypes: ['own'],
      userRating: 4,
      imageDataUrl: null,
      imageFetched: false,
      coverInjected: false,
      coverPending: true,
    });
    expect(imageFetchCount).toBe(1);
    expect(cssCalls).toHaveLength(0);

    // 2. injectOverlayCover awaits the already-in-flight fetch and injects game-id-scoped CSS
    const coverPromise = resolver.injectOverlayCover({
      gameId: 55,
      imageUrl: 'https://images.boardgamematcher.com/wingspan.png',
      tabId: 12,
    });
    expect(imageFetchCount).toBe(1);

    const bytes = new Uint8Array([137, 80, 78, 71]);
    resolveImage({
      ok: true,
      status: 200,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => bytes.buffer,
    });

    const coverRes = await coverPromise;
    expect(coverRes).toEqual({ imageFetched: true, coverInjected: true });
    expect(cssCalls).toHaveLength(1);
    expect(cssCalls[0].target).toEqual({ tabId: 12 });
    expect(cssCalls[0].css).toBe(
      `#bgm-overlay[data-game-id="55"],#bgm-post-game-prompt,#bgm-cat-tooltip[data-game-id="55"],#bgm-ct-product-card[data-game-id="55"]{--bgm-cover-bg:url("data:image/png;base64,${btoa('\x89PNG')}") !important}`
    );

    // 3. Game without image_url sets coverPending: false
    const noCoverRes = await resolver.resolveOverlay({
      title: 'No Cover Game',
      tabId: 12,
      deferCover: true,
    });
    expect(noCoverRes).toMatchObject({
      game: { id: 56, name: 'No Cover Game' },
      coverPending: false,
      coverInjected: false,
      imageFetched: false,
    });
    expect(imageFetchCount).toBe(1);
  });

  test('resolves BGA slug via patterns/bga-mapping.json to bgg_id before title fallback (BGM-1902)', async () => {
    const { bgmClient, resolveBatches } = createBgmHarness({
      'bgg:411255': { id: 411, bgg_id: 411255, name: 'Solstis', slug: 'solstis' },
    });
    const resolver = createOverlayResolver({
      bgmClient,
      bgaMapping: { mappings: { solstis: 411255 } },
    });

    const res = await resolver.resolveOverlay({
      title: 'Solstis',
      bgaSlug: 'solstis',
    });

    expect(res.game).toMatchObject({ id: 411, name: 'Solstis', slug: 'solstis' });
    expect(resolveBatches[0].items[0].bgg_id).toBe(411255);
  });

  test('skips searchGameByTitle when preloadedGame with id and slug is provided (BGM-1874)', async () => {
    const { bgmClient, resolveBatches } = createBgmHarness({});
    const resolver = createOverlayResolver({ bgmClient });

    const preloadedGame = {
      id: 77,
      name: 'Zenith',
      slug: 'zenith',
      image_url: 'https://cdn.example.com/zenith.jpg',
    };
    const res = await resolver.resolveOverlay({
      title: 'Zenith',
      preloadedGame,
      deferCover: true,
      catalog: true,
      shopDomain: 'philibertnet.com',
    });

    expect(resolveBatches).toHaveLength(0);
    expect(res.resolvedBy).toBe('preloaded');
    expect(res.game).toEqual(preloadedGame);
    expect(res.collectionTypes).toEqual(['own']);
    expect(res.coverPending).toBe(true);
  });
});
