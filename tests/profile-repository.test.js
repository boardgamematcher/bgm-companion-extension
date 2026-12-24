const { describe, test, expect } = require('@jest/globals');
const {
  PROFILES_URL,
  PROFILES_REVALIDATE_AFTER,
  createProfileRepository,
} = require('../src/background/profile-repository.js');

function createStorageMock(initial = {}) {
  const store = { ...initial };
  return {
    store,
    storageLocal: {
      get: async (key) => (key in store ? { [key]: store[key] } : {}),
      set: async (obj) => {
        Object.assign(store, obj);
      },
      remove: async (key) => {
        delete store[key];
      },
    },
  };
}

function makeResponse({ status = 200, body = null, headers = {} } = {}) {
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => headerMap.get(name.toLowerCase()) ?? null,
    },
    json: async () => {
      if (status === 304) {
        throw new Error('304 Not Modified must not parse JSON body');
      }
      return body;
    },
  };
}

describe('ProfileRepository', () => {
  test('PROFILES_URL points to BoardGameMatcher API without raw.githubusercontent.com', () => {
    expect(PROFILES_URL).toBe('https://boardgamematcher.com/api/companion/profiles.json');
    expect(PROFILES_URL).not.toContain('raw.githubusercontent.com');
  });

  test('15-min TTL skips remote fetch until expired, then revalidates', async () => {
    let clock = 1_000_000;
    const { storageLocal } = createStorageMock();
    const fetchCalls = [];

    const repo = createProfileRepository({
      now: () => clock,
      storageLocal,
      bundledProfilesUrl: 'chrome-extension://id/patterns/built-in.json',
      fetchImpl: async (url, opts) => {
        fetchCalls.push({ url, opts });
        return makeResponse({
          status: 200,
          headers: { ETag: '"v1"' },
          body: { profiles: [{ domain: 'knapix.com', name: 'Knapix', selector: 'h2' }] },
        });
      },
    });

    const first = await repo.reload();
    expect(first.source).toBe('remote');
    expect(first.count).toBe(1);
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe('https://boardgamematcher.com/api/companion/profiles.json');
    expect(fetchCalls[0].opts.credentials).toBe('omit');

    // Within 15-min TTL: served from cache with zero network requests
    clock += PROFILES_REVALIDATE_AFTER - 1000;
    const cached = await repo.reload();
    expect(cached.source).toBe('cache');
    expect(cached.profiles).toHaveLength(1);
    expect(fetchCalls).toHaveLength(1);

    // Past 15-min TTL: hits remote again
    clock += 1000;
    const revalidated = await repo.reload();
    expect(revalidated.source).toBe('remote');
    expect(fetchCalls).toHaveLength(2);
  });

  test('HTTP 304 reuses cached profiles via ETag If-None-Match and refreshes TTL', async () => {
    let clock = 5_000_000;
    const { storageLocal, store } = createStorageMock();
    const fetchCalls = [];
    let callNum = 0;

    const repo = createProfileRepository({
      now: () => clock,
      storageLocal,
      bundledProfilesUrl: 'chrome-extension://id/patterns/built-in.json',
      fetchImpl: async (url, opts) => {
        fetchCalls.push({ url, opts });
        callNum += 1;
        if (callNum === 1) {
          return makeResponse({
            status: 200,
            headers: { ETag: '"etag-abc"' },
            body: {
              profiles: [{ domain: 'philibertnet.com', name: 'Philibert', selector: '.s_title' }],
            },
          });
        }
        return makeResponse({ status: 304, headers: { ETag: '"etag-abc"' } });
      },
    });

    await repo.reload();
    expect(store.cachedProfiles.etag).toBe('"etag-abc"');

    // Expire TTL -> sends If-None-Match and reuses cached profiles on 304
    clock += PROFILES_REVALIDATE_AFTER + 500;
    const revalidated = await repo.reload();
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[1].opts.headers['If-None-Match']).toBe('"etag-abc"');
    expect(revalidated.source).toBe('cache');
    expect(revalidated.profiles[0].name).toBe('Philibert');
    expect(store.cachedProfiles.timestamp).toBe(clock);

    // Timestamp was refreshed, so immediate reload skips fetch again
    clock += 60_000;
    await repo.reload();
    expect(fetchCalls).toHaveLength(2);
  });

  test('refreshRemote bypasses TTL and edge cache with ?t= query and omits If-None-Match', async () => {
    let clock = 2_000_000;
    const { storageLocal } = createStorageMock({
      cachedProfiles: {
        profiles: [{ domain: 'old.example', name: 'Old', selector: 'h1' }],
        timestamp: clock,
        etag: '"old-etag"',
      },
    });
    const fetchCalls = [];

    const repo = createProfileRepository({
      now: () => clock,
      storageLocal,
      fetchImpl: async (url, opts) => {
        fetchCalls.push({ url, opts });
        return makeResponse({
          status: 200,
          body: { profiles: [{ domain: 'fresh.example', name: 'Fresh', selector: 'h1' }] },
        });
      },
    });

    const res = await repo.refreshRemote();
    expect(res).toEqual({ success: true, source: 'remote', count: 1 });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe(
      'https://boardgamematcher.com/api/companion/profiles.json?t=2000000'
    );
    expect(fetchCalls[0].opts.credentials).toBe('omit');
    expect(fetchCalls[0].opts.headers).toBeUndefined();
    expect(repo.findProfile({ domain: 'fresh.example' }).name).toBe('Fresh');
  });

  test('falls back to stale cache first, then bundled profiles when BGM endpoint fails', async () => {
    let clock = 10_000_000;
    const { storageLocal } = createStorageMock({
      cachedProfiles: {
        profiles: [{ domain: 'stale.example', name: 'Stale Cache', selector: 'h1' }],
        timestamp: 1000, // expired
      },
    });

    const repoWithStale = createProfileRepository({
      now: () => clock,
      storageLocal,
      bundledProfilesUrl: 'chrome-extension://id/patterns/built-in.json',
      fetchImpl: async () => {
        throw new Error('offline');
      },
    });

    const staleRes = await repoWithStale.reload();
    expect(staleRes.source).toBe('cache');
    expect(staleRes.profiles[0].name).toBe('Stale Cache');
    expect(await repoWithStale.refreshRemote()).toEqual({
      success: false,
      source: 'cache',
      count: 1,
    });

    // No cache at all -> falls back to bundled JSON
    const { storageLocal: emptyStorage } = createStorageMock();
    const repoBundled = createProfileRepository({
      now: () => clock,
      storageLocal: emptyStorage,
      bundledProfilesUrl: 'chrome-extension://id/patterns/built-in.json',
      fetchImpl: async (url) => {
        if (url.includes('built-in.json')) {
          return makeResponse({
            status: 200,
            body: { profiles: [{ domain: 'bundled.example', name: 'Bundled', selector: '.t' }] },
          });
        }
        return makeResponse({ status: 503 });
      },
    });

    const bundledRes = await repoBundled.reload();
    expect(bundledRes.source).toBe('bundled');
    expect(bundledRes.profiles[0].name).toBe('Bundled');
  });

  test('merges customPatterns with precedence and matches url_pattern before domain fallback', async () => {
    const { storageLocal } = createStorageMock({
      customPatterns: [
        { domain: 'philibertnet.com', name: 'Philibert Default', selector: '.custom-override' },
        { domain: 'knapix.com', name: 'Custom Knapix', selector: '.my-knapix' },
      ],
    });

    const repo = createProfileRepository({
      storageLocal,
      fetchImpl: async () =>
        makeResponse({
          status: 200,
          body: {
            profiles: [
              { domain: 'philibertnet.com', name: 'Philibert Default', selector: '.shared-orig' },
              {
                domain: 'philibertnet.com',
                name: 'Philibert Flash Sales',
                url_pattern: 'philibertnet\\.com/.*/flash-sales',
                selector: '.flash',
              },
              { domain: 'philibertnet.com', name: 'Broken Regex', url_pattern: '[unclosed' },
              { domain: 'knapix.com', name: 'Knapix', selector: '.shared-knapix' },
            ],
          },
        }),
    });

    await repo.reload();

    // Custom override replaces matching domain+name in place (no duplicate)
    const philibertProfiles = repo.getProfiles().filter((p) => p.domain === 'philibertnet.com');
    expect(philibertProfiles).toHaveLength(3);
    expect(philibertProfiles.find((p) => p.name === 'Philibert Default').selector).toBe(
      '.custom-override'
    );

    // url_pattern takes priority over domain fallback
    expect(
      repo.findProfile({
        domain: 'www.philibertnet.com',
        url: 'https://www.philibertnet.com/fr/flash-sales',
      }).name
    ).toBe('Philibert Flash Sales');

    // Domain fallback matches subdomains, ignores unrelated suffix domains, and prefers custom
    expect(
      repo.findProfile({
        domain: 'www.philibertnet.com',
        url: 'https://www.philibertnet.com/fr/regular-page',
      }).selector
    ).toBe('.custom-override');

    expect(repo.findProfile({ domain: 'www.knapix.com' }).name).toBe('Custom Knapix');
    expect(repo.findProfile({ domain: 'evilknapix.com' })).toBeNull();
  });

  test('coalesces concurrent non-forced reloads onto a single remote fetch', async () => {
    const { storageLocal } = createStorageMock();
    let fetchCount = 0;
    let resolveFetch;

    const repo = createProfileRepository({
      storageLocal,
      fetchImpl: () => {
        fetchCount += 1;
        return new Promise((resolve) => {
          resolveFetch = () =>
            resolve(
              makeResponse({
                status: 200,
                body: { profiles: [{ domain: 'example.com', name: 'Ex', selector: 'h1' }] },
              })
            );
        });
      },
    });

    const p1 = repo.reload();
    const p2 = repo.reload();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchCount).toBe(1);
    resolveFetch();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(fetchCount).toBe(1);
    expect(r1.count).toBe(1);
    expect(r2.count).toBe(1);
  });

  test('delegates multi-TLD domain fallback and requireFeature matching to ProfileEngine', async () => {
    const builtIn = require('../patterns/built-in.json').profiles;
    const { storageLocal } = createStorageMock();
    const repo = createProfileRepository({
      storageLocal,
      fetchImpl: async () => makeResponse({ status: 200, body: { profiles: builtIn } }),
    });

    await repo.reload();

    expect(repo.findProfile({ url: 'https://www.amazon.in/dp/B077MZ2MPW' })?.name).toBe(
      'Amazon Product Page'
    );
    expect(
      repo.findProfile({ url: 'https://www.amazon.sg/some-unmatched-path' })?.domain
    ).toBe('amazon.com');
    expect(
      repo.findProfile({
        url: 'https://es.privalia.com/es/catalog/12345',
        requireFeature: 'next_data',
      })?.name
    ).toBe('Veepee Catalog');
  });
});
