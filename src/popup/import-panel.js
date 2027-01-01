// Direction A (Editorial Clean) workflow for Panel 4 — Fire-and-Forget Play Import
// with collapsible reassuring notice, amber CTAs, persistent progress, expired-session
// recovery, and post-import 5-star Letterboxd quick-rate strip (BGM-1580).
// Loaded via <script src="import-panel.js"> in popup.html and CommonJS require() in Jest.
(function (root) {
  const JOBS_STORAGE_KEY = 'bgmImportJobs';

  const PRIMARY_PLATFORMS = [
    {
      id: 'bga',
      name: 'Board Game Arena',
      shortName: 'BGA',
      loginUrl: 'https://en.boardgamearena.com/account',
    },
    {
      id: 'bgg',
      name: 'BoardGameGeek',
      shortName: 'BGG',
      loginUrl: 'https://boardgamegeek.com/login',
    },
    {
      id: 'yucata',
      name: 'Yucata',
      shortName: 'Yucata',
      loginUrl: 'https://www.yucata.de/en',
    },
  ];

  const SECONDARY_PLATFORMS = [
    {
      id: 'tabletopia',
      name: 'Tabletopia',
      shortName: 'Tabletopia',
      loginUrl: 'https://tabletopia.com/login',
      buttonI18nKey: 'popupTabletopiaButton',
      importsGamesOnly: true,
    },
  ];

  function resolveHelpers() {
    if (root.BgmPopupHelpers) return root.BgmPopupHelpers;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('./popup-state.js').BgmPopupHelpers;
    }
    return null;
  }

  function resolveStarRating() {
    if (root.BgmStarRating) return root.BgmStarRating;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('./star-rating.js');
    }
    return null;
  }

  function createImportPanelWorkflow({
    state,
    bgmClient = typeof BgmClient !== 'undefined' ? BgmClient : null,
    doc = typeof document !== 'undefined' ? document : null,
    chromeApi = typeof chrome !== 'undefined' ? chrome : null,
    showToast = () => {},
  } = {}) {
    const helpers = resolveHelpers();
    const starApi = resolveStarRating();
    const tabsApi = chromeApi?.tabs || null;
    const scriptingApi = chromeApi?.scripting || null;
    const runtimeApi = chromeApi?.runtime || null;
    const storageLocal = chromeApi?.storage?.local || null;
    const storageOnChanged = chromeApi?.storage?.onChanged || null;

    let initialized = false;
    let unsubscribeState = null;
    let storageListener = null;
    let jobs = {};
    let yucataOpponentsOptIn = false;
    let infoExpanded = false;
    let tournamentSyncing = false;
    let tournamentTabId = null;
    let tournamentStatus = null;
    const ratedGames = new Map();

    const TAB_ERROR_MESSAGES = {
      HOST_PERMISSION_DENIED: {
        key: 'popupImportErrPermission',
        fallback: (name) => `Missing site permission for ${name} — reload the extension`,
      },
      TAB_CLOSED: {
        key: 'popupImportErrTabClosed',
        fallback: (name) => `The ${name} tab was closed before sync finished`,
      },
      TAB_TIMEOUT: {
        key: 'popupImportErrTimeout',
        fallback: (name) => `${name} took too long to respond — please retry`,
      },
      CONTENT_SCRIPT_UNAVAILABLE: {
        key: 'popupImportErrReloadTab',
        fallback: (name) => `Could not reach the ${name} tab — reload the page and retry`,
      },
    };

    function isBgaTournamentTabUrl(url) {
      if (typeof url !== 'string' || !url) return false;
      try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();
        return (
          (host === 'boardgamearena.com' || host.endsWith('.boardgamearena.com')) &&
          (parsed.pathname === '/group' || parsed.pathname === '/tournament') &&
          Boolean(parsed.searchParams.get('id'))
        );
      } catch {
        return false;
      }
    }

    function extractBgaContextTitle(rawTitle) {
      if (typeof rawTitle !== 'string') return '';
      return rawTitle
        .replace(/\s*[•|\-–—]\s*Board\s*Game\s*Arena\s*$/i, '')
        .replace(/\s*[•|\-–—]\s*BGA\s*$/i, '')
        .trim();
    }

    function getBgaTournamentContext() {
      const activeTab = state?.getState?.()?.activeTab || null;
      if (!activeTab || activeTab.id == null || !isBgaTournamentTabUrl(activeTab.url)) {
        return null;
      }
      let kind = 'group';
      try {
        const parsed = new URL(activeTab.url);
        if (parsed.pathname === '/tournament') kind = 'tournament';
      } catch {
        // default to group
      }
      return {
        tabId: activeTab.id,
        kind,
        title:
          extractBgaContextTitle(activeTab.title) ||
          t('popupTournamentDefaultTitle', [], 'BGA Tournaments'),
      };
    }

    function sendTabMessageOnce(tabId, payload, timeoutMs = 30000) {
      return new Promise((resolve) => {
        if (!tabsApi || typeof tabsApi.sendMessage !== 'function') {
          resolve({ response: null, errorCode: 'TABS_UNAVAILABLE' });
          return;
        }
        let settled = false;
        const finish = ({ response = null, errorCode = null, errorMessage = null }) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const resolvedCode =
            errorCode || (errorMessage ? classifyTabMessagingError(errorMessage) : null);
          resolve({ response, errorCode: resolvedCode });
        };
        const timer = setTimeout(() => finish({ errorCode: 'TAB_TIMEOUT' }), timeoutMs);
        timer.unref?.();
        try {
          const maybePromise = tabsApi.sendMessage(tabId, payload, (cbRes) => {
            const lastErrMsg = runtimeApi?.lastError?.message || '';
            if (lastErrMsg) {
              finish({ errorMessage: lastErrMsg });
              return;
            }
            finish({ response: cbRes || null });
          });
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(
              (r) => finish({ response: r || null }),
              (err) => finish({ errorMessage: err?.message || String(err || '') })
            );
          }
        } catch (err) {
          finish({ errorMessage: err?.message || String(err || '') });
        }
      });
    }

    function formatTabMessagingError(code, targetName) {
      const cfg = TAB_ERROR_MESSAGES[code];
      if (!cfg) return null;
      return t(cfg.key, [targetName], cfg.fallback(targetName));
    }
    function classifyTabMessagingError(msg) {
      const s = String(msg || '');
      if (/cannot access contents of|manifest must request permission|host permission/i.test(s)) {
        return 'HOST_PERMISSION_DENIED';
      }
      if (/no tab with id|tab was closed|tabs cannot be edited/i.test(s)) {
        return 'TAB_CLOSED';
      }
      if (/timed?\s*out|timeout/i.test(s)) {
        return 'TAB_TIMEOUT';
      }
      if (
        /could not establish connection|receiving end does not exist|extension context invalidated/i.test(
          s
        )
      ) {
        return 'CONTENT_SCRIPT_UNAVAILABLE';
      }
      return 'IMPORT_FAILED';
    }

    function mapTournamentSyncResult(res, errCode = null) {
      if (res && res.success) {
        const n = Number(res.syncedCount || 0);
        if (n > 0) {
          return {
            kind: 'done',
            toastType: 'success',
            message: t('popupTournamentSyncDone', [String(n)], `Synced ${n} tournament(s)`),
            needsLogin: false,
          };
        }
        if (res.reason === 'no_tournaments') {
          return {
            kind: 'idle',
            toastType: 'success',
            message: t('popupTournamentSyncNoTournaments', [], 'No tournaments found on this page'),
            needsLogin: false,
          };
        }
        return {
          kind: 'done',
          toastType: 'success',
          message: t('popupTournamentSyncUpToDate', [], 'Tournaments up to date'),
          needsLogin: false,
        };
      }
      if (res?.reason === 'group_not_allowed') {
        return {
          kind: 'warn',
          toastType: 'error',
          message: t('popupTournamentSyncNotAllowed', [], 'This BGA group is not approved on BGM'),
          needsLogin: false,
        };
      }
      if (
        res?.reason === 'auth_required' ||
        res?.reason === 'bga_auth_required' ||
        res?.reason === 'invalid_request_token' ||
        res?.reason === 'no_allowed_groups' ||
        res?.code === 806
      ) {
        return {
          kind: 'warn',
          toastType: 'error',
          message: t('popupTournamentSyncAuthRequired', [], 'Sign in to BGA to sync tournaments'),
          needsLogin: true,
        };
      }
      if (res?.reason === 'already_running') {
        return {
          kind: 'idle',
          toastType: 'success',
          message: t(
            'popupTournamentSyncAlreadyRunning',
            [],
            'Tournament sync already in progress'
          ),
          needsLogin: false,
        };
      }
      if (errCode === 'TAB_TIMEOUT') {
        return {
          kind: 'error',
          toastType: 'error',
          message: t('popupTournamentSyncTimeout', [], 'Tournament sync timed out — please retry'),
          needsLogin: false,
        };
      }
      const tabErrMsg = formatTabMessagingError(errCode, 'BGA');
      if (tabErrMsg) {
        return {
          kind: 'error',
          toastType: 'error',
          message: tabErrMsg,
          needsLogin: false,
        };
      }
      return {
        kind: 'error',
        toastType: 'error',
        message: t('popupTournamentSyncFailed', [], 'Tournament sync failed'),
        needsLogin: false,
      };
    }

    async function triggerTournamentSync(tabId) {
      if (tournamentSyncing || !tabsApi || typeof tabsApi.sendMessage !== 'function') return;
      tournamentSyncing = true;
      tournamentTabId = tabId;
      tournamentStatus = null;
      render();
      try {
        let attempt = await sendTabMessageOnce(tabId, { action: 'forceSyncBgaTournaments' });
        if (
          !attempt.response &&
          attempt.errorCode === 'CONTENT_SCRIPT_UNAVAILABLE' &&
          scriptingApi &&
          typeof scriptingApi.executeScript === 'function'
        ) {
          try {
            await scriptingApi.executeScript({
              target: { tabId },
              files: ['src/content/bga-tournament-scraper.js'],
            });
            attempt = await sendTabMessageOnce(tabId, { action: 'forceSyncBgaTournaments' });
          } catch (injectErr) {
            attempt = {
              response: null,
              errorCode: classifyTabMessagingError(injectErr?.message || String(injectErr || '')),
            };
          }
        }

        const mapped = mapTournamentSyncResult(attempt.response, attempt.errorCode);
        tournamentStatus = {
          kind: mapped.kind,
          message: mapped.message,
          needsLogin: mapped.needsLogin,
        };
        showToast(mapped.message, mapped.toastType);
      } finally {
        tournamentSyncing = false;
        render();
      }
    }

    function t(key, substitutions, fallback = '') {
      if (helpers && typeof helpers.translateMessage === 'function') {
        return helpers.translateMessage(chromeApi, key, substitutions, fallback);
      }
      return fallback;
    }

    function openUrl(url) {
      if (!url) return;
      if (tabsApi && typeof tabsApi.create === 'function') {
        tabsApi.create({ url });
      }
    }

    function resolveBgmLoginUrl(platformId = 'bga') {
      const utmContent = `import-${platformId}`;
      if (bgmClient && typeof bgmClient.bgmUrl === 'function') {
        return bgmClient.bgmUrl('/auth/login', utmContent);
      }
      return `https://boardgamematcher.com/auth/login?utm_source=extension&utm_medium=companion&utm_content=${encodeURIComponent(utmContent)}`;
    }

    function sendRuntimeMessage(payload) {
      return new Promise((resolve) => {
        if (!runtimeApi || typeof runtimeApi.sendMessage !== 'function') {
          resolve(null);
          return;
        }
        try {
          const maybePromise = runtimeApi.sendMessage(payload, (resp) => resolve(resp || null));
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then((resp) => resolve(resp || null)).catch(() => resolve(null));
          }
        } catch {
          resolve(null);
        }
      });
    }

    async function loadJobs() {
      if (storageLocal && typeof storageLocal.get === 'function') {
        try {
          const data = await storageLocal.get([JOBS_STORAGE_KEY, 'yucataOpponentsOptIn']);
          if (data && data[JOBS_STORAGE_KEY] && typeof data[JOBS_STORAGE_KEY] === 'object') {
            jobs = { ...data[JOBS_STORAGE_KEY] };
          }
          if (data && 'yucataOpponentsOptIn' in data) {
            yucataOpponentsOptIn = Boolean(data.yucataOpponentsOptIn);
          }
        } catch {
          // ignore
        }
      }
      render();
    }

    async function triggerImport(platformId) {
      jobs = {
        ...jobs,
        [platformId]: { ...(jobs[platformId] || {}), status: 'running', current: 0, total: 0 },
      };
      render();
      const res = await sendRuntimeMessage({
        action: 'startBackgroundImport',
        platform: platformId,
      });
      if (!res || res.accepted === false) {
        showToast(t('popupImportStartError', [], 'Could not start background import'), 'error');
      } else {
        showToast(
          t(
            'popupImportStartedToast',
            [],
            'Sync started in the background — you can close this popup'
          ),
          'success'
        );
      }
    }

    async function triggerSyncAll() {
      const ids = PRIMARY_PLATFORMS.map((p) => p.id);
      const next = { ...jobs };
      ids.forEach((id) => {
        next[id] = { ...(next[id] || {}), status: 'running', current: 0, total: 0 };
      });
      jobs = next;
      render();
      const res = await sendRuntimeMessage({
        action: 'startBackgroundSyncAll',
        platforms: ids,
      });
      if (!res || res.accepted === false) {
        showToast(t('popupImportStartError', [], 'Could not start background import'), 'error');
      } else {
        showToast(
          t(
            'popupImportStartedToast',
            [],
            'Sync started in the background — you can close this popup'
          ),
          'success'
        );
      }
    }

    function formatImportError(platform, job) {
      if (job.needsBgmLogin || job.errorCode === 'BGM_AUTH_REQUIRED') {
        return t('popupImportBgmSessionExpired', [], 'BoardGameMatcher session expired');
      }
      if (job.needsLogin) {
        return t(
          'popupImportSessionExpired',
          [platform.shortName],
          `${platform.shortName} session expired`
        );
      }
      const tabErrMsg = formatTabMessagingError(job.errorCode, platform.shortName);
      if (tabErrMsg) return tabErrMsg;
      if (job.errorCode === 'NO_PLAYS_FOUND' || job.errorCode === 'NO_MAPPED_PLAYS') {
        if (platform.importsGamesOnly) {
          return t(
            'popupImportErrNoGames',
            [platform.shortName],
            `No importable played games found on ${platform.shortName}`
          );
        }
        return t(
          'popupImportErrNoPlays',
          [platform.shortName],
          `No importable plays found on ${platform.shortName}`
        );
      }
      return t('popupImportFailed', [], 'Sync failed');
    }

    function formatStatusLine(platform, job) {
      if (!job || !job.status || job.status === 'idle') {
        return t('popupImportNeverSynced', [], 'Not synced yet');
      }
      if (job.status === 'running') {
        if (job.total > 0) {
          return t(
            'popupImportRunningProgress',
            [String(job.current || 0), String(job.total)],
            `Syncing in background… ${job.current || 0}/${job.total}`
          );
        }
        return t('popupImportRunning', [], 'Syncing in background…');
      }
      if (job.status === 'error') {
        return formatImportError(platform, job);
      }
      const imported = Number(job.imported || 0);
      const duplicates = Number(job.duplicates || 0);
      if (imported > 0) {
        if (platform.importsGamesOnly) {
          return t(
            'popupImportDoneGamesCount',
            [String(imported)],
            `${imported} played games imported`
          );
        }
        return t('popupImportDoneCount', [String(imported)], `${imported} new plays imported`);
      }
      if (duplicates > 0) {
        return t('popupImportUpToDate', [], 'Up to date');
      }
      if (platform.importsGamesOnly) {
        return t('popupImportDoneGamesEmpty', [], 'Synced · no new played games');
      }
      return t('popupImportDoneEmpty', [], 'Synced · no new plays');
    }

    function statusVariantFor(job) {
      if (!job || !job.status || job.status === 'idle') return 'idle';
      if (job.status === 'running') return 'running';
      if (job.status === 'done') return 'done';
      if (job.status === 'error') {
        return job.needsLogin || job.needsBgmLogin ? 'warn' : 'error';
      }
      return 'idle';
    }

    function statusClassFor(job) {
      const variant = statusVariantFor(job);
      if (variant === 'warn') return 'imp-status imp-status--warn';
      if (variant === 'error') return 'imp-status imp-status--error';
      if (variant === 'done') return 'imp-status imp-status--done';
      if (variant === 'running') return 'imp-status imp-status--running';
      return 'imp-status';
    }

    function renderErrorActions(platform, job) {
      if (job.status !== 'error') return null;
      let actionCfg = null;
      if (job.needsBgmLogin || job.errorCode === 'BGM_AUTH_REQUIRED') {
        actionCfg = {
          datasetKey: 'openBgmLogin',
          label: t('popupImportSignInBgmCta', [], 'Sign in to BGM ↗'),
          url: resolveBgmLoginUrl(platform.id),
        };
      } else if (job.needsLogin) {
        actionCfg = {
          datasetKey: 'openLogin',
          label: t('popupImportOpenPlatform', [platform.shortName], `Open ${platform.shortName} ↗`),
          url: platform.loginUrl,
        };
      }
      if (!actionCfg) return null;

      const errActions = doc.createElement('div');
      errActions.className = 'imp-err-actions';
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'imp-btn-connect';
      btn.dataset[actionCfg.datasetKey] = platform.id;
      btn.textContent = actionCfg.label;
      btn.addEventListener('click', () => openUrl(actionCfg.url));
      errActions.appendChild(btn);
      return errActions;
    }

    function renderProgressBar(job) {
      const track = doc.createElement('div');
      track.className = 'imp-bar-track';
      const fill = doc.createElement('div');
      fill.className = 'imp-bar-fill';
      const pct =
        job.total > 0
          ? Math.min(100, Math.max(12, Math.round((job.current / job.total) * 100)))
          : 35;
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      return track;
    }

    function appendJobDetails(container, platform, job) {
      if (job.status === 'running') {
        container.appendChild(renderProgressBar(job));
      }
      const errActions = renderErrorActions(platform, job);
      if (errActions) {
        container.appendChild(errActions);
      }
    }

    function renderSignedOutGuidance(container) {
      const card = doc.createElement('div');
      card.id = 'import-signedout-card';
      card.className = 'imp-signedout-card';

      const title = doc.createElement('div');
      title.className = 'imp-signedout-title';
      title.textContent = t('popupImportSignedOutTitle', [], '1-click BGA play import');
      card.appendChild(title);

      const body = doc.createElement('p');
      body.className = 'imp-signedout-body';
      body.textContent = t(
        'popupImportSignedOutBody',
        [],
        'Sign in to BoardGameMatcher first so Companion can save your BGA plays to your diary.'
      );
      card.appendChild(body);

      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.id = 'import-signedout-bgm-btn';
      btn.className = 'imp-btn-primary imp-bga-hero-btn';
      btn.textContent = t('popupLoginButton', [], 'Sign in to BoardGameMatcher');
      btn.addEventListener('click', () => openUrl(resolveBgmLoginUrl('bga')));
      card.appendChild(btn);

      const hint = doc.createElement('div');
      hint.className = 'imp-signedout-hint';
      hint.textContent = t(
        'popupImportSignedOutHint',
        [],
        'Then click “Import my BGA plays” — BGA opens automatically.'
      );
      card.appendChild(hint);

      container.appendChild(card);
    }

    function renderPlatformRow(platform) {
      const job = jobs[platform.id] || { status: 'idle' };
      const row = doc.createElement('div');
      row.className = `imp-row imp-row--${job.status || 'idle'}`;
      row.dataset.importPlatform = platform.id;

      const main = doc.createElement('div');
      main.className = 'imp-row-main';

      const info = doc.createElement('div');
      info.className = 'imp-info';

      const nameRow = doc.createElement('div');
      nameRow.className = 'imp-name-row';

      const dot = doc.createElement('span');
      dot.className = `imp-dot imp-dot--${statusVariantFor(job)}`;
      dot.setAttribute('aria-hidden', 'true');
      nameRow.appendChild(dot);

      const nameEl = doc.createElement('div');
      nameEl.className = 'imp-name';
      nameEl.textContent = platform.name;
      nameRow.appendChild(nameEl);
      info.appendChild(nameRow);

      const statusEl = doc.createElement('div');
      statusEl.className = statusClassFor(job);
      statusEl.setAttribute('role', job.status === 'error' ? 'alert' : 'status');
      statusEl.setAttribute('aria-live', 'polite');
      statusEl.textContent = formatStatusLine(platform, job);
      info.appendChild(statusEl);

      main.appendChild(info);

      const cta = doc.createElement('button');
      cta.type = 'button';
      if (platform.id === 'bga') {
        cta.id = 'import-bga-hero-btn';
      }
      cta.className = 'imp-btn-quiet imp-cta';
      cta.dataset.importAction = platform.id;
      cta.disabled = job.status === 'running';
      cta.textContent =
        job.status === 'running'
          ? t('popupImportRunningShort', [], 'Syncing…')
          : job.status === 'error'
            ? t('popupImportRetryCta', [], 'Retry')
            : t('popupImportCta', [], 'Import');
      cta.addEventListener('click', () => triggerImport(platform.id));
      main.appendChild(cta);

      row.appendChild(main);
      if (platform.id === 'yucata') {
        const optInRow = doc.createElement('label');
        optInRow.className = 'yucata-optin-row';
        optInRow.htmlFor = 'import-yucata-opponents-optin';

        const cb = doc.createElement('input');
        cb.type = 'checkbox';
        cb.id = 'import-yucata-opponents-optin';
        cb.checked = yucataOpponentsOptIn;
        cb.addEventListener('change', () => {
          yucataOpponentsOptIn = Boolean(cb.checked);
          if (storageLocal && typeof storageLocal.set === 'function') {
            Promise.resolve(storageLocal.set({ yucataOpponentsOptIn })).catch(() => {});
          }
        });

        const labelText = doc.createElement('span');
        labelText.textContent = t(
          'popupYucataOpponentsOptIn',
          [],
          'Also match frequent Yucata opponents with BGM members (opt-in; non-members are never stored)'
        );

        optInRow.appendChild(cb);
        optInRow.appendChild(labelText);
        row.appendChild(optInRow);
      }
      appendJobDetails(row, platform, job);

      return row;
    }

    function collectRecentlyImportedGames() {
      const seen = new Set();
      const games = [];
      Object.values(jobs).forEach((job) => {
        if (job?.status === 'done' && Array.isArray(job.importedGames)) {
          job.importedGames.forEach((g) => {
            if (!g?.name || seen.has(g.name.toLowerCase())) return;
            seen.add(g.name.toLowerCase());
            games.push(g);
          });
        }
      });
      return games.slice(0, 4);
    }

    function collectNewlyImportedCount() {
      return Object.values(jobs).reduce((sum, job) => {
        if (job?.status === 'done') return sum + Number(job.imported || 0);
        return sum;
      }, 0);
    }

    function renderPostImportRatingStrip(container) {
      const games = collectRecentlyImportedGames();
      if (!games.length) return;

      const card = doc.createElement('section');
      card.id = 'import-post-rate-strip';
      card.className = 'imp-rate-card';

      const hdr = doc.createElement('div');
      hdr.className = 'imp-rate-head';

      const hdrTitle = doc.createElement('span');
      hdrTitle.className = 'imp-rate-head-title';
      hdrTitle.textContent = t('popupImportRateRecentTitle', [], 'Newly played games — rate on 5★');
      hdr.appendChild(hdrTitle);

      const totalNewPlays = collectNewlyImportedCount();
      if (totalNewPlays > 0) {
        const badge = doc.createElement('span');
        badge.className = 'imp-rate-badge';
        badge.textContent = t(
          'popupImportRateBadge',
          [String(totalNewPlays)],
          `+${totalNewPlays} plays`
        );
        hdr.appendChild(badge);
      }
      card.appendChild(hdr);

      const list = doc.createElement('div');
      list.className = 'imp-rate-list';

      games.forEach((game) => {
        const item = doc.createElement('div');
        item.className = 'imp-rate-row';

        const title = doc.createElement('span');
        title.className = 'imp-rate-name';
        title.textContent = game.name;
        item.appendChild(title);

        const controls = doc.createElement('div');
        controls.className = 'imp-rate-controls';

        const rawRating = ratedGames.has(game.id) ? ratedGames.get(game.id) : game.user_rating || 0;
        const normalizedRating =
          starApi && typeof starApi.normalizeFiveStar === 'function'
            ? starApi.normalizeFiveStar(rawRating)
            : Number(rawRating || 0);

        if (starApi && typeof starApi.createStarRatingWidget === 'function') {
          const stars = starApi.createStarRatingWidget({
            doc,
            value: normalizedRating,
            size: 14,
            ariaLabel: game.name,
            onRate: async (nextVal) => {
              if (!game.id || !bgmClient) return;
              ratedGames.set(game.id, nextVal);
              try {
                const res = await bgmClient.setGameRating(game.id, nextVal);
                if (!res?.success) throw new Error('rating_failed');
                showToast(t('popupRatedToast', [String(nextVal)], `Rated ${nextVal}★`), 'success');
                render();
              } catch {
                showToast(t('popupActionError', [], 'Could not save rating'), 'error');
              }
            },
          });
          controls.appendChild(stars);
        }

        const readout = doc.createElement('span');
        readout.className =
          normalizedRating > 0 ? 'imp-rate-val imp-rate-val--rated' : 'imp-rate-val';
        readout.textContent =
          normalizedRating > 0 ? normalizedRating.toFixed(1) : t('popupImportRateHint', [], 'Rate');
        controls.appendChild(readout);

        item.appendChild(controls);
        list.appendChild(item);
      });

      card.appendChild(list);

      const user = state?.getUser?.();
      const totalRatings = Number(user?.ratings_count || 0) + ratedGames.size;
      if (ratedGames.size > 0 && user?.username && totalRatings >= 3 && bgmClient) {
        const reminder = doc.createElement('div');
        reminder.id = 'import-taste-card-reminder';
        reminder.className = 'ed-tc-reminder imp-tc-reminder';
        const copy = doc.createElement('span');
        copy.textContent = t(
          'popupTasteCardPostRateSub',
          [String(totalRatings)],
          `Your Taste Card is ready (${totalRatings} ratings).`
        );
        const linkBtn = doc.createElement('button');
        linkBtn.type = 'button';
        linkBtn.className = 'ed-text-action pl-inline-btn';
        linkBtn.textContent = t('popupTasteCardPostRateCta', [], 'Taste Card ↗');
        linkBtn.addEventListener('click', () => {
          openUrl(bgmClient.tasteCardUrl(user.username, 'import-post-rate-taste-card'));
        });
        reminder.appendChild(copy);
        reminder.appendChild(linkBtn);
        card.appendChild(reminder);
      }

      container.appendChild(card);
    }

    function createSvgIcon(paths, size = 13) {
      if (typeof doc.createElementNS !== 'function') return null;
      const ns = 'http://www.w3.org/2000/svg';
      const svg = doc.createElementNS(ns, 'svg');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      paths.forEach((d) => {
        const p = doc.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        svg.appendChild(p);
      });
      return svg;
    }

    function renderTournamentCard(ctx) {
      const card = doc.createElement('section');
      card.id = 'import-tournament-card';
      card.className = 'imp-tourn-card';

      const top = doc.createElement('div');
      top.className = 'imp-tourn-top';

      const badge = doc.createElement('span');
      badge.className = 'imp-tourn-kicker';
      const trophy = createSvgIcon(
        [
          'M6 9H4.5a2.5 2.5 0 0 1 0-5H6',
          'M18 9h1.5a2.5 2.5 0 0 0 0-5H18',
          'M4 22h16',
          'M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22',
          'M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22',
          'M18 2H6v7a6 6 0 0 0 12 0V2Z',
        ],
        13
      );
      if (trophy) badge.appendChild(trophy);
      const kickerText = doc.createElement('span');
      kickerText.textContent =
        ctx.kind === 'tournament'
          ? t('popupTournamentPageDetected', [], 'BGA Tournament page detected')
          : t('popupTournamentGroupDetected', [], 'BGA Group page detected');
      badge.appendChild(kickerText);
      top.appendChild(badge);

      const statusForTab = tournamentTabId === ctx.tabId ? tournamentStatus : null;
      if (statusForTab?.kind === 'done') {
        const pill = doc.createElement('span');
        pill.className = 'imp-tourn-pill imp-tourn-pill--done';
        pill.textContent = t('popupTournamentApprovedBadge', [], 'Synced');
        top.appendChild(pill);
      }
      card.appendChild(top);

      const title = doc.createElement('div');
      title.className = 'imp-tourn-title';
      title.textContent = ctx.title;
      card.appendChild(title);

      const sub = doc.createElement('div');
      if (statusForTab) {
        sub.id = 'sync-bga-tournaments-status';
      }
      sub.className = statusForTab
        ? `imp-tourn-sub imp-tourn-sub--${statusForTab.kind}`
        : 'imp-tourn-sub';
      sub.setAttribute('role', statusForTab?.kind === 'error' ? 'alert' : 'status');
      sub.setAttribute('aria-live', 'polite');
      sub.textContent = statusForTab
        ? statusForTab.message
        : t(
            'popupTournamentCardSub',
            [],
            'Publish tournaments on this page to the BGM Tournaments Hub.'
          );
      card.appendChild(sub);

      if (tournamentSyncing) {
        card.appendChild(renderProgressBar({ current: 45, total: 100 }));
      }

      const actions = doc.createElement('div');
      actions.className = 'imp-tourn-actions';

      const syncBtn = doc.createElement('button');
      syncBtn.type = 'button';
      syncBtn.id = 'sync-bga-tournaments-btn';
      syncBtn.className = 'imp-btn-primary imp-tourn-btn';
      syncBtn.disabled = tournamentSyncing;
      const syncIcon = createSvgIcon(
        [
          'M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8',
          'M3 3v5h5',
          'M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16',
          'M16 16h5v5',
        ],
        13
      );
      if (syncIcon) syncBtn.appendChild(syncIcon);
      const syncLabel = doc.createElement('span');
      syncLabel.textContent = tournamentSyncing
        ? t('popupImportRunningShort', [], 'Syncing…')
        : t('popupTournamentSyncNow', [], 'Sync tournaments');
      syncBtn.appendChild(syncLabel);
      syncBtn.addEventListener('click', () => triggerTournamentSync(ctx.tabId));
      actions.appendChild(syncBtn);

      const viewBtn = doc.createElement('button');
      viewBtn.type = 'button';
      viewBtn.id = 'view-bgm-tournaments-btn';
      viewBtn.className = 'imp-btn-connect';
      viewBtn.textContent = t('popupTournamentViewHub', [], 'View tournaments ↗');
      viewBtn.addEventListener('click', () => {
        const url =
          bgmClient && typeof bgmClient.bgmUrl === 'function'
            ? bgmClient.bgmUrl('/play/tournaments', 'import-tournament-sync')
            : 'https://boardgamematcher.com/play/tournaments?utm_source=extension&utm_medium=companion&utm_content=import-tournament-sync';
        openUrl(url);
      });
      actions.appendChild(viewBtn);

      if (statusForTab?.needsLogin) {
        const bgaPlatform = PRIMARY_PLATFORMS.find((p) => p.id === 'bga');
        const loginBtn = doc.createElement('button');
        loginBtn.type = 'button';
        loginBtn.className = 'imp-btn-connect';
        loginBtn.dataset.openTournLogin = 'bga';
        loginBtn.textContent = t('popupImportConnectCta', [], 'Sign in ↗');
        loginBtn.addEventListener('click', () => openUrl(bgaPlatform?.loginUrl));
        actions.appendChild(loginBtn);
      }

      card.appendChild(actions);
      return card;
    }

    function renderHeader(rootEl) {
      const header = doc.createElement('div');
      header.className = 'imp-header';

      const catchEl = doc.createElement('p');
      catchEl.className = 'imp-catch';
      catchEl.textContent = t(
        'popupImportCatch',
        [],
        'Gather your plays in 1 click to enrich your diary, H-index, and matches.'
      );
      header.appendChild(catchEl);

      const infoWrap = doc.createElement('div');
      infoWrap.className = 'imp-info-tip';

      const infoBtn = doc.createElement('button');
      infoBtn.type = 'button';
      infoBtn.id = 'import-info-btn';
      infoBtn.className = 'imp-info-btn';
      infoBtn.setAttribute('aria-expanded', String(infoExpanded));
      infoBtn.setAttribute('aria-controls', 'import-info-tooltip');
      infoBtn.setAttribute(
        'aria-label',
        t('popupImportNoticeTitle', [], 'How background sync works')
      );
      infoBtn.textContent = 'i';

      const tipBox = doc.createElement('div');
      tipBox.id = 'import-info-tooltip';
      tipBox.className = 'imp-info-tip-box';
      tipBox.setAttribute('role', 'tooltip');
      tipBox.hidden = !infoExpanded;
      tipBox.textContent = t(
        'popupImportCatchTip',
        [],
        '100% local via your browser session: no third-party passwords needed. Powers your H-index, Taste Card, and BGM badges.'
      );

      infoBtn.addEventListener('click', () => {
        infoExpanded = !infoExpanded;
        infoBtn.setAttribute('aria-expanded', String(infoExpanded));
        tipBox.hidden = !infoExpanded;
        infoWrap.dataset.dismissed = infoExpanded ? 'false' : 'true';
      });
      infoBtn.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          infoExpanded = false;
          infoBtn.setAttribute('aria-expanded', 'false');
          tipBox.hidden = true;
          infoWrap.dataset.dismissed = 'true';
        }
      });
      infoWrap.addEventListener('mouseenter', () => {
        delete infoWrap.dataset.dismissed;
      });
      infoBtn.addEventListener('focus', () => {
        delete infoWrap.dataset.dismissed;
      });
      infoWrap.addEventListener('mouseleave', () => {
        delete infoWrap.dataset.dismissed;
      });

      infoWrap.appendChild(infoBtn);
      infoWrap.appendChild(tipBox);
      header.appendChild(infoWrap);
      rootEl.appendChild(header);
    }

    function renderCompactSecondaryRow() {
      const wrap = doc.createElement('div');
      wrap.className = 'imp-compact-wrap';

      const main = doc.createElement('div');
      main.className = 'imp-compact-row';

      const label = doc.createElement('span');
      label.className = 'imp-compact-label';
      label.textContent = SECONDARY_PLATFORMS.map((p) => p.shortName).join(' · ');
      main.appendChild(label);

      const actions = doc.createElement('div');
      actions.className = 'imp-compact-actions';
      SECONDARY_PLATFORMS.forEach((platform) => {
        const job = jobs[platform.id] || { status: 'idle' };
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'imp-btn-quiet imp-btn-compact';
        btn.dataset.importAction = platform.id;
        btn.disabled = job.status === 'running';
        if (platform.buttonI18nKey) {
          const fullLabel = t(platform.buttonI18nKey, [], platform.shortName);
          btn.title = fullLabel;
          btn.setAttribute('aria-label', fullLabel);
        }
        btn.textContent =
          job.status === 'running'
            ? t('popupImportRunningShort', [], 'Syncing…')
            : platform.shortName;
        btn.addEventListener('click', () => triggerImport(platform.id));
        actions.appendChild(btn);
      });
      main.appendChild(actions);
      wrap.appendChild(main);

      SECONDARY_PLATFORMS.forEach((platform) => {
        const job = jobs[platform.id];
        if (!job || !job.status || job.status === 'idle') return;
        const sub = doc.createElement('div');
        sub.className = 'imp-compact-sub';
        sub.dataset.importPlatform = platform.id;
        const statusEl = doc.createElement('div');
        statusEl.className = statusClassFor(job);
        statusEl.setAttribute('role', job.status === 'error' ? 'alert' : 'status');
        statusEl.setAttribute('aria-live', 'polite');
        statusEl.textContent = `${platform.shortName}: ${formatStatusLine(platform, job)}`;
        sub.appendChild(statusEl);
        appendJobDetails(sub, platform, job);
        wrap.appendChild(sub);
      });

      return wrap;
    }

    function renderPlaysCard(hasTournamentCard) {
      const card = doc.createElement('section');
      card.id = 'import-plays-card';
      card.className = 'imp-plays-card';

      const head = doc.createElement('div');
      head.className = 'imp-plays-head';

      const titleWrap = doc.createElement('div');
      titleWrap.className = 'imp-plays-titles';
      const title = doc.createElement('div');
      title.className = 'imp-plays-title';
      title.textContent = t('popupImportPlaysCardTitle', [], 'My played games');
      const sub = doc.createElement('div');
      sub.className = 'imp-plays-sub';
      const platformCount = String(PRIMARY_PLATFORMS.length + SECONDARY_PLATFORMS.length);
      sub.textContent = t(
        'popupImportPlaysCardSub',
        [platformCount],
        `${platformCount} platforms supported`
      );
      titleWrap.appendChild(title);
      titleWrap.appendChild(sub);
      head.appendChild(titleWrap);

      const syncAllBtn = doc.createElement('button');
      syncAllBtn.type = 'button';
      syncAllBtn.id = 'import-sync-all-btn';
      syncAllBtn.className = hasTournamentCard
        ? 'imp-btn-quiet imp-sync-all-btn'
        : 'imp-btn-primary imp-sync-all-btn';
      const anyRunning = PRIMARY_PLATFORMS.some((p) => jobs[p.id]?.status === 'running');
      syncAllBtn.disabled = anyRunning;
      const syncIcon = createSvgIcon(
        [
          'M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8',
          'M3 3v5h5',
          'M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16',
          'M16 16h5v5',
        ],
        12
      );
      if (syncIcon) syncAllBtn.appendChild(syncIcon);
      const syncLabel = doc.createElement('span');
      syncLabel.textContent = anyRunning
        ? t('popupImportRunningShort', [], 'Syncing…')
        : t('popupImportSyncAllShort', [], 'Sync all');
      syncAllBtn.appendChild(syncLabel);
      syncAllBtn.addEventListener('click', triggerSyncAll);
      head.appendChild(syncAllBtn);

      card.appendChild(head);

      const list = doc.createElement('div');
      list.className = 'imp-plays-list';
      PRIMARY_PLATFORMS.forEach((p) => list.appendChild(renderPlatformRow(p)));
      list.appendChild(renderCompactSecondaryRow());
      card.appendChild(list);

      return card;
    }

    function render() {
      if (!doc) return;
      const rootEl = doc.getElementById('import-panel');
      if (!rootEl) return;

      const user = state?.getUser?.();
      rootEl.style.display = '';
      rootEl.textContent = '';

      if (!user) {
        renderSignedOutGuidance(rootEl);
        return;
      }

      // 1. Pedagogical header + (i) tooltip (replaces double accordion)
      renderHeader(rootEl);

      // 2. Contextual BGA Group / Tournament card (when active tab is BGA group/tournament)
      const tournCtx = getBgaTournamentContext();
      if (tournCtx) {
        if (tournamentTabId !== tournCtx.tabId && !tournamentSyncing) {
          tournamentStatus = null;
        }
        rootEl.appendChild(renderTournamentCard(tournCtx));
      }

      // 3. Post-import 5-star quick-rate strip (above Plays card when games were just imported)
      renderPostImportRatingStrip(rootEl);

      // 4. Unified "My played games" card (5 platforms directly accessible)
      rootEl.appendChild(renderPlaysCard(Boolean(tournCtx)));

      // 4. Footer: Local privacy note + My BGM plays diary
      if (user.username && bgmClient) {
        const footer = doc.createElement('div');
        footer.className = 'imp-footer';

        const hint = doc.createElement('span');
        hint.className = 'imp-footer-hint';
        hint.textContent = t('popupImportFooterHint', [], '100% local · no passwords');
        footer.appendChild(hint);

        const diaryLink = doc.createElement('a');
        diaryLink.id = 'import-bgm-diary-link';
        diaryLink.className = 'imp-diary-link';
        diaryLink.href = '#';
        diaryLink.textContent = t('popupImportMyBgmPlays', [], 'View my plays ↗');
        diaryLink.addEventListener('click', (e) => {
          e.preventDefault();
          openUrl(
            bgmClient.bgmUrl(
              `/u/${encodeURIComponent(user.username)}?tab=diary`,
              'import-panel-diary'
            )
          );
        });
        footer.appendChild(diaryLink);
        rootEl.appendChild(footer);
      }
    }

    function init() {
      if (initialized || !doc) return;
      initialized = true;

      if (storageOnChanged && typeof storageOnChanged.addListener === 'function') {
        storageListener = (changes, area) => {
          if (area && area !== 'local') return;
          if (changes && changes[JOBS_STORAGE_KEY]?.newValue) {
            jobs = { ...changes[JOBS_STORAGE_KEY].newValue };
            render();
          }
          if (changes && changes.yucataOpponentsOptIn) {
            yucataOpponentsOptIn = Boolean(changes.yucataOpponentsOptIn.newValue);
            render();
          }
        };
        storageOnChanged.addListener(storageListener);
      }

      if (state && typeof state.subscribe === 'function') {
        unsubscribeState = state.subscribe(() => render());
      }

      loadJobs();
    }

    function destroy() {
      if (unsubscribeState) {
        unsubscribeState();
        unsubscribeState = null;
      }
      if (storageListener && storageOnChanged?.removeListener) {
        storageOnChanged.removeListener(storageListener);
        storageListener = null;
      }
      initialized = false;
    }

    return {
      init,
      destroy,
      loadJobs,
      triggerImport,
      triggerSyncAll,
    };
  }

  root.createImportPanelWorkflow = createImportPanelWorkflow;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      createImportPanelWorkflow,
      PRIMARY_PLATFORMS,
      SECONDARY_PLATFORMS,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
