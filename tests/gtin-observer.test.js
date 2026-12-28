const { describe, test, expect } = require('@jest/globals');
const { createGtinObserver } = require('../src/lib/gtin-observer.js');

function makeStorage(initial = {}) {
  const store = { ...initial };
  return {
    store,
    async get(key) {
      if (typeof key === 'string') {
        return key in store ? { [key]: store[key] } : {};
      }
      return { ...store };
    },
    async set(entries) {
      Object.assign(store, entries);
    },
  };
}

describe('GtinObserver (BGM-1514)', () => {
  test('submits anonymized direct_bgg_link observation and dedupes locally', async () => {
    const submitted = [];
    const storageLocal = makeStorage();
    const observer = createGtinObserver({
      bgmClient: {
        async submitGtinObservation(payload) {
          submitted.push(payload);
          return { ok: true, status: 202 };
        },
      },
      storageLocal,
      now: () => 1_000_000,
    });

    const first = await observer.maybeObserve({
      gtin: '03770023051064',
      shopDomain: 'www.ludiprix.fr',
      bggId: 342942,
      game: { id: 'bg-ark', name: 'Ark Nova' },
      resolvedBy: 'bgg_id',
      title: 'Ark Nova',
    });
    expect(first).toEqual({ sent: true, status: 202, signal: 'direct_bgg_link' });
    expect(submitted).toEqual([
      {
        gtin14: '03770023051064',
        bgg_id: 342942,
        boardgame_id: 'bg-ark',
        confidence_signal: 'direct_bgg_link',
        shop_domain: 'ludiprix.fr',
      },
    ]);

    // Second observation on same (gtin, game, shop) is deduped locally
    const second = await observer.maybeObserve({
      gtin: '03770023051064',
      shopDomain: 'ludiprix.fr',
      bggId: 342942,
      game: { id: 'bg-ark', name: 'Ark Nova' },
      resolvedBy: 'bgg_id',
      title: 'Ark Nova',
    });
    expect(second).toEqual({ sent: false, reason: 'deduped' });
    expect(submitted).toHaveLength(1);
  });

  test('submits strict_title_designer_players when exact title, designer, and players match', async () => {
    const submitted = [];
    const observer = createGtinObserver({
      bgmClient: {
        async submitGtinObservation(payload) {
          submitted.push(payload);
          return { ok: true, status: 202 };
        },
      },
      storageLocal: makeStorage(),
    });

    const res = await observer.maybeObserve({
      gtin: '03770023051064',
      shopDomain: 'www.philibertnet.com',
      game: { id: 'bg-ark', name: 'Ark Nova', min_players: 1, max_players: 4 },
      resolvedBy: 'title_exact',
      title: 'Ark Nova',
      designer: 'Mathias Wigge',
      playerRange: { min: 1, max: 4 },
    });
    expect(res).toEqual({
      sent: true,
      status: 202,
      signal: 'strict_title_designer_players',
    });
    expect(submitted[0]).toEqual({
      gtin14: '03770023051064',
      boardgame_id: 'bg-ark',
      confidence_signal: 'strict_title_designer_players',
      shop_domain: 'philibertnet.com',
      evidence: {
        title: 'Ark Nova',
        designer: 'Mathias Wigge',
        min_players: 1,
        max_players: 4,
      },
    });
  });

  test('skips when already resolved by GTIN, low confidence, or opted out', async () => {
    const submitted = [];
    const makeObs = (storage) =>
      createGtinObserver({
        bgmClient: {
          async submitGtinObservation(payload) {
            submitted.push(payload);
            return { ok: true, status: 202 };
          },
        },
        storageLocal: storage,
      });

    const observer = makeObs(makeStorage());

    // Already known via GTIN
    expect(
      await observer.maybeObserve({
        gtin: '03770023051064',
        shopDomain: 'philibertnet.com',
        game: { id: 'bg-ark', min_players: 1, max_players: 4 },
        resolvedBy: 'gtin',
        title: 'Ark Nova',
        designer: 'Mathias Wigge',
        playerRange: { min: 1, max: 4 },
      })
    ).toEqual({ sent: false, reason: 'already_known_gtin' });

    // Missing designer
    expect(
      await observer.maybeObserve({
        gtin: '03770023051064',
        shopDomain: 'philibertnet.com',
        game: { id: 'bg-ark', min_players: 1, max_players: 4 },
        resolvedBy: 'title_exact',
        title: 'Ark Nova',
        designer: null,
        playerRange: { min: 1, max: 4 },
      })
    ).toEqual({ sent: false, reason: 'low_confidence' });

    // Mismatched player range
    expect(
      await observer.maybeObserve({
        gtin: '03770023051064',
        shopDomain: 'philibertnet.com',
        game: { id: 'bg-ark', min_players: 1, max_players: 4 },
        resolvedBy: 'title_exact',
        title: 'Ark Nova',
        designer: 'Mathias Wigge',
        playerRange: { min: 2, max: 4 },
      })
    ).toEqual({ sent: false, reason: 'low_confidence' });

    // Fuzzy/variant title match
    expect(
      await observer.maybeObserve({
        gtin: '03770023051064',
        shopDomain: 'philibertnet.com',
        game: { id: 'bg-ark', min_players: 1, max_players: 4 },
        resolvedBy: 'title_variant',
        title: 'Ark Nova',
        designer: 'Mathias Wigge',
        playerRange: { min: 1, max: 4 },
      })
    ).toEqual({ sent: false, reason: 'low_confidence' });

    // Opt-out respected
    const optedOut = makeObs(makeStorage({ gtinEnrichmentEnabled: false }));
    expect(
      await optedOut.maybeObserve({
        gtin: '03770023051064',
        shopDomain: 'ludiprix.fr',
        bggId: 342942,
        game: { id: 'bg-ark' },
        resolvedBy: 'bgg_id',
        title: 'Ark Nova',
      })
    ).toEqual({ sent: false, reason: 'opted_out' });

    expect(submitted).toHaveLength(0);
  });

  test('rejects non-retail domains, invalid gtin/game, gtinKnown, and mismatched game.designers', async () => {
    const submitted = [];
    const observer = createGtinObserver({
      bgmClient: {
        async submitGtinObservation(payload) {
          submitted.push(payload);
          return { ok: true, status: 202 };
        },
      },
      storageLocal: makeStorage(),
    });

    expect(
      await observer.maybeObserve({
        gtin: '123',
        shopDomain: 'philibertnet.com',
        bggId: 1,
        game: { id: 'bg-1' },
        resolvedBy: 'bgg_id',
      })
    ).toEqual({ sent: false, reason: 'invalid_gtin' });

    expect(
      await observer.maybeObserve({
        gtin: '03770023051064',
        shopDomain: 'boardgamearena.com',
        bggId: 1,
        game: { id: 'bg-1' },
        resolvedBy: 'bgg_id',
      })
    ).toEqual({ sent: false, reason: 'invalid_domain' });

    expect(
      await observer.maybeObserve({
        gtin: '03770023051064',
        shopDomain: 'fr.boardgamearena.com',
        bggId: 1,
        game: { id: 'bg-1' },
        resolvedBy: 'bgg_id',
      })
    ).toEqual({ sent: false, reason: 'invalid_domain' });

    expect(
      await observer.maybeObserve({
        gtin: '03770023051064',
        shopDomain: 'ludiprix.fr',
        bggId: 1,
        game: { id: 'bg-1' },
        resolvedBy: 'bgg_id',
        gtinKnown: true,
      })
    ).toEqual({ sent: false, reason: 'already_known_gtin' });

    expect(
      await observer.maybeObserve({
        gtin: '03770023051064',
        shopDomain: 'philibertnet.com',
        game: { id: 'bg-1', min_players: 1, max_players: 4, designers: ['Mathias Wigge'] },
        resolvedBy: 'title_exact',
        title: 'Ark Nova',
        designer: 'Wrong Designer',
        playerRange: { min: 1, max: 4 },
      })
    ).toEqual({ sent: false, reason: 'low_confidence' });

    expect(submitted).toHaveLength(0);
  });

  test('enforces 30-day TTL expiry, 500-entry cache cap, pendingKeys, and retryable vs non-retryable status caching', async () => {
    let clock = 1_000_000;
    let mode = '503';
    let resolveInFlight;
    let markInFlightStarted;
    const inFlightStarted = new Promise((resolve) => {
      markInFlightStarted = resolve;
    });
    const storageLocal = makeStorage();
    const calls = [];
    const observer = createGtinObserver({
      bgmClient: {
        async submitGtinObservation(payload) {
          calls.push(payload);
          if (mode === 'slow') {
            markInFlightStarted();
            return new Promise((resolve) => {
              resolveInFlight = () => resolve({ ok: true, status: 202 });
            });
          }
          if (mode === '503') return { ok: false, status: 503 };
          if (mode === '422') return { ok: false, status: 422 };
          return { ok: true, status: 202 };
        },
      },
      storageLocal,
      now: () => clock,
    });

    const baseArgs = {
      gtin: '03770023051064',
      shopDomain: 'ludiprix.fr',
      bggId: 342942,
      game: { id: 'bg-ark' },
      resolvedBy: 'bgg_id',
      title: 'Ark Nova',
    };

    // 503 is transient -> not cached, retries on next call
    expect(await observer.maybeObserve(baseArgs)).toEqual({
      sent: false,
      status: 503,
      signal: 'direct_bgg_link',
    });
    mode = 'ok';
    expect(await observer.maybeObserve(baseArgs)).toEqual({
      sent: true,
      status: 202,
      signal: 'direct_bgg_link',
    });

    // Within 30-day TTL -> deduped; after 30 days -> sent again
    expect(await observer.maybeObserve(baseArgs)).toEqual({ sent: false, reason: 'deduped' });
    clock += 30 * 24 * 60 * 60 * 1000 + 1;
    mode = '422';
    await observer.maybeObserve(baseArgs);
    // 422 is non-retryable -> cached and deduped on next call
    expect(await observer.maybeObserve(baseArgs)).toEqual({ sent: false, reason: 'deduped' });

    // Concurrent pendingKeys dedupe
    mode = 'slow';
    const otherArgs = { ...baseArgs, gtin: '03421272126521' };
    const p1 = observer.maybeObserve(otherArgs);
    await inFlightStarted;
    const p2 = await observer.maybeObserve(otherArgs);
    expect(p2).toEqual({ sent: false, reason: 'deduped' });
    resolveInFlight();
    await p1;

    // 500-entry cap on gtinObservedCache
    const fullCache = {};
    for (let i = 0; i < 505; i++) {
      fullCache[`00000000000${String(i).padStart(3, '0')}:g:shop.test`] = clock - i;
    }
    storageLocal.store.gtinObservedCache = fullCache;
    mode = 'ok';
    await observer.maybeObserve({ ...baseArgs, gtin: '00841333140229' });
    expect(Object.keys(storageLocal.store.gtinObservedCache)).toHaveLength(500);

    // resolvedBy: 'gtin14' is also recognized as already known GTIN
    expect(
      await observer.maybeObserve({
        ...baseArgs,
        gtin: '03770023051064',
        resolvedBy: 'gtin14',
      })
    ).toEqual({ sent: false, reason: 'already_known_gtin' });
  });

  test('maybeObserveStoreLink submits verified_gtin14, direct_bgg_link, strict designer/publisher signals on PDP and dedupes 30d', async () => {
    let clock = 2_000_000;
    const submitted = [];
    const storageLocal = makeStorage();
    const observer = createGtinObserver({
      bgmClient: {
        async submitStoreLinkObservation(payload) {
          submitted.push(payload);
          return { ok: true, status: 200 };
        },
      },
      storageLocal,
      now: () => clock,
    });

    // 1. Amazon /dp/ ASIN resolved by known GTIN -> verified_gtin14
    const res1 = await observer.maybeObserveStoreLink({
      shopDomain: 'www.amazon.fr',
      externalId: 'B07FCLL8JB',
      pageType: 'product',
      gtin: '00826956610106',
      game: { id: 'bg-azul', name: 'Azul' },
      resolvedBy: 'gtin14',
      gtinKnown: true,
      title: 'Azul',
    });
    expect(res1).toEqual({ sent: true, status: 200, signal: 'verified_gtin14' });
    expect(submitted[0]).toEqual({
      shop_domain: 'amazon.fr',
      external_id: 'B07FCLL8JB',
      gtin14: '00826956610106',
      boardgame_id: 'bg-azul',
      confidence_signal: 'verified_gtin14',
    });

    // Deduped within 30 days
    expect(
      await observer.maybeObserveStoreLink({
        shopDomain: 'amazon.fr',
        externalId: 'B07FCLL8JB',
        pageType: 'product',
        gtin: '00826956610106',
        game: { id: 'bg-azul', name: 'Azul' },
        resolvedBy: 'gtin14',
        gtinKnown: true,
      })
    ).toEqual({ sent: false, reason: 'deduped' });

    // 2. Strict publisher + exact title + playerRange when designer absent
    const res2 = await observer.maybeObserveStoreLink({
      shopDomain: 'philibertnet.com',
      externalId: '105162',
      pageType: 'product',
      game: { id: 'bg-ark', name: 'Ark Nova', min_players: 1, max_players: 4 },
      resolvedBy: 'title_exact',
      title: 'Ark Nova',
      publisher: 'Super Meeple',
      playerRange: { min: 1, max: 4 },
    });
    expect(res2).toEqual({ sent: true, status: 200, signal: 'title_exact_publisher_players' });
    expect(submitted[1]).toEqual({
      shop_domain: 'philibertnet.com',
      external_id: '105162',
      boardgame_id: 'bg-ark',
      confidence_signal: 'title_exact_publisher_players',
      evidence: {
        title: 'Ark Nova',
        publisher: 'Super Meeple',
        min_players: 1,
        max_players: 4,
      },
    });

    // 3. Direct BGG link
    const res3 = await observer.maybeObserveStoreLink({
      shopDomain: 'ludiprix.fr',
      externalId: '9981',
      bggId: 342942,
      game: { id: 'bg-ark', name: 'Ark Nova' },
      resolvedBy: 'bgg_id',
    });
    expect(res3).toEqual({ sent: true, status: 200, signal: 'direct_bgg_link' });
    expect(submitted[2]).toEqual({
      shop_domain: 'ludiprix.fr',
      external_id: '9981',
      bgg_id: 342942,
      boardgame_id: 'bg-ark',
      confidence_signal: 'direct_bgg_link',
    });

    // 4. Rejects catalog pages, missing externalId, URL-like externalId, low confidence, opt-out
    expect(
      await observer.maybeObserveStoreLink({
        shopDomain: 'amazon.fr',
        externalId: 'B07FCLL8JB',
        pageType: 'catalog',
        gtin: '00826956610106',
        game: { id: 'bg-azul' },
        resolvedBy: 'gtin14',
      })
    ).toEqual({ sent: false, reason: 'not_pdp' });

    expect(
      await observer.maybeObserveStoreLink({
        shopDomain: 'amazon.fr',
        externalId: 'https://amazon.fr/dp/B07FCLL8JB',
        pageType: 'product',
        gtin: '00826956610106',
        game: { id: 'bg-azul' },
        resolvedBy: 'gtin14',
      })
    ).toEqual({ sent: false, reason: 'invalid_external_id' });

    expect(
      await observer.maybeObserveStoreLink({
        shopDomain: 'amazon.fr',
        externalId: 'B000000001',
        pageType: 'product',
        game: { id: 'bg-azul', min_players: 2, max_players: 4 },
        resolvedBy: 'title_variant',
        title: 'Azul',
        publisher: 'Plan B',
        playerRange: { min: 2, max: 4 },
      })
    ).toEqual({ sent: false, reason: 'low_confidence' });

    const optedOut = createGtinObserver({
      bgmClient: {
        async submitStoreLinkObservation(payload) {
          submitted.push(payload);
          return { ok: true, status: 200 };
        },
      },
      storageLocal: makeStorage({ gtinEnrichmentEnabled: false }),
    });
    expect(
      await optedOut.maybeObserveStoreLink({
        shopDomain: 'amazon.fr',
        externalId: 'B07FCLL8JB',
        bggId: 342942,
        game: { id: 'bg-azul' },
        resolvedBy: 'bgg_id',
      })
    ).toEqual({ sent: false, reason: 'opted_out' });

    expect(submitted).toHaveLength(3);
  });

  test('maybeObserveStoreLink retries remaining gtins on 422 and omits unverified bgg_id when resolved by gtin14', async () => {
    const attempts = [];
    const observer = createGtinObserver({
      bgmClient: {
        async submitStoreLinkObservation(payload) {
          attempts.push(payload);
          if (payload.gtin14 === '09782378961237') {
            return { ok: false, status: 422 };
          }
          return { ok: true, status: 200 };
        },
      },
      storageLocal: makeStorage(),
    });

    const res = await observer.maybeObserveStoreLink({
      shopDomain: 'amazon.fr',
      externalId: 'B07FCLL8JB',
      pageType: 'product',
      gtins: ['09782378961237', '00826956610106'],
      bggId: 999999, // stale/unverified bgg_id on shop page
      game: { id: 'bg-azul', name: 'Azul' },
      resolvedBy: 'gtin14',
      gtinKnown: true,
    });

    expect(res).toEqual({ sent: true, status: 200, signal: 'verified_gtin14' });
    expect(attempts).toHaveLength(2);
    expect(attempts[0].gtin14).toBe('09782378961237');
    expect(attempts[1].gtin14).toBe('00826956610106');
    expect(attempts[1].bgg_id).toBeUndefined();
  });

  test('maybeObserveStoreLink submits verified_sku and title_exact_boardgame_category with strict guardrails', async () => {
    const submitted = [];
    const observer = createGtinObserver({
      bgmClient: {
        async submitStoreLinkObservation(payload) {
          submitted.push(payload);
          return { ok: true, status: 202 };
        },
      },
      storageLocal: makeStorage(),
    });

    // 1. verified_sku (1-observation immediate promotion on PDP)
    const skuRes = await observer.maybeObserveStoreLink({
      shopDomain: 'www.amazon.fr',
      externalId: 'B07FCLL8JB',
      pageType: 'product',
      sku: 'NMG60010FR',
      bggId: 999999,
      game: { id: 'bg-azul', name: 'Azul' },
      resolvedBy: 'sku',
      confidence: 0.9,
      title: 'Azul',
    });
    expect(skuRes).toEqual({ sent: true, status: 202, signal: 'verified_sku' });
    expect(submitted[0]).toEqual({
      shop_domain: 'amazon.fr',
      external_id: 'B07FCLL8JB',
      boardgame_id: 'bg-azul',
      sku: 'NMG60010FR',
      confidence_signal: 'verified_sku',
    });

    // 2. title_exact_boardgame_category without playerRange on confirmed Amazon board game PDP
    const catRes = await observer.maybeObserveStoreLink({
      shopDomain: 'amazon.de',
      externalId: 'B08CAS1234',
      pageType: 'product',
      game: { id: 'bg-cascadia', name: 'Cascadia' },
      resolvedBy: 'title_exact',
      confidence: 0.94,
      isBoardgameCategory: true,
      isBundle: false,
      title: 'Cascadia',
    });
    expect(catRes).toEqual({
      sent: true,
      status: 202,
      signal: 'title_exact_boardgame_category',
    });
    expect(submitted[1]).toEqual({
      shop_domain: 'amazon.de',
      external_id: 'B08CAS1234',
      boardgame_id: 'bg-cascadia',
      confidence_signal: 'title_exact_boardgame_category',
      evidence: {
        title: 'Cascadia',
        page_type: 'product',
        resolved_by: 'title_exact',
        confidence: 0.94,
        is_boardgame_category: true,
        is_bundle: false,
      },
    });

    // 3. Rejects title_exact_boardgame_category when confidence < 0.94, category not true, bundle, or title_variant
    expect(
      await observer.maybeObserveStoreLink({
        shopDomain: 'amazon.de',
        externalId: 'B08LOWCONF',
        pageType: 'product',
        game: { id: 'bg-1' },
        resolvedBy: 'title_exact',
        confidence: 0.91,
        isBoardgameCategory: true,
        isBundle: false,
        title: 'Heat',
      })
    ).toEqual({ sent: false, reason: 'low_confidence' });

    expect(
      await observer.maybeObserveStoreLink({
        shopDomain: 'amazon.de',
        externalId: 'B08NONBG01',
        pageType: 'product',
        game: { id: 'bg-1' },
        resolvedBy: 'title_exact',
        confidence: 0.95,
        isBoardgameCategory: false,
        isBundle: false,
        title: 'Heat',
      })
    ).toEqual({ sent: false, reason: 'low_confidence' });

    expect(
      await observer.maybeObserveStoreLink({
        shopDomain: 'amazon.de',
        externalId: 'B08BUNDLE1',
        pageType: 'product',
        game: { id: 'bg-1' },
        resolvedBy: 'title_exact',
        confidence: 0.95,
        isBoardgameCategory: true,
        isBundle: true,
        title: 'Catan + Extension',
      })
    ).toEqual({ sent: false, reason: 'low_confidence' });

    expect(
      await observer.maybeObserveStoreLink({
        shopDomain: 'amazon.de',
        externalId: 'B08VARIANT',
        pageType: 'product',
        game: { id: 'bg-1' },
        resolvedBy: 'title_variant',
        confidence: 0.95,
        isBoardgameCategory: true,
        isBundle: false,
        title: 'Heat',
      })
    ).toEqual({ sent: false, reason: 'low_confidence' });

    expect(submitted).toHaveLength(2);
  });
});
