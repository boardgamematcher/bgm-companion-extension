// Background Fire-and-Forget Play Import Runner (BGM-1580).
// Loaded in service-worker.js via importScripts and in Jest via CommonJS require().
(function (root) {
  const JOBS_STORAGE_KEY = 'bgmImportJobs';
  const TAB_LOAD_TIMEOUT_MS = 20000;

  const PLATFORM_CONFIGS = {
    bga: {
      id: 'bga',
      name: 'Board Game Arena',
      shortName: 'BGA',
      hosts: ['boardgamearena.com'],
      openUrl: 'https://boardgamearena.com/player',
      loginUrl: 'https://en.boardgamearena.com/account',
      contentScriptFiles: ['src/content/bga-scraper.js', 'src/content/play-import-bridge.js'],
      authErrorCodes: ['NOT_LOGGED_IN_BGA'],
    },
    yucata: {
      id: 'yucata',
      name: 'Yucata',
      shortName: 'Yucata',
      hosts: ['yucata.de'],
      openUrl: 'https://www.yucata.de/en',
      loginUrl: 'https://www.yucata.de/en',
      contentScriptFiles: [
        'src/lib/yucata-mapper.js',
        'src/content/yucata-scraper.js',
        'src/content/play-import-bridge.js',
      ],
      authErrorCodes: ['NOT_ON_YUCATA_HISTORY', 'NOT_LOGGED_IN_YUCATA'],
    },
    bgg: {
      id: 'bgg',
      name: 'BoardGameGeek',
      shortName: 'BGG',
      hosts: ['boardgamegeek.com'],
      openUrl: 'https://boardgamegeek.com/',
      loginUrl: 'https://boardgamegeek.com/login',
      contentScriptFiles: ['src/content/bgg-scraper.js', 'src/content/play-import-bridge.js'],
      authErrorCodes: ['NOT_LOGGED_IN_BGG'],
    },
    tabletopia: {
      id: 'tabletopia',
      name: 'Tabletopia',
      shortName: 'Tabletopia',
      hosts: ['tabletopia.com'],
      openUrl: 'https://tabletopia.com/',
      loginUrl: 'https://tabletopia.com/',
      contentScriptFiles: [
        'src/content/tabletopia-scraper.js',
        'src/content/play-import-bridge.js',
      ],
      authErrorCodes: ['NOT_LOGGED_IN_TABLETOPIA'],
    },
    ludopedia: {
      id: 'ludopedia',
      name: 'Ludopedia',
      shortName: 'Ludopedia',
      hosts: ['ludopedia.com.br'],
      openUrl: 'https://ludopedia.com.br/',
      loginUrl: 'https://ludopedia.com.br/',
      contentScriptFiles: ['src/content/ludopedia-scraper.js', 'src/content/play-import-bridge.js'],
      authErrorCodes: ['NOT_LOGGED_IN_LUDOPEDIA'],
    },
  };

  function hostMatches(urlString, hosts) {
    if (!urlString || typeof urlString !== 'string') return false;
    try {
      const hostname = new URL(urlString).hostname.toLowerCase();
      return hosts.some((h) => hostname === h || hostname.endsWith(`.${h}`));
    } catch {
      return false;
    }
  }

  function classifyRunnerError(err) {
    const explicit = err?.errorCode || err?.code;
    if (typeof explicit === 'string' && explicit.trim()) {
      return explicit.trim();
    }
    const msg = String(err?.message || err || '');
    if (/cannot access contents of|manifest must request permission|host permission/i.test(msg)) {
      return 'HOST_PERMISSION_DENIED';
    }
    if (/no tab with id|tab was closed|tabs cannot be edited|tab closed/i.test(msg)) {
      return 'TAB_CLOSED';
    }
    if (/timed?\s*out|timeout/i.test(msg)) {
      return 'TAB_TIMEOUT';
    }
    if (
      /could not establish connection|receiving end does not exist|extension context invalidated/i.test(
        msg
      )
    ) {
      return 'CONTENT_SCRIPT_UNAVAILABLE';
    }
    if (/tabs api unavailable/i.test(msg)) {
      return 'TABS_UNAVAILABLE';
    }
    return 'IMPORT_FAILED';
  }

  function extractImportedGames(response) {
    const raw = response?.importedGames || response?.games || response?.posted || [];
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      const id = item?.boardgame_id ?? item?.id ?? item?.bgg_id;
      const name = item?.gameName || item?.boardgame_name || item?.name || '';
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push({
        id: id || null,
        name,
        slug: item?.boardgame_slug || item?.slug || '',
        image: item?.boardgame_image || item?.image || item?.image_url || '',
        user_rating: item?.user_rating ?? null,
      });
      if (out.length >= 5) break;
    }
    return out;
  }

  function createImportRunner({
    tabsApi = typeof chrome !== 'undefined' ? chrome.tabs : null,
    scriptingApi = typeof chrome !== 'undefined' ? chrome.scripting : null,
    storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
    cookiesApi = typeof chrome !== 'undefined' ? chrome.cookies : null,
    tabLoadTimeoutMs = TAB_LOAD_TIMEOUT_MS,
  } = {}) {
    let jobsCache = {};
    const runningPromises = new Map();

    async function loadJobs() {
      if (storageLocal && typeof storageLocal.get === 'function') {
        try {
          const data = await storageLocal.get(JOBS_STORAGE_KEY);
          if (data && data[JOBS_STORAGE_KEY] && typeof data[JOBS_STORAGE_KEY] === 'object') {
            jobsCache = { ...data[JOBS_STORAGE_KEY], ...jobsCache };
          }
        } catch {
          // ignore storage read error
        }
      }
      return { ...jobsCache };
    }

    async function patchJob(platformId, patch) {
      const prev = jobsCache[platformId] || { status: 'idle' };
      const next = { ...prev, ...patch, updatedAt: Date.now() };
      jobsCache = { ...jobsCache, [platformId]: next };
      if (storageLocal && typeof storageLocal.set === 'function') {
        try {
          await storageLocal.set({ [JOBS_STORAGE_KEY]: jobsCache });
        } catch {
          // ignore storage write error
        }
      }
      return next;
    }

    function waitForTabComplete(tabId, hosts = null) {
      return new Promise((resolve) => {
        if (!tabsApi?.onUpdated?.addListener) {
          resolve();
          return;
        }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          tabsApi.onUpdated.removeListener(listener);
          resolve();
        };
        const isReady = (status, url) => {
          if (status !== 'complete') return false;
          if (hosts && url && !hostMatches(url, hosts)) return false;
          return true;
        };
        const listener = (updatedId, info, tab) => {
          if (updatedId === tabId && isReady(info?.status, tab?.url || info?.url)) {
            finish();
          }
        };
        const timer = setTimeout(finish, tabLoadTimeoutMs);
        tabsApi.onUpdated.addListener(listener);
        if (typeof tabsApi.get === 'function') {
          Promise.resolve(tabsApi.get(tabId))
            .then((tab) => {
              if (isReady(tab?.status, tab?.url)) finish();
            })
            .catch(() => {});
        }
      });
    }

    async function findOrCreateTab(cfg, { forceNew = false } = {}) {
      if (!forceNew && tabsApi && typeof tabsApi.query === 'function') {
        const tabs = await tabsApi.query({});
        const match = (tabs || []).find(
          (t) =>
            t &&
            t.id != null &&
            !t.discarded &&
            t.status !== 'unloaded' &&
            /^https:/i.test(String(t.url || '')) &&
            hostMatches(t.url, cfg.hosts) &&
            (!cfg.tabPathPattern || cfg.tabPathPattern.test(String(t.url || '')))
        );
        if (match && match.id != null) {
          if (match.status === 'loading') {
            await waitForTabComplete(match.id, cfg.hosts);
          }
          return { tabId: match.id, created: false };
        }
      }
      if (!tabsApi || typeof tabsApi.create !== 'function') {
        throw new Error('Tabs API unavailable');
      }
      const createdTab = await tabsApi.create({ url: cfg.openUrl, active: false });
      await waitForTabComplete(createdTab.id, cfg.hosts);
      return { tabId: createdTab.id, created: true };
    }

    async function pingContentScript(tabId, platformId, pingTimeoutMs = 3000) {
      if (!tabsApi || typeof tabsApi.sendMessage !== 'function') return false;
      let timer = null;
      try {
        const pingPromise = Promise.resolve(
          tabsApi.sendMessage(tabId, {
            action: 'pingPlayImportBridge',
            platform: platformId,
          })
        );
        const timeoutPromise = new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), pingTimeoutMs);
          timer.unref?.();
        });
        const res = await Promise.race([pingPromise, timeoutPromise]);
        return Boolean(res && res.pong === true && res.ready === true);
      } catch {
        return false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function executePlatformJob(platformId) {
      const cfg = PLATFORM_CONFIGS[platformId];
      if (!cfg) {
        return patchJob(platformId, {
          status: 'error',
          errorCode: 'UNKNOWN_PLATFORM',
          errorMessage: `Unknown platform: ${platformId}`,
          needsLogin: false,
          needsBgmLogin: false,
        });
      }

      let tabId = null;
      let created = false;
      try {
        const tabInfo = await findOrCreateTab(cfg);
        tabId = tabInfo.tabId;
        created = tabInfo.created;

        let alreadyLoaded = await pingContentScript(tabId, platformId);
        if (!alreadyLoaded && scriptingApi && typeof scriptingApi.executeScript === 'function') {
          try {
            await scriptingApi.executeScript({
              target: { tabId },
              files: cfg.contentScriptFiles,
            });
          } catch (execErr) {
            if (!created && classifyRunnerError(execErr) === 'HOST_PERMISSION_DENIED') {
              const fresh = await findOrCreateTab(cfg, { forceNew: true });
              tabId = fresh.tabId;
              created = fresh.created;
              alreadyLoaded = await pingContentScript(tabId, platformId);
              if (!alreadyLoaded) {
                await scriptingApi.executeScript({
                  target: { tabId },
                  files: cfg.contentScriptFiles,
                });
              }
            } else {
              throw execErr;
            }
          }
        }

        let runOptions;
        if (platformId === 'bgg' && cookiesApi && typeof cookiesApi.get === 'function') {
          try {
            const cookie =
              (await cookiesApi.get({
                url: 'https://boardgamegeek.com/',
                name: 'bggusername',
              })) ||
              (await cookiesApi.get({
                url: 'https://www.boardgamegeek.com/',
                name: 'bggusername',
              }));
            if (cookie?.value) {
              const decoded = decodeURIComponent(cookie.value).trim();
              if (decoded) runOptions = { username: decoded };
            }
          } catch {
            // Fall back to content-script username detection
          }
        }

        if (platformId === 'yucata' && storageLocal && typeof storageLocal.get === 'function') {
          try {
            const stored = await storageLocal.get('yucataOpponentsOptIn');
            if (stored?.yucataOpponentsOptIn === true) {
              runOptions = { ...(runOptions || {}), includeOpponents: true };
            }
          } catch {
            // Default to opt-out if storage read fails
          }
        }

        const res = await tabsApi.sendMessage(tabId, {
          action: 'runPlatformImport',
          platform: platformId,
          mode: 'plays',
          ...(runOptions ? { options: runOptions } : {}),
        });

        if (!res || res.success === false || res.error || res.code || res.errorCode) {
          const code =
            res?.errorCode ||
            res?.code ||
            (res?.error ? classifyRunnerError({ message: res.error }) : 'IMPORT_FAILED');
          const needsBgmLogin = code === 'BGM_AUTH_REQUIRED';
          const needsLogin =
            !needsBgmLogin &&
            (cfg.authErrorCodes.includes(code) ||
              /login|session|sign\s*in|auth/i.test(String(res?.error || code)));
          return await patchJob(platformId, {
            status: 'error',
            errorCode: code,
            errorMessage: res?.error || code,
            needsLogin,
            needsBgmLogin,
          });
        }

        const payload = res.data && typeof res.data === 'object' ? res.data : res;
        const imported = Number(
          payload.imported ?? (Array.isArray(payload.posted) ? payload.posted.length : 0)
        );
        const duplicates = Number(payload.duplicates ?? 0);
        const skipped = Number(payload.skipped ?? 0);
        const importedGames = extractImportedGames(
          payload.importedGames || payload.games || Array.isArray(payload.posted) ? payload : res
        );

        return await patchJob(platformId, {
          status: 'done',
          current: imported + duplicates,
          total: imported + duplicates,
          imported,
          duplicates,
          skipped,
          importedGames,
          lastSyncAt: Date.now(),
          errorCode: null,
          errorMessage: null,
          needsLogin: false,
          needsBgmLogin: false,
        });
      } catch (err) {
        const code = classifyRunnerError(err);
        return await patchJob(platformId, {
          status: 'error',
          errorCode: code,
          errorMessage: err?.message || code,
          needsLogin: false,
          needsBgmLogin: false,
        });
      } finally {
        if (created && tabId != null && tabsApi && typeof tabsApi.remove === 'function') {
          try {
            await tabsApi.remove(tabId);
          } catch {
            // ignore if tab was already closed
          }
        }
      }
    }

    async function startImport(platformId) {
      if (!PLATFORM_CONFIGS[platformId]) {
        return { accepted: false, error: 'UNKNOWN_PLATFORM' };
      }
      if (runningPromises.has(platformId)) {
        return { accepted: true, status: 'running', alreadyRunning: true };
      }

      await patchJob(platformId, {
        status: 'running',
        current: 0,
        total: 0,
        errorCode: null,
        errorMessage: null,
        needsLogin: false,
        needsBgmLogin: false,
      });

      const jobPromise = executePlatformJob(platformId).finally(() => {
        runningPromises.delete(platformId);
      });
      runningPromises.set(platformId, jobPromise);

      return { accepted: true, status: 'running', jobPromise };
    }

    async function startSyncAll(platformIds = ['bga', 'yucata', 'bgg']) {
      const valid = (Array.isArray(platformIds) ? platformIds : []).filter((id) =>
        Boolean(PLATFORM_CONFIGS[id])
      );
      const batchPromise = (async () => {
        for (const id of valid) {
          const started = await startImport(id);
          if (started.jobPromise) {
            await started.jobPromise;
          }
        }
      })();
      return { accepted: true, platforms: valid, batchPromise };
    }

    async function handleProgress({ platform, current, total } = {}) {
      if (!platform || !PLATFORM_CONFIGS[platform]) return;
      await patchJob(platform, {
        status: 'running',
        current: Number(current || 0),
        total: Number(total || 0),
      });
    }

    return {
      PLATFORM_CONFIGS,
      JOBS_STORAGE_KEY,
      getJobs: loadJobs,
      startImport,
      startSyncAll,
      handleProgress,
    };
  }

  root.createImportRunner = createImportRunner;
  root.BGM_IMPORT_PLATFORMS = PLATFORM_CONFIGS;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      createImportRunner,
      PLATFORM_CONFIGS,
      JOBS_STORAGE_KEY,
      hostMatches,
      classifyRunnerError,
      extractImportedGames,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
