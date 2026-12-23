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
    const runtimeApi = chromeApi?.runtime || null;
    const storageLocal = chromeApi?.storage?.local || null;
    const storageOnChanged = chromeApi?.storage?.onChanged || null;

    let initialized = false;
    let unsubscribeState = null;
    let storageListener = null;
    let jobs = {};
    let noticeExpanded = false;
    let morePlatformsExpanded = false;
    const ratedGames = new Map();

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
        if (job.needsLogin) {
          return t(
            'popupImportSessionExpired',
            [platform.shortName],
            `${platform.shortName} session expired`
          );
        }
        return job.errorMessage || t('popupImportFailed', [], 'Sync failed');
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
      statusEl.className =
        job.status === 'error'
          ? 'imp-status imp-status--error'
          : job.status === 'done'
            ? 'imp-status imp-status--done'
            : 'imp-status';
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

      if (job.status === 'running') {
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
        row.appendChild(track);
      }

      if (job.status === 'error' && job.needsLogin) {
        const errActions = doc.createElement('div');
        errActions.className = 'imp-err-actions';
        const openBtn = doc.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'ed-text-action pl-inline-btn';
        openBtn.dataset.openLogin = platform.id;
        openBtn.textContent = t(
          'popupImportOpenPlatform',
          [platform.shortName],
          `Open ${platform.shortName} ↗`
        );
        openBtn.addEventListener('click', () => openUrl(platform.loginUrl));
        errActions.appendChild(openBtn);
        row.appendChild(errActions);
      }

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
    }

    function render() {
      if (!doc) return;
      const rootEl = doc.getElementById('import-panel');
      if (!rootEl) return;

      const user = state?.getUser?.();
      rootEl.style.display = user ? '' : 'none';
      if (!user) return;

      rootEl.textContent = '';

      // 1. Reassuring collapsible notice (zero emojis)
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

      // 2. Primary platforms
      const secHdr = doc.createElement('div');
      secHdr.className = 'ed-sec-head';
      secHdr.textContent = t('popupImportPlatformsLabel', [], 'Play platforms');
      rootEl.appendChild(secHdr);

      PRIMARY_PLATFORMS.forEach((p) => rootEl.appendChild(renderPlatformRow(p)));

      // 3. Secondary platforms collapsible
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

      // 4. Primary full-width Sync All amber CTA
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

      // 5. Post-import 5-star quick-rate strip
      renderPostImportRatingStrip(rootEl);

      // 6. Strict separation footer: My BGM plays diary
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
