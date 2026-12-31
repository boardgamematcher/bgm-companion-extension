/* global isKeyboardStarClick, starValueFromPointer, stepStarKeyboardPreview */
// Shared interactive in-page BGM game card (BGM-1484).
// Consumes src/lib/rating.js and BgmClient.gameUrl; mounted by both
// game-overlay.js ('overlay') and catalog-badges.js ('tooltip').
(function (global) {
  if (global.BgmGameCard) {
    if (typeof module !== 'undefined' && module.exports) {
      module.exports = global.BgmGameCard;
    }
    return;
  }

  function getRatings() {
    if (typeof isKeyboardStarClick === 'function') {
      return { isKeyboardStarClick, starValueFromPointer, stepStarKeyboardPreview };
    }
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('../lib/rating.js');
    }
    return null;
  }

  function tr(key, subs, fallback) {
    try {
      const msg =
        typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function'
          ? chrome.i18n.getMessage(key, subs)
          : '';
      if (msg) return msg;
    } catch (_) {
      // ignore
    }
    return fallback;
  }

  const COLLECTION_PILLS = [
    { type: 'wishlist', key: 'cardWishlist', fallback: '★ Wishlist' },
    { type: 'wanttoplay', key: 'cardWantToPlay', fallback: '▷ Want to play' },
    { type: 'own', key: 'cardOwn', fallback: '✓ Own' },
    { type: 'played', key: 'cardPlayed', fallback: '● Played' },
  ];

  const PLATFORM_SHORT_LABELS = {
    'board-game-arena': 'BGA',
    bga: 'BGA',
    yucata: 'Yucata',
    steam: 'Steam',
    tabletopia: 'Tabletopia',
    boiteajeux: 'Boîte à Jeux',
    'google-play': 'Google Play',
    'apple-app-store': 'App Store',
    spielbyweb: 'SpielByWeb',
    'vassal-1': 'Vassal',
    'tabletop-simulator-mod-tts-1': 'Tabletop Simulator',
    'rally-the-troops': 'Rally the Troops',
    brettspielwelt: 'BrettspielWelt',
  };

  const PLAYABILITY_ICONS = {
    online:
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
    tabletop:
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
  };

  function formatPlatformLabel(entry) {
    if (!entry) return '';
    if (typeof entry === 'object') {
      const slug = String(entry.slug || '')
        .trim()
        .toLowerCase();
      if (slug && PLATFORM_SHORT_LABELS[slug]) return PLATFORM_SHORT_LABELS[slug];
      return String(entry.name || entry.slug || '').trim();
    }
    const raw = String(entry).trim();
    if (!raw) return '';
    const lower = raw.toLowerCase();
    if (PLATFORM_SHORT_LABELS[lower]) return PLATFORM_SHORT_LABELS[lower];
    if (raw === lower && raw.includes('-')) {
      return raw
        .split('-')
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
    }
    return raw;
  }

  function buildPlayabilityHint(game) {
    const raw = Array.isArray(game?.digital_platforms) ? game.digital_platforms : [];
    const labels = [...new Set(raw.map(formatPlatformLabel).filter(Boolean))];
    if (labels.length > 0) {
      const visible = labels.slice(0, 2);
      const extra = labels.length - visible.length;
      const summary = extra > 0 ? `${visible.join(', ')} +${extra}` : visible.join(', ');
      const full = labels.join(', ');
      const text = tr('overlayHintPlayableOn', [summary], `Playable online: ${summary}`);
      const title =
        extra > 0 ? tr('overlayHintPlayableOn', [full], `Playable online: ${full}`) : text;
      return { text, tone: 'online', title };
    }
    const text = tr('overlayHintTabletopOnly', [], 'Tabletop only');
    return { text, tone: 'tabletop', title: text };
  }

  const VARIANTS = {
    overlay: {
      ratingInsideMeta: true,
      wrapRatingRow: true,
      wrapBodyAndFooter: true,
      coverClass: 'bgm-overlay-cover',
      infoWrapClass: 'bgm-overlay-info',
      metaWrapClass: 'bgm-overlay-meta',
      nameClass: 'bgm-overlay-game-name',
      ratingClass: 'bgm-overlay-rating',
      starsWrapClass: 'bgm-rating-stars',
      starsEmptyClass: 'bgm-stars-empty',
      starsFillClass: 'bgm-stars-fill',
      ratingValClass: 'bgm-rating-value',
      ratingDenomTag: 'span',
      ratingDenomClass: 'bgm-rating-denom',
      ratingTierClass: 'bgm-rating-label',
      pillsWrapClass: 'bgm-overlay-collection',
      pillClass: 'bgm-collection-pill',
      pillActiveClass: 'bgm-active',
      pillLoadingClass: 'bgm-loading',
      myRatingWrapClass: 'bgm-overlay-my-rating',
      myRatingLabelClass: 'bgm-my-rating-label',
      myStarsClass: 'bgm-my-stars',
      myStarClass: 'bgm-my-star',
      myStarOnClass: 'bgm-my-star-on',
      myStarHalfClass: 'bgm-my-star-half',
      linkClass: 'bgm-overlay-open-link',
      reviewLinkClass: 'bgm-overlay-write-review',
    },
    tooltip: {
      ratingInsideMeta: false,
      wrapRatingRow: false,
      wrapBodyAndFooter: false,
      coverClass: 'bgm-ct-cover',
      infoWrapClass: 'bgm-ct-head',
      metaWrapClass: '',
      nameClass: 'bgm-ct-name',
      ratingClass: 'bgm-ct-rating',
      starsWrapClass: 'bgm-ct-stars',
      starsEmptyClass: 'bgm-ct-s-empty',
      starsFillClass: 'bgm-ct-s-fill',
      ratingValClass: 'bgm-ct-rval',
      ratingDenomTag: 'small',
      ratingDenomClass: '',
      ratingTierClass: 'bgm-ct-rtier',
      pillsWrapClass: 'bgm-ct-pills',
      pillClass: 'bgm-ct-pill',
      pillActiveClass: 'bgm-ct-pill-on',
      pillLoadingClass: 'bgm-ct-loading',
      myRatingWrapClass: 'bgm-ct-my-rating',
      myRatingLabelClass: 'bgm-ct-my-rating-label',
      myStarsClass: 'bgm-ct-my-stars',
      myStarClass: 'bgm-ct-my-star',
      myStarOnClass: 'bgm-ct-my-star-on',
      myStarHalfClass: 'bgm-ct-my-star-half',
      linkClass: 'bgm-ct-link',
      reviewLinkClass: 'bgm-ct-link',
    },
  };

  function getRatingHelpers() {
    if (
      typeof global.pickDisplayRating === 'function' &&
      typeof global.ratingTier === 'function' &&
      typeof global.ratingFillPercent === 'function' &&
      typeof global.formatVoteCount === 'function'
    ) {
      return {
        pickDisplayRating: global.pickDisplayRating,
        ratingTier: global.ratingTier,
        ratingFillPercent: global.ratingFillPercent,
        formatVoteCount: global.formatVoteCount,
      };
    }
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
    return null;
  }

  function resolveGameUrl(slug, utmContent) {
    if (global.BgmClient && typeof global.BgmClient.gameUrl === 'function') {
      return global.BgmClient.gameUrl(slug, utmContent);
    }
    if (typeof BgmClient !== 'undefined' && typeof BgmClient.gameUrl === 'function') {
      return BgmClient.gameUrl(slug, utmContent);
    }
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      const { BgmClient: client } = module.require('../lib/bgm-client.js');
      return client.gameUrl(slug, utmContent);
    }
    return `https://boardgamematcher.com/game/${encodeURIComponent(slug)}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/"/g, '&quot;');
  }

  function defaultSendMessage(payload) {
    if (
      typeof chrome !== 'undefined' &&
      chrome.runtime &&
      typeof chrome.runtime.sendMessage === 'function'
    ) {
      return chrome.runtime.sendMessage(payload);
    }
    return Promise.reject(new Error('chrome.runtime.sendMessage unavailable'));
  }

  function dispatchOpenTab(send, url) {
    return Promise.resolve()
      .then(() => send({ action: 'openTab', url }))
      .catch(() => {
        if (typeof global.open === 'function') {
          global.open(url, '_blank', 'noopener');
        }
      });
  }

  /**
   * Bind capture-phase click handlers on links inside `root` so host-page
   * delegated click handlers cannot hijack or swallow BGM navigations.
   */
  function bindOpenTabLinks(root, sendMessage) {
    if (!root) return;
    const send = typeof sendMessage === 'function' ? sendMessage : defaultSendMessage;
    root.querySelectorAll('a[href]').forEach((a) => {
      if (a.dataset.bgmOpenTabBound) return;
      a.dataset.bgmOpenTabBound = '1';
      a.addEventListener(
        'click',
        (e) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          const url = a.href || a.getAttribute('href');
          if (url) dispatchOpenTab(send, url);
        },
        true
      );
    });
  }

  function buildRatingHtml(game, v) {
    const rating = getRatingHelpers();
    const bggRating = rating ? rating.pickDisplayRating(game) : null;
    if (bggRating == null) return '';

    const votesLabel = rating.formatVoteCount(game.users_rated);
    const votesSuffix = votesLabel ? tr('cardVotes', [votesLabel], ` · ${votesLabel} votes`) : '';
    const fillPct = rating.ratingFillPercent(bggRating);
    const tier = rating.ratingTier(bggRating);
    const denomCls = v.ratingDenomClass ? ` class="${v.ratingDenomClass}"` : '';
    const denomHtml = `<${v.ratingDenomTag}${denomCls}>/5</${v.ratingDenomTag}>`;

    const starsAndVal = `
      <div class="${v.starsWrapClass}" aria-label="${escapeAttr(tr('cardOutOf5', [bggRating.toFixed(1)], `${bggRating.toFixed(1)} out of 5`))}">
        <span class="${v.starsEmptyClass}">★★★★★</span>
        <span class="${v.starsFillClass}" style="width:${fillPct}%">★★★★★</span>
      </div>
      <span class="${v.ratingValClass}">${bggRating.toFixed(1)}${denomHtml}</span>
    `;
    const rowHtml = v.wrapRatingRow
      ? `<div class="bgm-rating-row">${starsAndVal}</div>`
      : starsAndVal;

    return `
      <div class="${v.ratingClass}">
        ${rowHtml}
        <span class="${v.ratingTierClass}">${escapeHtml(tier)}${escapeHtml(votesSuffix)}</span>
      </div>
    `;
  }

  function buildCardMarkup({
    v,
    game,
    collectionTypes,
    currentRating,
    hasCover,
    showReviewLink,
    gameUrl,
    hideWishlist = false,
    hideCommunityRating = false,
    contextHint = '',
    reportContext = null,
  }) {
    const activeTypes = new Set(collectionTypes || []);
    const coverHtml = hasCover
      ? `<div class="${v.coverClass}" data-game-id="${escapeAttr(game.id)}"></div>`
      : '';
    const ratingHtml = hideCommunityRating ? '' : buildRatingHtml(game, v);
    const nameHtml = `<p class="${v.nameClass}" title="${escapeAttr(game.name)}">${escapeHtml(game.name)}</p>`;

    const infoHtml = v.ratingInsideMeta
      ? `
        <div class="${v.infoWrapClass}">
          ${coverHtml}
          <div class="${v.metaWrapClass}">
            ${nameHtml}
            ${ratingHtml}
          </div>
        </div>
      `
      : `
        <div class="${v.infoWrapClass}">
          ${coverHtml}
          ${nameHtml}
        </div>
        ${ratingHtml}
      `;

    const pillsList = hideWishlist
      ? COLLECTION_PILLS.filter((p) => p.type !== 'wishlist')
      : COLLECTION_PILLS;
    const pillsHtml = pillsList
      .map(({ type, key, fallback }) => {
        const activeCls = activeTypes.has(type) ? ` ${v.pillActiveClass}` : '';
        const label = escapeHtml(tr(key, [], fallback));
        return `<button type="button" class="${v.pillClass}${activeCls}" data-type="${type}" aria-pressed="${activeTypes.has(type)}">${label}</button>`;
      })
      .join('');

    const myStarsHtml = [1, 2, 3, 4, 5]
      .map((n) => {
        const cls =
          currentRating >= n
            ? `${v.myStarClass} ${v.myStarOnClass}`
            : currentRating > n - 1
              ? `${v.myStarClass} ${v.myStarHalfClass}`
              : v.myStarClass;
        const pressed = currentRating > n - 1 && currentRating <= n;
        return `<button type="button" class="${cls}" data-value="${n}" aria-label="${n} / 5" aria-pressed="${pressed}" title="${n} / 5">★</button>`;
      })
      .join('');

    const openLinkHtml = `
      <a class="${v.linkClass}"
         href="${escapeAttr(gameUrl)}"
         target="_blank" rel="noopener noreferrer">
        ${escapeHtml(tr('cardOpenOnBgm', [], 'Open on BoardGameMatcher →'))}
      </a>
    `;
    const reviewLinkHtml = showReviewLink
      ? `
        <a class="${v.reviewLinkClass}"
           href="${escapeAttr(gameUrl)}#write-review"
           target="_blank" rel="noopener noreferrer">
          ${escapeHtml(tr('cardWriteReview', [], 'Write a review'))}
        </a>
      `
      : '';

    const contextHtml = contextHint
      ? `<div class="bgm-overlay-context">${escapeHtml(contextHint)}</div>`
      : '';

    const bodyInner = `
      ${infoHtml}
      ${contextHtml}
      <div class="${v.pillsWrapClass}">${pillsHtml}</div>
      <div class="${v.myRatingWrapClass}">
        <span class="${v.myRatingLabelClass}">${escapeHtml(tr('cardYourRating', [], 'Your rating'))}</span>
        <div class="${v.myStarsClass}" role="group" aria-label="${escapeAttr(tr('cardYourRating', [], 'Your rating'))}">${myStarsHtml}</div>
        <span class="bgm-stars-live bgm-sr-only" aria-live="polite"></span>
      </div>
    `;

    const reportHtml = buildReportRowMarkup(reportContext);

    if (v.wrapBodyAndFooter) {
      return `
        <div class="bgm-overlay-body">${bodyInner}</div>
        <div class="bgm-overlay-footer">${openLinkHtml}${reviewLinkHtml}</div>
        ${reportHtml}
      `;
    }

    return `${bodyInner}${openLinkHtml}${reviewLinkHtml}${reportHtml}`;
  }

  function bindCollectionPills(container, v, gameId, send) {
    container.querySelectorAll(`.${v.pillClass}`).forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (btn.classList.contains(v.pillLoadingClass)) return;

        const type = btn.dataset.type;
        const adding = !btn.classList.contains(v.pillActiveClass);
        btn.classList.add(v.pillLoadingClass);

        try {
          const res = await send({
            action: 'setCollectionType',
            gameId,
            collectionType: type,
            add: adding,
          });
          if (res && res.success) {
            btn.classList.toggle(v.pillActiveClass, adding);
            btn.setAttribute('aria-pressed', String(adding));
          }
        } catch (_) {
          // ignore
        } finally {
          btn.classList.remove(v.pillLoadingClass);
        }
      });
    });
  }

  function bindRatingStars(container, v, gameId, initialRating, gameUrl, send) {
    const ratings = getRatings();
    let currentRating = initialRating;
    let keyboardPreview = null;
    const starBtns = [...container.querySelectorAll(`.${v.myStarClass}`)];
    const liveEl = container.querySelector('.bgm-stars-live');
    const rateLblEl = container.querySelector('.bgm-u-rate-lbl');
    const defaultRateLabel = rateLblEl ? rateLblEl.textContent : '';

    function applyStarVisual(upTo, committed = currentRating, previewVal = null) {
      starBtns.forEach((s) => {
        const n = Number(s.dataset.value);
        s.classList.remove(v.myStarOnClass, v.myStarHalfClass);
        if (upTo >= n) s.classList.add(v.myStarOnClass);
        else if (upTo > n - 1) s.classList.add(v.myStarHalfClass);
        s.setAttribute('aria-pressed', String(committed > n - 1 && committed <= n));
        const activePreview = previewVal != null && Math.ceil(previewVal) === n;
        s.setAttribute('aria-label', `${activePreview ? previewVal : n} / 5`);
      });
      if (rateLblEl) {
        if (upTo > 0) {
          rateLblEl.textContent = `${Number(upTo).toFixed(1)}★`;
          rateLblEl.classList.add('bgm-u-rate-lbl--val');
        } else {
          rateLblEl.textContent = defaultRateLabel;
          rateLblEl.classList.remove('bgm-u-rate-lbl--val');
        }
      }
      if (liveEl) {
        liveEl.textContent = previewVal != null ? `${previewVal} / 5` : '';
      }
    }

    if (initialRating > 0) {
      applyStarVisual(initialRating, initialRating);
    }

    starBtns.forEach((btn) => {
      const n = Number(btn.dataset.value);
      btn.addEventListener('mousemove', (e) => {
        keyboardPreview = null;
        applyStarVisual(ratings.starValueFromPointer(btn, n, e));
      });
      btn.addEventListener('mouseleave', () => {
        if (keyboardPreview == null) applyStarVisual(currentRating);
      });
      btn.addEventListener('keydown', (e) => {
        const next = ratings.stepStarKeyboardPreview(e, keyboardPreview, n);
        if (next === null) return;
        e.preventDefault();
        e.stopPropagation();
        keyboardPreview = next;
        applyStarVisual(next, currentRating, next);
        const target = starBtns[Math.ceil(next) - 1];
        if (target && target !== btn) target.focus();
      });
      btn.addEventListener('blur', (e) => {
        if (!starBtns.includes(e.relatedTarget)) {
          keyboardPreview = null;
          applyStarVisual(currentRating);
        }
      });
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const value =
          ratings.isKeyboardStarClick(e) && keyboardPreview != null
            ? keyboardPreview
            : ratings.starValueFromPointer(btn, n, e);
        keyboardPreview = null;
        const prevRating = currentRating;
        const newRating = value === currentRating ? 0 : value;
        currentRating = newRating;
        applyStarVisual(newRating, newRating);

        try {
          const res = await send({
            action: 'setGameRating',
            gameId,
            rating: newRating || null,
          });
          if (!res || !res.success) {
            currentRating = prevRating;
            applyStarVisual(prevRating, prevRating);
            if (res?.status === 401) {
              Promise.resolve()
                .then(() => send({ action: 'openTab', url: gameUrl }))
                .catch(() => {});
            }
          }
        } catch (_) {
          currentRating = prevRating;
          applyStarVisual(prevRating, prevRating);
        }
      });
    });
  }

  const NON_RETAIL_REPORT_DOMAINS = [
    'boardgamearena.com',
    'boardgamegeek.com',
    'yucata.de',
    'tabletopia.com',
    'ludopedia.com.br',
    'boardgamematcher.com',
  ];

  function isNonRetailReportDomain(domain) {
    return NON_RETAIL_REPORT_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
  }

  function sanitizeSuggestedTitle(rawTitle) {
    if (typeof rawTitle !== 'string') return null;
    const cleaned = rawTitle
      .replace(/https?:\/\/\S+/gi, '')
      .trim()
      .slice(0, 255);
    return cleaned || null;
  }

  function normalizeReportContext(rawContext) {
    if (!rawContext || typeof rawContext !== 'object') return null;
    if (typeof rawContext.shopDomain !== 'string') return null;
    const cleanDomain = rawContext.shopDomain
      .trim()
      .toLowerCase()
      .replace(/^www\./, '');
    if (!cleanDomain || isNonRetailReportDomain(cleanDomain)) return null;
    return {
      shopDomain: cleanDomain,
      externalId:
        typeof rawContext.externalId === 'string' && rawContext.externalId.trim()
          ? rawContext.externalId.trim()
          : null,
      gtin14:
        typeof rawContext.gtin14 === 'string' && /^\d{14}$/.test(rawContext.gtin14.trim())
          ? rawContext.gtin14.trim()
          : null,
      suggestedTitle: sanitizeSuggestedTitle(rawContext.suggestedTitle),
    };
  }

  function buildReportRowMarkup(reportContext) {
    if (!reportContext) return '';
    return `
      <div class="bgm-u-report-row">
        <span class="bgm-u-report-hint">${escapeHtml(tr('cardWrongGameWhy', [], 'Auto-detected'))}</span>
        <button
          type="button"
          class="bgm-u-report-btn"
          title="${escapeAttr(tr('cardWrongGameTooltip', [], 'Report an incorrect shop match anonymously (no URL or account sent) to improve BGM matching.'))}"
        >${escapeHtml(tr('cardWrongGame', [], 'Wrong game?'))}</button>
      </div>
    `;
  }

  function bindReportButton(container, game, reportContext, send) {
    if (!container || !reportContext) return;
    const row = container.querySelector('.bgm-u-report-row');
    const btn = row?.querySelector('.bgm-u-report-btn');
    if (!row || !btn) return;

    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      btn.disabled = true;
      const defaultLabel = tr('cardWrongGame', [], 'Wrong game?');
      btn.textContent = tr('cardWrongGameSending', [], 'Sending…');

      try {
        const res = await send({
          action: 'reportWrongGame',
          shopDomain: reportContext.shopDomain,
          matchedBoardgameId: String(game.id),
          ...(reportContext.externalId ? { externalId: reportContext.externalId } : {}),
          ...(reportContext.gtin14 ? { gtin14: reportContext.gtin14 } : {}),
          reason: 'wrong_game',
          ...(reportContext.suggestedTitle ? { suggestedTitle: reportContext.suggestedTitle } : {}),
        });
        if (res && res.ok) {
          row.innerHTML = `<span class="bgm-u-report-done">${escapeHtml(tr('cardWrongGameSent', [], 'Reported, thanks!'))}</span>`;
          return;
        }
      } catch (_) {
        // ignore network/message errors and allow retry
      }
      btn.disabled = false;
      btn.textContent = defaultLabel;
    });
  }

  /**
   * Unified Prototype A compact game card — shared across BGA/shop overlays
   * and catalog hover popovers, synced with the popup & BGM design system.
   */
  function buildStripMarkup({
    game,
    collectionTypes,
    currentRating,
    hasCover,
    coverPending = false,
    hideCommunityRating = false,
    contextHint,
    contextTone = '',
    contextTitle = '',
    reportContext = null,
  }) {
    const rating = getRatingHelpers();
    const bggRating = !hideCommunityRating && rating ? rating.pickDisplayRating(game) : null;
    const votesLabel = rating && bggRating != null ? rating.formatVoteCount(game.users_rated) : '';
    const inPlaylist = new Set(collectionTypes || []).has('wanttoplay');

    const coverTitle = tr(
      'cardMatchedBoxTooltip',
      [],
      'Matched BGM box — verify it matches this product'
    );
    const initials = formatCoverInitials(game);
    const coverHtml = hasCover
      ? `<div class="bgm-overlay-cover bgm-ct-cover bgm-u-cover" data-game-id="${escapeAttr(game.id)}" title="${escapeAttr(coverTitle)}"></div>`
      : coverPending
        ? `<div class="bgm-overlay-cover bgm-ct-cover bgm-u-cover bgm-u-cover--loading" data-game-id="${escapeAttr(game.id)}" title="${escapeAttr(coverTitle)}"></div>`
        : `<div class="bgm-u-cover bgm-u-cover--ph" aria-hidden="true" title="${escapeAttr(coverTitle)}">${escapeHtml(initials)}</div>`;

    const commHtml =
      bggRating != null
        ? `<div class="bgm-u-comm"><span class="bgm-strip-comm">★ ${bggRating.toFixed(1)}</span>${
            votesLabel ? ` <span class="bgm-u-votes">(${escapeHtml(votesLabel)})</span>` : ''
          }</div>`
        : '';

    const myStarsHtml = [1, 2, 3, 4, 5]
      .map((n) => {
        const cls =
          currentRating >= n
            ? 'bgm-my-star bgm-my-star-on'
            : currentRating > n - 1
              ? 'bgm-my-star bgm-my-star-half'
              : 'bgm-my-star';
        const pressed = currentRating > n - 1 && currentRating <= n;
        return `<button type="button" class="${cls}" data-value="${n}" aria-label="${n} / 5" aria-pressed="${pressed}" title="${n} / 5">★</button>`;
      })
      .join('');

    const plLabel = inPlaylist
      ? tr('popupInPlaylistShort', [], 'To play')
      : tr('popupAddPlaylistShort', [], 'To play');
    const plIcon = `<svg width="12" height="12" viewBox="0 0 24 24" fill="${inPlaylist ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>`;
    const plCls = inPlaylist
      ? 'bgm-collection-pill bgm-strip-pl bgm-active'
      : 'bgm-collection-pill bgm-strip-pl';
    const toneCls =
      contextTone === 'online'
        ? ' bgm-u-hint--online'
        : contextTone === 'tabletop'
          ? ' bgm-u-hint--tabletop'
          : '';
    const iconHtml = PLAYABILITY_ICONS[contextTone] || '';
    const titleAttr = contextTitle ? ` title="${escapeAttr(contextTitle)}"` : '';
    const hintHtml = contextHint
      ? `<div class="bgm-u-hint${toneCls}"${titleAttr}>${iconHtml}<span>${escapeHtml(contextHint)}</span></div>`
      : '';

    return `
      <div class="bgm-u-card bgm-strip-card">
        <div class="bgm-u-body">
          ${coverHtml}
          <div class="bgm-u-info">
            <div class="bgm-u-head-row">
              <div class="bgm-u-top">
                <span class="bgm-u-badge" aria-hidden="true">BGM</span>
                <div class="bgm-u-title" title="${escapeAttr(game.name)}">${escapeHtml(game.name)}</div>
                ${commHtml}
              </div>
              <div class="bgm-u-stars-row">
                <div class="bgm-my-stars" role="group" aria-label="${escapeAttr(tr('cardYourRating', [], 'Your rating'))}">${myStarsHtml}</div>
                <span class="bgm-u-rate-lbl">${escapeHtml(tr('cardYourRating', [], 'Your rating'))}</span>
                <span class="bgm-stars-live bgm-sr-only" aria-live="polite"></span>
              </div>
            </div>
            ${hintHtml}
          </div>
        </div>
        <div class="bgm-u-foot">
          <div class="bgm-u-foot-actions">
            <button type="button" class="${plCls}" data-type="wanttoplay" aria-pressed="${inPlaylist}">${plIcon}<span>${escapeHtml(plLabel)}</span></button>
            <a class="bgm-overlay-open-link bgm-u-link" href="${escapeAttr(resolveGameUrl(game.slug, 'overlay-cta'))}" target="_blank" rel="noopener noreferrer">${escapeHtml(tr('overlayViewOnSite', [], 'View on the site ↗'))}</a>
          </div>
          ${buildReportRowMarkup(reportContext)}
        </div>
      </div>
    `;
  }

  function mount(
    container,
    {
      variant = 'overlay',
      game,
      collectionTypes = [],
      userRating = null,
      hasCover = false,
      coverPending = false,
      showReviewLink = false,
      hideWishlist = false,
      hideCommunityRating = false,
      contextHint = '',
      contextTone = '',
      contextTitle = '',
      reportContext = null,
      sendMessage,
    } = {}
  ) {
    if (!container || !game) return null;

    const v = VARIANTS[variant] || VARIANTS.overlay;
    const send = typeof sendMessage === 'function' ? sendMessage : defaultSendMessage;
    const initialRating = userRating != null && Number(userRating) > 0 ? Number(userRating) : 0;
    const gameUrl = resolveGameUrl(game.slug);
    const normalizedReport = normalizeReportContext(reportContext);

    if (variant === 'strip') {
      container.innerHTML = buildStripMarkup({
        game,
        collectionTypes,
        currentRating: initialRating,
        hasCover: Boolean(hasCover),
        coverPending: Boolean(coverPending),
        hideCommunityRating: Boolean(hideCommunityRating),
        gameUrl,
        contextHint: typeof contextHint === 'string' ? contextHint : '',
        contextTone: typeof contextTone === 'string' ? contextTone : '',
        contextTitle: typeof contextTitle === 'string' ? contextTitle : '',
        reportContext: normalizedReport,
      });
      bindOpenTabLinks(container, send);
      bindCollectionPills(container, v, game.id, send);
      bindRatingStars(container, v, game.id, initialRating, gameUrl, send);
      bindReportButton(container, game, normalizedReport, send);
      const plBtn = container.querySelector('.bgm-strip-pl');
      if (plBtn) {
        const obs = new MutationObserver(() => {
          const active = plBtn.classList.contains('bgm-active');
          plBtn.setAttribute('aria-pressed', String(active));
          const svg = plBtn.querySelector('svg');
          if (svg) svg.setAttribute('fill', active ? 'currentColor' : 'none');
          const labelSpan = plBtn.querySelector('span');
          const nextLabel = active
            ? tr('popupInPlaylistShort', [], 'To play')
            : tr('popupAddPlaylistShort', [], 'To play');
          if (labelSpan) {
            labelSpan.textContent = nextLabel;
          } else {
            plBtn.textContent = nextLabel;
          }
        });
        obs.observe(plBtn, { attributes: true, attributeFilter: ['class'] });
      }
      return container;
    }

    container.innerHTML = buildCardMarkup({
      v,
      game,
      collectionTypes,
      currentRating: initialRating,
      hasCover: Boolean(hasCover),
      showReviewLink: Boolean(showReviewLink),
      gameUrl,
      hideWishlist: Boolean(hideWishlist),
      hideCommunityRating: Boolean(hideCommunityRating),
      contextHint: typeof contextHint === 'string' ? contextHint : '',
      reportContext: normalizedReport,
    });

    bindOpenTabLinks(container, send);
    bindCollectionPills(container, v, game.id, send);
    bindRatingStars(container, v, game.id, initialRating, gameUrl, send);
    bindReportButton(container, game, normalizedReport, send);

    return container;
  }

  function formatCoverInitials(game) {
    return String(game?.name || '?')
      .slice(0, 2)
      .toUpperCase();
  }

  function setCoverState(container, game, loaded) {
    const coverEl = container?.querySelector?.('.bgm-u-cover');
    if (!coverEl) return;
    coverEl.classList.remove('bgm-u-cover--loading');
    if (!loaded) {
      coverEl.classList.add('bgm-u-cover--ph');
      coverEl.setAttribute('aria-hidden', 'true');
      coverEl.textContent = formatCoverInitials(game);
    }
  }

  const BgmGameCard = {
    mount,
    setCoverState,
    bindOpenTabLinks,
    buildPlayabilityHint,
    formatPlatformLabel,
  };

  global.BgmGameCard = BgmGameCard;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = BgmGameCard;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
