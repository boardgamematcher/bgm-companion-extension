/**
 * Unified Popup Play History Import Controller (BGM-1485).
 * Replaces the 5 per-platform popup *-import.js files with one declarative
 * runner enforcing BGM sign-in preflight, platform-scoped progress updates,
 * on-demand script injection, and uniform { imported, duplicates, skipped }
 * result summaries across BGA, Yucata, BGG, Tabletopia, and Ludopedia.
 */
(function (root) {
  const BGA_LOGIN_URL = 'https://en.boardgamearena.com/account';

  const DEFAULT_PLATFORMS = [
    {
      id: 'bga',
      hosts: ['boardgamearena.com'],
      panelId: 'bgaPanel',
      buttonId: 'bgaImportBtn',
      statusId: 'bgaStatus',
      signinCtaId: 'bgaSigninCta',
      contentScriptFiles: ['src/content/bga-scraper.js', 'src/content/play-import-bridge.js'],
      i18n: {
        fetchingKey: 'importBgaFetching',
        needsBgmKey: 'importBgaNeedsBgm',
        signinBgmKey: 'importBgaSigninBgm',
        platformAuthCode: 'NOT_LOGGED_IN_BGA',
        platformAuthKey: 'importBgaNeedsBga',
        platformSigninKey: 'importBgaSigninBga',
        platformLoginUrl: BGA_LOGIN_URL,
      },
    },
    {
      id: 'yucata',
      hosts: ['yucata.de'],
      panelId: 'yucataPanel',
      buttonId: 'yucataImportBtn',
      statusId: 'yucataStatus',
      signinCtaId: 'yucataSigninCta',
      contentScriptFiles: [
        'src/lib/yucata-mapper.js',
        'src/content/yucata-scraper.js',
        'src/content/play-import-bridge.js',
      ],
      i18n: {
        fetchingKey: 'importYucataFetching',
        needsBgmKey: 'importBgaNeedsBgm',
        signinBgmKey: 'importBgaSigninBgm',
      },
    },
    {
      id: 'bgg',
      hosts: ['boardgamegeek.com'],
      panelId: 'bggPanel',
      buttonId: 'bggImportBtn',
      statusId: 'bggStatus',
      signinCtaId: 'bggSigninCta',
      contentScriptFiles: ['src/content/bgg-scraper.js', 'src/content/play-import-bridge.js'],
      i18n: {
        fetchingKey: 'importBggFetching',
        needsBgmKey: 'importBgaNeedsBgm',
        signinBgmKey: 'importBgaSigninBgm',
      },
      secondaryActions: [
        {
          mode: 'collection',
          buttonId: 'bgg-sync-collection-btn',
          fetchingKey: 'importBggFetching',
        },
      ],
    },
    {
      id: 'tabletopia',
      hosts: ['tabletopia.com'],
      panelId: 'tabletopiaPanel',
      buttonId: 'tabletopiaImportBtn',
      statusId: 'tabletopiaStatus',
      signinCtaId: 'tabletopiaSigninCta',
      contentScriptFiles: [
        'src/content/tabletopia-scraper.js',
        'src/content/play-import-bridge.js',
      ],
      i18n: {
        fetchingKey: 'importTabletopiaFetching',
        needsBgmKey: 'importBgaNeedsBgm',
        signinBgmKey: 'importBgaSigninBgm',
      },
    },
    {
      id: 'ludopedia',
      hosts: ['ludopedia.com.br'],
      panelId: 'ludopediaPanel',
      buttonId: 'ludopediaImportBtn',
      statusId: 'ludopediaStatus',
      signinCtaId: 'ludopediaSigninCta',
      contentScriptFiles: ['src/content/ludopedia-scraper.js', 'src/content/play-import-bridge.js'],
      i18n: {
        fetchingKey: 'importLudopediaFetching',
        needsBgmKey: 'importBgaNeedsBgm',
        signinBgmKey: 'importBgaSigninBgm',
      },
    },
  ];

  const ERROR_CODE_I18N_KEYS = {
    NOT_ON_YUCATA_HISTORY: 'importNotOnYucataHistory',
    NO_PLAYS_FOUND: 'importNoPlaysFound',
    NOT_LOGGED_IN_BGG: 'importNotLoggedInBgg',
    NO_MAPPED_PLAYS: 'importNoMappedPlays',
  };

  function matchPlatformForUrl(urlString, platforms = DEFAULT_PLATFORMS) {
    if (!urlString || typeof urlString !== 'string') return null;
    let hostname;
    try {
      hostname = new URL(urlString).hostname.toLowerCase();
    } catch (_e) {
      return null;
    }
    for (const desc of platforms) {
      for (const host of desc.hosts || []) {
        const target = host.toLowerCase();
        if (hostname === target || hostname.endsWith(`.${target}`)) {
          return desc;
        }
      }
    }
    return null;
  }

  const YUCATA_OPPONENTS_OPT_IN_KEY = 'yucataOpponentsOptIn';

  function createPlayImportController({
    platforms = DEFAULT_PLATFORMS,
    state = null,
    getCurrentUser,
    bgmClient = typeof BgmClient !== 'undefined' ? BgmClient : null,
    tabsApi = typeof chrome !== 'undefined' ? chrome.tabs : null,
    scriptingApi = typeof chrome !== 'undefined' ? chrome.scripting : null,
    runtimeApi = typeof chrome !== 'undefined' ? chrome.runtime : null,
    storageApi = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.local : null,
    i18nApi = typeof chrome !== 'undefined' ? chrome.i18n : null,
    doc = typeof document !== 'undefined' ? document : null,
  } = {}) {
    let activeJob = null;
    let progressListener = null;
    let initialized = false;
    const boundHandlers = [];

    function t(key, substitutions, fallback = '') {
      if (i18nApi && typeof i18nApi.getMessage === 'function' && key) {
        const msg = i18nApi.getMessage(key, substitutions);
        if (msg) return msg;
      }
      if (fallback) return fallback;
      return key || '';
    }

    function getStatusEl(desc) {
      return doc && desc.statusId ? doc.getElementById(desc.statusId) : null;
    }

    function setStatus(desc, text, variant) {
      const el = getStatusEl(desc);
      if (!el) return;
      el.textContent = text;
      el.classList.remove('is-error', 'is-success');
      if (variant) el.classList.add(variant);
    }

    function ensureSigninCta(desc) {
      if (!doc || !desc.signinCtaId) return null;
      let cta = doc.getElementById(desc.signinCtaId);
      if (cta) return cta;

      const panel = desc.panelId ? doc.getElementById(desc.panelId) : null;
      if (!panel) return null;

      cta = doc.createElement('a');
      cta.id = desc.signinCtaId;
      cta.className = 'btn-primary bga-signin-cta';
      cta.href = '#';
      cta.target = '_blank';
      cta.rel = 'noopener';
      cta.style.display = 'none';

      const statusEl = getStatusEl(desc);
      if (statusEl && statusEl.parentNode === panel) {
        statusEl.insertAdjacentElement('afterend', cta);
      } else {
        panel.appendChild(cta);
      }
      return cta;
    }

    function hideSigninCta(desc) {
      if (!doc || !desc.signinCtaId) return;
      const cta = doc.getElementById(desc.signinCtaId);
      if (cta) cta.style.display = 'none';
      const importBtn = desc.buttonId ? doc.getElementById(desc.buttonId) : null;
      if (importBtn) {
        importBtn.classList.remove('btn-outline');
        importBtn.classList.add('btn-primary');
      }
    }

    function showSigninCta(desc, label, url) {
      const cta = ensureSigninCta(desc);
      if (!cta) return;
      cta.classList.remove('btn-outline');
      cta.classList.add('btn-primary');
      cta.textContent = label;
      cta.href = url;
      cta.style.display = '';
      const importBtn = desc.buttonId ? doc.getElementById(desc.buttonId) : null;
      if (importBtn) {
        importBtn.classList.remove('btn-primary');
        importBtn.classList.add('btn-outline');
      }
      if (desc.id === 'bga') {
        const teaser = doc.getElementById('bgaTeaserRow');
        if (teaser) teaser.style.display = 'none';
      }
    }

    function sanitizeNextPath(nextUrl) {
      if (typeof nextUrl === 'string') {
        const trimmed = nextUrl.trim();
        if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
          return trimmed;
        }
      }
      return '/onboarding/imported';
    }

    function resolvePostImportUrl(platformId, nextUrl) {
      const path = sanitizeNextPath(nextUrl);
      const utmContent = `post-import-${platformId}`;
      if (bgmClient && typeof bgmClient.bgmUrl === 'function') {
        return bgmClient.bgmUrl(path, utmContent);
      }
      const sep = path.includes('?') ? '&' : '?';
      return `https://boardgamematcher.com${path}${sep}utm_source=extension&utm_medium=companion&utm_content=${encodeURIComponent(utmContent)}`;
    }

    function ensurePostImportCta(desc) {
      if (!doc) return null;
      const ctaId = desc.postImportCtaId || `${desc.id}PostImportCta`;
      let cta = doc.getElementById(ctaId);
      if (cta) return cta;

      const panel = desc.panelId ? doc.getElementById(desc.panelId) : null;
      if (!panel) return null;

      cta = doc.createElement('a');
      cta.id = ctaId;
      cta.className = 'btn-primary post-import-cta';
      cta.href = '#';
      cta.target = '_blank';
      cta.rel = 'noopener noreferrer';
      cta.style.display = 'none';

      const statusEl = getStatusEl(desc);
      if (statusEl && statusEl.parentNode === panel) {
        statusEl.insertAdjacentElement('afterend', cta);
      } else {
        panel.appendChild(cta);
      }
      return cta;
    }

    function hidePostImportCta(desc) {
      if (!doc) return;
      const ctaId = desc.postImportCtaId || `${desc.id}PostImportCta`;
      const cta = doc.getElementById(ctaId);
      if (cta) cta.style.display = 'none';
    }

    function showPostImportCta(desc, nextUrl) {
      const cta = ensurePostImportCta(desc);
      if (!cta) return;
      cta.textContent = t('importPostRateMatchesCta', [], 'Rate & see your matches on BGM →');
      cta.href = resolvePostImportUrl(desc.id, nextUrl);
      cta.style.display = '';
    }

    function resolveLoginUrl(platformId) {
      const utmContent = `import-${platformId}`;
      if (bgmClient && typeof bgmClient.bgmUrl === 'function') {
        return bgmClient.bgmUrl('/auth/login', utmContent);
      }
      return `https://boardgamematcher.com/auth/login?utm_source=extension&utm_medium=companion&utm_content=${encodeURIComponent(utmContent)}`;
    }

    function queryActiveTab() {
      if (!tabsApi || typeof tabsApi.query !== 'function') {
        return Promise.resolve([]);
      }
      return new Promise((resolve) => {
        let settled = false;
        const done = (tabs) => {
          if (settled) return;
          settled = true;
          resolve(Array.isArray(tabs) ? tabs : []);
        };
        try {
          const maybePromise = tabsApi.query({ active: true, currentWindow: true }, done);
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(done, () => done([]));
          }
        } catch (_e) {
          done([]);
        }
      });
    }

    function sendTabMessage(tabId, message) {
      if (!tabsApi || typeof tabsApi.sendMessage !== 'function') {
        return Promise.resolve({
          transportError: true,
          error: t('importNoResponse', [], 'No response from content script'),
        });
      }
      return new Promise((resolve) => {
        let settled = false;
        const done = (res) => {
          if (settled) return;
          settled = true;
          if (runtimeApi?.lastError) {
            resolve({ transportError: true, error: runtimeApi.lastError.message });
          } else if (!res) {
            resolve({
              transportError: true,
              error: t('importNoResponse', [], 'No response from content script'),
            });
          } else {
            resolve(res);
          }
        };
        try {
          const maybePromise = tabsApi.sendMessage(tabId, message, done);
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(done, (err) =>
              done({ transportError: true, error: err?.message || 'Send failed' })
            );
          }
        } catch (err) {
          resolve({ transportError: true, error: err?.message || 'Send failed' });
        }
      });
    }

    async function tryInjectAndRetry(tabId, desc, message) {
      if (!scriptingApi || typeof scriptingApi.executeScript !== 'function') {
        return null;
      }
      if (!Array.isArray(desc.contentScriptFiles) || desc.contentScriptFiles.length === 0) {
        return null;
      }
      try {
        await scriptingApi.executeScript({
          target: { tabId },
          files: desc.contentScriptFiles,
        });
        return await sendTabMessage(tabId, message);
      } catch (_e) {
        return null;
      }
    }

    function formatSuccessSummary(data = {}) {
      if (typeof data.summaryText === 'string' && data.summaryText) {
        return data.summaryText;
      }
      const imported = data.imported ?? data.posted ?? 0;
      const duplicates = data.duplicates ?? 0;
      const skipped = data.skipped ?? 0;
      const missingTableId = data.missingTableId ?? 0;
      const legacyReviewTableIds = Array.isArray(data.legacyReviewTableIds)
        ? data.legacyReviewTableIds
        : [];

      const parts = [t('importSuccess', [String(imported)], `✓ Imported ${imported} plays!`)];
      if (duplicates > 0) {
        parts.push(
          t('importDuplicatesSkipped', [String(duplicates)], `${duplicates} duplicates skipped`)
        );
      }
      if (skipped > 0) {
        parts.push(t('importNotFoundOnBgm', [String(skipped)], `${skipped} not found on BGM`));
      }
      if (missingTableId > 0) {
        parts.push(
          t(
            'importBgaMissingTableId',
            [String(missingTableId)],
            `${missingTableId} skipped without a table ID`
          )
        );
      }
      if (legacyReviewTableIds.length > 0) {
        const MAX_LEGACY_IDS = 5;
        const shownIds = legacyReviewTableIds.slice(0, MAX_LEGACY_IDS).join(', ');
        const extraCount = legacyReviewTableIds.length - MAX_LEGACY_IDS;
        const formattedIds = extraCount > 0 ? `${shownIds} (+${extraCount})` : shownIds;
        parts.push(
          t(
            'importBgaLegacyReview',
            [formattedIds],
            `Check your journal for possible earlier imports of tables ${formattedIds}.`
          )
        );
      }
      return parts.join(' · ');
    }

    function renderFailure(desc, response) {
      const code = response?.errorCode || response?.code || null;

      if (code === 'BGM_AUTH_REQUIRED') {
        const msg = t(
          desc.i18n?.needsBgmKey || 'importBgaNeedsBgm',
          [],
          'Sign in to BoardGameMatcher to import plays.'
        );
        const ctaLabel = t(
          desc.i18n?.signinBgmKey || 'importBgaSigninBgm',
          [],
          'Sign in to BoardGameMatcher'
        );
        setStatus(desc, msg, 'is-error');
        showSigninCta(desc, ctaLabel, resolveLoginUrl(desc.id));
        return;
      }

      if (desc.i18n?.platformAuthCode && code === desc.i18n.platformAuthCode) {
        const msg = t(desc.i18n.platformAuthKey, [], response?.error || 'Sign in required.');
        const ctaLabel = t(desc.i18n.platformSigninKey, [], 'Sign in');
        setStatus(desc, msg, 'is-error');
        if (desc.i18n.platformLoginUrl) {
          showSigninCta(desc, ctaLabel, desc.i18n.platformLoginUrl);
        }
        return;
      }

      const mappedKey = code && ERROR_CODE_I18N_KEYS[code];
      const localized = mappedKey ? t(mappedKey, [], response?.error) : '';
      const rawMsg = localized || response?.error || t('importNoResponse', [], 'No response');
      setStatus(desc, t('importErrorPrefix', [rawMsg], `✗ Error: ${rawMsg}`), 'is-error');
    }

    async function runImport(desc, actionOpts = {}) {
      const mode = actionOpts.mode || 'plays';
      const buttonId = actionOpts.buttonId || desc.buttonId;
      const buttonEl = doc && buttonId ? doc.getElementById(buttonId) : null;

      hideSigninCta(desc);
      hidePostImportCta(desc);
      setStatus(desc, '');

      const user =
        state && typeof state.getUser === 'function'
          ? state.getUser()
          : typeof getCurrentUser === 'function'
            ? getCurrentUser()
            : null;
      if (!user) {
        const msg = t(
          desc.i18n?.needsBgmKey || 'importBgaNeedsBgm',
          [],
          'Sign in to BoardGameMatcher to import plays.'
        );
        const ctaLabel = t(
          desc.i18n?.signinBgmKey || 'importBgaSigninBgm',
          [],
          'Sign in to BoardGameMatcher'
        );
        setStatus(desc, msg, 'is-error');
        showSigninCta(desc, ctaLabel, resolveLoginUrl(desc.id));
        return { success: false, reason: 'bgm_auth_required' };
      }

      if (activeJob) {
        return { success: false, reason: 'import_in_progress' };
      }

      activeJob = { platform: desc.id, mode, desc, buttonEl };
      if (buttonEl) buttonEl.disabled = true;

      const fetchingKey = actionOpts.fetchingKey || desc.i18n?.fetchingKey;
      setStatus(desc, t(fetchingKey, [], `Fetching plays from ${desc.id}…`));

      try {
        const tabs = await queryActiveTab();
        const tab = tabs[0];
        if (!tab || !tab.id) {
          const msg = t('importNoResponse', [], 'No response from content script');
          setStatus(desc, t('importErrorPrefix', [msg], `✗ Error: ${msg}`), 'is-error');
          return { success: false, error: msg };
        }

        const optInOptions = {};
        if (desc.id === 'yucata') {
          const cb = doc ? doc.getElementById('yucataOpponentsOptIn') : null;
          let includeOpponents = Boolean(cb && cb.checked);
          if (!cb && storageApi && typeof storageApi.get === 'function') {
            try {
              const stored = await storageApi.get({ [YUCATA_OPPONENTS_OPT_IN_KEY]: false });
              includeOpponents = Boolean(stored?.[YUCATA_OPPONENTS_OPT_IN_KEY]);
            } catch (_e) {
              includeOpponents = false;
            }
          }
          if (includeOpponents) {
            optInOptions.includeOpponents = true;
          }
        }
        const mergedOptions =
          actionOpts.options || Object.keys(optInOptions).length > 0
            ? { ...optInOptions, ...(actionOpts.options || {}) }
            : null;

        const message = {
          action: 'runPlatformImport',
          platform: desc.id,
          mode,
          ...(mergedOptions ? { options: mergedOptions } : {}),
        };

        let response = await sendTabMessage(tab.id, message);
        if (response.transportError) {
          const retried = await tryInjectAndRetry(tab.id, desc, message);
          if (retried) response = retried;
        }

        if (response.transportError) {
          const msg =
            response.error || t('importNoResponse', [], 'No response from content script');
          setStatus(desc, t('importErrorPrefix', [msg], `✗ Error: ${msg}`), 'is-error');
          return { success: false, error: msg };
        }

        if (response.success) {
          const data = response.data || response;
          const summary = formatSuccessSummary(data);
          setStatus(desc, summary, 'is-success');
          const importedCount = data.imported ?? data.posted ?? 0;
          if (importedCount > 0 && mode !== 'collection' && response.mode !== 'collection') {
            showPostImportCta(desc, data.nextUrl ?? data.next_url);
          }
          return response;
        }

        renderFailure(desc, response);
        return response;
      } finally {
        if (buttonEl) buttonEl.disabled = false;
        activeJob = null;
      }
    }

    function handleProgressMessage(message) {
      if (!message || message.action !== 'playsImportProgress') return;
      if (!activeJob || !message.platform || message.platform !== activeJob.platform) return;

      const current = message.sent ?? message.current ?? message.fetched ?? 0;
      const total = message.total ?? 0;
      if (total > 0) {
        setStatus(
          activeJob.desc,
          t(
            'importSendingProgress',
            [String(current), String(total)],
            `Sending plays to BGM… ${current}/${total}`
          )
        );
      }
    }

    function bindButton(desc, actionOpts = {}) {
      if (!doc) return;
      const buttonId = actionOpts.buttonId || desc.buttonId;
      const btn = buttonId ? doc.getElementById(buttonId) : null;
      if (!btn) return;
      const listener = () => runImport(desc, actionOpts);
      btn.addEventListener('click', listener);
      boundHandlers.push({ el: btn, listener });
    }

    async function syncPanelVisibility() {
      if (!doc) return;
      const tabs = await queryActiveTab();
      const matched = matchPlatformForUrl(tabs[0]?.url, platforms);
      if (matched && matched.panelId) {
        const panel = doc.getElementById(matched.panelId);
        if (panel) panel.style.display = 'block';
      }
    }

    function init() {
      if (initialized) return Promise.resolve();
      initialized = true;

      if (runtimeApi?.onMessage?.addListener) {
        progressListener = (message) => {
          handleProgressMessage(message);
        };
        runtimeApi.onMessage.addListener(progressListener);
      }

      for (const desc of platforms) {
        bindButton(desc, { mode: 'plays', buttonId: desc.buttonId });
        for (const secondary of desc.secondaryActions || []) {
          bindButton(desc, secondary);
        }
      }

      if (doc) {
        const cb = doc.getElementById('yucataOpponentsOptIn');
        if (cb) {
          if (storageApi && typeof storageApi.get === 'function') {
            Promise.resolve(storageApi.get({ [YUCATA_OPPONENTS_OPT_IN_KEY]: false }))
              .then((res) => {
                cb.checked = Boolean(res?.[YUCATA_OPPONENTS_OPT_IN_KEY]);
              })
              .catch(() => {});
          }
          const onOptInChange = () => {
            if (storageApi && typeof storageApi.set === 'function') {
              Promise.resolve(
                storageApi.set({ [YUCATA_OPPONENTS_OPT_IN_KEY]: Boolean(cb.checked) })
              ).catch(() => {});
            }
          };
          cb.addEventListener('change', onOptInChange);
          boundHandlers.push({ el: cb, event: 'change', listener: onOptInChange });
        }
      }

      return syncPanelVisibility();
    }

    function destroy() {
      if (progressListener && runtimeApi?.onMessage?.removeListener) {
        runtimeApi.onMessage.removeListener(progressListener);
      }
      progressListener = null;
      for (const { el, event, listener } of boundHandlers) {
        el.removeEventListener(event || 'click', listener);
      }
      boundHandlers.length = 0;
      activeJob = null;
      initialized = false;
    }

    return {
      init,
      destroy,
      runImport,
      syncPanelVisibility,
      getActiveJob: () =>
        activeJob ? { platform: activeJob.platform, mode: activeJob.mode } : null,
    };
  }

  root.DEFAULT_PLAY_IMPORT_PLATFORMS = DEFAULT_PLATFORMS;
  root.matchPlatformForUrl = matchPlatformForUrl;
  root.createPlayImportController = createPlayImportController;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DEFAULT_PLATFORMS,
      matchPlatformForUrl,
      createPlayImportController,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
