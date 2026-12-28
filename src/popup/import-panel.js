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
      id: 'yucata',
      name: 'Yucata',
      shortName: 'Yucata',
      loginUrl: 'https://www.yucata.de/en/GameHistory',
    },
    {
      id: 'bgg',
      name: 'BoardGameGeek',
      shortName: 'BGG',
      loginUrl: 'https://boardgamegeek.com/login',
    },
  ];

  const SECONDARY_PLATFORMS = [
    {
      id: 'tabletopia',
      name: 'Tabletopia',
      shortName: 'Tabletopia',
      loginUrl: 'https://tabletopia.com/',
    },
    {
      id: 'ludopedia',
      name: 'Ludopedia',
      shortName: 'Ludopedia',
      loginUrl: 'https://ludopedia.com.br/',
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
    let noticeExpanded = false;
    let morePlatformsExpanded = false;
    let tournamentSyncing = false;
    let tournamentSyncStatus = null;
    let lastTournamentTabUrl = null;
    const ratedGames = new Map();

    function isBgaTournamentTabUrl(url) {
      if (typeof url !== 'string' || !url) return false;
      try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();
        return (
          (host === 'boardgamearena.com' || host.endsWith('.boardgamearena.com')) &&
          (parsed.pathname === '/group' || parsed.pathname === '/tournament')
        );
      } catch {
        return false;
      }
    }

    function sendTabMessageOnce(tabId, payload, timeoutMs = 30000) {
      return new Promise((resolve) => {
        if (!tabsApi || typeof tabsApi.sendMessage !== 'function') {
          resolve({ response: null, errorCode: 'TABS_UNAVAILABLE' });
          return;
        }
        let settled = false;
        const finish = (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        };
        const timer = setTimeout(
          () => finish({ response: null, errorCode: 'TAB_TIMEOUT' }),
          timeoutMs
        );
        timer.unref?.();
        try {
          const maybePromise = tabsApi.sendMessage(tabId, payload, (cbRes) => {
            const lastErrMsg = runtimeApi?.lastError?.message || '';
            if (lastErrMsg) {
              finish({ response: null, errorMessage: lastErrMsg });
              return;
            }
            finish({ response: cbRes || null, errorMessage: null });
          });
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(
              (r) => finish({ response: r || null, errorMessage: null }),
              (err) => finish({ response: null, errorMessage: err?.message || String(err || '') })
            );
          }
        } catch (err) {
          finish({ response: null, errorMessage: err?.message || String(err || '') });
        }
      });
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

    function resolveTournamentSyncFeedback(res, errCode) {
      if (res && res.success) {
        const n = Number(res.syncedCount || 0);
        if (n > 0) {
          return {
            text: t('popupTournamentSyncDone', [String(n)], `Synced ${n} tournament(s)`),
            toastType: 'success',
            tone: 'done',
          };
        }
        if (res.reason === 'no_tournaments') {
          return {
            text: t('popupTournamentSyncNoTournaments', [], 'No tournaments found on this page'),
            toastType: 'success',
            tone: 'info',
          };
        }
        return {
          text: t('popupTournamentSyncUpToDate', [], 'Tournaments up to date'),
          toastType: 'success',
          tone: 'done',
        };
      }
      if (res?.reason === 'group_not_allowed' || res?.reason === 'no_allowed_groups') {
        return {
          text: t('popupTournamentSyncNotAllowed', [], 'This BGA group is not approved on BGM'),
          toastType: 'error',
          tone: 'error',
        };
      }
      if (res?.reason === 'auth_required' || res?.reason === 'invalid_request_token') {
        return {
          text: t('popupTournamentSyncAuthRequired', [], 'Sign in to BGA to sync tournaments'),
          toastType: 'error',
          tone: 'error',
        };
      }
      if (res?.reason === 'already_running') {
        return {
          text: t('popupTournamentSyncAlreadyRunning', [], 'Tournament sync already in progress'),
          toastType: 'success',
          tone: 'info',
        };
      }
      if (errCode === 'HOST_PERMISSION_DENIED') {
        return {
          text: t(
            'popupImportErrPermission',
            ['BGA'],
            'Missing site permission for BGA — reload the extension'
          ),
          toastType: 'error',
          tone: 'error',
        };
      }
      if (errCode === 'TAB_CLOSED') {
        return {
          text: t(
            'popupImportErrTabClosed',
            ['BGA'],
            'The BGA tab was closed before sync finished'
          ),
          toastType: 'error',
          tone: 'error',
        };
      }
      if (errCode === 'TAB_TIMEOUT') {
        return {
          text: t('popupTournamentSyncTimeout', [], 'Tournament sync timed out — please retry'),
          toastType: 'error',
          tone: 'error',
        };
      }
      if (errCode === 'CONTENT_SCRIPT_UNAVAILABLE') {
        return {
          text: t(
            'popupImportErrReloadTab',
            ['BGA'],
            'Could not reach the BGA tab — reload the page and retry'
          ),
          toastType: 'error',
          tone: 'error',
        };
      }
      return {
        text: t('popupTournamentSyncFailed', [], 'Tournament sync failed'),
        toastType: 'error',
        tone: 'error',
      };
    }

    async function triggerTournamentSync(tabId) {
      if (tournamentSyncing || !tabsApi || typeof tabsApi.sendMessage !== 'function') return;
      tournamentSyncing = true;
      tournamentSyncStatus = null;
      render();
      try {
        let attempt = await sendTabMessageOnce(tabId, { action: 'forceSyncBgaTournaments' });
        let errCode =
          attempt.errorCode ||
          (attempt.errorMessage ? classifyTabMessagingError(attempt.errorMessage) : null);

        if (
          !attempt.response &&
          errCode === 'CONTENT_SCRIPT_UNAVAILABLE' &&
          scriptingApi &&
          typeof scriptingApi.executeScript === 'function'
        ) {
          try {
            await scriptingApi.executeScript({
              target: { tabId },
              files: ['src/content/bga-tournament-scraper.js'],
            });
            attempt = await sendTabMessageOnce(tabId, { action: 'forceSyncBgaTournaments' });
            errCode =
              attempt.errorCode ||
              (attempt.errorMessage ? classifyTabMessagingError(attempt.errorMessage) : null);
          } catch (injectErr) {
            errCode = classifyTabMessagingError(injectErr?.message || String(injectErr || ''));
          }
        }

        const feedback = resolveTournamentSyncFeedback(attempt.response, errCode);
        tournamentSyncStatus = { text: feedback.text, tone: feedback.tone };
        showToast(feedback.text, feedback.toastType);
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
          const data = await storageLocal.get(JOBS_STORAGE_KEY);
          if (data && data[JOBS_STORAGE_KEY] && typeof data[JOBS_STORAGE_KEY] === 'object') {
            jobs = { ...data[JOBS_STORAGE_KEY] };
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
      switch (job.errorCode) {
        case 'HOST_PERMISSION_DENIED':
          return t(
            'popupImportErrPermission',
            [platform.shortName],
            `Missing site permission for ${platform.shortName} — reload the extension`
          );
        case 'TAB_CLOSED':
          return t(
            'popupImportErrTabClosed',
            [platform.shortName],
            `The ${platform.shortName} tab was closed before sync finished`
          );
        case 'TAB_TIMEOUT':
          return t(
            'popupImportErrTimeout',
            [platform.shortName],
            `${platform.shortName} took too long to respond — please retry`
          );
        case 'CONTENT_SCRIPT_UNAVAILABLE':
          return t(
            'popupImportErrReloadTab',
            [platform.shortName],
            `Could not reach the ${platform.shortName} tab — reload the page and retry`
          );
        case 'NO_PLAYS_FOUND':
        case 'NO_MAPPED_PLAYS':
          return t(
            'popupImportErrNoPlays',
            [platform.shortName],
            `No importable plays found on ${platform.shortName}`
          );
        default:
          return t('popupImportFailed', [], 'Sync failed');
      }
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
        return t('popupImportDoneCount', [String(imported)], `${imported} new plays imported`);
      }
      if (duplicates > 0) {
        return t('popupImportUpToDate', [], 'Up to date');
      }
      return t('popupImportDoneEmpty', [], 'Synced · no new plays');
    }

    function statusClassFor(job) {
      if (job.status === 'error') return 'imp-status imp-status--error';
      if (job.status === 'done') return 'imp-status imp-status--done';
      return 'imp-status';
    }

    function renderErrorActions(platform, job) {
      if (job.status !== 'error') return null;
      let actionCfg = null;
      if (job.needsBgmLogin) {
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
      btn.className = 'ed-text-action pl-inline-btn';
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

    function renderBgaHeroCard(platform) {
      const job = jobs[platform.id] || { status: 'idle' };
      const card = doc.createElement('div');
      card.className = `imp-bga-hero imp-bga-hero--${job.status || 'idle'}`;
      card.dataset.importPlatform = platform.id;

      const nameEl = doc.createElement('div');
      nameEl.className = 'imp-name';
      nameEl.textContent = platform.name;
      card.appendChild(nameEl);

      const statusEl = doc.createElement('div');
      statusEl.className = statusClassFor(job);
      statusEl.setAttribute('role', job.status === 'error' ? 'alert' : 'status');
      statusEl.setAttribute('aria-live', 'polite');
      statusEl.textContent =
        !job.status || job.status === 'idle'
          ? t(
              'popupImportBgaHeroSub',
              [],
              'Reuses your open BGA tab or opens BGA in the background'
            )
          : formatStatusLine(platform, job);
      card.appendChild(statusEl);

      const cta = doc.createElement('button');
      cta.type = 'button';
      cta.id = 'import-bga-hero-btn';
      cta.className = 'ed-btn-pl ed-btn-pl--add imp-bga-hero-btn';
      cta.dataset.importAction = platform.id;
      cta.disabled = job.status === 'running';
      cta.textContent =
        job.status === 'running'
          ? t('popupImportRunningShort', [], 'Syncing…')
          : job.status === 'error'
            ? t('popupImportBgaRetryCta', [], 'Retry BGA import')
            : t('popupImportBgaHeroCta', [], 'Import my BGA plays');
      cta.addEventListener('click', () => triggerImport(platform.id));
      card.appendChild(cta);

      const activeTab = state?.getState?.()?.activeTab || null;
      if (activeTab && activeTab.id != null && isBgaTournamentTabUrl(activeTab.url)) {
        if (lastTournamentTabUrl !== activeTab.url) {
          lastTournamentTabUrl = activeTab.url;
          tournamentSyncStatus = null;
        }
        const tBtn = doc.createElement('button');
        tBtn.type = 'button';
        tBtn.id = 'sync-bga-tournaments-btn';
        tBtn.className = 'ed-text-action pl-inline-btn';
        tBtn.disabled = tournamentSyncing;
        tBtn.textContent = tournamentSyncing
          ? t('popupImportRunningShort', [], 'Syncing…')
          : t('popupTournamentSyncNow', [], 'Sync tournaments now');
        tBtn.addEventListener('click', () => triggerTournamentSync(activeTab.id));
        card.appendChild(tBtn);

        if (tournamentSyncStatus?.text) {
          const tStatus = doc.createElement('div');
          tStatus.id = 'sync-bga-tournaments-status';
          tStatus.className =
            tournamentSyncStatus.tone === 'error'
              ? 'imp-status imp-status--error'
              : tournamentSyncStatus.tone === 'done'
                ? 'imp-status imp-status--done'
                : 'imp-status';
          tStatus.setAttribute('role', tournamentSyncStatus.tone === 'error' ? 'alert' : 'status');
          tStatus.setAttribute('aria-live', 'polite');
          tStatus.textContent = tournamentSyncStatus.text;
          card.appendChild(tStatus);
        }
      } else {
        lastTournamentTabUrl = null;
        tournamentSyncStatus = null;
      }

      appendJobDetails(card, platform, job);

      return card;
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
      btn.className = 'ed-btn-pl ed-btn-pl--add imp-bga-hero-btn';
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

      const nameEl = doc.createElement('div');
      nameEl.className = 'imp-name';
      nameEl.textContent = platform.name;
      info.appendChild(nameEl);

      const statusEl = doc.createElement('div');
      statusEl.className = statusClassFor(job);
      statusEl.setAttribute('role', job.status === 'error' ? 'alert' : 'status');
      statusEl.setAttribute('aria-live', 'polite');
      statusEl.textContent = formatStatusLine(platform, job);
      info.appendChild(statusEl);

      main.appendChild(info);

      const cta = doc.createElement('button');
      cta.type = 'button';
      cta.className = 'ed-btn-pl ed-btn-pl--add imp-cta';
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

    function renderPostImportRatingStrip(container) {
      const games = collectRecentlyImportedGames();
      if (!games.length) return;

      const hdr = doc.createElement('div');
      hdr.className = 'ed-sec-head';
      hdr.textContent = t('popupImportRateRecentTitle', [], 'Rate your newly imported games');
      container.appendChild(hdr);

      const strip = doc.createElement('div');
      strip.id = 'import-post-rate-strip';
      strip.className = 'imp-rate-strip';

      games.forEach((game) => {
        const item = doc.createElement('div');
        item.className = 'imp-rate-row';

        const title = doc.createElement('span');
        title.className = 'imp-rate-name';
        title.textContent = game.name;
        item.appendChild(title);

        if (starApi && typeof starApi.createStarRatingWidget === 'function') {
          const initialRating = ratedGames.has(game.id)
            ? ratedGames.get(game.id)
            : game.user_rating || 0;
          const stars = starApi.createStarRatingWidget({
            doc,
            value: initialRating,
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
          item.appendChild(stars);
        }

        strip.appendChild(item);
      });

      container.appendChild(strip);

      const user = state?.getUser?.();
      const totalRatings = Number(user?.ratings_count || 0) + ratedGames.size;
      if (ratedGames.size > 0 && user?.username && totalRatings >= 3 && bgmClient) {
        const reminder = doc.createElement('div');
        reminder.id = 'import-taste-card-reminder';
        reminder.className = 'ed-tc-reminder';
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
        container.appendChild(reminder);
      }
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

      // 1. Pedagogical catchphrase (with hover details for stats, H-index, badges)
      const catchEl = doc.createElement('p');
      catchEl.className = 'ed-pane-sub imp-catch';
      catchEl.textContent = t(
        'popupImportCatch',
        [],
        'Import all your plays here to keep them in one place.'
      );
      catchEl.title = t(
        'popupImportCatchTip',
        [],
        'Unlock unified play history on BGM: detailed stats, win rate, H-index, badges & sharper recommendations.'
      );
      rootEl.appendChild(catchEl);

      // 2. Dedicated 1-click BGA import card (BGM-1551)
      const bgaPlatform = PRIMARY_PLATFORMS.find((p) => p.id === 'bga');
      if (bgaPlatform) {
        rootEl.appendChild(renderBgaHeroCard(bgaPlatform));
      }

      // 3. Other primary platforms
      const secHdr = doc.createElement('div');
      secHdr.className = 'ed-sec-head';
      secHdr.textContent = t('popupImportPlatformsLabel', [], 'Play platforms');
      rootEl.appendChild(secHdr);

      PRIMARY_PLATFORMS.filter((p) => p.id !== 'bga').forEach((p) =>
        rootEl.appendChild(renderPlatformRow(p))
      );

      // 4. Reassuring collapsible notice (zero emojis)
      const noticeWrap = doc.createElement('div');
      noticeWrap.className = 'imp-notice';

      const noticeToggle = doc.createElement('button');
      noticeToggle.type = 'button';
      noticeToggle.id = 'import-notice-toggle';
      noticeToggle.className = 'imp-notice-toggle';
      noticeToggle.setAttribute('aria-expanded', String(noticeExpanded));

      const noticeLabel = doc.createElement('span');
      noticeLabel.textContent = t('popupImportNoticeTitle', [], 'How background sync works');
      const noticeCaret = doc.createElement('span');
      noticeCaret.className = 'ed-muted-arrow';
      noticeCaret.textContent = noticeExpanded ? '−' : '+';
      noticeToggle.appendChild(noticeLabel);
      noticeToggle.appendChild(noticeCaret);
      noticeToggle.addEventListener('click', () => {
        noticeExpanded = !noticeExpanded;
        render();
      });
      noticeWrap.appendChild(noticeToggle);

      if (noticeExpanded) {
        const noticeBody = doc.createElement('p');
        noticeBody.id = 'import-notice-body';
        noticeBody.className = 'imp-notice-body';
        noticeBody.textContent = t(
          'popupImportNoticeBody',
          [],
          'Companion briefly opens an inactive tab on the platform using your existing browser session, imports your play history to BGM, and closes the tab automatically. You can close this popup at any time.'
        );
        noticeWrap.appendChild(noticeBody);
      }
      rootEl.appendChild(noticeWrap);

      // 4. Secondary platforms collapsible
      const moreToggle = doc.createElement('button');
      moreToggle.type = 'button';
      moreToggle.id = 'import-more-platforms-toggle';
      moreToggle.className = 'imp-more-toggle';
      moreToggle.textContent = morePlatformsExpanded
        ? t('popupImportHideOthers', [], 'Hide other platforms')
        : t('popupImportShowOthers', [], 'Other platforms (Tabletopia, Ludopedia)');
      moreToggle.addEventListener('click', () => {
        morePlatformsExpanded = !morePlatformsExpanded;
        render();
      });
      rootEl.appendChild(moreToggle);

      if (morePlatformsExpanded) {
        SECONDARY_PLATFORMS.forEach((p) => rootEl.appendChild(renderPlatformRow(p)));
      }

      // 5. Primary full-width Sync All amber CTA
      const syncAllWrap = doc.createElement('div');
      syncAllWrap.className = 'imp-sync-all-wrap';
      const syncAllBtn = doc.createElement('button');
      syncAllBtn.type = 'button';
      syncAllBtn.id = 'import-sync-all-btn';
      syncAllBtn.className = 'ed-btn-pl ed-btn-pl--add imp-sync-all-btn';
      const anyRunning = PRIMARY_PLATFORMS.some((p) => jobs[p.id]?.status === 'running');
      syncAllBtn.disabled = anyRunning;
      syncAllBtn.textContent = anyRunning
        ? t('popupImportSyncingAll', [], 'Syncing in background…')
        : t('popupImportSyncAllCta', [], 'Sync all in background');
      syncAllBtn.addEventListener('click', triggerSyncAll);
      syncAllWrap.appendChild(syncAllBtn);
      rootEl.appendChild(syncAllWrap);

      // 6. Post-import 5-star quick-rate strip
      renderPostImportRatingStrip(rootEl);

      // 7. Strict separation footer: My BGM plays diary
      if (user.username && bgmClient) {
        const diaryLink = doc.createElement('a');
        diaryLink.id = 'import-bgm-diary-link';
        diaryLink.className = 'ed-footer-link imp-diary-link';
        diaryLink.href = '#';
        diaryLink.textContent = t(
          'popupImportMyBgmPlays',
          [],
          'View my plays on BoardGameMatcher ↗'
        );
        diaryLink.addEventListener('click', (e) => {
          e.preventDefault();
          openUrl(
            bgmClient.bgmUrl(
              `/u/${encodeURIComponent(user.username)}?tab=diary`,
              'import-panel-diary'
            )
          );
        });
        rootEl.appendChild(diaryLink);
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
