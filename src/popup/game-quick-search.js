// Boardgame Quick-Search, Collection Chips, Keyboard Navigation & Detail Card (BGM-1487).
// Loaded via <script src="game-quick-search.js"> in popup.html and CommonJS require() in Jest.
(function (root) {
  const COLLECTION_TYPES = [
    { key: 'own', i18nKey: 'popupCollTypeOwn' },
    { key: 'played', i18nKey: 'popupCollTypePlayed' },
    { key: 'wishlist', i18nKey: 'popupCollTypeWishlist' },
    { key: 'wanttoplay', i18nKey: 'popupCollTypeWantToPlay' },
    { key: 'wanttolearn', i18nKey: 'popupCollTypeWantToLearn' },
    { key: 'canteach', i18nKey: 'popupCollTypeCanTeach' },
  ];

  const WISHLIST_DEBOUNCE_MS = 250;
  const WISHLIST_MIN_QUERY = 2;
  const WISHLIST_PAGE_SIZE = 4;

  function resolveHelpers() {
    if (root.BgmPopupHelpers) return root.BgmPopupHelpers;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('./popup-state.js').BgmPopupHelpers;
    }
    return null;
  }

  function resolveRatingHelpers(custom) {
    if (custom) return custom;
    if (
      typeof pickDisplayRating === 'function' &&
      typeof ratingTier === 'function' &&
      typeof ratingFillPercent === 'function' &&
      typeof formatVoteCount === 'function'
    ) {
      return { pickDisplayRating, ratingTier, ratingFillPercent, formatVoteCount };
    }
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('../lib/rating.js');
    }
    return {
      pickDisplayRating: (g) => (g?.display_rating != null ? Number(g.display_rating) : null),
      ratingTier: () => '',
      ratingFillPercent: (r) => Math.max(0, Math.min(100, Math.round(r * 20))),
      formatVoteCount: (n) => (n ? String(n) : ''),
    };
  }

  function createGameQuickSearchWorkflow({
    state,
    bgmClient = typeof BgmClient !== 'undefined' ? BgmClient : null,
    ratingHelpers,
    doc = typeof document !== 'undefined' ? document : null,
    chromeApi = typeof chrome !== 'undefined' ? chrome : null,
    switchTab = () => {},
  } = {}) {
    const helpers = resolveHelpers();
    const ratings = resolveRatingHelpers(ratingHelpers);
    const tabsApi = chromeApi?.tabs || null;
    const storageLocal = chromeApi?.storage?.local || null;
    const storageSession = chromeApi?.storage?.session || null;

    let initialized = false;
    let unsubscribe = null;
    const boundHandlers = [];

    let searchTimer = null;
    let searchAbort = null;
    let wishlistCount = null;
    let allResults = [];
    let currentPage = 0;
    let highlightIndex = -1;
    let pageGames = [];
    let activeDetailGame = null;
    let detailRequestSeq = 0;
    let loadedForUserKey = null;
    let prefilledBggKey = null;

    function t(key, substitutions, fallback = '') {
      return helpers.translateMessage(chromeApi, key, substitutions, fallback);
    }

    function bind(el, event, handler) {
      if (!el) return;
      el.addEventListener(event, handler);
      boundHandlers.push({ el, event, handler });
    }

    function createTab(url) {
      if (tabsApi && typeof tabsApi.create === 'function') {
        tabsApi.create({ url });
      }
    }

    function getSelectedTypes() {
      return state.getSelectedTypes();
    }

    function getTypeLabel(typeKey) {
      const type = COLLECTION_TYPES.find((item) => item.key === typeKey);
      return type ? t(type.i18nKey, [], typeKey) : typeKey;
    }

    function getAddButtonLabel() {
      return `+ ${getSelectedTypes().map(getTypeLabel).join(' · ')}`;
    }

    function syncChipReadout() {
      const readout = doc?.getElementById('col-chips-readout');
      if (readout) {
        readout.textContent = getSelectedTypes().map(getTypeLabel).join(' · ');
      }
    }

    function renderWishlistCount() {
      const el = doc?.getElementById('wishlist-count');
      if (!el) return;
      const selected = getSelectedTypes();
      if (wishlistCount === null || !selected.includes('wishlist')) {
        el.textContent = '';
      } else if (wishlistCount === 1) {
        el.textContent = t('popupWishlistCountSingular', [], '1 game in wishlist');
      } else {
        el.textContent = t(
          'popupWishlistCountPlural',
          [String(wishlistCount)],
          `${wishlistCount} games in wishlist`
        );
      }
    }

    function renderChips() {
      const container = doc?.getElementById('col-chips');
      if (!container) return;
      const selected = getSelectedTypes();
      container.textContent = '';
      for (const type of COLLECTION_TYPES) {
        const isActive = selected.includes(type.key);
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = `col-chip${isActive ? ' active' : ''}`;
        btn.setAttribute('aria-pressed', String(isActive));
        btn.dataset.typeKey = type.key;
        // Plain label only — active checkmark is rendered via CSS ::before (BGM-776).
        btn.textContent = t(type.i18nKey, [], type.key);
        btn.addEventListener('click', () => toggleChip(type.key));
        container.appendChild(btn);
      }
    }

    function toggleChip(typeKey) {
      const current = getSelectedTypes();
      const isActive = current.includes(typeKey);
      if (isActive && current.length === 1) return; // keep at least one selected

      const next = isActive ? current.filter((k) => k !== typeKey) : [...current, typeKey];
      state.setSelectedTypes(next);
      helpers.storageSet(storageLocal, { selectedCollectionTypes: next });
      renderChips();
      syncChipReadout();
      renderWishlistCount();
      if (doc) {
        const label = getAddButtonLabel();
        doc.querySelectorAll('.wl-btn-add').forEach((btn) => {
          btn.textContent = label;
          btn.title = label;
        });
      }
    }

    async function loadWishlistCount() {
      try {
        const response = await bgmClient.request('/api/collections/me');
        if (!response.ok) return;
        const data = await response.json();
        const list = (data && data.collections && data.collections.wishlist) || [];
        wishlistCount = list.length;
        renderWishlistCount();
      } catch (error) {
        console.warn('Failed to load wishlist count:', error);
      }
    }

    async function setupWishlistForUser(user) {
      const link = doc?.getElementById('wishlist-link');
      if (link && user?.username) {
        link.href = bgmClient.bgmUrl(
          `/collections/${encodeURIComponent(user.username)}`,
          'collection-view-all'
        );
      }

      const data = await helpers.storageGet(storageLocal, 'selectedCollectionTypes');
      if (Array.isArray(data.selectedCollectionTypes) && data.selectedCollectionTypes.length > 0) {
        state.setSelectedTypes(data.selectedCollectionTypes);
      }
      renderChips();
      syncChipReadout();
      await loadWishlistCount();
    }

    function clearWishlistResults() {
      allResults = [];
      currentPage = 0;
      pageGames = [];
      highlightIndex = -1;
      if (!doc) return;
      const resultsEl = doc.getElementById('wishlist-results');
      const loadingEl = doc.getElementById('wl-loading');
      const paginationEl = doc.getElementById('wl-pagination');
      if (resultsEl) resultsEl.textContent = '';
      if (loadingEl) loadingEl.style.display = 'none';
      if (paginationEl) paginationEl.style.display = 'none';
    }

    function renderWishlistError(text) {
      allResults = [];
      currentPage = 0;
      pageGames = [];
      highlightIndex = -1;
      if (!doc) return;
      const paginationEl = doc.getElementById('wl-pagination');
      const container = doc.getElementById('wishlist-results');
      if (paginationEl) paginationEl.style.display = 'none';
      if (!container) return;
      container.textContent = '';
      const err = doc.createElement('div');
      err.className = 'wl-error';
      err.textContent = text;
      container.appendChild(err);
    }

    async function addToCollection(game, btn) {
      btn.disabled = true;
      const typesToAdd = getSelectedTypes();
      try {
        const results = await Promise.all(
          typesToAdd.map((type) =>
            bgmClient.setCollectionType(game.id, type, true).catch(() => ({}))
          )
        );
        const addedTypes = typesToAdd.filter((_, i) => results[i]?.added);
        if (!addedTypes.length) {
          btn.disabled = false;
          btn.textContent = t('popupWishlistTryAgain', [], 'Try again');
          return;
        }
        const marker = doc.createElement('span');
        marker.className = 'wl-btn-added';
        marker.textContent = `✓ ${addedTypes.map(getTypeLabel).join(' · ')}`;
        marker.title = marker.textContent;
        btn.replaceWith(marker);
        if (addedTypes.includes('wishlist') && wishlistCount !== null) {
          wishlistCount += 1;
          renderWishlistCount();
        }
      } catch (error) {
        console.warn('Add to collection failed:', error);
        btn.disabled = false;
        btn.textContent = t('popupWishlistTryAgain', [], 'Try again');
      }
    }

    function buildWishlistRow(game) {
      const row = doc.createElement('div');
      row.className = 'wl-result';

      const link = doc.createElement('a');
      link.className = 'wl-game-link';
      link.href = '#';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        renderGameDetail(game);
      });

      let thumb;
      if (game.image_url) {
        thumb = doc.createElement('img');
        thumb.className = 'wl-thumb';
        thumb.alt = '';
        thumb.src = game.image_url;
        thumb.onerror = () => {
          const placeholder = doc.createElement('div');
          placeholder.className = 'wl-thumb';
          placeholder.setAttribute('aria-hidden', 'true');
          thumb.replaceWith(placeholder);
        };
      } else {
        thumb = doc.createElement('div');
        thumb.className = 'wl-thumb';
        thumb.setAttribute('aria-hidden', 'true');
      }

      const info = doc.createElement('div');
      info.className = 'wl-info';
      const name = doc.createElement('div');
      name.className = 'wl-name';
      name.textContent = game.name;
      const year = doc.createElement('div');
      year.className = 'wl-year';
      if (game.year_published) year.textContent = String(game.year_published);
      info.append(name, year);
      link.append(thumb, info);

      const zone = doc.createElement('div');
      zone.className = 'wl-add-zone';
      const btn = doc.createElement('button');
      btn.className = 'wl-btn-add';
      btn.type = 'button';
      const label = getAddButtonLabel();
      btn.textContent = label;
      btn.title = label;
      btn.addEventListener('click', () => addToCollection(game, btn));
      zone.appendChild(btn);

      row.append(link, zone);
      return row;
    }

    function renderWishlistPage() {
      if (!doc) return;
      const container = doc.getElementById('wishlist-results');
      const pagination = doc.getElementById('wl-pagination');
      if (!container) return;
      container.textContent = '';

      if (!allResults.length) {
        const empty = doc.createElement('div');
        empty.className = 'wl-empty';
        empty.textContent = t('popupWishlistNoGames', [], 'No games found');
        container.appendChild(empty);
        if (pagination) pagination.style.display = 'none';
        pageGames = [];
        highlightIndex = -1;
        return;
      }

      const totalPages = Math.ceil(allResults.length / WISHLIST_PAGE_SIZE);
      const start = currentPage * WISHLIST_PAGE_SIZE;
      const slice = allResults.slice(start, start + WISHLIST_PAGE_SIZE);
      pageGames = slice;
      highlightIndex = -1;

      for (const game of slice) {
        container.appendChild(buildWishlistRow(game));
      }

      if (!pagination) return;
      if (totalPages > 1) {
        pagination.style.display = '';
        const pageInfo = doc.getElementById('wl-page-info');
        const prevBtn = doc.getElementById('wl-prev');
        const nextBtn = doc.getElementById('wl-next');
        if (pageInfo) pageInfo.textContent = `${currentPage + 1} / ${totalPages}`;
        if (prevBtn) prevBtn.disabled = currentPage === 0;
        if (nextBtn) nextBtn.disabled = currentPage >= totalPages - 1;
      } else {
        pagination.style.display = 'none';
      }
    }

    function renderWishlistResults(games) {
      allResults = Array.isArray(games) ? games : [];
      currentPage = 0;
      const snap = state.getState();
      if (snap.bggGameAutoSelect) {
        state.setSiteContext({ bggGameAutoSelect: false });
        if (allResults.length > 0) {
          pageGames = allResults.slice(0, WISHLIST_PAGE_SIZE);
          highlightIndex = 0;
          renderGameDetail(allResults[0]);
          return;
        }
      }
      renderWishlistPage();
    }

    async function searchWishlistGames(query) {
      const controller = new AbortController();
      searchAbort = controller;
      const loadingEl = doc?.getElementById('wl-loading');
      try {
        const response = await bgmClient.request(
          `/api/games/search?q=${encodeURIComponent(query)}`,
          {
            signal: controller.signal,
          }
        );
        if (controller !== searchAbort) return;
        if (loadingEl) loadingEl.style.display = 'none';
        if (response.status === 404) {
          renderWishlistResults([]);
          return;
        }
        if (!response.ok) {
          renderWishlistError(t('popupWishlistSearchError', [], 'Search failed'));
          return;
        }
        const data = await response.json();
        if (controller !== searchAbort) return;
        renderWishlistResults(data.games || []);
      } catch (error) {
        if (error?.name === 'AbortError') {
          if (controller === searchAbort && !searchTimer && loadingEl) {
            loadingEl.style.display = 'none';
          }
          return;
        }
        if (loadingEl) loadingEl.style.display = 'none';
        console.warn('Wishlist search failed:', error);
        renderWishlistError(t('popupWishlistSearchError', [], 'Search failed'));
      }
    }

    function renderGameSpecs(game) {
      const wrap = doc?.getElementById('gd-specs');
      if (!wrap) return;
      const parts = [];

      const minP = Number(game.min_players) || null;
      const maxP = Number(game.max_players) || null;
      if (minP || maxP) {
        const range = minP && maxP && minP !== maxP ? `${minP}–${maxP}` : String(minP || maxP);
        parts.push(`${range} ${t('popupGdPlayers', [], 'players')}`);
      }

      const playing = Number(game.playing_time) || null;
      if (playing) parts.push(`${playing} ${t('popupGdMinutes', [], 'min')}`);

      const weight = Number(game.weight_average ?? game.weight);
      if (weight) {
        parts.push(`${t('popupGdWeightLabel', [], 'weight')} ${weight.toFixed(1)}`);
      }

      if (parts.length === 0) {
        wrap.style.display = 'none';
        wrap.textContent = '';
        return;
      }

      wrap.style.display = '';
      wrap.textContent = '';
      parts.forEach((text, idx) => {
        if (idx > 0) {
          const sep = doc.createElement('span');
          sep.className = 'gd-specs-sep';
          sep.textContent = ' · ';
          wrap.appendChild(sep);
        }
        const span = doc.createElement('span');
        span.textContent = text;
        wrap.appendChild(span);
      });
    }

    function renderGameStats(game, gameUrl, reqSeq) {
      const wrap = doc?.getElementById('gd-stats');
      const row = doc?.getElementById('gd-stats-row');
      const link = doc?.getElementById('gd-stats-link');
      if (!wrap || !row || !link) return;

      wrap.style.display = '';
      row.classList.remove('is-blurred', 'is-empty');
      row.textContent = '';

      const setLink = (textKey, fallback, href) => {
        link.textContent = t(textKey, [], fallback);
        link.href = href;
        link.onclick = (e) => {
          e.preventDefault();
          createTab(href);
        };
      };

      const renderRow = (segments, opts = {}) => {
        if (opts.blurred) row.classList.add('is-blurred');
        if (opts.empty) row.classList.add('is-empty');
        segments.forEach((seg, idx) => {
          if (idx > 0) {
            const sep = doc.createElement('span');
            sep.className = 'gd-stats-sep';
            sep.textContent = ' · ';
            row.appendChild(sep);
          }
          const span = doc.createElement('span');
          span.textContent = seg;
          row.appendChild(span);
        });
      };

      if (!state.getUser()) {
        renderRow([`42 ${t('popupGdPlays', [], 'plays')}`, `68% ${t('popupGdWins', [], 'wins')}`], {
          blurred: true,
        });
        setLink('popupGdSignInCta', 'Sign in to track yours →', bgmClient.bgmUrl('/auth/login'));
        return;
      }

      setLink('popupGdHistoryCta', 'See full history →', gameUrl);

      bgmClient
        .request(`/api/games/${encodeURIComponent(game.slug)}/my-stats`)
        .then((res) => (res.ok ? res.json() : null))
        .then((stats) => {
          if (reqSeq !== detailRequestSeq) return;
          row.textContent = '';
          row.classList.remove('is-blurred', 'is-empty');
          if (!stats || !stats.plays) {
            renderRow([t('popupGdNoPlays', [], 'No plays logged yet')], { empty: true });
            setLink('popupGdLogPlayCta', 'Log your first play →', gameUrl);
            return;
          }
          const segments = [`${stats.plays} ${t('popupGdPlays', [], 'plays')}`];
          if (typeof stats.win_rate === 'number') {
            segments.push(`${stats.win_rate}% ${t('popupGdWins', [], 'wins')}`);
          }
          renderRow(segments);
        })
        .catch(() => {
          if (reqSeq !== detailRequestSeq) return;
          row.textContent = '';
          renderRow([t('popupGdNoPlays', [], 'No plays logged yet')], { empty: true });
          setLink('popupGdLogPlayCta', 'Log your first play →', gameUrl);
        });
    }

    async function renderDetailPills(game, reqSeq) {
      const pillsContainer = doc?.getElementById('gd-pills');
      if (!pillsContainer) return;
      pillsContainer.textContent = '';

      if (!state.getUser()) {
        pillsContainer.style.display = 'none';
        return;
      }
      pillsContainer.style.display = '';

      let activeTypes = new Set();
      try {
        const res = await bgmClient.request(`/api/collections/${encodeURIComponent(game.id)}`);
        if (res.ok) {
          const data = await res.json();
          activeTypes = new Set(data.collection_types || []);
        }
      } catch (_e) {
        // no-op — pills start unchecked
      }

      if (reqSeq !== detailRequestSeq) return;
      pillsContainer.textContent = '';

      for (const ct of COLLECTION_TYPES) {
        const pill = doc.createElement('button');
        const isTypeActive = activeTypes.has(ct.key);
        pill.type = 'button';
        pill.className = `gd-pill${isTypeActive ? ' active' : ''}`;
        pill.setAttribute('aria-pressed', String(isTypeActive));
        pill.dataset.typeKey = ct.key;
        pill.textContent = t(ct.i18nKey, [], ct.key);
        pill.addEventListener('click', async () => {
          pill.disabled = true;
          const isActive = pill.classList.contains('active');
          try {
            await bgmClient.setCollectionType(game.id, ct.key, !isActive);
            const nextState = !isActive;
            pill.classList.toggle('active', nextState);
            pill.setAttribute('aria-pressed', String(nextState));
          } catch (_e) {
            // no-op
          } finally {
            pill.disabled = false;
          }
        });
        pillsContainer.appendChild(pill);
      }
    }

    async function renderGameDetail(game, { preserveFocus = false } = {}) {
      if (!doc || !game) return;
      const reqSeq = ++detailRequestSeq;
      activeDetailGame = game;

      const searchView = doc.getElementById('wl-search-view');
      const footer = doc.getElementById('wl-footer');
      const card = doc.getElementById('gd-card');
      if (searchView) searchView.style.display = 'none';
      if (footer) footer.style.display = 'none';
      if (card) card.style.display = '';

      // Nav arrows
      const total = pageGames.length;
      const idx = highlightIndex >= 0 ? highlightIndex : 0;
      const nav = doc.getElementById('gd-nav');
      if (nav) nav.style.display = total > 1 ? '' : 'none';
      const navPos = doc.getElementById('gd-nav-pos');
      if (navPos) navPos.textContent = `${idx + 1} / ${total}`;
      const prevBtn = doc.getElementById('gd-prev');
      if (prevBtn) prevBtn.disabled = idx <= 0;
      const nextBtn = doc.getElementById('gd-next');
      if (nextBtn) nextBtn.disabled = idx >= total - 1;

      // Cover image
      const cover = doc.getElementById('gd-cover');
      if (cover) {
        if (game.image_url_large || game.image_url) {
          cover.src = game.image_url_large || game.image_url;
          cover.style.display = '';
        } else {
          cover.style.display = 'none';
        }
      }

      // Name + year/designer line
      const gdName = doc.getElementById('gd-name');
      if (gdName) gdName.textContent = game.name;
      const yearLine = doc.getElementById('gd-year-line');
      if (yearLine) {
        const yearText = game.year_published ? String(game.year_published) : '';
        const designer = (game.designers && game.designers[0]) || game.designer || '';
        yearLine.textContent = [yearText, designer].filter(Boolean).join(' · ');
      }

      renderGameSpecs(game);

      const ratingWrap = doc.getElementById('gd-rating');
      const noRatingWrap = doc.getElementById('gd-no-rating');
      const gameUrl = bgmClient.gameUrl(game.slug, 'game-detail-card');
      const r = ratings.pickDisplayRating(game);
      if (r != null) {
        const valEl = doc.getElementById('gd-rating-val');
        const fillEl = doc.getElementById('gd-rating-stars-fill');
        const starsEl = doc.getElementById('gd-rating-stars');
        const tierEl = doc.getElementById('gd-rating-tier');
        if (valEl) valEl.textContent = r.toFixed(1);
        if (fillEl) fillEl.style.width = `${ratings.ratingFillPercent(r)}%`;
        if (starsEl) {
          starsEl.setAttribute(
            'aria-label',
            t('cardOutOf5', [r.toFixed(1)], `${r.toFixed(1)} out of 5`)
          );
        }
        const votesLabel = ratings.formatVoteCount(game.users_rated);
        if (tierEl) {
          const votesSuffix = votesLabel
            ? t('cardVotes', [votesLabel], ` · ${votesLabel} votes`)
            : '';
          tierEl.textContent = ratings.ratingTier(r) + votesSuffix;
        }
        if (ratingWrap) ratingWrap.style.display = '';
        if (noRatingWrap) noRatingWrap.style.display = 'none';
      } else {
        if (ratingWrap) ratingWrap.style.display = 'none';
        const rateLink = doc.getElementById('gd-rate-link');
        if (rateLink) {
          rateLink.href = gameUrl;
          rateLink.onclick = (e) => {
            e.preventDefault();
            createTab(gameUrl);
          };
        }
        if (noRatingWrap) noRatingWrap.style.display = '';
      }

      renderGameStats(game, gameUrl, reqSeq);

      const cta = doc.getElementById('gd-cta');
      if (cta) {
        cta.href = gameUrl;
        cta.onclick = (e) => {
          e.preventDefault();
          createTab(gameUrl);
        };
      }

      if (!preserveFocus) {
        const firstFocus =
          doc.getElementById('gd-back') || helpers?.getFocusableElements?.(card)?.[0];
        firstFocus?.focus?.();
      }

      await renderDetailPills(game, reqSeq);
    }

    function hideGameDetail() {
      activeDetailGame = null;
      detailRequestSeq += 1;
      if (!doc) return;
      const card = doc.getElementById('gd-card');
      const searchView = doc.getElementById('wl-search-view');
      const footer = doc.getElementById('wl-footer');
      const wasInsideCard = card && card.contains(doc.activeElement);
      if (card) card.style.display = 'none';
      if (searchView) searchView.style.display = '';
      if (footer && state.getUser()) footer.style.display = '';
      if (wasInsideCard) doc.getElementById('wishlist-input')?.focus?.();
    }

    function setWishlistHighlight(index, rows) {
      rows.forEach((r) => r.classList.remove('wl-result--highlighted'));
      highlightIndex = index;
      rows[index].classList.add('wl-result--highlighted');
      rows[index].scrollIntoView?.({ block: 'nearest' });
    }

    function navigateGameDetail(delta) {
      const total = pageGames.length;
      if (total === 0) return;
      const newIdx = Math.max(0, Math.min(total - 1, highlightIndex + delta));
      if (newIdx === highlightIndex) return;
      const rows = doc ? [...doc.querySelectorAll('#wishlist-results .wl-result')] : [];
      if (rows[newIdx]) {
        setWishlistHighlight(newIdx, rows);
      } else {
        highlightIndex = newIdx;
      }
      const game = pageGames[newIdx];
      if (game) renderGameDetail(game);
    }

    function handleWishlistInput(event) {
      if (!doc) return;
      const gdCard = doc.getElementById('gd-card');
      if (gdCard && gdCard.style.display !== 'none') hideGameDetail();

      const query = (
        event?.target?.value ??
        doc.getElementById('wishlist-input')?.value ??
        ''
      ).trim();
      clearTimeout(searchTimer);
      searchTimer = null;
      if (searchAbort) {
        searchAbort.abort();
        searchAbort = null;
      }
      const loadingEl = doc.getElementById('wl-loading');
      if (query.length < WISHLIST_MIN_QUERY) {
        clearWishlistResults();
        if (loadingEl) loadingEl.style.display = 'none';
        return;
      }
      if (loadingEl) loadingEl.style.display = '';
      const resultsEl = doc.getElementById('wishlist-results');
      if (resultsEl) resultsEl.textContent = '';
      searchTimer = setTimeout(() => {
        searchTimer = null;
        searchWishlistGames(query);
      }, WISHLIST_DEBOUNCE_MS);
    }

    function handleWishlistKeydown(e) {
      if (!doc) return;
      const card = doc.getElementById('gd-card');

      // Card is open: Escape closes, arrow keys navigate prev/next
      if (card && card.style.display !== 'none') {
        if (e.key === 'Escape') {
          e.preventDefault();
          hideGameDetail();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          navigateGameDetail(-1);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          navigateGameDetail(1);
        }
        return;
      }

      const rows = [...doc.querySelectorAll('#wishlist-results .wl-result')];
      if (!rows.length) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setWishlistHighlight(Math.min(highlightIndex + 1, rows.length - 1), rows);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setWishlistHighlight(Math.max(highlightIndex - 1, 0), rows);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const idx = highlightIndex >= 0 ? highlightIndex : 0;
        const game = pageGames[idx];
        if (game) renderGameDetail(game);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        const input = doc.getElementById('wishlist-input');
        if (input) input.value = '';
        clearWishlistResults();
      }
    }

    function dispatchInputEvent(input) {
      if (!input) return;
      const EventCtor = doc?.defaultView?.Event || Event;
      input.dispatchEvent(new EventCtor('input'));
    }

    function syncAuthAndContextLayout(snap) {
      if (!doc || !snap) return;
      const cardLogin = doc.getElementById('card-login');
      const cardNeutral = doc.getElementById('card-neutral');
      const cardShop = doc.getElementById('card-shop');
      const chipsRow = doc.getElementById('col-chips-row');
      const chips = doc.getElementById('col-chips');
      const footer = doc.getElementById('wl-footer');
      const loginStrip = doc.getElementById('wl-login-strip');
      const gdCard = doc.getElementById('gd-card');
      const detailOpen = gdCard && gdCard.style.display !== 'none';

      if (cardLogin) cardLogin.style.display = 'none';
      if (cardNeutral) cardNeutral.style.display = 'none';
      if (cardShop) cardShop.style.display = 'none';

      if (!snap.user) {
        if (snap.siteContext === 'shop') {
          if (cardShop) cardShop.style.display = '';
        } else {
          if (cardNeutral) cardNeutral.style.display = '';
          if (chipsRow) chipsRow.style.display = 'none';
          if (chips) chips.style.display = 'none';
          if (footer) footer.style.display = 'none';
          if (loginStrip) loginStrip.style.display = '';
        }
      } else {
        if (cardNeutral) cardNeutral.style.display = '';
        if (chipsRow) chipsRow.style.display = '';
        if (chips) chips.style.display = '';
        if (footer) footer.style.display = detailOpen ? 'none' : '';
        if (loginStrip) loginStrip.style.display = 'none';
      }
    }

    function onStateChange(next, prev) {
      syncAuthAndContextLayout(next);

      if (next.user) {
        const userKey = String(next.user.id ?? next.user.username ?? 'authed');
        if (loadedForUserKey !== userKey) {
          loadedForUserKey = userKey;
          setupWishlistForUser(next.user);
        }
        if (activeDetailGame && (!prev || !prev.user)) {
          const gdCard = doc?.getElementById('gd-card');
          if (gdCard && gdCard.style.display !== 'none') {
            const reqSeq = ++detailRequestSeq;
            const gameUrl = bgmClient.gameUrl(activeDetailGame.slug, 'game-detail-card');
            renderGameStats(activeDetailGame, gameUrl, reqSeq);
            renderDetailPills(activeDetailGame, reqSeq);
          }
        }
      } else {
        loadedForUserKey = null;
      }

      if (next.siteContext === 'bgg-game' && next.bggGameName) {
        const bggKey = `${next.domain || ''}:${next.bggGameName}`;
        if (prefilledBggKey !== bggKey) {
          prefilledBggKey = bggKey;
          const input = doc?.getElementById('wishlist-input');
          if (input) {
            input.value = next.bggGameName;
            dispatchInputEvent(input);
          }
        }
      } else if (next.siteContext !== 'bgg-game') {
        prefilledBggKey = null;
      }
    }

    async function applyPendingPopupSearch() {
      if (!storageSession || typeof storageSession.get !== 'function') return;
      const { pendingPopupSearch } = await helpers.storageGet(storageSession, 'pendingPopupSearch');
      if (!pendingPopupSearch) return;
      if (typeof storageSession.remove === 'function') {
        await storageSession.remove('pendingPopupSearch');
      }
      switchTab('games');
      const input = doc?.getElementById('wishlist-input');
      if (input) {
        input.value = pendingPopupSearch;
        dispatchInputEvent(input);
      }
    }

    function init() {
      if (initialized) return;
      initialized = true;
      if (doc) {
        bind(doc.getElementById('wishlist-input'), 'input', handleWishlistInput);
        bind(doc.getElementById('wishlist-input'), 'keydown', handleWishlistKeydown);
        bind(doc.getElementById('gd-card'), 'keydown', (e) => {
          if (e.key === 'Tab') {
            helpers?.trapFocusTab?.(doc.getElementById('gd-card'), e, doc);
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            hideGameDetail();
            doc.getElementById('wishlist-input')?.focus?.();
          }
        });
        bind(doc.getElementById('wl-prev'), 'click', () => {
          if (currentPage > 0) {
            currentPage--;
            renderWishlistPage();
          }
        });
        bind(doc.getElementById('wl-next'), 'click', () => {
          const totalPages = Math.ceil(allResults.length / WISHLIST_PAGE_SIZE);
          if (currentPage < totalPages - 1) {
            currentPage++;
            renderWishlistPage();
          }
        });
        bind(doc.getElementById('gd-prev'), 'click', () => navigateGameDetail(-1));
        bind(doc.getElementById('gd-next'), 'click', () => navigateGameDetail(1));
      }

      if (state && typeof state.subscribe === 'function') {
        unsubscribe = state.subscribe(onStateChange);
        onStateChange(state.getState(), null);
      }
    }

    function destroy() {
      clearTimeout(searchTimer);
      searchTimer = null;
      if (searchAbort) {
        searchAbort.abort();
        searchAbort = null;
      }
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
      applyPendingPopupSearch,
      toggleChip,
      searchWishlistGames,
      renderGameDetail,
      hideGameDetail,
      navigateGameDetail,
      addToCollection,
      loadWishlistCount,
    };
  }

  root.COLLECTION_TYPES = COLLECTION_TYPES;
  root.createGameQuickSearchWorkflow = createGameQuickSearchWorkflow;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      COLLECTION_TYPES,
      WISHLIST_DEBOUNCE_MS,
      WISHLIST_MIN_QUERY,
      WISHLIST_PAGE_SIZE,
      createGameQuickSearchWorkflow,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
