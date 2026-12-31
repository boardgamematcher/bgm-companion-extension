/* global isKeyboardStarClick, starValueFromPointer, stepStarKeyboardPreview */
// Lightweight post-game BGA rating prompt (Direction A, Prototype A — BGM-1675).
// Runs on BGA /table* pages; observes end-of-game results without interfering with active play.
(function (root) {
  const PROMPT_HOST_ID = 'bgm-post-game-prompt';
  const TASTE_CARD_MIN_RATINGS = 3;

  function getGuardrails() {
    if (typeof BgmPostGameGuardrails !== 'undefined') return BgmPostGameGuardrails;
    if (root.BgmPostGameGuardrails) return root.BgmPostGameGuardrails;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('../lib/post-game-guardrails.js');
    }
    return null;
  }

  function getBgmClient() {
    if (typeof BgmClient !== 'undefined') return BgmClient;
    if (root.BgmClient) return root.BgmClient;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('../lib/bgm-client.js').BgmClient;
    }
    return null;
  }

  function getBadge() {
    if (typeof BgmBadge !== 'undefined') return BgmBadge;
    if (root.BgmBadge) return root.BgmBadge;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('./bgm-badge.js');
    }
    return null;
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

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/"/g, '&quot;');
  }

  function tr(key, subs, fallback) {
    try {
      const msg =
        typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function'
          ? chrome.i18n.getMessage(key, subs)
          : '';
      if (msg) return msg;
    } catch {
      // ignore
    }
    if (Array.isArray(subs) && subs.length > 0 && typeof fallback === 'string') {
      return subs.reduce((acc, val, idx) => acc.replace(`$${idx + 1}`, String(val)), fallback);
    }
    return fallback;
  }

  function removeHostAnimated(host) {
    if (!host) return;
    host.classList.add('bgm-hidden');
    setTimeout(() => host.remove(), 220);
  }

  function buildCoverMarkup(game, hasCover) {
    if (hasCover) {
      return `<div class="bgm-pg-cover" data-game-id="${escapeAttr(game.id)}"></div>`;
    }
    const initials = (game.name || '?').slice(0, 2).toUpperCase();
    return `<div class="bgm-pg-cover bgm-pg-cover--ph" aria-hidden="true">${escapeHtml(initials)}</div>`;
  }

  function buildTasteCardUrl(username) {
    const client = getBgmClient();
    const path = `/u/${encodeURIComponent(username)}?share=taste-card`;
    if (client && typeof client.bgmUrl === 'function') {
      return client.bgmUrl(path, 'post-game-taste-card');
    }
    return `https://boardgamematcher.com${path}`;
  }

  async function mountPostGamePrompt({
    doc = typeof document !== 'undefined' ? document : null,
    game,
    user,
    hasCover = false,
    playMeta = null,
    storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
    sendMessage = (msg) => chrome.runtime.sendMessage(msg),
    now = Date.now,
  }) {
    if (!doc || !doc.body || !game) return null;
    if (doc.getElementById(PROMPT_HOST_ID)) return null;

    const guardrails = getGuardrails();
    const badge = getBadge();
    if (!badge) return null;

    const { cssFiles, themeController, ready } = badge.prepare([
      'src/content/bga-post-game-prompt.css',
    ]);
    await ready;

    const coverHtml = buildCoverMarkup(game, hasCover);
    const badgeLabel = tr('postGameBadge', [], 'Game finished');
    const closeLabel = tr('cardDismiss', [], 'Dismiss');
    const catchphrase = tr(
      'postGameCatchphrase',
      [game.name],
      `You just finished ${game.name} — rate it to sharpen your recommendations and matches.`
    );
    const logPlayLabel = tr('postGameLogPlay', [], 'Log this play in my BGM diary');
    const optOutLabel = tr('postGameDontAskAgain', [], "Don't ask again for this game");
    const laterLabel = tr('postGameLater', [], 'Later');
    const rateAria = tr('cardYourRating', [], 'Your rating');

    const starsHtml = [1, 2, 3, 4, 5]
      .map(
        (n) =>
          `<button type="button" class="bgm-pg-star-btn" data-value="${n}" aria-label="${n} / 5" aria-pressed="false" title="${n} / 5">★</button>`
      )
      .join('');

    const hasTableId = Number.isSafeInteger(playMeta?.bgaTableId) && playMeta.bgaTableId > 0;
    const logRowHtml = hasTableId
      ? `<label class="bgm-pg-log-label">
           <input type="checkbox" class="bgm-pg-log-checkbox" checked />
           <span>${escapeHtml(logPlayLabel)}</span>
         </label>`
      : '';

    const host = badge.createDetailSurface({
      id: PROMPT_HOST_ID,
      themeController,
      cssFiles,
      doc,
      innerHtml: `
        <div class="bgm-pg-head">
          <div class="bgm-pg-brand">
            <span class="bgm-pg-logo">BGM</span>
            <span class="bgm-pg-brand-name">BoardGameMatcher</span>
            <span class="bgm-pg-badge">${escapeHtml(badgeLabel)}</span>
          </div>
          <button type="button" class="bgm-pg-close" title="${escapeAttr(closeLabel)}" aria-label="${escapeAttr(closeLabel)}">✕</button>
        </div>
        <div class="bgm-pg-content">
          <div class="bgm-pg-body">
            ${coverHtml}
            <div class="bgm-pg-info">
              <div class="bgm-pg-top">
                <p id="bgm-pg-title" class="bgm-pg-title" title="${escapeAttr(game.name)}">${escapeHtml(game.name)}</p>
                <span class="bgm-pg-scale" aria-live="polite">0.5–5★</span>
              </div>
              <p class="bgm-pg-catchphrase">${escapeHtml(catchphrase)}</p>
              <div class="bgm-pg-stars" role="group" aria-label="${escapeAttr(rateAria)}">${starsHtml}</div>
              <p class="bgm-pg-error" role="alert" aria-live="assertive" hidden></p>
            </div>
          </div>
          <div class="bgm-pg-foot">
            ${logRowHtml}
            <div class="bgm-pg-actions">
              <button type="button" class="bgm-pg-optout">${escapeHtml(optOutLabel)}</button>
              <button type="button" class="bgm-pg-later">${escapeHtml(laterLabel)}</button>
            </div>
          </div>
        </div>
      `,
    });

    const shadow = host.shadowRoot;
    const shadowWrap = shadow.querySelector('.bgm-shadow-root');
    if (shadowWrap) {
      shadowWrap.setAttribute('role', 'region');
      shadowWrap.setAttribute('aria-labelledby', 'bgm-pg-title');
    }
    const scaleEl = shadow.querySelector('.bgm-pg-scale');
    const errorEl = shadow.querySelector('.bgm-pg-error');
    const starBtns = [...shadow.querySelectorAll('.bgm-pg-star-btn')];
    const logCheckbox = shadow.querySelector('.bgm-pg-log-checkbox');
    let keyboardPreview = null;
    let confirmed = false;

    const ratings = getRatings();
    function applyStarVisual(upTo, committed = null, previewVal = null) {
      starBtns.forEach((btn) => {
        const n = Number(btn.dataset.value);
        btn.classList.remove('bgm-pg-star-on', 'bgm-pg-star-half');
        if (upTo >= n) btn.classList.add('bgm-pg-star-on');
        else if (upTo > n - 1) btn.classList.add('bgm-pg-star-half');
        btn.setAttribute(
          'aria-pressed',
          String(committed != null && committed > n - 1 && committed <= n)
        );
        const activePreview = previewVal != null && Math.ceil(previewVal) === n;
        btn.setAttribute('aria-label', `${activePreview ? previewVal : n} / 5`);
      });
      if (scaleEl) {
        scaleEl.textContent = upTo > 0 ? `${upTo.toFixed(1)} ★` : '0.5–5★';
      }
    }

    async function handleDismiss() {
      removeHostAnimated(host);
      await guardrails?.recordGameDismissed?.(storageLocal, game.id, now());
    }

    async function handleOptOut() {
      removeHostAnimated(host);
      await guardrails?.recordGameOptOut?.(storageLocal, game.id);
    }

    shadow.querySelector('.bgm-pg-close')?.addEventListener('click', handleDismiss);
    shadow.querySelector('.bgm-pg-later')?.addEventListener('click', handleDismiss);
    shadow.querySelector('.bgm-pg-optout')?.addEventListener('click', handleOptOut);
    shadow.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (confirmed) removeHostAnimated(host);
        else void handleDismiss();
      }
    });

    let submitting = false;

    function renderConfirmedState(score, playLogged) {
      const content = shadow.querySelector('.bgm-pg-content');
      if (!content) return;

      const savedTitle = tr(
        'postGameSavedTitle',
        [score.toFixed(1)],
        `✓ Rating saved: ${score.toFixed(1)} ★`
      );
      const savedSub = playLogged
        ? tr('postGameSavedWithPlay', [], 'BGA play logged in your BGM diary.')
        : tr('postGameSavedOnly', [game.name], `Rating saved for ${game.name}.`);
      const nextRatingsCount = Number(user?.ratings_count || 0) + 1;
      const showTasteCard = Boolean(user?.username) && nextRatingsCount >= TASTE_CARD_MIN_RATINGS;
      const tasteCardUrl = showTasteCard ? buildTasteCardUrl(user.username) : '';
      const tasteLabel = tr('postGameShareTasteCard', [], 'Share my Taste Card ↗');
      const doneCloseLabel = tr('postGameClose', [], 'Close');

      confirmed = true;
      content.innerHTML = `
        <div class="bgm-pg-done" role="status" aria-live="polite">
          <div class="bgm-pg-done-row">
            ${coverHtml}
            <div class="bgm-pg-info">
              <p class="bgm-pg-done-title">${escapeHtml(savedTitle)}</p>
              <p class="bgm-pg-done-sub">${escapeHtml(savedSub)}</p>
            </div>
          </div>
          <div class="bgm-pg-done-foot">
            ${
              showTasteCard
                ? `<a class="bgm-pg-taste-link" href="${escapeAttr(tasteCardUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(tasteLabel)}</a>`
                : '<span></span>'
            }
            <button type="button" class="bgm-pg-done-close">${escapeHtml(doneCloseLabel)}</button>
          </div>
        </div>
      `;

      const closeBtn = content.querySelector('.bgm-pg-done-close');
      closeBtn?.addEventListener('click', () => {
        removeHostAnimated(host);
      });

      const tasteLink = content.querySelector('.bgm-pg-taste-link');
      if (tasteLink) {
        tasteLink.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          Promise.resolve(sendMessage({ action: 'openTab', url: tasteCardUrl })).catch(() => {});
        });
      }

      if (closeBtn && typeof closeBtn.focus === 'function') {
        closeBtn.focus();
      }
    }

    starBtns.forEach((btn) => {
      const n = Number(btn.dataset.value);
      btn.addEventListener('mousemove', (e) => {
        if (submitting) return;
        keyboardPreview = null;
        applyStarVisual(ratings.starValueFromPointer(btn, n, e));
      });
      btn.addEventListener('mouseleave', () => {
        if (submitting) return;
        if (keyboardPreview == null) applyStarVisual(0);
      });
      btn.addEventListener('keydown', (e) => {
        if (submitting) return;
        const next = ratings.stepStarKeyboardPreview(e, keyboardPreview, n);
        if (next === null) return;
        e.preventDefault();
        e.stopPropagation();
        keyboardPreview = next;
        applyStarVisual(next, null, next);
        const target = starBtns[Math.ceil(next) - 1];
        if (target && target !== btn) target.focus();
      });
      btn.addEventListener('blur', (e) => {
        if (!submitting && !starBtns.includes(e.relatedTarget)) {
          keyboardPreview = null;
          applyStarVisual(0);
        }
      });
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (submitting) return;
        const score =
          ratings.isKeyboardStarClick(e) && keyboardPreview != null
            ? keyboardPreview
            : ratings.starValueFromPointer(btn, n, e);
        keyboardPreview = null;
        submitting = true;
        applyStarVisual(score, score);
        starBtns.forEach((s) => {
          s.disabled = true;
        });
        if (errorEl) errorEl.hidden = true;

        try {
          const ratingRes = await sendMessage({
            action: 'setGameRating',
            gameId: game.id,
            rating: score,
          });
          if (!ratingRes || !ratingRes.success) {
            throw new Error('rating_failed');
          }

          let playLogged = false;
          if (logCheckbox?.checked && hasTableId) {
            const playRecord = {
              gameName: game.name,
              ...(game.bgg_id != null ? { bggId: Number(game.bgg_id) } : { boardgame_id: game.id }),
              bga_table_id: playMeta.bgaTableId,
              played_at: playMeta.playedAt,
              player_count: playMeta.playerCount,
            };
            try {
              const playRes = await sendMessage({
                action: 'postPlays',
                platformSlug: 'board-game-arena',
                plays: [playRecord],
              });
              playLogged = Boolean(playRes && playRes.success);
            } catch {
              playLogged = false;
            }
          }

          renderConfirmedState(score, playLogged);
        } catch {
          submitting = false;
          starBtns.forEach((s) => {
            s.disabled = false;
          });
          applyStarVisual(0);
          if (errorEl) {
            errorEl.textContent = tr(
              'postGameSaveError',
              [],
              'Could not save rating. Please try again.'
            );
            errorEl.hidden = false;
          }
        }
      });
    });

    doc.body.appendChild(host);
    return host;
  }

  function skipPostGame(reason, meta) {
    if (typeof console !== 'undefined' && typeof console.debug === 'function') {
      console.debug('[BGM post-game] skipped:', reason, meta);
    }
    return { shown: false, reason };
  }

  async function runPostGamePromptFlow({
    doc = typeof document !== 'undefined' ? document : null,
    loc = typeof location !== 'undefined' ? location : null,
    storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
    sendMessage = (msg) => chrome.runtime.sendMessage(msg),
    now = Date.now,
  } = {}) {
    const guardrails = getGuardrails();
    if (!guardrails || !doc || !loc) return { shown: false, reason: 'unavailable' };
    if (!guardrails.isBgaTablePage(loc)) return { shown: false, reason: 'not_table_page' };
    if (!guardrails.isBgaEndgameDom(doc)) return { shown: false, reason: 'not_endgame' };
    if (doc.getElementById(PROMPT_HOST_ID)) return { shown: false, reason: 'already_mounted' };

    const title = guardrails.extractBgaTableGameTitle(doc);
    const bgaSlug = guardrails.extractBgaTableGameSlug?.(doc) || null;
    if (!title && !bgaSlug) {
      return skipPostGame('missing_title', { url: loc.href || null });
    }

    // Fast local pre-flight: zero network calls if toggles off or daily cap hit
    const prefs = await guardrails.readGuardrailPrefs(storageLocal);
    if (!guardrails.canCheckPostGamePromptLocally(prefs, now())) {
      const preDecision = guardrails.evaluatePostGameGuardrails({
        authenticated: true,
        ...prefs,
        game: { id: 'preflight' },
        userRating: null,
        now: now(),
      });
      return skipPostGame(preDecision.reason || 'local_blocked', { title, bgaSlug });
    }

    let resolved;
    try {
      resolved = await sendMessage({
        action: 'resolvePostGamePrompt',
        title,
        ...(bgaSlug ? { bgaSlug } : {}),
      });
    } catch {
      return skipPostGame('resolve_failed', { title, bgaSlug });
    }

    const decision = guardrails.evaluatePostGameGuardrails({
      authenticated: Boolean(resolved?.authenticated),
      ...prefs,
      game: resolved?.game || null,
      userRating: resolved?.userRating ?? null,
      now: now(),
    });

    if (!decision.allowed) {
      return skipPostGame(decision.reason, {
        title,
        bgaSlug,
        ...(resolved?.error ? { error: resolved.error } : {}),
      });
    }

    await guardrails.recordPromptShown(storageLocal, now());
    const playMeta = guardrails.extractBgaTablePlayMetadata(doc, loc, { now: now() });

    const host = await mountPostGamePrompt({
      doc,
      game: resolved.game,
      user: resolved.user,
      hasCover: Boolean(resolved.coverInjected ?? resolved.imageFetched),
      playMeta,
      storageLocal,
      sendMessage,
      now,
    });

    return { shown: Boolean(host), reason: null, host };
  }

  function initPostGameObserver({
    doc = typeof document !== 'undefined' ? document : null,
    loc = typeof location !== 'undefined' ? location : null,
    storageLocal = typeof chrome !== 'undefined' ? chrome.storage?.local : null,
    sendMessage = (msg) => chrome.runtime.sendMessage(msg),
    now = Date.now,
  } = {}) {
    const guardrails = getGuardrails();
    if (!guardrails || !doc || !loc || !guardrails.isBgaTablePage(loc)) return null;

    let checked = false;
    let inFlight = false;
    let debounceTimer = null;
    let observer = null;

    async function tryRun() {
      if (checked || inFlight) return;
      if (!guardrails.isBgaEndgameDom(doc)) return;
      inFlight = true;
      try {
        const res = await runPostGamePromptFlow({ doc, loc, storageLocal, sendMessage, now });
        if (res.reason !== 'not_endgame' && res.reason !== 'missing_title') {
          checked = true;
          observer?.disconnect();
        }
      } finally {
        inFlight = false;
      }
    }

    void tryRun();

    if (!checked && typeof MutationObserver !== 'undefined' && doc.body) {
      const ENDGAME_ATTR_IDS = new Set([
        'table-module',
        'table_main',
        'gametable_box',
        'table_status',
        'game_result_panel',
        'game_end_links',
        'game_result_content',
        'game_result',
        'endgame_result',
        'statistics',
        'table_stats',
        'ranking_result',
        'status_detailled',
      ]);
      const ENDGAME_DESCENDANT_SELECTOR =
        '#game_result_panel, #game_end_links, #game_result, #table_stats, [data-table-status]';
      observer = new MutationObserver((mutations) => {
        if (checked || inFlight) return;
        const relevant =
          !Array.isArray(mutations) ||
          mutations.some(
            (m) =>
              m.type !== 'attributes' ||
              m.attributeName === 'data-table-status' ||
              ENDGAME_ATTR_IDS.has(m.target?.id) ||
              Boolean(m.target?.querySelector?.(ENDGAME_DESCENDANT_SELECTOR))
          );
        if (!relevant) return;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          void tryRun();
        }, 300);
      });
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden', 'data-table-status'],
      });
    }

    return {
      disconnect() {
        clearTimeout(debounceTimer);
        observer?.disconnect();
      },
    };
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && typeof document !== 'undefined') {
    initPostGameObserver();
  }

  const api = {
    PROMPT_HOST_ID,
    mountPostGamePrompt,
    runPostGamePromptFlow,
    initPostGameObserver,
  };

  root.BgmPostGamePrompt = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
