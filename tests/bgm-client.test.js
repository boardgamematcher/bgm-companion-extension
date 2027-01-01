const { describe, test, expect } = require('@jest/globals');
const { createBgmClient } = require('../src/lib/bgm-client.js');

function createStorageMock(initial = {}) {
  const store = { ...initial };
  const listeners = [];
  let getCalls = 0;

  return {
    getCalls: () => getCalls,
    storageLocal: {
      get: async (key) => {
        getCalls += 1;
        return key in store ? { [key]: store[key] } : {};
      },
    },
    storageChanged: {
      addListener: (fn) => listeners.push(fn),
    },
    emitChange: (changes, areaName = 'local') => {
      if (areaName === 'local') {
        for (const [k, v] of Object.entries(changes)) {
          if (v && 'newValue' in v) store[k] = v.newValue;
        }
      }
      for (const fn of listeners) fn(changes, areaName);
    },
  };
}

function jsonResponse(body, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  });
}

describe('BgmClient', () => {
  describe('apiUrl override and storage invalidation', () => {
    test('defaults to https://boardgamematcher.com and caches storage lookups', async () => {
      const storage = createStorageMock();
      const client = createBgmClient({
        fetchImpl: () => jsonResponse({}),
        storageLocal: storage.storageLocal,
        storageChanged: storage.storageChanged,
      });

      expect(await client.getBaseUrl()).toBe('https://boardgamematcher.com');
      expect(await client.getBaseUrl()).toBe('https://boardgamematcher.com');
      expect(storage.getCalls()).toBe(1);
    });

    test('reads apiUrl from storage, strips trailing slashes, and invalidates on storageChanged', async () => {
      const storage = createStorageMock({ apiUrl: 'http://localhost:8000///' });
      const calls = [];
      let csrfCount = 0;
      const client = createBgmClient({
        fetchImpl: (url, opts) => {
          calls.push({ url, opts });
          if (url.endsWith('/api/csrf')) {
            csrfCount += 1;
            return jsonResponse({ csrftoken: `tok-${csrfCount}` });
          }
          return jsonResponse({ ok: true });
        },
        storageLocal: storage.storageLocal,
        storageChanged: storage.storageChanged,
      });

      expect(await client.getBaseUrl()).toBe('http://localhost:8000');
      expect(client.gameUrl('catan')).toBe('http://localhost:8000/game/catan');

      await client.request('/api/me/preferences', { method: 'POST', body: {} });
      expect(calls[0].url).toBe('http://localhost:8000/api/csrf');
      expect(calls[1].url).toBe('http://localhost:8000/api/me/preferences');

      // Non-local or unrelated storage changes should not invalidate cache
      storage.emitChange({ apiUrl: { newValue: 'https://ignored.example' } }, 'sync');
      storage.emitChange({ theme: { newValue: 'dark' } }, 'local');
      expect(await client.getBaseUrl()).toBe('http://localhost:8000');

      // Changing apiUrl in local storage invalidates baseUrl AND CSRF cache
      storage.emitChange(
        { apiUrl: { newValue: 'https://staging.boardgamematcher.com/' } },
        'local'
      );
      expect(client.gameUrl('catan')).toBe('https://staging.boardgamematcher.com/game/catan');
      expect(await client.getBaseUrl()).toBe('https://staging.boardgamematcher.com');

      await client.request('/api/me/preferences', { method: 'POST', body: {} });
      expect(calls[2].url).toBe('https://staging.boardgamematcher.com/api/csrf');
      expect(calls[3].url).toBe('https://staging.boardgamematcher.com/api/me/preferences');
      expect(calls[3].opts.headers['X-CSRFToken']).toBe('tok-2');
    });
  });

  describe('CSRF bootstrap, caching, and 403 retry', () => {
    test('caches CSRF token across POST and DELETE writes; GET skips CSRF', async () => {
      const calls = [];
      let csrfFetches = 0;
      const client = createBgmClient({
        fetchImpl: (url, opts) => {
          calls.push({ url, opts });
          if (url.endsWith('/api/csrf')) {
            csrfFetches += 1;
            return jsonResponse({ csrftoken: 'cached-token-1' });
          }
          return jsonResponse({ ok: true });
        },
      });

      await client.request('/api/me');
      await client.request('/api/collections/42/own', { method: 'POST', body: {} });
      await client.request('/api/collections/42/own', { method: 'DELETE' });
      await client.request('/api/me/preferences', { method: 'PATCH', body: { a: 1 } });

      expect(csrfFetches).toBe(1);
      expect(calls[0].url).toBe('https://boardgamematcher.com/api/me');
      expect(calls[0].opts.credentials).toBe('include');
      expect(calls[0].opts.headers['X-CSRFToken']).toBeUndefined();

      expect(calls[1].url).toBe('https://boardgamematcher.com/api/csrf');
      expect(calls[1].opts.credentials).toBe('include');
      expect(calls[2].opts.headers['X-CSRFToken']).toBe('cached-token-1');
      expect(calls[3].opts.headers['X-CSRFToken']).toBe('cached-token-1');
      expect(calls[4].opts.headers['X-CSRFToken']).toBe('cached-token-1');
    });

    test('coalesces concurrent CSRF bootstrap calls into one request', async () => {
      let csrfFetches = 0;
      const client = createBgmClient({
        fetchImpl: (url) => {
          if (url.endsWith('/api/csrf')) {
            csrfFetches += 1;
            return jsonResponse({ csrftoken: 'shared-tok' });
          }
          return jsonResponse({ added: true });
        },
      });

      await Promise.all([
        client.setCollectionType(10, 'wishlist', true),
        client.setCollectionType(10, 'own', true),
        client.setCollectionType(10, 'played', true),
      ]);

      expect(csrfFetches).toBe(1);
    });

    test('refreshes CSRF token once and retries when write returns 403', async () => {
      const calls = [];
      let csrfSeq = 0;
      const client = createBgmClient({
        fetchImpl: (url, opts) => {
          calls.push({ url, opts });
          if (url.endsWith('/api/csrf')) {
            csrfSeq += 1;
            return jsonResponse({ csrftoken: `tok-${csrfSeq}` });
          }
          if (opts.headers['X-CSRFToken'] === 'tok-1') {
            return jsonResponse({ error: 'CSRF failed' }, 403);
          }
          return jsonResponse({ inserted: true }, 200);
        },
      });

      const inserted = await client.postTournament({ id: 99 });
      expect(inserted).toBe(true);
      expect(csrfSeq).toBe(2);
      expect(calls.map((c) => `${c.opts.method || 'GET'} ${c.url}`)).toEqual([
        'GET https://boardgamematcher.com/api/csrf',
        'POST https://boardgamematcher.com/api/tournaments',
        'GET https://boardgamematcher.com/api/csrf',
        'POST https://boardgamematcher.com/api/tournaments',
      ]);
      expect(calls[3].opts.headers['X-CSRFToken']).toBe('tok-2');
    });

    test('does not loop when retried write also returns 403', async () => {
      let csrfSeq = 0;
      let writeAttempts = 0;
      const client = createBgmClient({
        fetchImpl: (url) => {
          if (url.endsWith('/api/csrf')) {
            csrfSeq += 1;
            return jsonResponse({ csrftoken: `tok-${csrfSeq}` });
          }
          writeAttempts += 1;
          return jsonResponse({ error: 'Forbidden' }, 403);
        },
      });

      const res = await client.request('/api/extract/extension', {
        method: 'POST',
        body: { games: [] },
      });

      expect(res.status).toBe(403);
      expect(csrfSeq).toBe(2);
      expect(writeAttempts).toBe(2);
    });

    test('throws clear error when /api/csrf fails or returns empty token', async () => {
      const client500 = createBgmClient({
        fetchImpl: () => jsonResponse({}, 500),
      });
      await expect(
        client500.request('/api/tournaments', { method: 'POST', body: {} })
      ).rejects.toThrow('CSRF token request failed (HTTP 500).');

      const clientEmpty = createBgmClient({
        fetchImpl: () => jsonResponse({ csrftoken: '   ' }),
      });
      await expect(
        clientEmpty.request('/api/tournaments', { method: 'POST', body: {} })
      ).rejects.toThrow('BGM did not return a CSRF token.');
    });
  });

  describe('postPlays batching, normalization, progress & short-circuiting', () => {
    function makePlays(count) {
      return Array.from({ length: count }, (_, idx) => ({
        gameName: `Game ${idx + 1}`,
        boardgame_id: idx + 1,
        played_at: '2026-12-01',
        player_count: 2,
        outcome: idx % 2 === 0 ? 'win' : 'loss',
      }));
    }

    test('chunks 250 plays into 100 + 100 + 50, aggregates counts, and reports progress', async () => {
      const batchRequests = [];
      const progressEvents = [];
      let batchIndex = 0;

      const client = createBgmClient({
        fetchImpl: (url, opts) => {
          if (url.endsWith('/api/csrf')) {
            return jsonResponse({ csrftoken: 'plays-csrf' });
          }
          batchIndex += 1;
          const body = JSON.parse(opts.body);
          batchRequests.push(body);
          return jsonResponse({
            play_sessions: body.plays.slice(0, body.plays.length - 3).map((_, i) => ({ id: i })),
            skipped_duplicates: 2,
            skipped_games: [`Missing-${batchIndex}`],
          });
        },
      });

      const res = await client.postPlays(makePlays(250), 'yucata', {
        onProgress: (p) => progressEvents.push(p),
      });

      expect(batchRequests).toHaveLength(3);
      expect(batchRequests.map((b) => b.plays.length)).toEqual([100, 100, 50]);
      expect(batchRequests[0].source).toBe('yucata_import');
      expect(batchRequests[0].digital_platform_slug).toBe('yucata');

      expect(res.success).toBe(true);
      expect(res.total).toBe(250);
      expect(res.imported).toBe(97 + 97 + 47);
      expect(res.duplicates).toBe(6);
      expect(res.skipped).toBe(3);
      expect(res.errors).toEqual([]);
      expect(progressEvents).toEqual([
        { sent: 100, total: 250 },
        { sent: 200, total: 250 },
        { sent: 250, total: 250 },
      ]);
    });

    test.each([
      ['bga', 'bga_import'],
      ['yucata', 'yucata_import'],
      ['bgg', 'bgg_import'],
      ['tabletopia', 'tabletopia_import'],
      ['yucata_import', 'yucata_import'],
    ])('normalizes source %s -> %s', async (inputSource, expectedSource) => {
      let sentBody;
      const client = createBgmClient({
        fetchImpl: (url, opts) => {
          if (url.endsWith('/api/csrf')) return jsonResponse({ csrftoken: 'tok' });
          sentBody = JSON.parse(opts.body);
          return jsonResponse({
            play_sessions: [{ id: 1 }],
            skipped_games: [],
            skipped_duplicates: 0,
          });
        },
      });

      await client.postPlays(makePlays(1), inputSource);
      expect(sentBody.source).toBe(expectedSource);
    });

    test('preserves played_at: null and external_play_id without inventing a date for tabletopia', async () => {
      let sentBody;
      const client = createBgmClient({
        fetchImpl: (url, opts) => {
          if (url.endsWith('/api/csrf')) return jsonResponse({ csrftoken: 'tok' });
          sentBody = JSON.parse(opts.body);
          return jsonResponse({
            play_sessions: [{ id: 1 }],
            skipped_games: [],
            skipped_duplicates: 0,
          });
        },
      });

      await client.postPlays(
        [
          {
            gameName: 'Catan',
            boardgame_id: 13,
            played_at: null,
            player_count: null,
            external_play_id: 'tabletopia:catan',
          },
        ],
        'tabletopia'
      );
      expect(sentBody.source).toBe('tabletopia_import');
      expect(sentBody.digital_platform_slug).toBe('tabletopia');
      expect(sentBody.plays).toEqual([
        {
          gameName: 'Catan',
          bgg_id: 13,
          played_at: null,
          player_count: null,
          external_play_id: 'tabletopia:catan',
        },
      ]);
    });

    test('routes board-game-arena platformSlug to /api/plays/bga/batch and requires bga_table_id', async () => {
      const calls = [];
      const client = createBgmClient({
        fetchImpl: (url, opts) => {
          calls.push({ url, opts });
          if (url.endsWith('/api/csrf')) return jsonResponse({ csrftoken: 'bga-tok' });
          return jsonResponse({
            play_sessions: [{ id: 1 }],
            skipped_games: [],
            skipped_duplicates: 0,
            legacy_review_table_ids: [803],
            next_url: '/onboarding/imported?platform=board-game-arena',
          });
        },
      });

      await expect(
        client.postPlays(makePlays(1), 'board-game-arena', { platformSlug: 'board-game-arena' })
      ).rejects.toThrow('BGA table ID is missing or invalid.');

      const res = await client.postPlays(
        [{ ...makePlays(1)[0], bga_table_id: 801 }],
        'board-game-arena',
        { platformSlug: 'board-game-arena' }
      );
      expect(res.success).toBe(true);
      expect(res.legacyReviewTableIds).toEqual([803]);
      expect(res.nextUrl).toBe('/onboarding/imported?platform=board-game-arena');
      expect(calls[1].url).toBe('https://boardgamematcher.com/api/plays/bga/batch');

      const emptyRes = await client.postPlays([], 'yucata');
      expect(emptyRes.nextUrl).toBeNull();
    });

    test('short-circuits on 401 and 429 without sending remaining batches', async () => {
      let batchCalls401 = 0;
      const client401 = createBgmClient({
        fetchImpl: (url) => {
          if (url.endsWith('/api/csrf')) return jsonResponse({ csrftoken: 'tok' });
          batchCalls401 += 1;
          return jsonResponse({ error: 'Unauthorized' }, 401);
        },
      });

      const res401 = await client401.postPlays(makePlays(250), 'bgg');
      expect(batchCalls401).toBe(1);
      expect(res401.success).toBe(false);
      expect(res401.errors).toEqual(['Not logged in to BGM']);

      let batchCalls429 = 0;
      const client429 = createBgmClient({
        fetchImpl: (url) => {
          if (url.endsWith('/api/csrf')) return jsonResponse({ csrftoken: 'tok' });
          batchCalls429 += 1;
          return jsonResponse({ error: 'Too many requests' }, 429);
        },
      });

      const res429 = await client429.postPlays(makePlays(250), 'bgg');
      expect(batchCalls429).toBe(1);
      expect(res429.success).toBe(false);
      expect(res429.errors).toEqual(['Rate limited by BGM']);
    });

    test('includes source_username on first chunk only when provided', async () => {
      const bodies = [];
      const client = createBgmClient({
        fetchImpl: (url, opts) => {
          if (url.endsWith('/api/csrf')) return jsonResponse({ csrftoken: 'tok' });
          bodies.push(JSON.parse(opts.body));
          return jsonResponse({
            play_sessions: [{ id: 1 }],
            skipped_games: [],
            skipped_duplicates: 0,
          });
        },
      });

      await client.postPlays(makePlays(150), 'bgg', {
        platformSlug: 'boardgamegeek',
        sourceUsername: '  JulienBGG  ',
      });

      expect(bodies).toHaveLength(2);
      expect(bodies[0].source_username).toBe('JulienBGG');
      expect(bodies[1].source_username).toBeUndefined();

      const retryBodies = [];
      let attempt = 0;
      const retryClient = createBgmClient({
        fetchImpl: (url, opts) => {
          if (url.endsWith('/api/csrf')) return jsonResponse({ csrftoken: 'tok' });
          attempt += 1;
          retryBodies.push(JSON.parse(opts.body));
          if (attempt === 1) return jsonResponse({ error: 'transient' }, 500);
          return jsonResponse({
            play_sessions: [{ id: 1 }],
            skipped_games: [],
            skipped_duplicates: 0,
          });
        },
      });
      await retryClient.postPlays(makePlays(250), 'bgg', {
        platformSlug: 'boardgamegeek',
        sourceUsername: 'JulienBGG',
      });
      expect(retryBodies).toHaveLength(3);
      expect(retryBodies[0].source_username).toBe('JulienBGG');
      expect(retryBodies[1].source_username).toBe('JulienBGG');
      expect(retryBodies[2].source_username).toBeUndefined();
    });
  });

  describe('canonical URL builders', () => {
    test('builds canonical /game/<slug> and /u/<username> URLs with and without UTM params', async () => {
      const storage = createStorageMock({ apiUrl: 'https://boardgamematcher.com/' });
      const client = createBgmClient({
        storageLocal: storage.storageLocal,
        storageChanged: storage.storageChanged,
      });

      expect(client.gameUrl('ark-nova')).toBe('https://boardgamematcher.com/game/ark-nova');
      expect(client.gameUrl('ark-nova', 'game-detail-card')).toBe(
        'https://boardgamematcher.com/game/ark-nova?utm_source=extension&utm_medium=companion&utm_content=game-detail-card'
      );

      expect(client.userProfileUrl('alice')).toBe('https://boardgamematcher.com/u/alice');
      expect(client.userProfileUrl('alice smith', 'profile')).toBe(
        'https://boardgamematcher.com/u/alice%20smith?utm_source=extension&utm_medium=companion&utm_content=profile'
      );

      expect(client.bgmUrl('/extract?job=123', 'extract-result')).toBe(
        'https://boardgamematcher.com/extract?job=123&utm_source=extension&utm_medium=companion&utm_content=extract-result'
      );

      expect(client.gameUrl('catan', undefined, 'http://localhost:3000/')).toBe(
        'http://localhost:3000/game/catan'
      );
    });
  });

  describe('domain operations', () => {
    test('setCollectionType, setGameRating, previewExtraction, submitExtraction, updatePreferences', async () => {
      const calls = [];
      const client = createBgmClient({
        fetchImpl: (url, opts) => {
          calls.push({ url, opts });
          if (url.endsWith('/api/csrf')) return jsonResponse({ csrftoken: 'dom-tok' });
          if (url.includes('/api/collections/')) return jsonResponse({ added: true });
          if (url.includes('/api/extract/preview'))
            return jsonResponse({ games: [{ name: 'Catan', status: 'new' }] });
          if (url.includes('/api/extract/extension')) return jsonResponse({ job_id: 'j1' });
          return jsonResponse({ ok: true });
        },
      });

      const coll = await client.setCollectionType(42, 'wishlist', true);
      expect(coll).toEqual({ added: true });
      await client.setCollectionType(42, 'wishlist', false);

      const rateOk = await client.setGameRating(42, 4.5);
      expect(rateOk).toEqual({ success: true });
      const rateClear = await client.setGameRating(42, null);
      expect(rateClear).toEqual({ success: true });

      const preview = await client.previewExtraction([{ name: 'Catan' }]);
      expect(preview.games).toHaveLength(1);

      const submitted = await client.submitExtraction({
        source: 'knapix.com',
        url: 'https://knapix.com/x',
        games: [{ name: 'Catan' }],
      });
      expect(submitted).toEqual({ job_id: 'j1' });

      await client.updatePreferences({ preferred_language: 'fr' });

      // All 7 writes shared the single cached CSRF token
      const writeCalls = calls.filter((c) => !c.url.endsWith('/api/csrf'));
      expect(writeCalls).toHaveLength(7);
      for (const c of writeCalls) {
        expect(c.opts.headers['X-CSRFToken']).toBe('dom-tok');
      }
      expect(writeCalls[0].opts.method).toBe('POST');
      expect(writeCalls[1].opts.method).toBe('DELETE');
      expect(JSON.parse(writeCalls[2].opts.body)).toEqual({ score: 4.5, max: 5 });
      expect(writeCalls[3].opts.method).toBe('DELETE');
      expect(JSON.parse(writeCalls[6].opts.body)).toEqual({ preferred_language: 'fr' });
    });

    test('submitGtinObservation sends anonymous POST with credentials omit and no CSRF', async () => {
      const calls = [];
      const client = createBgmClient({
        defaultBaseUrl: 'https://boardgamematcher.com',
        fetchImpl: async (url, opts) => {
          calls.push({ url, opts });
          return { ok: true, status: 202, json: async () => ({ status: 'staged' }) };
        },
      });

      const res = await client.submitGtinObservation({
        gtin14: '03770023051064',
        bgg_id: 342942,
        confidence_signal: 'direct_bgg_link',
        shop_domain: 'ludiprix.fr',
      });
      expect(res.status).toBe(202);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe('https://boardgamematcher.com/api/gtins/observations');
      expect(calls[0].opts.method).toBe('POST');
      expect(calls[0].opts.credentials).toBe('omit');
      expect(calls[0].opts.headers['X-CSRFToken']).toBeUndefined();
    });

    test('resolveShopItems batches up to 60 items per POST /api/companion/resolve with credentials omit', async () => {
      const calls = [];
      const client = createBgmClient({
        defaultBaseUrl: 'https://boardgamematcher.com',
        fetchImpl: async (url, opts) => {
          calls.push({ url, opts });
          const parsed = JSON.parse(opts.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: parsed.items.map((it, idx) => ({
                matched: true,
                id: `id-${it.external_id || idx}`,
                slug: `slug-${idx}`,
                name: it.name,
                resolved_by: it.external_id ? 'store_link' : 'title_exact',
                confidence: 0.95,
                gtin_matched: Boolean(it.gtins?.length),
              })),
            }),
          };
        },
      });

      const items = Array.from({ length: 65 }, (_, i) => ({
        name: `Game ${i + 1}`,
        external_id: `ASIN${String(i + 1).padStart(6, '0')}`,
        gtins: i === 0 ? ['03770023051064'] : [],
        sku: i === 0 ? 'SKU-1' : null,
        publisher: i === 0 ? 'Matagot' : null,
        designer: i === 0 ? 'Someone' : null,
        player_range: i === 0 ? { min: 1, max: 4 } : null,
        is_expansion: i === 1,
      }));

      const res = await client.resolveShopItems(items, {
        shopDomain: 'www.amazon.fr',
        pageType: 'catalog',
      });

      expect(calls).toHaveLength(2);
      expect(calls[0].url).toBe('https://boardgamematcher.com/api/companion/resolve');
      expect(calls[0].opts.method).toBe('POST');
      expect(calls[0].opts.credentials).toBe('omit');
      expect(calls[0].opts.headers['X-CSRFToken']).toBeUndefined();

      const batch1 = JSON.parse(calls[0].opts.body);
      const batch2 = JSON.parse(calls[1].opts.body);
      expect(batch1.shop_domain).toBe('amazon.fr');
      expect(batch1.page_type).toBe('catalog');
      expect(batch1.items).toHaveLength(60);
      expect(batch1.items[0]).toMatchObject({
        name: 'Game 1',
        external_id: 'ASIN000001',
        gtins: ['03770023051064'],
        sku: 'SKU-1',
        publisher: 'Matagot',
        designer: 'Someone',
        player_range: { min: 1, max: 4 },
        is_expansion: false,
      });
      expect(batch1.items[1].is_expansion).toBe(true);
      expect(batch2.items).toHaveLength(5);
      expect(res.items).toHaveLength(65);
      expect(res.items[0].id).toBe('id-ASIN000001');
      expect(res.items[64].id).toBe('id-ASIN000065');
    });

    test('submitStoreLinkObservation and submitMatchReport send anonymous POST with credentials omit', async () => {
      const calls = [];
      const client = createBgmClient({
        defaultBaseUrl: 'https://boardgamematcher.com',
        fetchImpl: async (url, opts) => {
          calls.push({ url, opts });
          return {
            ok: true,
            status: url.includes('match-reports') ? 201 : 202,
            json: async () => ({ status: 'ok' }),
          };
        },
      });

      const obsRes = await client.submitStoreLinkObservation({
        shop_domain: 'amazon.fr',
        external_id: 'B07FCLL8JB',
        confidence_signal: 'verified_gtin14',
        gtin14: '00826956610106',
        boardgame_id: 'bg-1',
      });
      expect(obsRes.status).toBe(202);

      const repRes = await client.submitMatchReport({
        shop_domain: 'amazon.fr',
        matched_boardgame_id: 'bg-1',
        external_id: 'B07FCLL8JB',
        reason: 'wrong_game',
      });
      expect(repRes).toEqual({ ok: true, status: 201, data: { status: 'ok' } });

      expect(calls[0].url).toBe('https://boardgamematcher.com/api/store-links/observations');
      expect(calls[0].opts.credentials).toBe('omit');
      expect(calls[0].opts.headers['X-CSRFToken']).toBeUndefined();
      expect(calls[1].url).toBe('https://boardgamematcher.com/api/companion/match-reports');
      expect(calls[1].opts.credentials).toBe('omit');
      expect(calls[1].opts.headers['X-CSRFToken']).toBeUndefined();
    });

    test('resolveShopItems forwards title_variants, is_bundle, is_boardgame_category and isbn; submitCompanionMiss sends 0-PII POST', async () => {
      const calls = [];
      const client = createBgmClient({
        defaultBaseUrl: 'https://boardgamematcher.com',
        fetchImpl: async (url, opts) => {
          calls.push({ url, opts });
          if (url.endsWith('/api/companion/misses')) {
            return {
              ok: true,
              status: 201,
              json: async () => ({ status: 'recorded', created: true }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ items: [{ matched: false, resolved_by: 'ignored' }] }),
          };
        },
      });

      await client.resolveShopItems(
        [
          {
            name: 'Catan + Seafarers Bundle',
            title_variants: ['Catan + Seafarers', 'Catan + Seafarers', 'Catan Bundle'],
            isbn: '9782378961237',
            is_bundle: true,
            is_boardgame_category: true,
          },
        ],
        { shopDomain: 'amazon.fr', pageType: 'product' }
      );

      const resolveBody = JSON.parse(calls[0].opts.body);
      expect(resolveBody.items[0]).toMatchObject({
        name: 'Catan + Seafarers Bundle',
        title_variants: ['Catan + Seafarers', 'Catan Bundle'],
        gtins: ['9782378961237'],
        is_bundle: true,
        is_boardgame_category: true,
      });

      const missRes = await client.submitCompanionMiss({
        shop_domain: 'amazon.fr',
        external_id: 'B07FCLL8JB',
        cleaned_title: 'Unmatched Game',
        is_expansion: false,
        is_boardgame_category: true,
        url: 'https://www.amazon.fr/dp/B07FCLL8JB?secret=1',
      });
      expect(missRes).toEqual({
        ok: true,
        status: 201,
        data: { status: 'recorded', created: true },
      });
      expect(calls[1].url).toBe('https://boardgamematcher.com/api/companion/misses');
      expect(calls[1].opts.credentials).toBe('omit');
      expect(calls[1].opts.headers['X-CSRFToken']).toBeUndefined();
      const missBody = JSON.parse(calls[1].opts.body);
      expect(missBody).toEqual({
        shop_domain: 'amazon.fr',
        external_id: 'B07FCLL8JB',
        cleaned_title: 'Unmatched Game',
        is_expansion: false,
        is_boardgame_category: true,
      });
    });

    test('sets Content-Type: application/json on bodyless POST and DELETE writes (Cloudflare WAF BGM-1734)', async () => {
      const calls = [];
      const client = createBgmClient({
        fetchImpl: async (url, opts) => {
          calls.push({ url, opts });
          if (url.endsWith('/api/csrf')) {
            return jsonResponse({ csrftoken: 'waf-tok' });
          }
          return jsonResponse({ ok: true });
        },
      });

      await client.request('/api/me');
      await client.request('/api/me/recommendations/uuid-1/dismiss', { method: 'POST' });
      await client.setCollectionType('uuid-1', 'wanttoplay', false);
      await client.request('/api/messages/alice/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'body=hi',
      });

      const byPath = (p) => calls.find((c) => c.url.endsWith(p));
      expect(byPath('/api/me').opts.headers['Content-Type']).toBeUndefined();
      expect(byPath('/api/me/recommendations/uuid-1/dismiss').opts.headers['Content-Type']).toBe(
        'application/json'
      );
      expect(byPath('/api/collections/uuid-1/wanttoplay').opts.headers['Content-Type']).toBe(
        'application/json'
      );
      expect(byPath('/api/messages/alice/send').opts.headers['Content-Type']).toBe(
        'application/x-www-form-urlencoded'
      );
    });
  });
});
