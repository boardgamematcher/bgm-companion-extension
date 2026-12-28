// Shop Extraction, Review Checklist, Bulk Crawl & Wishlist Match Workflow (BGM-1487).
// Loaded via <script src="shop-extraction.js"> in popup.html and CommonJS require() in Jest.
(function (root) {
  function resolveHelpers() {
    if (root.BgmPopupHelpers) return root.BgmPopupHelpers;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('./popup-state.js').BgmPopupHelpers;
    }
    return null;
  }

  function resolveNormalizeLib() {
    if (
      typeof normalizeName === 'function' &&
      typeof catalogSearchTitle === 'function' &&
      typeof buildCatalogTitleCandidates === 'function' &&
      typeof isAmazonDomain === 'function'
    ) {
      return {
        normalizeName,
        catalogSearchTitle,
        buildCatalogTitleCandidates,
        isAmazonDomain,
      };
    }
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('../lib/normalize.js');
    }
    return null;
  }

  function resolveNormalizeName(customFn) {
    if (typeof customFn === 'function') return customFn;
    const lib = resolveNormalizeLib();
    if (lib?.normalizeName) return lib.normalizeName;
    return (name) => (typeof name === 'string' ? name.toLowerCase().trim() : '');
  }

  function createShopExtractionWorkflow({
    state,
    bgmClient = typeof BgmClient !== 'undefined' ? BgmClient : null,
    doc = typeof document !== 'undefined' ? document : null,
    chromeApi = typeof chrome !== 'undefined' ? chrome : null,
    win = typeof window !== 'undefined' ? window : null,
    normalizeFn,
    showToast = () => {},
  } = {}) {
    const helpers = resolveHelpers();
    const norm = resolveNormalizeName(normalizeFn);
    const tabsApi = chromeApi?.tabs || null;
    const scriptingApi = chromeApi?.scripting || null;
    const runtimeApi = chromeApi?.runtime || null;

    let initialized = false;
    let unsubscribe = null;
    const boundHandlers = [];

    let reviewTab = null;
    let reviewGames = null;
    let reviewDomain = null;
    let origExtractLabel = null;
    let reviewTriggerEl = null;
    let bulkTriggerEl = null;
    let bulkCancelRequested = false;
    let activeTabLoadCanceller = null;
    let countedKey = null;
    let wishlistMatchesKey = null;
    const pendingInjections = new Map();

    function t(key, substitutions, fallback = '') {
      return helpers.translateMessage(chromeApi, key, substitutions, fallback);
    }

    function bind(el, event, handler) {
      if (!el) return;
      el.addEventListener(event, handler);
      boundHandlers.push({ el, event, handler });
    }

    function injectContentScript(tabId) {
      if (pendingInjections.has(tabId)) return pendingInjections.get(tabId);
      if (!scriptingApi || typeof scriptingApi.executeScript !== 'function') {
        return Promise.reject(new Error('Scripting API unavailable'));
      }
      const promise = scriptingApi
        .executeScript({
          target: { tabId },
          files: [
            'src/lib/profile-engine.js',
            'src/lib/profile-extractor.js',
            'src/lib/pattern-matcher.js',
            'src/content/content-script.js',
          ],
        })
        .finally(() => {
          pendingInjections.delete(tabId);
        });
      pendingInjections.set(tabId, promise);
      return promise;
    }

    function sendTabMessage(tabId, message) {
      if (!tabsApi || typeof tabsApi.sendMessage !== 'function') {
        return Promise.resolve({ error: 'Tabs API unavailable' });
      }
      return new Promise((resolve) => {
        let settled = false;
        const done = (response) => {
          if (settled) return;
          settled = true;
          if (runtimeApi?.lastError) {
            resolve({ error: runtimeApi.lastError.message });
          } else if (response) {
            resolve(response);
          } else {
            resolve({ error: 'No response from content script' });
          }
        };
        try {
          const maybePromise = tabsApi.sendMessage(tabId, message, done);
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(done, (err) =>
              done({ error: err?.message || 'No response from content script' })
            );
          }
        } catch (err) {
          done({ error: err?.message || 'No response from content script' });
        }
      });
    }

    async function sendContentScriptMessage(tabId, message) {
      let response = await sendTabMessage(tabId, message);
      if (response.error) {
        try {
          await injectContentScript(tabId);
          response = await sendTabMessage(tabId, message);
        } catch (_e) {
          return { error: response.error };
        }
      }
      return response;
    }

    function createTab(url) {
      if (tabsApi && typeof tabsApi.create === 'function') {
        tabsApi.create({ url });
      }
    }

    function closePopup() {
      if (win && typeof win.close === 'function') {
        win.close();
      }
    }

    function notifyUpdateStats(stats) {
      if (!runtimeApi || typeof runtimeApi.sendMessage !== 'function') {
        return Promise.resolve();
      }
      return Promise.resolve(runtimeApi.sendMessage({ action: 'updateStats', stats })).catch(
        () => {}
      );
    }

    function openFallbackExtraction(url) {
      if (!bgmClient || !url) return;
      createTab(bgmClient.bgmUrl(`/extract?url=${encodeURIComponent(url)}`, 'extract-fallback'));
      closePopup();
    }

    function restoreExtractButton() {
      const extractBtn = doc?.getElementById('extract-btn');
      if (!extractBtn) return;
      extractBtn.disabled = false;
      if (origExtractLabel !== null) {
        extractBtn.textContent = origExtractLabel;
        origExtractLabel = null;
      }
    }

    function updateReviewCount() {
      if (!doc) return;
      const checked = [...doc.querySelectorAll('.review-game-cb:checked')];
      const count = checked.length;
      const countEl = doc.getElementById('review-count');
      if (countEl) {
        countEl.textContent = t('popupReviewCount', [String(count)], `${count} selected`);
      }
      const btn = doc.getElementById('review-confirm');
      if (!btn) return;
      btn.disabled = count === 0;
      const singleMatch = count === 1 && checked[0].dataset.slug;
      btn.textContent = singleMatch
        ? t('popupReviewOpen', [], 'Open on BGM')
        : t('popupReviewConfirm', [], 'Add to BGM');
    }

    function handleReviewKeydown(e) {
      const card = doc?.getElementById('card-review');
      if (!card || card.style.display === 'none') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        hideReviewPanel();
        return;
      }
      if (e.key === 'Tab') {
        helpers?.trapFocusTab?.(card, e, doc);
      }
    }

    function hideReviewPanel() {
      if (!doc) return;
      const card = doc.getElementById('card-review');
      const panes = doc.getElementById('tab-panes');
      if (card) card.style.display = 'none';
      if (panes) panes.style.display = '';
      doc.removeEventListener('keydown', handleReviewKeydown);
      restoreExtractButton();
      const trigger = reviewTriggerEl;
      reviewTriggerEl = null;
      if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
        trigger.focus();
      }
    }

    async function showReviewPanel(games, ctx = {}) {
      if (!doc) return;
      const snap = state.getState();
      if ('tab' in ctx) reviewTab = ctx.tab;
      else if (!reviewTab) reviewTab = snap.activeTab;

      if ('domain' in ctx) reviewDomain = ctx.domain;
      else if (!reviewDomain) reviewDomain = snap.domain;

      const normalize = resolveNormalizeLib();
      const amazon = Boolean(normalize?.isAmazonDomain?.(reviewDomain));
      if (amazon) {
        const cleaned = new Map();
        for (const game of games) {
          const title = normalize.catalogSearchTitle(game.name, reviewDomain);
          if (!title) continue;
          const name = normalize.buildCatalogTitleCandidates(title).at(-1);
          if (name && !cleaned.has(name)) cleaned.set(name, { ...game, name });
        }
        games = [...cleaned.values()];
        if (!games.length) {
          restoreExtractButton();
          showToast(t('popupScanNoGames', [], 'No games found across pages'), 'error');
          return;
        }
      }

      reviewGames = games;

      const domainEl = doc.getElementById('review-domain');
      const panes = doc.getElementById('tab-panes');
      const cardReview = doc.getElementById('card-review');
      const loading = doc.getElementById('review-loading');
      const gameList = doc.getElementById('review-game-list');

      if (!reviewTriggerEl) reviewTriggerEl = doc.activeElement;
      if (domainEl) domainEl.textContent = reviewDomain || snap.domain || '';
      if (panes) panes.style.display = 'none';
      if (cardReview) cardReview.style.display = '';
      doc.addEventListener('keydown', handleReviewKeydown);
      doc.getElementById('review-back')?.focus?.();
      if (loading) loading.style.display = '';
      if (gameList) gameList.innerHTML = '';

      let previewData = null;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
      try {
        previewData = await bgmClient.previewExtraction(
          games,
          controller ? { signal: controller.signal } : {}
        );
      } catch (e) {
        console.warn('Preview API failed:', e);
      } finally {
        if (timer) clearTimeout(timer);
      }

      if (loading) loading.style.display = 'none';

      const fallback = games.map((g) => ({
        name: g.name,
        status: 'unrecognised',
        bgm_name: null,
      }));
      const previewGames = Array.isArray(previewData?.games) ? previewData.games : fallback;

      // Single product-page shortcut: 1 game, confident bgg_id match, slug resolved
      // -> skip the review panel and navigate directly without an extra click.
      if (
        !amazon &&
        games.length === 1 &&
        games[0].bgg_id &&
        previewGames.length === 1 &&
        previewGames[0].slug
      ) {
        hideReviewPanel();
        createTab(bgmClient.gameUrl(previewGames[0].slug, 'open-on-bgm'));
        closePopup();
        return;
      }

      // Multi-game shortcut: any recognized "new" games -> extract immediately, skip review panel.
      const newNames = new Set(
        previewGames.filter((pg) => pg.status === 'new').map((pg) => pg.name)
      );
      if (!amazon && newNames.size > 0) {
        const toExtract = games.filter((g) => newNames.has(g.name));
        const tab = reviewTab;
        const domain = reviewDomain;
        try {
          const result = await bgmClient.submitExtraction({
            source: domain,
            url: tab?.url,
            games: toExtract,
          });
          if (result?.job_id) {
            const stats = {
              lastExtraction: { domain, count: toExtract.length, timestamp: Date.now() },
            };
            await notifyUpdateStats(stats);
            createTab(bgmClient.bgmUrl(`/extract?job=${result.job_id}`, 'extract-result'));
            closePopup();
            return;
          }
        } catch (e) {
          console.warn('Auto-extract failed:', e);
        }
        // Auto-extract failed — fall through to review panel
      }

      if (!gameList) return;
      for (const g of previewGames) {
        const row = doc.createElement('label');
        row.className = 'review-game-row';
        row.dataset.status = g.status;

        const cb = doc.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'review-game-cb';
        cb.dataset.name = g.name;
        cb.dataset.slug = g.slug || '';
        cb.checked = !amazon && g.status === 'new';
        cb.addEventListener('change', updateReviewCount);

        const nameSpan = doc.createElement('span');
        nameSpan.className = 'review-game-name';
        nameSpan.textContent =
          amazon && g.bgm_name && g.bgm_name !== g.name
            ? `${g.name} → ${g.bgm_name}`
            : g.bgm_name || g.name;

        const badge = doc.createElement('span');
        const statusKey =
          'popupReviewStatus' + g.status.charAt(0).toUpperCase() + g.status.slice(1);
        badge.className = `review-badge review-badge-${g.status}`;
        badge.textContent = t(statusKey, [], g.status);

        row.appendChild(cb);
        row.appendChild(nameSpan);
        row.appendChild(badge);
        gameList.appendChild(row);
      }

      updateReviewCount();
    }

    async function handleExtract() {
      const snap = state.getState();
      const pattern = snap.matchedPattern;
      if (!pattern) {
        showToast(t('popupNoPattern', [], 'No pattern configured for this site'), 'error');
        return;
      }

      const extractBtn = doc?.getElementById('extract-btn');
      if (extractBtn) {
        origExtractLabel = extractBtn.textContent;
        extractBtn.disabled = true;
        extractBtn.textContent = '…';
      }

      try {
        const [queriedTab] = await helpers.queryActiveTab(tabsApi);
        const tab = queriedTab || snap.activeTab;
        if (!tab || !tab.url) {
          restoreExtractButton();
          showToast(t('popupNoTab', [], 'No active tab found'), 'error');
          return;
        }

        const response = await sendContentScriptMessage(tab.id, {
          action: 'extractGames',
          pattern,
        });
        // A title-only preview could select a different edition than the product card.
        if (pattern.domain === 'philibertnet.com' && pattern.product_overlay && response.success) {
          const item = response.games?.[0];
          const title = item && catalogSearchTitle(item.name, pattern.domain);
          const match =
            title &&
            (await runtimeApi.sendMessage({
              action: 'resolveGameOverlay',
              title,
              catalog: true,
              pageType: 'product',
              shopDomain: pattern.domain,
              playerRange: item.playerRange,
              ...(item.gtin ? { gtin: item.gtin } : {}),
              ...(Array.isArray(item.gtins) && item.gtins.length ? { gtins: item.gtins } : {}),
              ...(item.external_id ? { externalId: item.external_id } : {}),
              ...(item.sku ? { sku: item.sku } : {}),
              ...(item.publisher ? { publisher: item.publisher } : {}),
              ...(item.designer ? { designer: item.designer } : {}),
              ...(item.is_expansion ? { isExpansion: true } : {}),
            }));
          if (match?.game?.slug) {
            createTab(bgmClient.gameUrl(match.game.slug, 'open-on-bgm'));
            closePopup();
          } else {
            restoreExtractButton();
            const message =
              match?.error && match.error !== 'not_found'
                ? t('overlayErrGeneric', [], 'Could not load game details')
                : t('overlayErrNotFound', [], 'Game not found on BoardGameMatcher');
            showToast(message, 'error');
          }
          return;
        }
        if (response.error || !response.success || !response.games?.length) {
          openFallbackExtraction(tab.url);
          return;
        }

        reviewTab = tab;
        reviewGames = response.games;
        reviewDomain = snap.domain;
        await showReviewPanel(response.games, { tab, domain: snap.domain });
      } catch (error) {
        restoreExtractButton();
        console.error('Error extracting:', error);
        showToast(t('popupErrorPrefix', [error.message], `Error: ${error.message}`), 'error');
      }
    }

    async function confirmExtract() {
      if (!doc || !Array.isArray(reviewGames)) return;
      const checked = [...doc.querySelectorAll('.review-game-cb:checked')];
      const checkedNames = new Set(checked.map((cb) => cb.dataset.name));
      const selected = reviewGames.filter((g) => checkedNames.has(g.name));
      if (!selected.length) return;

      // Single matched game with a known BGM slug -> open its page directly
      if (checked.length === 1 && checked[0].dataset.slug) {
        hideReviewPanel();
        createTab(bgmClient.gameUrl(checked[0].dataset.slug, 'open-on-bgm'));
        closePopup();
        return;
      }

      const tab = reviewTab;
      const domain = reviewDomain;
      hideReviewPanel();

      const payload = { source: domain, url: tab?.url, games: selected };
      try {
        const result = await bgmClient.submitExtraction(payload);
        if (result && result.job_id) {
          const stats = {
            lastExtraction: { domain, count: selected.length, timestamp: Date.now() },
          };
          await notifyUpdateStats(stats);
          createTab(bgmClient.bgmUrl(`/extract?job=${result.job_id}`, 'extract-result'));
          closePopup();
          return;
        }
        console.warn('Invalid API response, missing job_id');
        openFallbackExtraction(tab?.url);
      } catch (fetchError) {
        console.warn('POST to BGM failed:', fetchError);
        openFallbackExtraction(tab?.url);
      }
    }

    async function findNextPageUrlInTab(tabId, pattern) {
      const selector = pattern.pagination?.next_selector ?? 'a[rel="next"], link[rel="next"]';
      if (!scriptingApi || typeof scriptingApi.executeScript !== 'function') return null;
      try {
        const results = await scriptingApi.executeScript({
          target: { tabId },
          func: (sel) => {
            const el = document.querySelector(sel);
            return el ? el.href || el.getAttribute('href') || null : null;
          },
          args: [selector],
        });
        return results?.[0]?.result || null;
      } catch (_e) {
        return null;
      }
    }

    function waitForTabLoad(tabId) {
      if (!tabsApi?.onUpdated?.addListener) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          tabsApi.onUpdated.removeListener?.(listener);
          if (activeTabLoadCanceller === finish) {
            activeTabLoadCanceller = null;
          }
          resolve();
        };
        const timeout = setTimeout(finish, 15000);
        function listener(updatedTabId, changeInfo) {
          if (updatedTabId === tabId && changeInfo?.status === 'complete') {
            finish();
          }
        }
        activeTabLoadCanceller = finish;
        tabsApi.onUpdated.addListener(listener);
      });
    }

    function handleBulkKeydown(e) {
      const bulkCard = doc?.getElementById('card-bulk-progress');
      if (!bulkCard || bulkCard.style.display === 'none') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelBulkExtract();
        return;
      }
      if (e.key === 'Tab') {
        helpers?.trapFocusTab?.(bulkCard, e, doc);
      }
    }

    function showBulkProgress(page, maxPages, statusText) {
      if (!doc) return;
      const panes = doc.getElementById('tab-panes');
      const cardReview = doc.getElementById('card-review');
      const bulkCard = doc.getElementById('card-bulk-progress');
      const bulkBar = doc.getElementById('bulk-bar');
      const bulkStatus = doc.getElementById('bulk-status');

      const wasHidden = !bulkCard || bulkCard.style.display === 'none';
      if (wasHidden) {
        bulkTriggerEl = doc.activeElement || null;
      }
      if (panes) panes.style.display = 'none';
      if (cardReview) cardReview.style.display = 'none';
      if (bulkCard) bulkCard.style.display = '';
      const pct = maxPages > 0 ? Math.round(((page - 1) / maxPages) * 100) : 0;
      if (bulkBar) bulkBar.style.width = `${pct}%`;
      if (bulkStatus) bulkStatus.textContent = statusText;
      if (wasHidden && bulkCard) {
        doc.addEventListener('keydown', handleBulkKeydown);
        doc.getElementById('bulk-cancel-btn')?.focus?.();
      }
    }

    function hideBulkProgress() {
      if (!doc) return;
      const bulkCard = doc.getElementById('card-bulk-progress');
      const panes = doc.getElementById('tab-panes');
      if (bulkCard) bulkCard.style.display = 'none';
      if (panes) panes.style.display = '';
      doc.removeEventListener('keydown', handleBulkKeydown);
      const trigger = bulkTriggerEl;
      bulkTriggerEl = null;
      if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
        trigger.focus();
      }
    }

    function cancelBulkExtract() {
      bulkCancelRequested = true;
      if (typeof activeTabLoadCanceller === 'function') {
        activeTabLoadCanceller();
      }
    }

    async function handleBulkExtract() {
      const snap = state.getState();
      const pattern = snap.matchedPattern;
      const tabId = snap.activeTab?.id;
      if (!pattern || !tabId) return;
      bulkCancelRequested = false;

      const [queriedTab] = await helpers.queryActiveTab(tabsApi);
      const initialTab = queriedTab || snap.activeTab;
      if (!initialTab) return;

      const bulkBtn = doc?.getElementById('bulk-extract-btn');
      if (bulkBtn) bulkBtn.disabled = true;

      const maxPages = pattern.pagination?.max_pages ?? 10;
      const allGames = [];
      const seenNames = new Set();
      let page = 1;

      showBulkProgress(page, maxPages, t('popupScanPageProgress', [String(page)], `Page ${page}…`));

      try {
        while (page <= maxPages && !bulkCancelRequested) {
          const response = await sendContentScriptMessage(tabId, {
            action: 'extractGames',
            pattern,
          });
          if (bulkCancelRequested) break;
          if (!response || response.error || !response.success) break;

          for (const g of response.games || []) {
            const key = norm(g.name);
            if (!seenNames.has(key)) {
              seenNames.add(key);
              allGames.push(g);
            }
          }

          showBulkProgress(
            page,
            maxPages,
            t(
              'popupScanPageFound',
              [String(page), String(allGames.length)],
              `Page ${page} — ${allGames.length} game${allGames.length === 1 ? '' : 's'} found`
            )
          );

          if (bulkCancelRequested) break;

          const nextUrl = await findNextPageUrlInTab(tabId, pattern);
          if (!nextUrl || bulkCancelRequested) break;

          page++;
          if (page > maxPages) break;

          const loadPromise = waitForTabLoad(tabId);
          if (tabsApi && typeof tabsApi.update === 'function') {
            await tabsApi.update(tabId, { url: nextUrl });
          }
          await loadPromise;

          if (bulkCancelRequested) break;

          showBulkProgress(
            page,
            maxPages,
            t('popupScanPageProgress', [String(page)], `Page ${page}…`)
          );
        }
      } catch (err) {
        console.error('Bulk extract error:', err);
      }

      if (bulkBtn) bulkBtn.disabled = false;
      hideBulkProgress();

      if (allGames.length === 0) {
        showToast(t('popupScanNoGames', [], 'No games found across pages'), 'error');
        return;
      }

      reviewTab = initialTab;
      reviewGames = allGames;
      reviewDomain = snap.domain;
      await showReviewPanel(allGames, { tab: initialTab, domain: snap.domain });
    }

    function updateStatsDisplay(stats) {
      const el = doc?.getElementById('shop-last-extraction');
      if (!el) return;
      if (stats?.lastExtraction && typeof stats.lastExtraction.count === 'number') {
        const { count, domain } = stats.lastExtraction;
        const unknownLabel = t('popupStatsUnknown', [], 'unknown');
        el.textContent = t(
          'popupStatsLast',
          [String(count), domain || unknownLabel],
          `Last extraction: ${count} from ${domain || unknownLabel}`
        );
        el.style.display = '';
      } else {
        el.style.display = 'none';
      }
    }

    async function loadStats() {
      const response = await helpers.sendRuntimeMessage(runtimeApi, { action: 'getStats' });
      if (response && response.success && response.stats) {
        updateStatsDisplay(response.stats);
      }
    }

    async function countGames(tabId, pattern) {
      if (!tabId || !pattern) return 0;
      try {
        const response = await sendContentScriptMessage(tabId, { action: 'countGames', pattern });
        const count = response?.count;
        if (count > 0) {
          const btn = doc?.getElementById('extract-btn');
          if (btn) {
            btn.textContent = t('popupExtractCount', [String(count)], `Extract (${count})`);
          }
        }
        return count || 0;
      } catch (_e) {
        return 0;
      }
    }

    async function extractPageNames(tabId, pattern) {
      try {
        const response = await sendContentScriptMessage(tabId, {
          action: 'extractPageNames',
          pattern,
        });
        return Array.isArray(response?.names) ? response.names : [];
      } catch (_e) {
        return [];
      }
    }

    async function loadPopupWishlistMatches(tabId, pattern) {
      if (!tabId || !pattern) return 0;
      try {
        const [wlRes, pageNames] = await Promise.all([
          helpers.sendRuntimeMessage(runtimeApi, { action: 'getWishlist' }),
          extractPageNames(tabId, pattern),
        ]);

        const wishlist = wlRes && wlRes.wishlist;
        if (!wishlist || wishlist.length === 0 || !pageNames || pageNames.length === 0) return 0;

        const wishlistNorms = new Set(wishlist.map((item) => norm(item.title)));
        const matchCount = pageNames.filter((name) => wishlistNorms.has(norm(name))).length;
        if (matchCount < 1) return 0;

        const el = doc?.getElementById('shop-wishlist-count');
        if (!el) return matchCount;
        const key = matchCount === 1 ? 'popupShopWishlistSingular' : 'popupShopWishlistPlural';
        const fallback =
          matchCount === 1
            ? '1 game on your wishlist here'
            : `${matchCount} games on your wishlist here`;
        el.textContent = t(key, [String(matchCount)], fallback);
        el.style.display = '';
        return matchCount;
      } catch (_e) {
        return 0;
      }
    }

    function syncFromState(snap) {
      if (!doc || !snap) return;
      const stripShop = doc.getElementById('strip-shop');
      const shopNameEl = doc.getElementById('ctx-shop-name');
      const stripSub = doc.getElementById('strip-shop-sub');
      const extractBtn = doc.getElementById('extract-btn');
      const browseLink = doc.getElementById('strip-shop-browse-link');
      const bulkBtn = doc.getElementById('bulk-extract-btn');

      if (snap.siteContext === 'shop' && snap.matchedPattern) {
        const pattern = snap.matchedPattern;
        if (stripShop) stripShop.classList.add('active');
        if (shopNameEl) shopNameEl.textContent = pattern.name || '';
        if (stripSub && pattern.name) {
          stripSub.removeAttribute('data-i18n');
          stripSub.textContent = pattern.name;
        }
        if (extractBtn) {
          extractBtn.disabled = false;
          extractBtn.style.display = '';
        }
        if (browseLink) browseLink.style.display = 'none';
        const hasPagination = pattern.data_source !== 'next_data';
        if (bulkBtn) {
          bulkBtn.style.display = hasPagination ? '' : 'none';
          bulkBtn.disabled = !hasPagination;
        }

        const tabId = snap.activeTab?.id;
        const nextCountKey = `${tabId || ''}:${pattern.name || ''}`;
        if (tabId && countedKey !== nextCountKey) {
          countedKey = nextCountKey;
          countGames(tabId, pattern);
        }

        if (snap.user && tabId) {
          const userKey = snap.user.id || snap.user.username || 'authed';
          const nextMatchKey = `${userKey}:${nextCountKey}`;
          if (wishlistMatchesKey !== nextMatchKey) {
            wishlistMatchesKey = nextMatchKey;
            loadPopupWishlistMatches(tabId, pattern);
          }
        }
      } else {
        if (stripShop) stripShop.classList.remove('active');
        if (stripSub) {
          stripSub.setAttribute('data-i18n', 'popupShopScannerIdleSub');
          stripSub.textContent = t(
            'popupShopScannerIdleSub',
            null,
            'Visit a supported shop to activate'
          );
        }
        if (extractBtn) {
          extractBtn.disabled = true;
          extractBtn.style.display = 'none';
        }
        if (browseLink) browseLink.style.display = '';
        if (bulkBtn) {
          bulkBtn.style.display = 'none';
          bulkBtn.disabled = true;
        }
      }
    }

    function init() {
      if (initialized) return;
      initialized = true;
      if (doc) {
        bind(doc.getElementById('extract-btn'), 'click', handleExtract);
        bind(doc.getElementById('bulk-extract-btn'), 'click', handleBulkExtract);
        bind(doc.getElementById('bulk-cancel-btn'), 'click', cancelBulkExtract);
        bind(doc.getElementById('review-back'), 'click', hideReviewPanel);
        bind(doc.getElementById('review-cancel'), 'click', hideReviewPanel);
        bind(doc.getElementById('review-confirm'), 'click', confirmExtract);
        bind(doc.getElementById('review-select-all'), 'click', () => {
          doc.querySelectorAll('.review-game-cb').forEach((cb) => {
            cb.checked = true;
          });
          updateReviewCount();
        });
        bind(doc.getElementById('review-deselect-all'), 'click', () => {
          doc.querySelectorAll('.review-game-cb').forEach((cb) => {
            cb.checked = false;
          });
          updateReviewCount();
        });
        bind(doc.getElementById('review-select-new'), 'click', () => {
          doc.querySelectorAll('.review-game-cb').forEach((cb) => {
            cb.checked = cb.closest('.review-game-row')?.dataset.status === 'new';
          });
          updateReviewCount();
        });
      }

      if (state && typeof state.subscribe === 'function') {
        unsubscribe = state.subscribe(syncFromState);
        syncFromState(state.getState());
      }

      loadStats();
    }

    function destroy() {
      cancelBulkExtract();
      doc?.removeEventListener('keydown', handleReviewKeydown);
      doc?.removeEventListener('keydown', handleBulkKeydown);
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      for (const { el, event, handler } of boundHandlers) {
        el.removeEventListener(event, handler);
      }
      boundHandlers.length = 0;
      initialized = false;
    }

    return {
      init,
      destroy,
      handleExtract,
      handleBulkExtract,
      cancelBulkExtract,
      showReviewPanel,
      hideReviewPanel,
      confirmExtract,
      updateReviewCount,
      countGames,
      loadStats,
      loadPopupWishlistMatches,
      updateStatsDisplay,
    };
  }

  root.createShopExtractionWorkflow = createShopExtractionWorkflow;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createShopExtractionWorkflow };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
