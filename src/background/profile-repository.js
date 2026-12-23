// Site profile repository: 15-min TTL + ETag conditional GET + bundled fallback
// + customPatterns merge + URL/domain matching.
// Loaded in service-worker (importScripts) and Jest (CommonJS).

const PROFILES_URL = 'https://boardgamematcher.com/api/companion/profiles.json';
const PROFILES_CACHE_KEY = 'cachedProfiles';
const PROFILES_REVALIDATE_AFTER = 15 * 60 * 1000;

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name) || headers.get(name.toLowerCase()) || null;
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

function createProfileRepository({
  fetchImpl,
  storageLocal,
  storageArea,
  bundledProfilesUrl,
  getBundledUrl,
  profilesUrl = PROFILES_URL,
  revalidateAfterMs = PROFILES_REVALIDATE_AFTER,
  now = Date.now,
} = {}) {
  const storage = storageLocal || storageArea || globalThis.chrome?.storage?.local;
  const resolvedBundledUrl =
    bundledProfilesUrl ||
    (typeof getBundledUrl === 'function'
      ? getBundledUrl('patterns/built-in.json')
      : globalThis.chrome?.runtime?.getURL?.('patterns/built-in.json'));

  let cachedPatterns = [];
  let reloadingPromise = null;
  let ready = false;
  let profilesSource = 'bundled';

  function doFetch(...args) {
    if (typeof fetchImpl === 'function') {
      return fetchImpl(...args);
    }
    return globalThis.fetch(...args);
  }

  async function safeStorageGet(key) {
    if (!storage || typeof storage.get !== 'function') return {};
    try {
      return (await storage.get(key)) || {};
    } catch {
      return {};
    }
  }

  async function safeStorageSet(obj) {
    if (!storage || typeof storage.set !== 'function') return;
    try {
      await storage.set(obj);
    } catch {
      // Ignore storage quota/transient errors
    }
  }

  async function fetchSharedProfiles(forceRemote) {
    const stored = await safeStorageGet(PROFILES_CACHE_KEY);
    const entry = stored[PROFILES_CACHE_KEY];
    const currentNow = now();

    if (
      !forceRemote &&
      entry &&
      Array.isArray(entry.profiles) &&
      typeof entry.timestamp === 'number' &&
      currentNow - entry.timestamp < revalidateAfterMs
    ) {
      profilesSource = 'cache';
      return entry.profiles;
    }

    try {
      // A manual refresh bypasses Cloudflare's edge cache with a fresh query param.
      // Omit credentials so logged-in BGM session cookies are never sent and Cloudflare caches publicly.
      const url = forceRemote ? `${profilesUrl}?t=${currentNow}` : profilesUrl;
      const fetchOpts = { cache: 'no-cache', credentials: 'omit' };
      if (!forceRemote && entry?.etag) {
        fetchOpts.headers = { 'If-None-Match': entry.etag };
      }

      const response = await doFetch(url, fetchOpts);

      if (response.status === 304 && entry && Array.isArray(entry.profiles)) {
        const refreshedEtag = readHeader(response.headers, 'etag') || entry.etag;
        await safeStorageSet({
          [PROFILES_CACHE_KEY]: {
            profiles: entry.profiles,
            timestamp: now(),
            ...(refreshedEtag ? { etag: refreshedEtag } : {}),
          },
        });
        profilesSource = 'cache';
        return entry.profiles;
      }

      if (response.ok) {
        const data = await response.json();
        const profiles = Array.isArray(data?.profiles) ? data.profiles : [];
        const etag = readHeader(response.headers, 'etag');
        await safeStorageSet({
          [PROFILES_CACHE_KEY]: {
            profiles,
            timestamp: now(),
            ...(etag ? { etag } : {}),
          },
        });
        profilesSource = 'remote';
        return profiles;
      }
    } catch {
      console.warn('Failed to fetch profiles from BGM, using fallback');
    }

    // A stale saved copy still beats the bundled one
    if (entry && Array.isArray(entry.profiles)) {
      profilesSource = 'cache';
      return entry.profiles;
    }

    profilesSource = 'bundled';
    if (!resolvedBundledUrl) return [];
    try {
      const response = await doFetch(resolvedBundledUrl);
      if (!response.ok) return [];
      const data = await response.json();
      return Array.isArray(data?.profiles) ? data.profiles : [];
    } catch {
      return [];
    }
  }

  function mergeProfiles(sharedProfiles, customProfiles) {
    const sharedMap = new Map();
    for (const p of Array.isArray(sharedProfiles) ? sharedProfiles : []) {
      if (!p || !p.domain) continue;
      sharedMap.set(`${p.domain}:${p.name}`, p);
    }

    const customMap = new Map();
    for (const p of Array.isArray(customProfiles) ? customProfiles : []) {
      if (!p || !p.domain) continue;
      const key = `${p.domain}:${p.name || 'custom'}`;
      sharedMap.delete(key);
      customMap.set(key, p);
    }

    // Custom patterns take precedence over shared ones in both URL and domain lookup
    return [...customMap.values(), ...sharedMap.values()];
  }

  async function reload({ forceRemote = false } = {}) {
    if (reloadingPromise) {
      if (!forceRemote) return reloadingPromise;
      await reloadingPromise.catch(() => {});
    }

    const run = (async () => {
      try {
        const sharedProfiles = await fetchSharedProfiles(forceRemote);
        const customResult = await safeStorageGet('customPatterns');
        const custom = Array.isArray(customResult.customPatterns)
          ? customResult.customPatterns
          : [];
        cachedPatterns = mergeProfiles(sharedProfiles, custom);
        ready = true;
        return {
          profiles: [...cachedPatterns],
          source: profilesSource,
          count: cachedPatterns.length,
        };
      } catch (error) {
        console.error('Error loading patterns:', error);
        cachedPatterns = [];
        ready = false;
        return { profiles: [], source: profilesSource, count: 0 };
      } finally {
        if (reloadingPromise === run) {
          reloadingPromise = null;
        }
      }
    })();

    reloadingPromise = run;
    return run;
  }

  async function refreshRemote() {
    const res = await reload({ forceRemote: true });
    return {
      success: res.source === 'remote',
      source: res.source,
      count: res.count,
    };
  }

  function findProfile({ url, domain } = {}) {
    if (url) {
      for (const p of cachedPatterns) {
        if (p.url_pattern) {
          try {
            if (new RegExp(p.url_pattern).test(url)) {
              return p;
            }
          } catch {
            // Invalid regex in profile, skip
          }
        }
      }
    }

    let resolvedDomain = domain;
    if (!resolvedDomain && url) {
      try {
        resolvedDomain = new URL(url).hostname;
      } catch {
        resolvedDomain = '';
      }
    }

    if (!resolvedDomain) return null;
    return (
      cachedPatterns.find(
        (p) => resolvedDomain === p.domain || resolvedDomain.endsWith(`.${p.domain}`)
      ) || null
    );
  }

  function getProfiles() {
    return [...cachedPatterns];
  }

  function isReady() {
    return ready;
  }

  function getSource() {
    return profilesSource;
  }

  return {
    reload,
    refreshRemote,
    findProfile,
    getProfiles,
    isReady,
    getSource,
  };
}

globalThis.createProfileRepository = createProfileRepository;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PROFILES_URL,
    PROFILES_CACHE_KEY,
    PROFILES_REVALIDATE_AFTER,
    createProfileRepository,
  };
}
