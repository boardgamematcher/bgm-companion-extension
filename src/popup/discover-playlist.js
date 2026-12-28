// Direction A (Editorial Clean) workflows for Panel 1 (Discover), Panel 2 (Playlist),
// Panel 5 (In-popup Settings) & Panel 6 (Account / Avatar J) (BGM-1578).
// Loaded via <script src="discover-playlist.js"> in popup.html and CommonJS require() in Jest.
(function (root) {
  const SEARCH_DEBOUNCE_MS = 250;
  const SEARCH_MIN_QUERY = 2;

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

  function resolveRatingHelpers() {
    if (typeof pickDisplayRating === 'function' && typeof normalizeBgg === 'function') {
      return { pickDisplayRating, normalizeBgg };
    }
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('../lib/rating.js');
    }
    return {
      pickDisplayRating: (g) => {
        if (!g || g.display_rating == null) return null;
        const n = Number(g.display_rating);
        return n > 5 ? n / 2 : n;
      },
      normalizeBgg: (r) => (r > 5 ? r / 2 : r),
    };
  }

  const RECO_EXPLANATION_BUILDERS = {
    platform_top_fallback: {
      key: 'recoExplPlatformTopFallback',
      build: () => [[], 'Top rated on your platforms'],
    },
    imported_play_platform: {
      key: 'recoExplImportedPlayPlatform',
      build: (p) => [
        [p.platform || '', p.anchor || ''],
        `Based on your ${p.platform || ''} plays of ${p.anchor || ''}`,
      ],
    },
    imported_play: {
      key: 'recoExplImportedPlay',
      build: (p) => [[p.anchor || ''], `Based on your plays of ${p.anchor || ''}`],
    },
    interest_mechanics: {
      key: 'recoExplInterestMechanics',
      build: (p) => [
        [p.anchor || '', p.m1 || '', p.m2 || ''],
        `Based on your interest in ${p.anchor || ''} · ${p.m1 || ''} & ${p.m2 || ''}`,
      ],
    },
    interest_mechanic_depth: {
      key: 'recoExplInterestMechanicDepth',
      build: (p) => [
        [p.anchor || '', p.m1 || ''],
        `Based on your interest in ${p.anchor || ''} · ${p.m1 || ''} & similar depth`,
      ],
    },
    interest_mechanic_playtime: {
      key: 'recoExplInterestMechanicPlaytime',
      build: (p) => [
        [p.anchor || '', p.m1 || ''],
        `Based on your interest in ${p.anchor || ''} · ${p.m1 || ''} & similar playtime`,
      ],
    },
    interest_category: {
      key: 'recoExplInterestCategory',
      build: (p) => [
        [p.anchor || '', p.category || ''],
        `Based on your interest in ${p.anchor || ''} · ${p.category || ''}`,
      ],
    },
    interest_similar: {
      key: 'recoExplInterestSimilar',
      build: (p) => [[p.anchor || ''], `Based on your interest in ${p.anchor || ''}`],
    },
    liked_mechanics: {
      key: 'recoExplLikedMechanics',
      build: (p) => [
        [p.anchor || '', p.m1 || '', p.m2 || ''],
        `Because you liked ${p.anchor || ''} · ${p.m1 || ''} & ${p.m2 || ''}`,
      ],
    },
    liked_mechanic_depth: {
      key: 'recoExplLikedMechanicDepth',
      build: (p) => [
        [p.anchor || '', p.m1 || ''],
        `Because you liked ${p.anchor || ''} · ${p.m1 || ''} & similar depth`,
      ],
    },
    liked_mechanic_playtime: {
      key: 'recoExplLikedMechanicPlaytime',
      build: (p) => [
        [p.anchor || '', p.m1 || ''],
        `Because you liked ${p.anchor || ''} · ${p.m1 || ''} & similar playtime`,
      ],
    },
    liked_category: {
      key: 'recoExplLikedCategory',
      build: (p) => [
        [p.anchor || '', p.category || ''],
        `Because you liked ${p.anchor || ''} · ${p.category || ''}`,
      ],
    },
    liked_similar_style: {
      key: 'recoExplLikedSimilarStyle',
      build: (p) => [[p.anchor || ''], `Similar style to ${p.anchor || ''}`],
    },
  };

  function formatRecommendationExplanation(item, t) {
    const structured = item?.explanation;
    if (structured && typeof structured.code === 'string') {
      const entry = RECO_EXPLANATION_BUILDERS[structured.code];
      if (entry) {
        const [subs, fallback] = entry.build(structured.params || {});
        const localized = t(entry.key, subs, fallback);
        if (localized) return localized;
      }
    }
    return item?.explanation_text || '';
  }

  function formatPlatformShort(slug, name) {
    if (slug === 'board-game-arena') return 'BGA';
    if (slug === 'yucata') return 'Yucata';
    if (slug === 'steam') return 'Steam';
    if (slug === 'tabletopia') return 'Tabletopia';
    return name || slug || '';
  }

  function createDiscoverPlaylistWorkflow({
    state,
    bgmClient = typeof BgmClient !== 'undefined' ? BgmClient : null,
    doc = typeof document !== 'undefined' ? document : null,
    chromeApi = typeof chrome !== 'undefined' ? chrome : null,
    switchTab = () => {},
    showToast = () => {},
  } = {}) {
    const helpers = resolveHelpers();
    const starApi = resolveStarRating();
    const ratings = resolveRatingHelpers();
    const tabsApi = chromeApi?.tabs || null;
    const storageLocal = chromeApi?.storage?.local || null;

    let initialized = false;
    let unsubscribe = null;
    let loadedUserKey = null;
    let discoverPlatform = 'all';
    let recoPlatform = 'all';
    let playlistPlatform = 'all';
    let discoverSortByRating = false;
    let recoSortByRating = false;
    let arrivalsItems = [];
    let arrivalsLoading = false;
    let arrivalsFilteredByUser = false;
    let recoItems = [];
    let recoLoading = false;
    let recoLoaded = false;
    let recoRatingsCount = 0;
    let recoFallbackMode = 'personalized';
    let playlistItems = [];
    let playlistSearchQuery = '';
    let playlistSearchResults = [];
    let searchTimer = null;
    let lastRemoved = null; // { item, index }
    let activeOverlayView = null; // null | 'settings' | 'account'
    let overlayTriggerEl = null;

    function t(key, substitutions, fallback = '') {
      if (helpers && typeof helpers.translateMessage === 'function') {
        return helpers.translateMessage(chromeApi, key, substitutions, fallback);
      }
      return fallback;
    }

    function openUrl(url) {
      if (tabsApi && typeof tabsApi.create === 'function') {
        tabsApi.create({ url });
      }
    }

    function safeImageSrc(item) {
      return item?.image || item?.image_url || '';
    }

    function formatArrivalDate(isoStr) {
      if (!isoStr) return '';
      const d = new Date(isoStr);
      if (Number.isNaN(d.getTime())) return '';
      const locale =
        (typeof root !== 'undefined' && root.bgmI18n?.getLocale?.()) ||
        (typeof navigator !== 'undefined' && navigator.language) ||
        'en';
      try {
        return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(d);
      } catch {
        return String(isoStr).slice(0, 10);
      }
    }

    function renderCommunityRating(item) {
      const val = ratings.pickDisplayRating(item);
      if (val == null || !Number.isFinite(val) || val <= 0) return null;
      const span = doc.createElement('span');
      span.className = 'ed-rating';
      span.textContent = `★ ${val.toFixed(1)}`;
      return span;
    }

    function createCoverElement(item) {
      const src = safeImageSrc(item);
      if (src) {
        const img = doc.createElement('img');
        img.className = 'ed-cover';
        img.src = src;
        img.alt = item.name || '';
        img.loading = 'lazy';
        return img;
      }
      const ph = doc.createElement('div');
      ph.className = 'ed-cover ed-cover--placeholder';
      ph.textContent = (item.name || '?').slice(0, 2).toUpperCase();
      return ph;
    }

    async function handleRate(gameId, score) {
      if (!bgmClient || !gameId) return;
      await bgmClient.setGameRating(gameId, score).catch(() => {});
      const syncRating = (list) => {
        for (const it of list) {
          if (String(it.boardgame_id) === String(gameId)) {
            it.my_rating = score > 0 ? score : null;
          }
        }
      };
      syncRating(arrivalsItems);
      syncRating(recoItems);
      syncRating(playlistItems);
      if (score > 0) {
        const user = state?.getUser?.();
        const totalRatings = Math.max(Number(user?.ratings_count || 0), recoRatingsCount) + 1;
        if (user?.username && totalRatings >= 3) {
          showPostRateTasteCardHint(user.username, totalRatings);
        }
      }
    }

    function showPostRateTasteCardHint(username, ratingsCount) {
      if (!doc || !bgmClient || !username) return;
      const activePane = doc.querySelector('.tab-pane.active');
      if (!activePane) return;
      let bar = doc.getElementById('taste-card-post-rate-bar');
      if (!bar) {
        bar = doc.createElement('div');
        bar.id = 'taste-card-post-rate-bar';
        bar.className = 'ed-tc-reminder';
      }
      bar.textContent = '';
      const copy = doc.createElement('span');
      copy.textContent = t(
        'popupTasteCardPostRateSub',
        [String(ratingsCount)],
        `Your Taste Card is ready (${ratingsCount} ratings).`
      );
      const linkBtn = doc.createElement('button');
      linkBtn.type = 'button';
      linkBtn.className = 'ed-text-action pl-inline-btn';
      linkBtn.textContent = t('popupTasteCardPostRateCta', [], 'Taste Card ↗');
      linkBtn.addEventListener('click', () => {
        openUrl(bgmClient.tasteCardUrl(username, 'post-rate-taste-card'));
      });
      bar.appendChild(copy);
      bar.appendChild(linkBtn);
      activePane.appendChild(bar);
    }

    async function handleTogglePlaylist(item, add) {
      if (!bgmClient || !item?.boardgame_id) return;
      const gid = String(item.boardgame_id);
      const prev = Boolean(item.in_want_to_play);
      item.in_want_to_play = add;
      for (const list of [arrivalsItems, recoItems, playlistSearchResults]) {
        for (const row of list) {
          if (String(row.boardgame_id) === gid) row.in_want_to_play = add;
        }
      }
      if (add) {
        if (!playlistItems.some((p) => String(p.boardgame_id) === gid)) {
          playlistItems.unshift({
            boardgame_id: item.boardgame_id,
            name: item.name,
            slug: item.slug,
            image: safeImageSrc(item),
            display_rating: item.display_rating,
            users_rated: item.users_rated || 0,
            my_rating: item.my_rating ?? null,
            platforms:
              item.platforms ||
              (item.platform_slug
                ? [
                    {
                      slug: item.platform_slug,
                      name: item.platform_name,
                      external_url: item.external_url || null,
                    },
                  ]
                : []),
          });
        }
      } else {
        playlistItems = playlistItems.filter((p) => String(p.boardgame_id) !== gid);
      }
      renderDiscover();
      renderRecommendations();
      renderPlaylist();

      try {
        await bgmClient.setCollectionType(gid, 'wanttoplay', add);
      } catch {
        item.in_want_to_play = prev;
        renderDiscover();
        renderRecommendations();
        renderPlaylist();
      }
    }

    async function handleDismissRecommendation(item) {
      if (!bgmClient || !item?.boardgame_id) return;
      const gid = String(item.boardgame_id);
      const idx = recoItems.findIndex((r) => String(r.boardgame_id) === gid);
      if (idx === -1) return;
      const [removed] = recoItems.splice(idx, 1);
      renderRecommendations();
      try {
        const res = await bgmClient.request(
          `/api/me/recommendations/${encodeURIComponent(gid)}/dismiss`,
          { method: 'POST' }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        recoItems.splice(Math.min(idx, recoItems.length), 0, removed);
        renderRecommendations();
        showToast(t('popupPlayersActionError', null, 'Could not complete action'), 'error');
      }
    }

    const TIER_BADGE_SPECS = {
      fallback: {
        cls: 'ed-tier-badge--fallback',
        labelKey: 'popupRecoTierFallback',
        labelFallback: 'Top on your platforms',
        tipKey: 'popupRecoTierFallbackTip',
        tipFallback: 'Popular on your selected platforms while we gather more taste signals.',
      },
      strong: {
        cls: 'ed-tier-badge--strong',
        labelKey: 'popupRecoTierStrong',
        labelFallback: 'Strong match',
        tipKey: 'popupRecoTierStrongTip',
        tipFallback:
          'Strong overlap in mechanics, complexity, and player count with games you rated 4.0★ or higher.',
      },
      good: {
        cls: 'ed-tier-badge--good',
        labelKey: 'popupRecoTierGood',
        labelFallback: 'Good match',
        tipKey: 'popupRecoTierGoodTip',
        tipFallback: 'Solid match based on shared mechanics, complexity, and your taste signals.',
      },
    };

    function buildMatchTierBadge(item) {
      const tierKey = item?.is_fallback
        ? 'fallback'
        : item?.match_tier === 'strong' || item?.match_tier === 'good'
          ? item.match_tier
          : null;
      if (!tierKey) return null;
      const spec = TIER_BADGE_SPECS[tierKey];
      const badge = doc.createElement('span');
      badge.className = `ed-tier-badge ${spec.cls}`;
      badge.textContent = t(spec.labelKey, null, spec.labelFallback);
      badge.title = t(spec.tipKey, null, spec.tipFallback);
      return badge;
    }

    function buildEditorialGameRow(item, opts = {}) {
      const { mode = 'discover', index = 0 } = opts;
      const row = doc.createElement('div');
      row.className = 'ed-row';

      const coverLink = doc.createElement('a');
      coverLink.href = bgmClient ? bgmClient.gameUrl(item.slug, `popup-${mode}`) : '#';
      coverLink.className = 'ed-cover-link';
      coverLink.tabIndex = -1;
      coverLink.setAttribute('aria-hidden', 'true');
      coverLink.addEventListener('click', (e) => {
        e.preventDefault();
        openUrl(coverLink.href);
      });
      coverLink.appendChild(createCoverElement(item));
      row.appendChild(coverLink);

      const body = doc.createElement('div');
      body.className = 'ed-body';

      // Line 1: Title + Community 5★ rating
      const top = doc.createElement('div');
      top.className = 'ed-top';
      const titleLink = doc.createElement('a');
      titleLink.className = 'ed-title';
      titleLink.textContent = item.name || '';
      titleLink.href = coverLink.href;
      titleLink.addEventListener('click', (e) => {
        e.preventDefault();
        openUrl(titleLink.href);
      });
      top.appendChild(titleLink);
      const comm = renderCommunityRating(item);
      if (comm) top.appendChild(comm);
      body.appendChild(top);

      // Line 2: Naked Letterboxd 5★ widget + right action
      const mid = doc.createElement('div');
      mid.className = 'ed-mid';
      if (starApi && typeof starApi.createStarRatingWidget === 'function') {
        const stars = starApi.createStarRatingWidget({
          doc,
          value: item.my_rating || 0,
          size: 14,
          ariaLabel: t('popupRateGameAria', [item.name || ''], `Rate ${item.name || ''}`),
          onRate: (score) => handleRate(item.boardgame_id, score),
        });
        mid.appendChild(stars);
      }

      if (mode === 'playlist') {
        const rightWrap = doc.createElement('div');
        rightWrap.className = 'ed-right-actions';

        const hoverGroup = doc.createElement('div');
        hoverGroup.className = 'ed-hover-actions';
        if (index > 0) {
          const upBtn = doc.createElement('button');
          upBtn.type = 'button';
          upBtn.className = 'ed-ghost-icon';
          upBtn.textContent = '↑';
          const upLabel = t('popupPlaylistMoveUp', null, 'Move up');
          upBtn.title = upLabel;
          upBtn.setAttribute('aria-label', item.name ? `${upLabel}: ${item.name}` : upLabel);
          upBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            movePlaylistItemUp(item.boardgame_id);
          });
          hoverGroup.appendChild(upBtn);
        }
        const rmBtn = doc.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'ed-ghost-icon';
        rmBtn.textContent = '✕';
        const rmLabel = t('popupPlaylistRemove', null, 'Remove from playlist');
        rmBtn.title = rmLabel;
        rmBtn.setAttribute('aria-label', item.name ? `${rmLabel}: ${item.name}` : rmLabel);
        rmBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          removePlaylistItem(item.boardgame_id);
        });
        hoverGroup.appendChild(rmBtn);
        rightWrap.appendChild(hoverGroup);

        const primaryPf =
          Array.isArray(item.platforms) && item.platforms[0] ? item.platforms[0] : null;
        const playLink = doc.createElement('a');
        playLink.className = 'ed-play-link';
        if (primaryPf) {
          playLink.textContent = `${formatPlatformShort(primaryPf.slug, primaryPf.name)} ↗`;
          playLink.href = primaryPf.external_url || coverLink.href;
        } else {
          playLink.textContent = 'BGM ↗';
          playLink.href = coverLink.href;
        }
        playLink.addEventListener('click', (e) => {
          e.preventDefault();
          openUrl(playLink.href);
        });
        rightWrap.appendChild(playLink);
        mid.appendChild(rightWrap);
      } else {
        const inList = Boolean(item.in_want_to_play);
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = inList ? 'ed-btn-pl ed-btn-pl--added' : 'ed-btn-pl ed-btn-pl--add';
        btn.setAttribute('aria-pressed', String(inList));
        const labelText = inList
          ? t('popupInPlaylistShort', null, 'To play')
          : t('popupAddPlaylistShort', null, 'To play');
        const svgNs = 'http://www.w3.org/2000/svg';
        if (typeof doc.createElementNS === 'function') {
          const icon = doc.createElementNS(svgNs, 'svg');
          icon.setAttribute('width', '12');
          icon.setAttribute('height', '12');
          icon.setAttribute('viewBox', '0 0 24 24');
          icon.setAttribute('fill', inList ? 'currentColor' : 'none');
          icon.setAttribute('stroke', 'currentColor');
          icon.setAttribute('stroke-width', '2.2');
          icon.setAttribute('stroke-linecap', 'round');
          icon.setAttribute('stroke-linejoin', 'round');
          icon.setAttribute('aria-hidden', 'true');
          const path = doc.createElementNS(svgNs, 'path');
          path.setAttribute('d', 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z');
          icon.appendChild(path);
          btn.appendChild(icon);
        }
        const span = doc.createElement('span');
        span.textContent = labelText;
        btn.appendChild(span);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          handleTogglePlaylist(item, !inList);
        });
        if (mode === 'recommended') {
          const rightWrap = doc.createElement('div');
          rightWrap.className = 'ed-right-actions';
          rightWrap.appendChild(btn);
          const dismissBtn = doc.createElement('button');
          dismissBtn.type = 'button';
          dismissBtn.className = 'ed-ghost-icon ed-dismiss-btn';
          dismissBtn.textContent = '✕';
          dismissBtn.dataset.dismissGameId = String(item.boardgame_id || '');
          const notInterestedLabel = t('popupRecoNotInterested', null, 'Not interested');
          dismissBtn.title = notInterestedLabel;
          dismissBtn.setAttribute('aria-label', notInterestedLabel);
          dismissBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            handleDismissRecommendation(item);
          });
          rightWrap.appendChild(dismissBtn);
          mid.appendChild(rightWrap);
        } else {
          mid.appendChild(btn);
        }
      }
      body.appendChild(mid);

      if (mode === 'recommended') {
        const tierBadge = buildMatchTierBadge(item);
        if (tierBadge) {
          const tierWrap = doc.createElement('div');
          tierWrap.className = 'ed-tier-row';
          tierWrap.appendChild(tierBadge);
          body.appendChild(tierWrap);
        }
      }

      // Line 3: Subtle meta / explanation
      const metaText =
        mode === 'recommended'
          ? formatRecommendationExplanation(item, t)
          : mode === 'discover'
            ? [
                formatPlatformShort(item.platform_slug, item.platform_name),
                formatArrivalDate(item.created_at),
              ]
                .filter(Boolean)
                .join(' · ')
            : '';
      if (metaText) {
        const meta = doc.createElement('div');
        meta.className = 'ed-meta';
        meta.textContent = metaText;
        body.appendChild(meta);
      }

      row.appendChild(body);
      return row;
    }

    function renderFilterTabs(container, items, activeKey, onSelect) {
      if (!container) return;
      container.innerHTML = '';
      const pfMap = new Map();
      for (const item of items) {
        if (item.platform_slug) {
          pfMap.set(
            item.platform_slug,
            formatPlatformShort(item.platform_slug, item.platform_name)
          );
        } else if (Array.isArray(item.platforms)) {
          for (const pf of item.platforms) {
            if (pf.slug) pfMap.set(pf.slug, formatPlatformShort(pf.slug, pf.name));
          }
        }
      }
      const tabs = [{ key: 'all', label: `${t('popupFilterAll', null, 'All')} (${items.length})` }];
      const sortedPlatforms = [...pfMap.entries()].sort((a, b) =>
        a[1].localeCompare(b[1], undefined, { sensitivity: 'base' })
      );
      for (const [slug, label] of sortedPlatforms) {
        tabs.push({ key: slug, label });
      }
      for (const tab of tabs) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        const isActive = activeKey === tab.key;
        btn.className = `f-tab${isActive ? ' active' : ''}`;
        btn.setAttribute('aria-pressed', String(isActive));
        btn.textContent = tab.label;
        btn.addEventListener('click', () => onSelect(tab.key));
        container.appendChild(btn);
      }
    }

    function sortItemsByRating(items) {
      return [...items].sort((a, b) => {
        const ra = ratings.pickDisplayRating(a) ?? -1;
        const rb = ratings.pickDisplayRating(b) ?? -1;
        return rb - ra;
      });
    }

    function renderSkeletonRows(listEl, count = 4) {
      listEl.innerHTML = '';
      for (let i = 0; i < count; i += 1) {
        const sk = doc.createElement('div');
        sk.className = 'ed-skeleton';
        listEl.appendChild(sk);
      }
    }

    function renderDiscover() {
      if (!doc) return;
      const listEl = doc.getElementById('discover-list');
      const filtersEl = doc.getElementById('discover-filters');
      const sortDateBtn = doc.getElementById('discover-sort-date');
      const sortBtn = doc.getElementById('discover-sort-btn');
      if (!listEl) return;

      if (sortDateBtn) {
        sortDateBtn.classList.toggle('active', !discoverSortByRating);
        sortDateBtn.setAttribute('aria-pressed', String(!discoverSortByRating));
      }
      if (sortBtn) {
        sortBtn.classList.toggle('active', discoverSortByRating);
        sortBtn.setAttribute('aria-pressed', String(discoverSortByRating));
      }

      if (arrivalsLoading && arrivalsItems.length === 0) {
        renderSkeletonRows(listEl, 5);
        return;
      }

      renderFilterTabs(filtersEl, arrivalsItems, discoverPlatform, (key) => {
        discoverPlatform = key;
        renderDiscover();
      });

      const baseFiltered =
        discoverPlatform === 'all'
          ? arrivalsItems
          : arrivalsItems.filter((it) => {
              if (it.platform_slug === discoverPlatform) return true;
              return (
                Array.isArray(it.platforms) && it.platforms.some((p) => p.slug === discoverPlatform)
              );
            });
      const filtered = discoverSortByRating ? sortItemsByRating(baseFiltered) : baseFiltered;

      listEl.innerHTML = '';

      if (filtered.length === 0) {
        const empty = doc.createElement('div');
        empty.className = 'ed-empty';
        const heading = doc.createElement('div');
        heading.className = 'ed-empty-title';
        heading.textContent = t(
          'popupDiscoverEmptyTitle',
          null,
          'No new releases on your platforms this week'
        );
        const body = doc.createElement('p');
        body.className = 'ed-empty-sub';
        body.textContent = t(
          'popupDiscoverEmptySub',
          null,
          'Pick your digital platforms on BoardGameMatcher to follow releases that matter to you.'
        );
        empty.appendChild(heading);
        empty.appendChild(body);
        const actions = doc.createElement('div');
        actions.className = 'ed-empty-actions';
        const pfBtn = doc.createElement('button');
        pfBtn.type = 'button';
        pfBtn.className = 'btn-primary btn-sm';
        pfBtn.textContent = t('popupChoosePlatformsCta', null, 'Choose my platforms ↗');
        pfBtn.addEventListener('click', () => {
          if (bgmClient) openUrl(bgmClient.bgmUrl('/settings', 'popup-platforms'));
        });
        actions.appendChild(pfBtn);
        if (arrivalsFilteredByUser) {
          const allBtn = doc.createElement('button');
          allBtn.type = 'button';
          allBtn.className = 'btn-outline btn-sm';
          allBtn.textContent = t('popupSeeAllPlatformsCta', null, 'See all platforms (7d)');
          allBtn.addEventListener('click', () => loadArrivals({ allPlatforms: true }));
          actions.appendChild(allBtn);
        }
        empty.appendChild(actions);
        listEl.appendChild(empty);
        return;
      }

      for (const item of filtered) {
        listEl.appendChild(buildEditorialGameRow(item, { mode: 'discover' }));
      }

      const footerLink = doc.createElement('a');
      footerLink.className = 'ed-footer-link';
      footerLink.href = bgmClient
        ? bgmClient.bgmUrl('/digital-platforms/last-week', 'popup-discover-all')
        : '#';
      footerLink.textContent = t(
        'popupDiscoverAllArrivals',
        null,
        'See full 7-day agenda on BGM ↗'
      );
      footerLink.addEventListener('click', (e) => {
        e.preventDefault();
        openUrl(footerLink.href);
      });
      listEl.appendChild(footerLink);
    }

    function renderRecommendations() {
      if (!doc) return;
      const listEl = doc.getElementById('reco-list');
      const filtersEl = doc.getElementById('reco-filters');
      const sortMatchBtn = doc.getElementById('reco-sort-match');
      const sortBtn = doc.getElementById('reco-sort-btn');
      if (!listEl) return;

      if (sortMatchBtn) {
        sortMatchBtn.classList.toggle('active', !recoSortByRating);
        sortMatchBtn.setAttribute('aria-pressed', String(!recoSortByRating));
      }
      if (sortBtn) {
        sortBtn.classList.toggle('active', recoSortByRating);
        sortBtn.setAttribute('aria-pressed', String(recoSortByRating));
      }

      if (recoLoading && recoItems.length === 0) {
        renderSkeletonRows(listEl, 5);
        return;
      }

      renderFilterTabs(filtersEl, recoItems, recoPlatform, (key) => {
        recoPlatform = key;
        renderRecommendations();
      });

      const baseFiltered =
        recoPlatform === 'all'
          ? recoItems
          : recoItems.filter((it) => {
              if (it.platform_slug === recoPlatform) return true;
              return (
                Array.isArray(it.platforms) && it.platforms.some((p) => p.slug === recoPlatform)
              );
            });
      const filtered = recoSortByRating ? sortItemsByRating(baseFiltered) : baseFiltered;

      listEl.innerHTML = '';

      const isFallbackMode = recoFallbackMode === 'platform_top_fallback';
      const card = doc.createElement('div');
      card.className = isFallbackMode ? 'ed-nudge ed-fallback-banner' : 'ed-nudge';
      const copy = doc.createElement('div');
      copy.className = 'ed-nudge-copy';
      const title = doc.createElement('div');
      title.className = 'ed-nudge-title';
      title.textContent = isFallbackMode
        ? t('popupRecoTierFallback', null, 'Top on your platforms')
        : t(
            'popupTasteProfileCount',
            [String(recoRatingsCount)],
            `${recoRatingsCount} rated games`
          );
      const sub = doc.createElement('div');
      sub.className = 'ed-nudge-sub';
      sub.textContent = isFallbackMode
        ? t(
            'popupRecoFallbackBannerSub',
            null,
            'Rate 3+ games or import plays to unlock taste-based explanations.'
          )
        : t(
            'popupTasteProfileHint',
            null,
            'Rate more games to sharpen recommendations and player matches.'
          );
      copy.appendChild(title);
      copy.appendChild(sub);
      const cta = doc.createElement('button');
      cta.type = 'button';
      cta.className = 'ed-cta-btn';
      cta.textContent = t('popupRateMoreGamesCta', null, 'Rate games ↗');
      cta.addEventListener('click', () => {
        if (bgmClient) openUrl(bgmClient.bgmUrl('/discover', 'popup-rate-more'));
      });
      card.appendChild(copy);
      card.appendChild(cta);
      listEl.appendChild(card);

      if (filtered.length === 0) {
        const empty = doc.createElement('div');
        empty.className = 'ed-empty';
        const heading = doc.createElement('div');
        heading.className = 'ed-empty-title';
        heading.textContent = t('popupDiscoverEmptyTitle', null, 'No recommendations yet');
        const body = doc.createElement('p');
        body.className = 'ed-empty-sub';
        body.textContent = t(
          'popupTasteProfileHint',
          null,
          'Rate more games to sharpen recommendations and player matches.'
        );
        empty.appendChild(heading);
        empty.appendChild(body);
        listEl.appendChild(empty);
        return;
      }

      for (const item of filtered) {
        listEl.appendChild(buildEditorialGameRow(item, { mode: 'recommended' }));
      }

      const footerLink = doc.createElement('a');
      footerLink.className = 'ed-footer-link';
      footerLink.href = bgmClient ? bgmClient.bgmUrl('/discover', 'popup-discover-all') : '#';
      footerLink.textContent = t('popupDiscoverMoreReco', null, 'More recommendations on BGM ↗');
      footerLink.addEventListener('click', (e) => {
        e.preventDefault();
        openUrl(footerLink.href);
      });
      listEl.appendChild(footerLink);
    }

    function openRecommendationsTab() {
      if (!recoLoaded && !recoLoading) {
        loadRecommendations();
      } else {
        renderRecommendations();
      }
    }

    async function movePlaylistItemUp(gameId) {
      const idx = playlistItems.findIndex((p) => String(p.boardgame_id) === String(gameId));
      if (idx <= 0) return;
      const tmp = playlistItems[idx - 1];
      playlistItems[idx - 1] = playlistItems[idx];
      playlistItems[idx] = tmp;
      renderPlaylist();
      if (bgmClient) {
        await bgmClient
          .request('/collections/me/want-to-play/order', {
            method: 'POST',
            body: { game_ids: playlistItems.map((p) => String(p.boardgame_id)) },
          })
          .catch(() => {});
      }
    }

    async function removePlaylistItem(gameId) {
      const idx = playlistItems.findIndex((p) => String(p.boardgame_id) === String(gameId));
      if (idx === -1) return;
      const [removed] = playlistItems.splice(idx, 1);
      lastRemoved = { item: removed, index: idx };
      for (const list of [arrivalsItems, recoItems]) {
        for (const row of list) {
          if (String(row.boardgame_id) === String(gameId)) row.in_want_to_play = false;
        }
      }
      renderPlaylist();
      renderDiscover();
      renderUndoToast();
      if (bgmClient) {
        await bgmClient.setCollectionType(String(gameId), 'wanttoplay', false).catch(() => {});
      }
    }

    async function undoRemove() {
      if (!lastRemoved) return;
      const { item, index } = lastRemoved;
      lastRemoved = null;
      playlistItems.splice(Math.min(index, playlistItems.length), 0, item);
      renderPlaylist();
      renderUndoToast();
      if (bgmClient) {
        await bgmClient
          .setCollectionType(String(item.boardgame_id), 'wanttoplay', true)
          .catch(() => {});
      }
    }

    function renderUndoToast() {
      const toast = doc?.getElementById('playlist-undo-toast');
      if (!toast) return;
      if (!lastRemoved) {
        toast.style.display = 'none';
        toast.innerHTML = '';
        return;
      }
      toast.style.display = 'flex';
      toast.innerHTML = '';
      const label = doc.createElement('span');
      label.textContent = t(
        'popupPlaylistRemoved',
        [lastRemoved.item.name || ''],
        `${lastRemoved.item.name || ''} removed`
      );
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'ed-undo-btn';
      btn.textContent = t('popupUndo', null, 'Undo');
      btn.addEventListener('click', undoRemove);
      toast.appendChild(label);
      toast.appendChild(btn);
    }

    function renderPlaylist() {
      if (!doc) return;
      const listEl = doc.getElementById('playlist-list');
      const filtersEl = doc.getElementById('playlist-filters');
      if (!listEl) return;

      const q = playlistSearchQuery.trim();
      if (q.length >= SEARCH_MIN_QUERY) {
        if (filtersEl) filtersEl.innerHTML = '';
        listEl.innerHTML = '';
        if (playlistSearchResults.length === 0) {
          const empty = doc.createElement('div');
          empty.className = 'ed-empty';
          empty.textContent = t('popupSearchNoResults', null, 'No games found');
          listEl.appendChild(empty);
          return;
        }
        for (const item of playlistSearchResults) {
          listEl.appendChild(buildEditorialGameRow(item, { mode: 'discover' }));
        }
        return;
      }

      renderFilterTabs(filtersEl, playlistItems, playlistPlatform, (key) => {
        playlistPlatform = key;
        renderPlaylist();
      });

      const filtered =
        playlistPlatform === 'all'
          ? playlistItems
          : playlistItems.filter(
              (it) =>
                Array.isArray(it.platforms) && it.platforms.some((p) => p.slug === playlistPlatform)
            );

      listEl.innerHTML = '';
      if (filtered.length === 0) {
        const empty = doc.createElement('div');
        empty.className = 'ed-empty';
        const title = doc.createElement('div');
        title.className = 'ed-empty-title';
        title.textContent = t('popupPlaylistEmptyTitle', null, 'Your playlist is empty');
        const sub = doc.createElement('p');
        sub.className = 'ed-empty-sub';
        sub.textContent = t(
          'popupPlaylistEmptySub',
          null,
          'Add games you want to play from Discover or the search bar above.'
        );
        const cta = doc.createElement('button');
        cta.type = 'button';
        cta.className = 'btn-primary btn-sm';
        cta.textContent = t('popupPlaylistExploreCta', null, 'Explore Discover');
        cta.addEventListener('click', () => switchTab('discover'));
        empty.appendChild(title);
        empty.appendChild(sub);
        empty.appendChild(cta);
        listEl.appendChild(empty);
        return;
      }

      filtered.forEach((item, idx) => {
        listEl.appendChild(buildEditorialGameRow(item, { mode: 'playlist', index: idx }));
      });
    }

    async function loadArrivals({ allPlatforms = false } = {}) {
      if (!bgmClient) return;
      arrivalsLoading = true;
      renderDiscover();
      try {
        const qs = allPlatforms ? '?all_platforms=true' : '';
        const res = await bgmClient.request(`/api/me/platform-arrivals${qs}`);
        if (!res.ok) return;
        const data = await res.json();
        arrivalsItems = Array.isArray(data.items) ? data.items : [];
        arrivalsFilteredByUser = Boolean(data.filtered_by_user_platforms);
      } catch {
        // ignore network hiccup
      } finally {
        arrivalsLoading = false;
        renderDiscover();
      }
    }

    async function loadRecommendations() {
      if (!bgmClient) return;
      recoLoading = true;
      renderRecommendations();
      try {
        const res = await bgmClient.request('/api/me/recommendations');
        if (!res.ok) return;
        const data = await res.json();
        recoItems = Array.isArray(data.items) ? data.items : [];
        recoRatingsCount = Number(data.ratings_count || 0);
        recoFallbackMode = data.fallback_mode || 'personalized';
        recoLoaded = true;
      } catch {
        // ignore
      } finally {
        recoLoading = false;
        renderRecommendations();
      }
    }

    async function loadPlaylist() {
      if (!bgmClient) return;
      try {
        const res = await bgmClient.request('/api/me/want-to-play');
        if (!res.ok) return;
        const data = await res.json();
        playlistItems = Array.isArray(data.items) ? data.items : [];
        renderPlaylist();
      } catch {
        // ignore
      }
    }

    async function runPlaylistSearch(query) {
      if (!bgmClient) return;
      try {
        const res = await bgmClient.request(`/api/search/games?q=${encodeURIComponent(query)}`);
        if (!res.ok) return;
        const data = await res.json();
        const raw = Array.isArray(data.games) ? data.games : Array.isArray(data) ? data : [];
        const plSet = new Set(playlistItems.map((p) => String(p.boardgame_id)));
        playlistSearchResults = raw.slice(0, 8).map((g) => ({
          boardgame_id: g.id || g.boardgame_id,
          name: g.name,
          slug: g.slug,
          image: g.image || g.image_url || '',
          display_rating: g.display_rating ?? g.average_rating ?? null,
          my_rating: g.my_rating ?? null,
          in_want_to_play: plSet.has(String(g.id || g.boardgame_id)),
          platforms: Array.isArray(g.platforms) ? g.platforms : [],
        }));
        renderPlaylist();
      } catch {
        // ignore
      }
    }

    function handleOverlayKeydown(e) {
      if (!activeOverlayView || !doc) return;
      const overlayEl = doc.getElementById(
        activeOverlayView === 'settings' ? 'view-settings' : 'view-account'
      );
      if (!overlayEl || overlayEl.style.display === 'none') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOverlayView(null);
        return;
      }
      if (e.key === 'Tab') {
        helpers?.trapFocusTab?.(overlayEl, e, doc);
      }
    }

    function setOverlayView(viewName) {
      const prevView = activeOverlayView;
      activeOverlayView = activeOverlayView === viewName ? null : viewName;
      if (prevView === null && activeOverlayView !== null) {
        overlayTriggerEl = doc?.activeElement || null;
      }
      const settingsEl = doc?.getElementById('view-settings');
      const accountEl = doc?.getElementById('view-account');
      const panesEl = doc?.getElementById('tab-panes');
      const navEl = doc?.getElementById('bottom-nav');
      const isSettings = activeOverlayView === 'settings';
      const isAccount = activeOverlayView === 'account';

      if (settingsEl) settingsEl.style.display = isSettings ? 'flex' : 'none';
      if (accountEl) accountEl.style.display = isAccount ? 'flex' : 'none';
      if (panesEl) panesEl.style.display = isSettings || isAccount ? 'none' : '';
      if (navEl && state?.getUser?.()) {
        navEl.style.display = isSettings || isAccount ? 'none' : '';
      }
      doc?.getElementById('settings-btn')?.classList.toggle('active', isSettings);
      doc?.getElementById('user-avatar')?.classList.toggle('active', isAccount);

      if (activeOverlayView) {
        doc?.addEventListener('keydown', handleOverlayKeydown);
        const backBtn = doc?.getElementById(isSettings ? 'settings-back-btn' : 'account-back-btn');
        backBtn?.focus?.();
      } else {
        doc?.removeEventListener('keydown', handleOverlayKeydown);
        const trigger = overlayTriggerEl;
        overlayTriggerEl = null;
        if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
          trigger.focus();
        }
      }
    }

    function renderAccountSummary(user) {
      if (!doc || !user) return;
      const nameEl = doc.getElementById('account-display-name');
      const metaEl = doc.getElementById('account-meta');
      const avatarEl = doc.getElementById('account-avatar');
      const pfEl = doc.getElementById('account-platforms-val');
      const langEl = doc.getElementById('account-languages-val');
      const tzEl = doc.getElementById('account-timezone-val');

      const display = user.display_name || user.username || '';
      if (nameEl) nameEl.textContent = display;
      if (avatarEl) avatarEl.textContent = (display[0] || '?').toUpperCase();
      if (metaEl) {
        const r = Number(user.ratings_count || 0);
        const p = Number(user.plays_count || 0);
        metaEl.textContent = `@${user.username || ''} · ${r} ${t('popupRatedShort', null, 'rated')} · ${p} ${t('popupPlaysShort', null, 'plays')}`;
      }
      const tcSubEl = doc.getElementById('account-taste-card-sub');
      if (tcSubEl) {
        const r = Number(user.ratings_count || 0);
        if (r > 0) {
          tcSubEl.removeAttribute('data-i18n');
          tcSubEl.textContent = t(
            'popupAccountTasteCardSubCount',
            [String(r)],
            `Open your 1200×630 shareable card (${r} rated)`
          );
        } else {
          tcSubEl.setAttribute('data-i18n', 'popupAccountTasteCardSub');
          tcSubEl.textContent = t(
            'popupAccountTasteCardSub',
            null,
            'Open your shareable board game profile card'
          );
        }
      }
      if (pfEl) {
        const list = Array.isArray(user.platforms) ? user.platforms : [];
        const sortedLabels = list
          .map((x) => formatPlatformShort(x.slug, x.name))
          .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
        pfEl.textContent = sortedLabels.length
          ? sortedLabels.join(' · ')
          : t('popupToComplete', null, 'Set up ↗');
        pfEl.classList.toggle('ed-pill--missing', sortedLabels.length === 0);
      }
      if (langEl) {
        const langs = Array.isArray(user.languages_spoken) ? user.languages_spoken : [];
        langEl.textContent = langs.length
          ? langs.map((c) => c.toUpperCase()).join(' · ')
          : t('popupToComplete', null, 'Set up ↗');
        langEl.classList.toggle('ed-pill--missing', langs.length === 0);
      }
      if (tzEl) {
        tzEl.textContent = user.timezone || t('popupToComplete', null, 'Set up ↗');
        tzEl.classList.toggle('ed-pill--missing', !user.timezone);
      }
    }

    async function loadSettingsToggles() {
      if (!storageLocal || !doc) return;
      const res = await storageLocal
        .get(['overlaysEnabled', 'chromeNotificationsEnabled', 'theme'])
        .catch(() => ({}));
      const ovBtn = doc.getElementById('setting-toggle-overlays');
      const ntBtn = doc.getElementById('setting-toggle-notifs');
      if (ovBtn) {
        const on = res?.overlaysEnabled !== false;
        ovBtn.classList.toggle('off', !on);
        ovBtn.setAttribute('aria-pressed', String(on));
      }
      if (ntBtn) {
        const on = res?.chromeNotificationsEnabled !== false;
        ntBtn.classList.toggle('off', !on);
        ntBtn.setAttribute('aria-pressed', String(on));
      }
      const isLight = res?.theme === 'light';
      const darkBtn = doc.getElementById('setting-theme-dark');
      const lightBtn = doc.getElementById('setting-theme-light');
      darkBtn?.classList.toggle('active', !isLight);
      darkBtn?.setAttribute('aria-pressed', String(!isLight));
      lightBtn?.classList.toggle('active', isLight);
      lightBtn?.setAttribute('aria-pressed', String(isLight));
    }

    function init() {
      if (initialized || !doc) return;
      initialized = true;

      doc.getElementById('discover-sort-date')?.addEventListener('click', () => {
        if (!discoverSortByRating) return;
        discoverSortByRating = false;
        renderDiscover();
      });
      doc.getElementById('discover-sort-btn')?.addEventListener('click', () => {
        if (discoverSortByRating) return;
        discoverSortByRating = true;
        renderDiscover();
      });
      doc.getElementById('reco-sort-match')?.addEventListener('click', () => {
        if (!recoSortByRating) return;
        recoSortByRating = false;
        renderRecommendations();
      });
      doc.getElementById('reco-sort-btn')?.addEventListener('click', () => {
        if (recoSortByRating) return;
        recoSortByRating = true;
        renderRecommendations();
      });

      const plSearch = doc.getElementById('playlist-search-input');
      const plClear = doc.getElementById('playlist-search-clear');
      plSearch?.addEventListener('input', (e) => {
        playlistSearchQuery = e.target.value || '';
        if (plClear) plClear.style.display = playlistSearchQuery ? 'inline-flex' : 'none';
        clearTimeout(searchTimer);
        if (playlistSearchQuery.trim().length < SEARCH_MIN_QUERY) {
          playlistSearchResults = [];
          renderPlaylist();
          return;
        }
        searchTimer = setTimeout(
          () => runPlaylistSearch(playlistSearchQuery.trim()),
          SEARCH_DEBOUNCE_MS
        );
      });
      plClear?.addEventListener('click', () => {
        playlistSearchQuery = '';
        playlistSearchResults = [];
        if (plSearch) plSearch.value = '';
        plClear.style.display = 'none';
        renderPlaylist();
      });

      // Settings & Account in-popup navigation
      doc
        .getElementById('settings-back-btn')
        ?.addEventListener('click', () => setOverlayView(null));
      doc.getElementById('account-back-btn')?.addEventListener('click', () => setOverlayView(null));
      doc.getElementById('setting-toggle-overlays')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const next = btn.classList.contains('off');
        btn.classList.toggle('off', !next);
        btn.setAttribute('aria-pressed', String(next));
        await storageLocal?.set({ overlaysEnabled: next }).catch(() => {});
      });
      doc.getElementById('setting-toggle-notifs')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const next = btn.classList.contains('off');
        btn.classList.toggle('off', !next);
        btn.setAttribute('aria-pressed', String(next));
        await storageLocal?.set({ chromeNotificationsEnabled: next }).catch(() => {});
      });
      doc.getElementById('setting-theme-dark')?.addEventListener('click', async () => {
        doc.body.classList.remove('light');
        const darkBtn = doc.getElementById('setting-theme-dark');
        const lightBtn = doc.getElementById('setting-theme-light');
        darkBtn?.classList.add('active');
        darkBtn?.setAttribute('aria-pressed', 'true');
        lightBtn?.classList.remove('active');
        lightBtn?.setAttribute('aria-pressed', 'false');
        await storageLocal?.set({ theme: 'dark' }).catch(() => {});
      });
      doc.getElementById('setting-theme-light')?.addEventListener('click', async () => {
        doc.body.classList.add('light');
        const lightBtn = doc.getElementById('setting-theme-light');
        const darkBtn = doc.getElementById('setting-theme-dark');
        lightBtn?.classList.add('active');
        lightBtn?.setAttribute('aria-pressed', 'true');
        darkBtn?.classList.remove('active');
        darkBtn?.setAttribute('aria-pressed', 'false');
        await storageLocal?.set({ theme: 'light' }).catch(() => {});
      });
      doc.getElementById('account-rate-btn')?.addEventListener('click', () => {
        if (bgmClient) openUrl(bgmClient.bgmUrl('/discover', 'account-rate'));
      });
      doc.getElementById('account-taste-card-btn')?.addEventListener('click', () => {
        const u = state?.getUser?.()?.username;
        if (bgmClient && u) openUrl(bgmClient.tasteCardUrl(u, 'account-taste-card'));
      });
      doc.getElementById('account-copy-profile-btn')?.addEventListener('click', async (e) => {
        const u = state?.getUser?.()?.username;
        if (!bgmClient || !u) return;
        const canonicalUrl = bgmClient.userProfileUrl(u);
        const btn = e.currentTarget;
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(canonicalUrl);
          }
          if (btn) {
            const orig = btn.textContent;
            btn.textContent = t('popupAccountLinkCopied', null, 'Copied ✓');
            setTimeout(() => {
              btn.textContent = orig;
            }, 2000);
          }
          showToast(t('popupAccountLinkCopiedToast', null, 'Profile link copied'), 'success');
        } catch {
          showToast(t('popupActionError', null, 'Could not copy link'), 'error');
        }
      });
      doc.getElementById('account-edit-prefs')?.addEventListener('click', (e) => {
        e.preventDefault();
        if (bgmClient) openUrl(bgmClient.bgmUrl('/settings', 'account-prefs'));
      });
      doc.getElementById('account-profile-btn')?.addEventListener('click', () => {
        const u = state?.getUser?.()?.username;
        if (bgmClient && u) openUrl(bgmClient.userProfileUrl(u, 'account-profile'));
      });
      doc.getElementById('account-logout-btn')?.addEventListener('click', () => {
        if (bgmClient) openUrl(bgmClient.bgmUrl('/auth/logout', 'account-logout'));
      });

      loadSettingsToggles();

      if (state && typeof state.subscribe === 'function') {
        unsubscribe = state.subscribe((snap) => {
          if (snap.user) {
            renderAccountSummary(snap.user);
            const key = String(snap.user.id || snap.user.username || 'user');
            if (loadedUserKey !== key) {
              loadedUserKey = key;
              recoLoaded = false;
              loadArrivals();
              loadRecommendations();
              loadPlaylist();
            }
          } else {
            loadedUserKey = null;
          }
        });
      }
    }

    function destroy() {
      if (typeof unsubscribe === 'function') unsubscribe();
      doc?.removeEventListener('keydown', handleOverlayKeydown);
      clearTimeout(searchTimer);
      initialized = false;
    }

    return {
      init,
      destroy,
      setOverlayView,
      loadArrivals,
      loadRecommendations,
      loadPlaylist,
      openRecommendationsTab,
      renderDiscover,
      renderRecommendations,
      renderPlaylist,
      showToast,
    };
  }

  root.createDiscoverPlaylistWorkflow = createDiscoverPlaylistWorkflow;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      createDiscoverPlaylistWorkflow,
      formatPlatformShort,
      formatRecommendationExplanation,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
