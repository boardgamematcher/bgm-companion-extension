// Auth/Locale Sync, Unread Messages Banner, Dashboard, Theme, Bottom Nav & More Tab (BGM-1487).
// Loaded via <script src="dashboard-more.js"> in popup.html and CommonJS require() in Jest.
(function (root) {
  function resolveHelpers() {
    if (root.BgmPopupHelpers) return root.BgmPopupHelpers;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('./popup-state.js').BgmPopupHelpers;
    }
    return null;
  }

  function resolvePlaySiteContexts() {
    if (root.PLAY_SITE_CONTEXTS) return root.PLAY_SITE_CONTEXTS;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('./popup-state.js').PLAY_SITE_CONTEXTS;
    }
    return new Set(['bga', 'yucata', 'bgg', 'tabletopia', 'ludopedia']);
  }

  function createDashboardMoreWorkflow({
    state,
    bgmClient = typeof BgmClient !== 'undefined' ? BgmClient : null,
    i18n,
    doc = typeof document !== 'undefined' ? document : null,
    chromeApi = typeof chrome !== 'undefined' ? chrome : null,
    switchTab,
    win = typeof window !== 'undefined' ? window : null,
  } = {}) {
    const helpers = resolveHelpers();
    const playContexts = resolvePlaySiteContexts();
    const tabsApi = chromeApi?.tabs || null;
    const runtimeApi = chromeApi?.runtime || null;
    const storageLocal = chromeApi?.storage?.local || null;

    let initialized = false;
    let unsubscribe = null;
    let displayModeHintDismissed = true;
    const boundHandlers = [];
    const flashTimers = [];

    function defaultSwitchTab(tabId) {
      if (!doc) return;
      doc.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
      doc.querySelectorAll('.bn-item').forEach((b) => {
        const active = b.id === `bn-${tabId}`;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
        b.setAttribute('tabindex', active ? '0' : '-1');
      });
      doc.getElementById(`tab-${tabId}`)?.classList.add('active');
    }

    const activeSwitchTab = typeof switchTab === 'function' ? switchTab : defaultSwitchTab;

    function resolveBgmI18n() {
      if (i18n && typeof i18n.setLocale === 'function') return i18n;
      return win?.bgmI18n || globalThis.bgmI18n || null;
    }

    function t(key, substitutions, fallback = '') {
      if (i18n && typeof i18n.getMessage === 'function' && key) {
        const msg = i18n.getMessage(key, substitutions);
        if (msg) return msg;
      }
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

    function renderManifestVersion() {
      const el = doc?.getElementById('more-version');
      const settingsEl = doc?.getElementById('settings-version');
      const version = runtimeApi?.getManifest?.()?.version;
      if (el && version) {
        el.textContent = t(
          'popupVersionTagged',
          [version],
          `BGM Companion v${version} · open source`
        );
      }
      if (settingsEl && version) {
        settingsEl.textContent = `v${version}`;
      }
    }

    const SUN_ICON_SVG =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
    const MOON_ICON_SVG =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

    function applyTheme(theme) {
      if (!doc) return;
      const icon = doc.getElementById('theme-icon');
      if (theme === 'light') {
        doc.body.classList.add('light');
        if (icon) icon.innerHTML = SUN_ICON_SVG;
      } else {
        doc.body.classList.remove('light');
        if (icon) icon.innerHTML = MOON_ICON_SVG;
      }
    }

    function renderDisplayMode(mode) {
      if (!doc) return;
      const isInline = mode === 'inline';
      const badgeBtn = doc.getElementById('display-mode-badge');
      const inlineBtn = doc.getElementById('display-mode-inline');
      const subEl = doc.getElementById('display-mode-sub');

      if (badgeBtn) {
        badgeBtn.classList.toggle('active', !isInline);
        badgeBtn.setAttribute('aria-pressed', String(!isInline));
      }
      if (inlineBtn) {
        inlineBtn.classList.toggle('active', isInline);
        inlineBtn.setAttribute('aria-pressed', String(isInline));
      }
      if (subEl) {
        const key = isInline ? 'popupDisplayModeInlineSub' : 'popupDisplayModeBadgeSub';
        const fallback = isInline
          ? 'Rating and "See more" bar under covers'
          : 'BGM badge (details on hover)';
        subEl.setAttribute('data-i18n', key);
        subEl.textContent = t(key, [], fallback);
      }
    }

    function syncDisplayModeVisibility(siteContext) {
      if (!doc) return;
      const isShop = siteContext === 'shop';
      const stripEl = doc.getElementById('strip-display-mode');
      const hintEl = doc.getElementById('display-mode-hint');
      if (stripEl) stripEl.style.display = isShop ? '' : 'none';
      if (hintEl) hintEl.style.display = isShop && !displayModeHintDismissed ? '' : 'none';
    }

    async function loadDisplayMode() {
      const data = await helpers.storageGet(storageLocal, [
        'catalogDisplayMode',
        'bgmDisplayModeHintDismissed',
      ]);
      const mode = data?.catalogDisplayMode === 'inline' ? 'inline' : 'badge';
      displayModeHintDismissed = Boolean(data?.bgmDisplayModeHintDismissed);
      renderDisplayMode(mode);
      syncDisplayModeVisibility(state?.getState?.()?.siteContext);
      return mode;
    }

    function setDisplayMode(mode) {
      const nextMode = mode === 'inline' ? 'inline' : 'badge';
      displayModeHintDismissed = true;
      helpers.storageSet(storageLocal, {
        catalogDisplayMode: nextMode,
        bgmDisplayModeHintDismissed: true,
      });
      renderDisplayMode(nextMode);
      const hintEl = doc?.getElementById('display-mode-hint');
      if (hintEl) hintEl.style.display = 'none';
      return nextMode;
    }

    function dismissDisplayModeHint() {
      displayModeHintDismissed = true;
      helpers.storageSet(storageLocal, { bgmDisplayModeHintDismissed: true });
      const hintEl = doc?.getElementById('display-mode-hint');
      if (hintEl) hintEl.style.display = 'none';
    }

    async function loadTheme() {
      const data = await helpers.storageGet(storageLocal, 'theme');
      const theme = data?.theme || 'dark';
      applyTheme(theme);
      return theme;
    }

    function toggleTheme() {
      if (!doc) return 'dark';
      const isLight = doc.body.classList.contains('light');
      const newTheme = isLight ? 'dark' : 'light';
      helpers.storageSet(storageLocal, { theme: newTheme });
      applyTheme(newTheme);
      return newTheme;
    }

    function syncUiLocaleFromUser(user) {
      const lang = user && user.preferred_language;
      const bgmI18nApi = resolveBgmI18n();
      if (!lang || !bgmI18nApi || typeof bgmI18nApi.setLocale !== 'function') return;
      return Promise.resolve(bgmI18nApi.setLocale(lang))
        .then(() => {
          renderManifestVersion();
        })
        .catch((err) => {
          console.warn('Failed to sync UI locale from BGM profile:', err);
        });
    }

    function renderAvatar(user) {
      const avatar = doc?.getElementById('user-avatar');
      if (!avatar) return;
      const displayName = user.display_name || user.username || '';
      const initial = (displayName || '?').charAt(0).toUpperCase();
      avatar.textContent = '';
      avatar.classList.remove('has-image');

      if (user.avatar_url) {
        const img = doc.createElement('img');
        const url = /^https?:\/\//i.test(user.avatar_url)
          ? user.avatar_url
          : bgmClient.bgmUrl(user.avatar_url);
        img.src = url;
        img.alt = '';
        img.addEventListener('error', () => {
          avatar.textContent = initial;
          avatar.classList.remove('has-image');
        });
        avatar.appendChild(img);
        avatar.classList.add('has-image');
      } else {
        avatar.textContent = initial;
      }

      const avatarLabel = t('popupAvatarUserTooltip', [displayName], displayName);
      avatar.title = avatarLabel;
      avatar.setAttribute('aria-label', avatarLabel);
      avatar.style.display = '';
      if (user.username) {
        avatar.dataset.profileUrl = bgmClient.userProfileUrl(user.username, 'profile');
      } else {
        delete avatar.dataset.profileUrl;
      }
    }

    async function loadBgaStats(user) {
      if (!user || !doc) return;
      const playsLink = doc.getElementById('bgaPlaysLink');
      if (playsLink && user.username) {
        playsLink.href = bgmClient.bgmUrl(
          `/u/${encodeURIComponent(user.username)}?tab=diary`,
          'bga-plays-history'
        );
      }
      try {
        const res = await bgmClient.request('/api/plays/summary');
        if (!res.ok) return;
        const { total_plays, win_rate } = await res.json();
        const dashImportSub = doc.getElementById('dash-import-sub');
        if (dashImportSub) {
          if (total_plays > 0) {
            dashImportSub.removeAttribute('data-i18n');
            dashImportSub.textContent = t(
              'dashImportSubSynced',
              [String(total_plays)],
              `${total_plays} plays imported · sync new plays`
            );
          } else {
            dashImportSub.setAttribute('data-i18n', 'dashImportSubEmpty');
            dashImportSub.textContent = t(
              'dashImportSubEmpty',
              [],
              'Import your plays to sharpen recommendations'
            );
          }
        }
        const statText = doc.getElementById('bgaStatText');
        const statsRow = doc.getElementById('bgaStatsRow');
        if (!statText || !statsRow) return;
        const hasWinRate = win_rate !== null && win_rate !== undefined;
        const key = hasWinRate ? 'popupBgaStats' : 'popupBgaStatsNoRate';
        const args = hasWinRate ? [String(total_plays), String(win_rate)] : [String(total_plays)];
        const fallback = hasWinRate
          ? `${total_plays} plays · ${win_rate}% win rate`
          : `${total_plays} plays`;
        statText.textContent = t(key, args, fallback);
        statsRow.style.display = '';
      } catch (_e) {
        // stats are optional
      }
    }

    async function loadMsgBanner() {
      const banner = doc?.getElementById('msg-banner');
      if (!banner) return;
      const { unreadMessages } = await helpers.storageGet(storageLocal, 'unreadMessages');
      if (!unreadMessages || unreadMessages.count < 1) {
        banner.style.display = 'none';
        return;
      }
      const { count, senders } = unreadMessages;
      let label;
      if (senders && senders.length > 0) {
        const names = senders.slice(0, 2).join(', ');
        label =
          count === 1
            ? t('msgBannerNewMessageFrom', [names], `New message from ${names}`)
            : t(
                'msgBannerNewMessagesFrom',
                [String(count), names],
                `${count} new messages from ${names}`
              );
      } else {
        label =
          count === 1
            ? t('msgBannerNewMessage', [], '1 new message')
            : t('msgBannerNewMessages', [String(count)], `${count} new messages`);
      }
      const textEl = doc.getElementById('msg-banner-text');
      if (textEl) textEl.textContent = label;
      const msgUrl = bgmClient.bgmUrl('/messages', 'msg-banner');
      banner.href = msgUrl;
      banner.onclick = (e) => {
        e.preventDefault();
        createTab(msgUrl);
      };
      banner.style.display = '';
    }

    function setDashHref(id, url) {
      const el = doc?.getElementById(id);
      if (el) el.dataset.href = url;
    }

    async function loadDashMatches() {
      const sub = doc?.getElementById('dash-matches-sub');
      try {
        const res = await bgmClient.request('/api/matches/new');
        if (!res.ok) return;
        const data = await res.json();
        const matches = data.matches || [];
        if (!sub) return;
        if (matches.length > 0) {
          const badge = doc.getElementById('dash-matches-badge');
          if (badge) {
            badge.textContent = String(matches.length);
            badge.style.display = '';
          }
          doc.getElementById('dash-matches')?.classList.add('has-badge');
          const names = matches
            .slice(0, 2)
            .map((m) => m.username)
            .join(', ');
          sub.textContent = `${names}${matches.length > 2 ? ` +${matches.length - 2}` : ''}`;
        } else {
          sub.textContent = t('dashMatchesNone', [], 'No new matches');
        }
      } catch (_e) {
        if (sub) sub.textContent = t('dashMatchesFallback', [], 'Find players');
      }
    }

    async function loadDashNotifications() {
      const sub = doc?.getElementById('dash-notifs-sub');
      try {
        const res = await bgmClient.request('/api/notifications/count');
        if (!res.ok) return;
        const text = (await res.text()).trim();
        const count = parseInt(text, 10) || 0;
        if (!sub) return;
        if (count > 0) {
          const badge = doc.getElementById('dash-notifs-badge');
          if (badge) {
            badge.textContent = String(count);
            badge.style.display = '';
          }
          doc.getElementById('dash-notifs')?.classList.add('has-badge');
          sub.textContent = t(
            count === 1 ? 'dashNotifsUnread' : 'dashNotifsUnreadPlural',
            [String(count)],
            `${count} unread`
          );
        } else {
          sub.textContent = t('dashNotifsNone', [], 'All caught up');
        }
      } catch (_e) {
        if (sub) sub.textContent = '';
      }
    }

    async function loadDashboard(user) {
      if (!doc) return;
      const loggedOutEl = doc.getElementById('dash-logged-out');
      const loggedInEl = doc.getElementById('dash-logged-in');
      if (loggedOutEl) loggedOutEl.style.display = 'none';
      if (loggedInEl) loggedInEl.style.display = '';

      if (user?.username) {
        const u = encodeURIComponent(user.username);
        setDashHref('dash-link-home', bgmClient.bgmUrl('/', 'dash-home'));
        setDashHref('dash-link-plays', bgmClient.bgmUrl(`/u/${u}?tab=diary`, 'dash-plays'));
        setDashHref(
          'dash-link-collections',
          bgmClient.bgmUrl(`/collections/${u}`, 'dash-collections')
        );
        setDashHref(
          'dash-link-want-to-play',
          bgmClient.bgmUrl('/collections/me/want-to-play', 'dash-want-to-play')
        );
        setDashHref(
          'dash-link-wishlist',
          bgmClient.bgmUrl(`/collections/${u}?tab=wishlist`, 'dash-wishlist')
        );
      }

      setDashHref('dash-messages', bgmClient.bgmUrl('/messages', 'dash-messages'));
      setDashHref('dash-matches', bgmClient.bgmUrl('/friends/suggestions', 'dash-matches'));
      setDashHref('dash-notifs', bgmClient.bgmUrl('/notifications', 'dash-notifs'));

      const { unreadMessages } = await helpers.storageGet(storageLocal, 'unreadMessages');
      const msgBadge = doc.getElementById('dash-messages-badge');
      const msgRow = doc.getElementById('dash-messages');
      const msgSub = doc.getElementById('dash-messages-sub');

      if (unreadMessages && unreadMessages.count > 0) {
        const { count, senders } = unreadMessages;
        if (msgBadge) {
          msgBadge.textContent = String(count);
          msgBadge.style.display = '';
        }
        msgRow?.classList.add('has-badge');
        if (msgSub) {
          const names = senders && senders.length > 0 ? senders.slice(0, 2).join(', ') : '';
          msgSub.textContent = names
            ? t('dashMsgFrom', [names], `From ${names}`)
            : t(
                count === 1 ? 'dashMsgUnread' : 'dashMsgUnreadPlural',
                [String(count)],
                `${count} unread`
              );
        }
      } else {
        if (msgBadge) msgBadge.style.display = 'none';
        msgRow?.classList.remove('has-badge');
        if (msgSub) msgSub.textContent = t('dashMsgNone', [], 'No unread messages');
      }

      await Promise.all([loadDashMatches(), loadDashNotifications()]);
    }

    function applyLoggedInUi(user) {
      if (!doc) return;
      renderAvatar(user);
      const signinCard = doc.getElementById('extract-signin-card');
      const bgaTeaserRow = doc.getElementById('bgaTeaserRow');
      if (signinCard) signinCard.style.display = 'none';
      if (bgaTeaserRow) bgaTeaserRow.style.display = 'none';
      loadBgaStats(user);
      loadMsgBanner();
      loadDashboard(user);
    }

    function applyLoggedOutUi() {
      if (doc) {
        const avatar = doc.getElementById('user-avatar');
        const banner = doc.getElementById('msg-banner');
        const signinCard = doc.getElementById('extract-signin-card');
        const bgaTeaserRow = doc.getElementById('bgaTeaserRow');
        const bgaStatsRow = doc.getElementById('bgaStatsRow');
        const dashOut = doc.getElementById('dash-logged-out');
        const dashIn = doc.getElementById('dash-logged-in');
        if (avatar) avatar.style.display = 'none';
        if (banner) banner.style.display = 'none';
        if (signinCard) signinCard.style.display = '';
        if (bgaTeaserRow) bgaTeaserRow.style.display = '';
        if (bgaStatsRow) bgaStatsRow.style.display = 'none';
        if (dashOut) dashOut.style.display = '';
        if (dashIn) dashIn.style.display = 'none';
      }

      // Clear any web-profile locale override so logged-out users keep browser default (BGM-1016).
      const bgmI18nApi = resolveBgmI18n();
      if (bgmI18nApi && typeof bgmI18nApi.setLocale === 'function') {
        Promise.resolve(bgmI18nApi.setLocale(null))
          .then(() => {
            renderManifestVersion();
          })
          .catch(() => {});
      }
    }

    async function checkAuth() {
      try {
        const response = await bgmClient.request('/api/me');
        if (response.ok) {
          const user = await response.json();
          state.setUser(user);
          await syncUiLocaleFromUser(user);
          applyLoggedInUi(user);
          return user;
        }
        state.setUser(null);
        applyLoggedOutUi();
        return null;
      } catch (error) {
        console.warn('Auth check failed:', error);
        state.setUser(null);
        applyLoggedOutUi();
        return null;
      }
    }

    function handleLogin() {
      createTab(bgmClient.bgmUrl('/auth/login', 'auth-login'));
    }

    function handleSignup(e) {
      e?.preventDefault?.();
      createTab(bgmClient.bgmUrl('/auth/register', 'auth-signup'));
    }

    function handleSettings() {
      if (runtimeApi && typeof runtimeApi.openOptionsPage === 'function') {
        runtimeApi.openOptionsPage();
      }
    }

    function handleAvatarClick(e) {
      const url = e.currentTarget.dataset.profileUrl;
      if (url) createTab(url);
    }

    function flashElement(id) {
      const el = doc?.getElementById(id);
      if (!el) return;
      const reducedMotion = (win || globalThis)?.matchMedia?.(
        '(prefers-reduced-motion: reduce)'
      )?.matches;
      el.scrollIntoView?.({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
      el.classList.add('flash-highlight');
      const timer = setTimeout(() => el.classList.remove('flash-highlight'), 1600);
      flashTimers.push(timer);
    }

    function handleMoreImportPlays() {
      activeSwitchTab('extract');
      const timer = setTimeout(() => flashElement('strip-play'), 50);
      flashTimers.push(timer);
    }

    function syncNavFromState(next, prev) {
      if (!doc || !next) return;
      const bnExtract = doc.getElementById('bn-extract');
      const stripPlay = doc.getElementById('strip-play');
      const extractOpenBgaBtn = doc.getElementById('extract-open-bga-btn');
      const extractChips = doc.getElementById('extract-platform-chips');
      const isPlay = playContexts.has(next.siteContext);
      const isCompatible = next.siteContext === 'shop' || isPlay;

      if (bnExtract) bnExtract.classList.toggle('compatible', isCompatible);
      if (stripPlay) stripPlay.classList.toggle('active', isPlay);
      if (extractOpenBgaBtn) extractOpenBgaBtn.style.display = isPlay ? 'none' : '';
      if (extractChips) extractChips.style.display = isPlay ? 'none' : '';
      syncDisplayModeVisibility(next.siteContext);

      if (!prev || prev.siteContext !== next.siteContext) {
        if (next.siteContext === 'shop' || isPlay) {
          activeSwitchTab('extract');
        } else if (next.siteContext === 'bgg-game') {
          activeSwitchTab('games');
        } else {
          activeSwitchTab('dashboard');
        }
      }
    }

    function init() {
      if (initialized) return;
      initialized = true;
      loadTheme();
      loadDisplayMode();
      renderManifestVersion();

      if (doc) {
        bind(doc.getElementById('settings-btn'), 'click', handleSettings);
        bind(doc.getElementById('settings-more-btn'), 'click', handleSettings);
        bind(doc.getElementById('theme-toggle-btn'), 'click', toggleTheme);
        bind(doc.getElementById('display-mode-badge'), 'click', () => setDisplayMode('badge'));
        bind(doc.getElementById('display-mode-inline'), 'click', () => setDisplayMode('inline'));
        bind(doc.getElementById('display-mode-hint-dismiss'), 'click', dismissDisplayModeHint);
        bind(doc.getElementById('user-avatar'), 'click', handleAvatarClick);

        for (const id of [
          'login-btn',
          'shop-signin-btn',
          'extract-signin-btn',
          'bgaTeaserSignin',
          'dash-signin-btn',
          'wl-strip-signin',
        ]) {
          bind(doc.getElementById(id), 'click', handleLogin);
        }

        for (const id of [
          'signup-link',
          'shop-signup-link',
          'extract-signup-link',
          'dash-signup-link',
          'wl-strip-signup',
        ]) {
          bind(doc.getElementById(id), 'click', handleSignup);
        }

        bind(doc.getElementById('bn-extract'), 'click', () => activeSwitchTab('extract'));
        bind(doc.getElementById('bn-games'), 'click', () => activeSwitchTab('games'));
        bind(doc.getElementById('bn-dashboard'), 'click', () => activeSwitchTab('dashboard'));
        bind(doc.getElementById('bn-more'), 'click', () => activeSwitchTab('more'));

        bind(doc.getElementById('more-import-plays-btn'), 'click', handleMoreImportPlays);

        for (const id of [
          'dash-messages',
          'dash-matches',
          'dash-notifs',
          'dash-link-home',
          'dash-link-plays',
          'dash-link-collections',
          'dash-link-want-to-play',
          'dash-link-wishlist',
        ]) {
          bind(doc.getElementById(id), 'click', (e) => {
            e.preventDefault();
            const url = e.currentTarget.dataset.href;
            if (url) createTab(url);
          });
        }

        const companionShopsUrl = bgmClient?.bgmUrl
          ? bgmClient.bgmUrl('/companion', 'shop-list')
          : 'https://boardgamematcher.com/companion';
        for (const shopLinkId of ['strip-shop-browse-link', 'dash-out-shops-link']) {
          const shopLink = doc.getElementById(shopLinkId);
          if (shopLink) shopLink.setAttribute('href', companionShopsUrl);
        }

        for (const link of doc.querySelectorAll(
          '.ext-footer-link, #more-suggest-site-btn, #more-feedback-btn, #bgaPlaysLink, #strip-shop-browse-link, #dash-out-shops-link, #dash-import-bga-btn, #extract-open-bga-btn, .platform-chip'
        )) {
          bind(link, 'click', (e) => {
            const href = e.currentTarget.getAttribute('href');
            if (href && href !== '#' && /^https?:\/\//i.test(href)) {
              e.preventDefault();
              createTab(href);
            }
          });
        }
      }

      if (state && typeof state.subscribe === 'function') {
        unsubscribe = state.subscribe(syncNavFromState);
        syncNavFromState(state.getState(), null);
      }
    }

    function destroy() {
      for (const timer of flashTimers) {
        clearTimeout(timer);
      }
      flashTimers.length = 0;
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
      checkAuth,
      syncUiLocaleFromUser,
      loadTheme,
      toggleTheme,
      applyTheme,
      loadMsgBanner,
      loadBgaStats,
      loadDashboard,
      handleMoreImportPlays,
      switchTab: activeSwitchTab,
    };
  }

  root.createDashboardMoreWorkflow = createDashboardMoreWorkflow;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createDashboardMoreWorkflow };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
