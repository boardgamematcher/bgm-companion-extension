// Direction A (Editorial Clean) workflow for Panel 3 — Social (Activity, Matches, Messages)
// with inline quick-reply, mark-all-read, follow-back, and match invites (BGM-1579, BGM-1643).
// Loaded via <script src="players-panel.js"> in popup.html and CommonJS require() in Jest.
(function (root) {
  function resolveHelpers() {
    if (root.BgmPopupHelpers) return root.BgmPopupHelpers;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('./popup-state.js').BgmPopupHelpers;
    }
    return null;
  }

  function resolveNormalizeHelpers() {
    if (
      typeof root.normalizeMatchScorePercent === 'function' &&
      typeof root.getMatchConfidence === 'function'
    ) {
      return {
        normalizeMatchScorePercent: root.normalizeMatchScorePercent,
        getMatchConfidence: root.getMatchConfidence,
      };
    }
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      const mod = module.require('../lib/normalize.js');
      if (typeof mod?.normalizeMatchScorePercent === 'function') {
        return {
          normalizeMatchScorePercent: mod.normalizeMatchScorePercent,
          getMatchConfidence: mod.getMatchConfidence,
        };
      }
    }
    return {
      normalizeMatchScorePercent: (rawScore) => {
        if (rawScore === null || rawScore === undefined || rawScore === '') return null;
        const num = Number(rawScore);
        if (!Number.isFinite(num) || num < 0) return null;
        if (num > 0 && num < 1) return Math.round(num * 100);
        return Math.min(100, Math.round(num));
      },
      getMatchConfidence: (match) =>
        match?.confidence ?? match?.taste_similarity?.confidence ?? null,
    };
  }

  function resolveNormalizeBgg() {
    if (typeof root.normalizeBgg === 'function') return root.normalizeBgg;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      const mod = module.require('../lib/rating.js');
      if (typeof mod?.normalizeBgg === 'function') return mod.normalizeBgg;
    }
    return (r) => {
      const n = Number(r);
      if (!Number.isFinite(n) || n <= 0) return null;
      return n > 5 ? Math.round((n / 2) * 2) / 2 : n;
    };
  }

  /**
   * Parse notifications from either JSON ({ notifications: [...] }) or the HTMX
   * HTML returned by GET /api/notifications.
   */
  function parseNotificationsHtml(html, doc) {
    if (!html || !doc) return [];
    // Neutralize inline event handlers (onclick=...) before parsing so Chrome MV3
    // never logs a CSP violation error in chrome://extensions.
    const safeHtml = String(html).replace(/\son([a-z]+)\s*=/gi, ' data-bgm-on$1=');
    let nodes;
    if (typeof DOMParser === 'function') {
      const parsed = new DOMParser().parseFromString(safeHtml, 'text/html');
      nodes = parsed.querySelectorAll('.notif-item');
    } else {
      const tpl = doc.createElement('template');
      tpl.innerHTML = safeHtml;
      nodes = tpl.content.querySelectorAll('.notif-item');
    }
    const items = [];
    nodes.forEach((node) => {
      const onclick = node.getAttribute('data-bgm-onclick') || node.getAttribute('onclick') || '';
      const idMatch = onclick.match(/\/api\/notifications\/(\d+)\/read/);
      const urlMatch = onclick.match(/window\.location\.href=['"]([^'"]+)['"]/);
      const textEl = node.querySelector('.notif-text');
      const strongEl = textEl?.querySelector('strong');
      const title = (strongEl?.textContent || '').trim();
      const fullText = (textEl?.textContent || '').trim();
      let body = '';
      if (title && fullText.startsWith(title)) {
        body = fullText
          .slice(title.length)
          .replace(/^\s*[—–-]\s*/, '')
          .trim();
      } else {
        body = fullText;
      }
      const time = (node.querySelector('.notif-time')?.textContent || '').trim();
      const img = node.querySelector('.notif-thumb img')?.getAttribute('src') || '';
      let url = urlMatch ? urlMatch[1] : '';
      if (!url) {
        const firstLink = node.querySelector('a[href]');
        if (firstLink) url = firstLink.getAttribute('href') || '';
      }
      const userMatch = url.match(/\/u\/([^/?#]+)/);
      const actorUsername = userMatch ? decodeURIComponent(userMatch[1]) : '';
      const badgeCode = (node.getAttribute('data-badge-code') || '').trim();
      const lower = `${title} ${body}`.toLowerCase();
      let type = 'general';
      if (lower.includes('follow') || lower.includes('suit') || lower.includes('suivi')) {
        type = 'follow';
      } else if (
        lower.includes('comment') ||
        lower.includes('répondu') ||
        lower.includes('replied')
      ) {
        type = 'comment';
      } else if (
        lower.includes('want to play') ||
        lower.includes('veut jouer') ||
        lower.includes('playlist')
      ) {
        type = 'want_to_play';
      }
      items.push({
        id: idMatch ? Number(idMatch[1]) : null,
        title: title || fullText,
        body,
        time,
        image: img,
        url,
        ...(badgeCode ? { metadata: { badge_code: badgeCode } } : {}),
        actor_username: actorUsername,
        type,
        is_read: !node.classList.contains('unread'),
      });
    });
    return items;
  }

  const PLATFORM_NEWS_RE =
    /\b(?:arrive\s+sur|arrives\s+on|now\s+on|now\s+available\s+on|disponible\s+sur|ist\s+jetzt\s+auf|llega\s+a|arriva\s+su)\b/i;

  function isSocialNotification(n) {
    if (!n) return false;
    const type = String(n.type || '').toLowerCase();
    if (type === 'news_published' || type === 'platform_arrival' || type === 'game_release') {
      return false;
    }
    const url = String(n.url || '');
    if (/^\/(?:news|digital-platforms)\b/i.test(url) || url.includes('digital_platforms=')) {
      return false;
    }
    const text = `${n.title || ''} ${n.body || ''}`;
    if (PLATFORM_NEWS_RE.test(text)) {
      return false;
    }
    return true;
  }

  function normalizeScorePercent(rawScore) {
    return resolveNormalizeHelpers().normalizeMatchScorePercent(rawScore);
  }

  function formatFiveStarValue(rawVal) {
    if (rawVal === null || rawVal === undefined || rawVal === '') return '';
    const num = Number(rawVal);
    if (!Number.isFinite(num) || num <= 0) return String(rawVal);
    const norm = resolveNormalizeBgg()(num);
    if (norm === null || !Number.isFinite(norm)) return String(rawVal);
    return Number.isInteger(norm) ? String(norm) : norm.toFixed(1).replace(/\.0$/, '');
  }

  const PLAYER_SLOT_I18N = {
    mon_morning: ['playerSlotMonMorning', 'Monday mornings'],
    mon_afternoon: ['playerSlotMonAfternoon', 'Monday afternoons'],
    mon_evening: ['playerSlotMonEvening', 'Monday evenings'],
    mon_night: ['playerSlotMonNight', 'Monday nights'],
    tue_morning: ['playerSlotTueMorning', 'Tuesday mornings'],
    tue_afternoon: ['playerSlotTueAfternoon', 'Tuesday afternoons'],
    tue_evening: ['playerSlotTueEvening', 'Tuesday evenings'],
    tue_night: ['playerSlotTueNight', 'Tuesday nights'],
    wed_morning: ['playerSlotWedMorning', 'Wednesday mornings'],
    wed_afternoon: ['playerSlotWedAfternoon', 'Wednesday afternoons'],
    wed_evening: ['playerSlotWedEvening', 'Wednesday evenings'],
    wed_night: ['playerSlotWedNight', 'Wednesday nights'],
    thu_morning: ['playerSlotThuMorning', 'Thursday mornings'],
    thu_afternoon: ['playerSlotThuAfternoon', 'Thursday afternoons'],
    thu_evening: ['playerSlotThuEvening', 'Thursday evenings'],
    thu_night: ['playerSlotThuNight', 'Thursday nights'],
    fri_morning: ['playerSlotFriMorning', 'Friday mornings'],
    fri_afternoon: ['playerSlotFriAfternoon', 'Friday afternoons'],
    fri_evening: ['playerSlotFriEvening', 'Friday evenings'],
    fri_night: ['playerSlotFriNight', 'Friday nights'],
    sat_morning: ['playerSlotSatMorning', 'Saturday mornings'],
    sat_afternoon: ['playerSlotSatAfternoon', 'Saturday afternoons'],
    sat_evening: ['playerSlotSatEvening', 'Saturday evenings'],
    sat_night: ['playerSlotSatNight', 'Saturday nights'],
    sun_morning: ['playerSlotSunMorning', 'Sunday mornings'],
    sun_afternoon: ['playerSlotSunAfternoon', 'Sunday afternoons'],
    sun_evening: ['playerSlotSunEvening', 'Sunday evenings'],
    sun_night: ['playerSlotSunNight', 'Sunday nights'],
  };

  const PLAYER_TAG_I18N = {
    play_pace_turn_based: ['playerExplPaceTurnBased', 'Turn-based'],
    play_pace_realtime: ['playerExplPaceRealtime', 'Real-time'],
    many_shared_boardgames: ['playerExplTagManyShared', 'Many shared games'],
    several_shared_boardgames: ['playerExplTagSeveralShared', 'Several shared games'],
    similar_taste: ['playerExplTagSimilarTaste', 'Similar taste'],
    shared_platforms_tag: ['playerExplTagSharedPlatforms', 'Shared platforms'],
    shared_languages_tag: ['playerExplTagSharedLanguages', 'Shared languages'],
    same_timezone: ['playerExplTagSameTimezone', 'Same timezone'],
    similar_preferences: ['playerExplTagSimilarPrefs', 'Similar preferences'],
    some_overlap: ['playerExplTagSomeOverlap', 'Some overlap'],
    suggested_for_you: ['playerExplTagSuggested', 'Suggested for you'],
    friend_of_friend: ['playerExplTagFriendOfFriend', 'Friend of a friend'],
    popular_player: ['playerExplTagPopularPlayer', 'Popular on BoardGameMatcher'],
  };

  const COLD_START_REASON_CODES = {
    'Friend of a friend': 'friend_of_friend',
    'Popular on BoardGameMatcher': 'popular_player',
    'Suggested for you': 'suggested_for_you',
  };

  function formatPlayerExplanationItem(item, t) {
    if (!item || typeof item.code !== 'string') return '';
    const p = item.params || {};
    const code = item.code;

    if (code === 'shared_rated_boardgame') {
      const rating = formatFiveStarValue(p.rating);
      const boardgame = p.boardgame || '';
      return t(
        'playerExplSharedRatedBoardgame',
        [rating, boardgame],
        `${rating}★ on ${boardgame} like you`
      );
    }
    if (code === 'shared_interest') {
      const boardgame = p.boardgame || '';
      return t('playerExplSharedInterest', [boardgame], `Both want ${boardgame}`);
    }
    if (code === 'shared_play_session') {
      const boardgame = p.boardgame || '';
      return t('playerExplSharedPlaySession', [boardgame], `Both played ${boardgame}`);
    }
    if (code === 'mutual_friends') {
      const count = Number(p.count || 0);
      if (count <= 0) return '';
      if (count === 1) return t('playerExplMutualFriendOne', [], '1 mutual friend');
      return t('playerExplMutualFriendsMany', [String(count)], `${count} mutual friends`);
    }
    if (code === 'shared_availability') {
      const rawSlot = String(p.slot || '');
      const slotEntry = PLAYER_SLOT_I18N[rawSlot];
      const slotLabel = slotEntry ? t(slotEntry[0], [], slotEntry[1]) : rawSlot;
      return t('playerExplSharedAvailability', [slotLabel], `Plays ${slotLabel}`);
    }
    if (code === 'shared_platforms') {
      return Array.isArray(p.platforms) ? p.platforms.filter(Boolean).join(', ') : '';
    }
    if (code === 'shared_languages') {
      return Array.isArray(p.languages) ? p.languages.filter(Boolean).join(', ') : '';
    }
    if (PLAYER_TAG_I18N[code]) {
      const [key, fallback] = PLAYER_TAG_I18N[code];
      return t(key, [], fallback);
    }
    if (code === 'cold_start_reason') {
      const reason = String(p.reason || '');
      const mapped = COLD_START_REASON_CODES[reason];
      if (mapped && PLAYER_TAG_I18N[mapped]) {
        const [key, fallback] = PLAYER_TAG_I18N[mapped];
        return t(key, [], fallback);
      }
      return reason;
    }
    return '';
  }

  function resolveMatchScoreDisplay(match, t) {
    if (!match || match.cold_start === true) return null;
    const pct = normalizeScorePercent(match.score);
    if (pct === null || pct < 55) return null;
    const sharedRatedCount = match.taste_similarity?.shared_rated_count ?? null;
    if (sharedRatedCount != null && Number(sharedRatedCount) < 3) return null;

    const conf = resolveNormalizeHelpers().getMatchConfidence(match);
    // In v2 payloads where confidence is explicitly null (n < 3), never show %
    if (
      match.confidence === null &&
      (!match.taste_similarity || match.taste_similarity.confidence === null)
    ) {
      return null;
    }
    const isModerate = conf === 'moderate';
    const label = isModerate ? `~${pct}%` : `${pct}%`;

    const countNum = sharedRatedCount != null ? Number(sharedRatedCount) : null;
    let title;
    if (isModerate) {
      title =
        countNum && countNum > 0
          ? t(
              'popupPlayersConfidenceModerateTip',
              [String(countNum)],
              `Estimate from ${countNum} shared rated games — sharpens from 8`
            )
          : t(
              'popupPlayersConfidenceModerateGenericTip',
              [],
              'Estimate from 3–7 shared rated games — sharpens from 8'
            );
    } else {
      title =
        countNum && countNum > 0
          ? t(
              'popupPlayersConfidenceHighTip',
              [String(countNum)],
              `Calculated from ${countNum} shared rated games`
            )
          : t(
              'popupPlayersConfidenceHighGenericTip',
              [],
              'Calculated from your shared rated games'
            );
    }

    return { label, title, isModerate };
  }

  function createPlayersPanelWorkflow({
    state,
    bgmClient = typeof BgmClient !== 'undefined' ? BgmClient : null,
    doc = typeof document !== 'undefined' ? document : null,
    chromeApi = typeof chrome !== 'undefined' ? chrome : null,
    showToast = () => {},
  } = {}) {
    const helpers = resolveHelpers();
    const tabsApi = chromeApi?.tabs || null;
    const storageLocal = chromeApi?.storage?.local || null;

    let initialized = false;
    let unsubscribe = null;
    let loadedUserKey = null;
    let activeSubTab = 'activity'; // 'activity' | 'affinities' | 'messages'
    let activeThread = null; // { username, displayName, preview, messages: [] }
    let activeInvite = null; // { recipientId, username, displayName, gameQuery, selectedGame, searchResults, playPace, message, platformAlias, aliasRequiredPlatform, sending, error }
    let lastThreadTrigger = null;
    let lastInviteTrigger = null;
    let inviteSearchTimer = null;

    let unreadSenders = []; // [{ username, displayName, preview, unread: true }]
    let unreadCount = 0;
    let notifications = [];
    let matches = [];
    let matchesColdStart = false;
    let loading = false;
    const followedSet = new Set();
    const sentHistoryByUser = new Map(); // username -> [{ body, time, own: true }]

    function t(key, substitutions, fallback = '') {
      if (helpers && typeof helpers.translateMessage === 'function') {
        return helpers.translateMessage(chromeApi, key, substitutions, fallback);
      }
      return fallback;
    }

    function openUrl(url, utmContent = 'players-panel') {
      if (!url) return;
      const target = /^https?:\/\//i.test(url) ? url : bgmClient.bgmUrl(url, utmContent);
      if (tabsApi && typeof tabsApi.create === 'function') {
        tabsApi.create({ url: target });
      }
    }

    function updateNavBadges() {
      if (!doc) return;
      const unreadNotifs = notifications.filter((n) => !n.is_read).length;
      const activityBadge = doc.getElementById('players-sub-activity-badge');
      const affBadge = doc.getElementById('players-sub-affinities-badge');
      const msgBadge = doc.getElementById('players-sub-messages-badge');

      const totalActivity = unreadCount + unreadNotifs;
      if (activityBadge) {
        activityBadge.textContent = totalActivity > 0 ? String(totalActivity) : '';
        activityBadge.style.display = totalActivity > 0 ? '' : 'none';
      }
      if (affBadge) {
        affBadge.textContent = matches.length > 0 ? String(matches.length) : '';
        affBadge.style.display = matches.length > 0 ? '' : 'none';
      }
      if (msgBadge) {
        msgBadge.textContent = unreadCount > 0 ? String(unreadCount) : '';
        msgBadge.style.display = unreadCount > 0 ? '' : 'none';
      }
    }

    function setSubTab(subTab) {
      activeSubTab = subTab;
      activeThread = null;
      activeInvite = null;
      render();
    }

    function openThread({ username, displayName, preview = '', prefill = '' }) {
      if (!username) return;
      lastThreadTrigger = doc?.activeElement || null;
      activeInvite = null;
      const existing = sentHistoryByUser.get(username) || [];
      activeThread = {
        username,
        displayName: displayName || username,
        preview,
        prefill,
        messages: existing.slice(),
        error: '',
        sending: false,
      };
      render();
      const input = doc?.getElementById('players-thread-input');
      if (input) {
        if (prefill) input.value = prefill;
        input.focus();
      }
    }

    function closeThread() {
      const prevUsername = activeThread?.username;
      activeThread = null;
      render();
      const trigger = lastThreadTrigger;
      lastThreadTrigger = null;
      if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
        trigger.focus();
      } else if (prevUsername) {
        const safeUser =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(prevUsername)
            : String(prevUsername).replace(/["\\]/g, '\\$&');
        const row =
          doc?.querySelector(`[data-thread-username="${safeUser}"]`) ||
          doc?.querySelector(`[data-username="${safeUser}"]`);
        (row || doc?.getElementById(`players-tab-${activeSubTab}`))?.focus?.();
      }
    }

    async function searchGamesForInvite(query, { autoSelectExact = false } = {}) {
      if (!bgmClient || !activeInvite) return;
      const q = String(query || '').trim();
      if (q.length < 2) {
        activeInvite.searchResults = [];
        render();
        return;
      }
      try {
        const res = await bgmClient.request(`/api/search/games?q=${encodeURIComponent(q)}`);
        if (!res.ok || !activeInvite) return;
        const data = await res.json();
        const raw = Array.isArray(data?.games) ? data.games : Array.isArray(data) ? data : [];
        const normalized = raw
          .map((g) => ({
            id: g.id || g.boardgame_id || null,
            name: g.name || '',
          }))
          .filter((g) => g.id && g.name);

        if (autoSelectExact && normalized.length > 0) {
          const exact =
            normalized.find((g) => g.name.toLowerCase() === q.toLowerCase()) || normalized[0];
          activeInvite.selectedGame = exact;
          activeInvite.gameQuery = exact.name;
          activeInvite.searchResults = [];
        } else {
          activeInvite.searchResults = normalized.slice(0, 4);
        }
        render();
      } catch (_err) {
        // Ignore transient search error
      }
    }

    function openInviteComposer({
      recipientId = null,
      username,
      displayName,
      gameName = '',
      boardgameId = null,
      prefill = '',
    }) {
      if (!username) return;
      if (!recipientId) {
        openThread({ username, displayName, prefill });
        return;
      }
      lastInviteTrigger = doc?.activeElement || null;
      activeThread = null;
      activeInvite = {
        recipientId,
        username,
        displayName: displayName || username,
        gameQuery: gameName || '',
        selectedGame: boardgameId && gameName ? { id: boardgameId, name: gameName } : null,
        searchResults: [],
        playPace: 'turn_based',
        message: '',
        prefill,
        platformAlias: '',
        aliasRequiredPlatform: null,
        sending: false,
        error: '',
      };
      render();
      const initialFocus =
        doc?.getElementById('players-invite-game-input') ||
        doc?.getElementById('players-invite-message') ||
        doc?.getElementById('players-invite-back');
      initialFocus?.focus?.();
      if (gameName && !boardgameId) {
        searchGamesForInvite(gameName, { autoSelectExact: true });
      }
    }

    function closeInviteComposer() {
      clearTimeout(inviteSearchTimer);
      activeInvite = null;
      render();
      const trigger = lastInviteTrigger;
      lastInviteTrigger = null;
      if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
        trigger.focus();
      } else {
        doc?.getElementById(`players-tab-${activeSubTab}`)?.focus?.();
      }
    }

    async function handleSendPlayInvitation() {
      if (!activeInvite || !bgmClient) return;

      // Fallback to direct message if no boardgame is targeted
      if (!activeInvite.selectedGame?.id) {
        const msgText =
          String(activeInvite.message || '').trim() ||
          activeInvite.prefill ||
          t(
            'popupPlayersInvitePrefill',
            [activeInvite.displayName],
            `Hey ${activeInvite.displayName}, up for a game?`
          );
        const target = {
          username: activeInvite.username,
          displayName: activeInvite.displayName,
          prefill: msgText,
        };
        activeInvite = null;
        openThread(target);
        await handleSendReply(msgText);
        return;
      }

      activeInvite.sending = true;
      activeInvite.error = '';
      render();

      try {
        const payload = {
          recipient_id: activeInvite.recipientId,
          boardgame_id: activeInvite.selectedGame.id,
          play_pace: activeInvite.playPace || 'turn_based',
        };
        const msgTrimmed = String(activeInvite.message || '').trim();
        if (msgTrimmed) payload.message = msgTrimmed;
        const aliasTrimmed = String(activeInvite.platformAlias || '').trim();
        if (aliasTrimmed) payload.platform_alias = aliasTrimmed;

        const result =
          typeof bgmClient.createPlayInvitation === 'function'
            ? await bgmClient.createPlayInvitation(payload)
            : await (async () => {
                const res = await bgmClient.request('/api/play-invitations', {
                  method: 'POST',
                  body: payload,
                });
                const data = await res.json().catch(() => ({}));
                return { ok: res.ok, status: res.status, data };
              })();

        if (result.status === 422 && result.data?.error === 'platform_alias_required') {
          activeInvite.sending = false;
          activeInvite.aliasRequiredPlatform =
            result.data.platform_name || result.data.platform_slug || 'BGA';
          activeInvite.error = t(
            'popupPlayersInviteAliasRequired',
            [activeInvite.aliasRequiredPlatform],
            `Add your ${activeInvite.aliasRequiredPlatform} username to send this invitation.`
          );
          render();
          doc?.getElementById('players-invite-alias-input')?.focus();
          return;
        }

        if (!result.ok) {
          activeInvite.sending = false;
          activeInvite.error =
            result.data?.error ||
            t('popupPlayersInviteSendError', [], 'Could not send invitation. Try again.');
          render();
          return;
        }

        const peerName = activeInvite.displayName;
        const gameTitle = activeInvite.selectedGame.name;
        activeInvite = null;
        render();
        showToast(
          t(
            'popupPlayersInviteSent',
            [peerName, gameTitle],
            `Play invitation sent to ${peerName} for ${gameTitle}`
          ),
          'success'
        );
      } catch (_err) {
        if (activeInvite) {
          activeInvite.sending = false;
          activeInvite.error = t(
            'popupPlayersInviteSendError',
            [],
            'Could not send invitation. Try again.'
          );
          render();
        }
      }
    }

    function createAvatarNode(name, avatarUrl) {
      const wrap = doc.createElement('div');
      wrap.className = 'pl-avatar';
      const initial = (name || '?').trim().charAt(0).toUpperCase() || '?';
      if (avatarUrl) {
        const img = doc.createElement('img');
        img.src = /^https?:\/\//i.test(avatarUrl) ? avatarUrl : bgmClient.bgmUrl(avatarUrl);
        img.alt = '';
        img.addEventListener('error', () => {
          wrap.textContent = initial;
        });
        wrap.appendChild(img);
      } else {
        wrap.textContent = initial;
      }
      return wrap;
    }

    async function handleMarkAllRead() {
      try {
        const res = await bgmClient.request('/api/notifications/mark-read', { method: 'POST' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        notifications = notifications.map((n) => ({ ...n, is_read: true }));
        updateNavBadges();
        render();
        showToast(
          t('popupPlayersMarkedAllRead', [], 'All notifications marked as read'),
          'success'
        );
      } catch (_err) {
        showToast(t('popupPlayersActionError', [], 'Could not complete action'), 'error');
      }
    }

    function resolveNotificationUrl(notif) {
      const rawUrl = String(notif?.url || '').trim();
      const badgeCode = String(notif?.metadata?.badge_code || '').trim();
      if (badgeCode && (!rawUrl || rawUrl === '/badges' || !rawUrl.includes('#badge-'))) {
        return `/badges?tab=trophy-case#badge-${encodeURIComponent(badgeCode)}`;
      }
      return rawUrl;
    }

    async function handleNotificationOpen(notif) {
      if (!notif.is_read && notif.id != null) {
        notif.is_read = true;
        updateNavBadges();
        render();
        bgmClient
          .request(`/api/notifications/${encodeURIComponent(notif.id)}/read`, { method: 'POST' })
          .catch(() => {});
      }
      const targetUrl = resolveNotificationUrl(notif);
      if (targetUrl) {
        openUrl(targetUrl);
      }
    }

    async function handleFollowToggle(username, btn) {
      if (!username || !btn) return;
      btn.disabled = true;
      try {
        const res = await bgmClient.request(`/api/users/${encodeURIComponent(username)}/follow`, {
          method: 'POST',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (followedSet.has(username)) {
          followedSet.delete(username);
        } else {
          followedSet.add(username);
        }
        render();
      } catch (_err) {
        btn.disabled = false;
        showToast(t('popupPlayersActionError', [], 'Could not complete action'), 'error');
      }
    }

    async function handleSendReply(bodyText) {
      if (!activeThread) return;
      const trimmed = String(bodyText || '').trim();
      if (!trimmed) return;

      activeThread.sending = true;
      activeThread.error = '';
      render();

      try {
        const res = await bgmClient.request(
          `/api/messages/${encodeURIComponent(activeThread.username)}/send`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ body_md: trimmed }).toString(),
          }
        );

        if (res.status === 403) {
          activeThread.sending = false;
          activeThread.error = t(
            'popupPlayersNotFriendsError',
            [],
            'You can only message friends on BGM.'
          );
          render();
          const input = doc?.getElementById('players-thread-input');
          if (input) input.value = trimmed;
          return;
        }

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const entry = {
          body: trimmed,
          time: t('popupPlayersJustNow', [], 'Just now'),
          own: true,
        };
        const history = sentHistoryByUser.get(activeThread.username) || [];
        history.push(entry);
        sentHistoryByUser.set(activeThread.username, history);
        activeThread.messages = history.slice();
        activeThread.sending = false;
        activeThread.prefill = '';

        // Clear unread status locally for this sender if present
        const senderIdx = unreadSenders.findIndex((s) => s.username === activeThread.username);
        if (senderIdx !== -1 && unreadSenders[senderIdx].unread) {
          unreadSenders[senderIdx] = { ...unreadSenders[senderIdx], unread: false };
          unreadCount = Math.max(0, unreadCount - 1);
          updateNavBadges();
        }

        render();
        showToast(t('popupPlayersMessageSent', [], 'Message sent'), 'success');
      } catch (_err) {
        activeThread.sending = false;
        activeThread.error = t('popupPlayersSendError', [], 'Could not send message. Try again.');
        render();
        const input = doc?.getElementById('players-thread-input');
        if (input) input.value = trimmed;
      }
    }

    function createUnreadDot(isUnread) {
      const dot = doc.createElement('span');
      dot.className = isUnread ? 'pl-unread-dot' : 'pl-unread-dot pl-unread-dot--read';
      if (isUnread) {
        const sr = doc.createElement('span');
        sr.className = 'sr-only';
        sr.textContent = t('popupUnreadIndicator', [], 'Unread');
        dot.appendChild(sr);
      } else {
        dot.setAttribute('aria-hidden', 'true');
      }
      return dot;
    }

    function renderActivityView(container) {
      const hasUnreadMsgs = unreadSenders.some((s) => s.unread);
      if (hasUnreadMsgs) {
        const hdr = doc.createElement('div');
        hdr.className = 'ed-sec-head';
        hdr.textContent = t('popupPlayersUnreadMessages', [], 'Unread messages');
        container.appendChild(hdr);

        unreadSenders
          .filter((s) => s.unread)
          .forEach((sender) => {
            const row = doc.createElement('button');
            row.type = 'button';
            row.className = 'pl-row pl-row--clickable pl-row--btn';
            row.dataset.username = sender.username;

            row.appendChild(createUnreadDot(true));

            row.appendChild(createAvatarNode(sender.displayName || sender.username));

            const body = doc.createElement('div');
            body.className = 'pl-body';
            const title = doc.createElement('div');
            title.className = 'pl-title';
            title.textContent = sender.displayName || sender.username;
            const sub = doc.createElement('div');
            sub.className = 'pl-sub';
            sub.textContent =
              sender.preview || t('popupPlayersNewMessagePreview', [], 'Sent you a message');
            body.appendChild(title);
            body.appendChild(sub);
            row.appendChild(body);

            const replyLabel = doc.createElement('span');
            replyLabel.className = 'ed-text-action pl-inline-btn';
            replyLabel.textContent = t('popupPlayersReplyCta', [], 'Reply');
            row.appendChild(replyLabel);

            row.addEventListener('click', () => {
              openThread({
                username: sender.username,
                displayName: sender.displayName || sender.username,
                preview: sender.preview,
              });
            });

            container.appendChild(row);
          });
      }

      const notifHdr = doc.createElement('div');
      notifHdr.className = 'ed-sec-head';
      const notifTitle = doc.createElement('span');
      notifTitle.textContent = t('popupPlayersNotifications', [], 'Notifications');
      notifHdr.appendChild(notifTitle);

      if (notifications.some((n) => !n.is_read)) {
        const markAllBtn = doc.createElement('button');
        markAllBtn.type = 'button';
        markAllBtn.id = 'players-mark-all-read';
        markAllBtn.className = 'ed-text-action pl-inline-btn';
        markAllBtn.textContent = t('popupPlayersMarkAllRead', [], 'Mark all read');
        markAllBtn.addEventListener('click', handleMarkAllRead);
        notifHdr.appendChild(markAllBtn);
      }
      container.appendChild(notifHdr);

      if (!notifications.length && !hasUnreadMsgs) {
        const empty = doc.createElement('div');
        empty.className = 'ed-empty';
        const et = doc.createElement('div');
        et.className = 'ed-empty-title';
        et.textContent = t('popupPlayersEmptyActivityTitle', [], 'All caught up');
        const es = doc.createElement('p');
        es.className = 'ed-empty-sub';
        es.textContent = t(
          'popupPlayersEmptyActivitySub',
          [],
          'Messages, follows, and game activity will appear here.'
        );
        empty.appendChild(et);
        empty.appendChild(es);
        container.appendChild(empty);
        return;
      }

      notifications.forEach((n) => {
        const targetUrl = resolveNotificationUrl(n);
        const isClickable = Boolean(targetUrl || !n.is_read);
        const row = doc.createElement('div');
        row.className = `pl-row ${n.is_read ? 'pl-row--read' : 'pl-row--unread'}${isClickable ? ' pl-row--clickable' : ''}`;

        row.appendChild(createUnreadDot(!n.is_read));

        const body = doc.createElement('div');
        body.className = 'pl-body';

        const top = doc.createElement('div');
        top.className = 'pl-notif-head';
        const titleEl = isClickable ? doc.createElement('button') : doc.createElement('span');
        if (titleEl.tagName === 'BUTTON') {
          titleEl.type = 'button';
          titleEl.className = 'pl-title pl-title-link';
          titleEl.addEventListener('click', (e) => {
            e.stopPropagation();
            handleNotificationOpen(n);
          });
        } else {
          titleEl.className = 'pl-title';
        }
        titleEl.textContent = n.title;
        top.appendChild(titleEl);
        if (n.time) {
          const timeEl = doc.createElement('span');
          timeEl.className = 'pl-time';
          timeEl.textContent = n.time;
          top.appendChild(timeEl);
        }
        body.appendChild(top);

        if (n.body) {
          const quote = doc.createElement('div');
          quote.className = n.type === 'comment' ? 'pl-quote' : 'pl-sub';
          quote.textContent = n.body;
          body.appendChild(quote);
        }

        const actions = doc.createElement('div');
        actions.className = 'pl-actions';

        if (n.type === 'follow' && n.actor_username) {
          const isFollowing = followedSet.has(n.actor_username);
          const fBtn = doc.createElement('button');
          fBtn.type = 'button';
          fBtn.className = isFollowing
            ? 'ed-btn-pl ed-btn-pl--added pl-action-btn'
            : 'ed-btn-pl ed-btn-pl--add pl-action-btn';
          fBtn.dataset.followUser = n.actor_username;
          fBtn.textContent = isFollowing
            ? t('popupPlayersFollowing', [], 'Following')
            : t('popupPlayersFollowBack', [], '+ Follow back');
          fBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleFollowToggle(n.actor_username, fBtn);
          });
          actions.appendChild(fBtn);
        }

        if (n.type === 'want_to_play' && n.actor_username) {
          const inviteBtn = doc.createElement('button');
          inviteBtn.type = 'button';
          inviteBtn.className = 'ed-btn-pl ed-btn-pl--add pl-action-btn';
          inviteBtn.textContent = t('popupPlayersProposeGame', [], 'Propose a game');
          inviteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const prefill = t(
              'popupPlayersInvitePrefill',
              [n.actor_username],
              `Hey ${n.actor_username}, up for a game?`
            );
            openInviteComposer({
              recipientId: n.actor_user_id || n.metadata?.sender_id || null,
              username: n.actor_username,
              displayName: n.actor_username,
              gameName: n.metadata?.boardgame_name || '',
              boardgameId: n.metadata?.boardgame_id || null,
              prefill,
            });
          });
          actions.appendChild(inviteBtn);
        }

        if (actions.childNodes.length > 0) {
          body.appendChild(actions);
        }

        row.appendChild(body);
        if (targetUrl) {
          const chevron = doc.createElement('span');
          chevron.className = 'pl-row-chevron';
          chevron.setAttribute('aria-hidden', 'true');
          chevron.innerHTML =
            '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';
          row.appendChild(chevron);
        }
        if (isClickable) {
          row.addEventListener('click', () => handleNotificationOpen(n));
        }
        container.appendChild(row);
      });
    }

    function renderMatchesView(container) {
      const catchEl = doc.createElement('p');
      catchEl.className = 'ed-pane-sub pl-matches-catch';
      catchEl.textContent = t(
        'popupPlayersMatchesCatch',
        [],
        'Ranked by shared platforms & pace — taste % appears from 3+ shared rated games.'
      );
      catchEl.title = t(
        'popupPlayersMatchesCatchTip',
        [],
        'Only explicit shared ratings drive the %, while platforms, languages, play pace, and shared interests determine order. Rate more games or complete your profile to refine matches.'
      );
      container.appendChild(catchEl);

      if (matchesColdStart && matches.length > 0) {
        const csBanner = doc.createElement('div');
        csBanner.className = 'ed-nudge ed-fallback-banner pl-coldstart-banner';
        const csCopy = doc.createElement('div');
        csCopy.className = 'ed-nudge-copy';
        const csTitle = doc.createElement('div');
        csTitle.className = 'ed-nudge-title';
        csTitle.textContent = t('popupPlayersColdStartTitle', [], 'Cold start · practical matches');
        const csSub = doc.createElement('div');
        csSub.className = 'ed-nudge-sub';
        csSub.textContent = t(
          'popupPlayersColdStartSub',
          [],
          'Rate 5+ games to unlock taste % — ranked for now by shared platforms, languages, play pace, and interests.'
        );
        csCopy.appendChild(csTitle);
        csCopy.appendChild(csSub);
        const csBtn = doc.createElement('button');
        csBtn.type = 'button';
        csBtn.className = 'ed-cta-btn';
        csBtn.textContent = t('popupRateMoreGamesCta', [], 'Rate games ↗');
        csBtn.addEventListener('click', () => openUrl('/rate', 'popup-rate-games'));
        csBanner.appendChild(csCopy);
        csBanner.appendChild(csBtn);
        container.appendChild(csBanner);
      }

      const user = state?.getUser?.();
      const missingLangs =
        !Array.isArray(user?.languages_spoken) || user.languages_spoken.length === 0;
      const missingTz = !user?.timezone;

      if (user && (missingLangs || missingTz)) {
        const nudge = doc.createElement('div');
        nudge.id = 'players-profile-nudge';
        nudge.className = 'ed-nudge';
        const copy = doc.createElement('div');
        copy.className = 'ed-nudge-copy';
        const nt = doc.createElement('div');
        nt.className = 'ed-nudge-title';
        nt.textContent = t('popupPlayersProfileNudgeTitle', [], 'Improve your player matches');
        const ns = doc.createElement('div');
        ns.className = 'ed-nudge-sub';
        ns.textContent = t(
          'popupPlayersProfileNudgeSub',
          [],
          'Add your spoken languages and timezone on BGM.'
        );
        copy.appendChild(nt);
        copy.appendChild(ns);
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'ed-btn-pl ed-btn-pl--add';
        btn.textContent = t('popupPlayersCompleteProfile', [], 'Complete ↗');
        btn.addEventListener('click', () => openUrl('/settings'));
        nudge.appendChild(copy);
        nudge.appendChild(btn);
        container.appendChild(nudge);
      }

      if (!matches.length) {
        const empty = doc.createElement('div');
        empty.className = 'ed-empty';
        const et = doc.createElement('div');
        et.className = 'ed-empty-title';
        et.textContent = t('popupPlayersNoMatchesTitle', [], 'No player matches yet');
        const es = doc.createElement('p');
        es.className = 'ed-empty-sub';
        es.textContent = t(
          'popupPlayersNoMatchesSub',
          [],
          'Rate more games and add titles to your playlist to find compatible players.'
        );
        const cta = doc.createElement('button');
        cta.type = 'button';
        cta.className = 'ed-btn-pl ed-btn-pl--add';
        cta.textContent = t('popupPlayersBrowseMatches', [], 'Find players on BGM ↗');
        cta.addEventListener('click', () => openUrl('/friends/suggestions'));
        empty.appendChild(et);
        empty.appendChild(es);
        empty.appendChild(cta);
        container.appendChild(empty);
        return;
      }

      matches.forEach((m) => {
        const username = m.username || '';
        const displayName = m.display_name || username;
        const scoreDisplay = resolveMatchScoreDisplay(m, t);

        const row = doc.createElement('div');
        row.className = 'pl-row';
        row.dataset.matchUsername = username;

        row.appendChild(createAvatarNode(displayName, m.avatar_url));

        const body = doc.createElement('div');
        body.className = 'pl-body';

        const top = doc.createElement('div');
        top.className = 'pl-notif-head';

        const nameLink = doc.createElement('button');
        nameLink.type = 'button';
        nameLink.className = 'pl-title pl-title-link';
        nameLink.textContent = displayName;
        nameLink.addEventListener('click', () => openUrl(`/u/${encodeURIComponent(username)}`));
        top.appendChild(nameLink);

        if (scoreDisplay) {
          const scoreEl = doc.createElement('span');
          scoreEl.className = scoreDisplay.isModerate ? 'pl-score pl-score--moderate' : 'pl-score';
          scoreEl.textContent = scoreDisplay.label;
          scoreEl.title = scoreDisplay.title;
          top.appendChild(scoreEl);
        }
        body.appendChild(top);

        const topGameName =
          typeof m.top_shared_game === 'string'
            ? m.top_shared_game
            : m.top_shared_game && typeof m.top_shared_game.name === 'string'
              ? m.top_shared_game.name
              : '';
        const hasStructuredItems =
          Array.isArray(m.explanation_items) && m.explanation_items.length > 0;
        const resolvedExplanations = hasStructuredItems
          ? m.explanation_items.map((item) => formatPlayerExplanationItem(item, t)).filter(Boolean)
          : Array.isArray(m.explanations)
            ? m.explanations.filter((s) => typeof s === 'string' && s)
            : [];
        const shownExplanations = resolvedExplanations.slice(0, 2);
        const hasAvailabilityItem =
          hasStructuredItems &&
          m.explanation_items.some((item) => item?.code === 'shared_availability');

        const metaParts = [];
        const explanationMentionsGame =
          Boolean(topGameName) &&
          shownExplanations.some((txt) => txt.toLowerCase().includes(topGameName.toLowerCase()));
        if (topGameName && !explanationMentionsGame) {
          const myR =
            m.top_shared_game && typeof m.top_shared_game === 'object'
              ? formatFiveStarValue(m.top_shared_game.my_rating)
              : '';
          const theirR =
            m.top_shared_game && typeof m.top_shared_game === 'object'
              ? formatFiveStarValue(m.top_shared_game.their_rating)
              : '';
          const topLabel = myR && theirR ? `${topGameName} (${myR}★ / ${theirR}★)` : topGameName;
          metaParts.push(topLabel);
        } else if (!topGameName && shownExplanations.length === 0 && m.shared_game_count > 0) {
          metaParts.push(
            t(
              'popupPlayersSharedGames',
              [String(m.shared_game_count)],
              `${m.shared_game_count} shared games`
            )
          );
        }
        for (const expText of shownExplanations) {
          metaParts.push(expText);
        }
        if (
          !hasAvailabilityItem &&
          Array.isArray(m.availability_slots) &&
          m.availability_slots.length > 0
        ) {
          metaParts.push(m.availability_slots.slice(0, 2).join(', '));
        }

        if (metaParts.length > 0) {
          const meta = doc.createElement('div');
          meta.className = 'pl-sub';
          meta.textContent = metaParts.join(' · ');
          body.appendChild(meta);
        }

        row.appendChild(body);

        const inviteBtn = doc.createElement('button');
        inviteBtn.type = 'button';
        inviteBtn.className = 'ed-btn-pl ed-btn-pl--add pl-invite-btn';
        inviteBtn.textContent = t('popupPlayersInviteCta', [], 'Invite');
        inviteBtn.addEventListener('click', () => {
          const prefill = topGameName
            ? t(
                'popupPlayersInviteGamePrefill',
                [displayName, topGameName],
                `Hey ${displayName}, up for a game of ${topGameName}?`
              )
            : t('popupPlayersInvitePrefill', [displayName], `Hey ${displayName}, up for a game?`);
          openInviteComposer({
            recipientId: m.user_id || null,
            username,
            displayName,
            gameName: topGameName,
            boardgameId:
              m.top_shared_game && typeof m.top_shared_game === 'object'
                ? m.top_shared_game.id || m.top_shared_game.boardgame_id || null
                : null,
            prefill,
          });
        });
        row.appendChild(inviteBtn);

        container.appendChild(row);
      });

      const footer = doc.createElement('a');
      footer.className = 'ed-footer-link';
      footer.href = '#';
      footer.textContent = t('popupPlayersAllMatchesLink', [], 'See all matches on BGM ↗');
      footer.addEventListener('click', (e) => {
        e.preventDefault();
        openUrl('/friends/suggestions');
      });
      container.appendChild(footer);
    }

    function renderMessagesView(container) {
      const threads = new Map();
      unreadSenders.forEach((s) => {
        threads.set(s.username, { ...s });
      });
      sentHistoryByUser.forEach((msgs, username) => {
        const last = msgs[msgs.length - 1];
        const prev = threads.get(username);
        threads.set(username, {
          username,
          displayName: prev?.displayName || username,
          preview: last ? last.body : prev?.preview || '',
          unread: prev?.unread || false,
        });
      });

      const list = Array.from(threads.values());
      if (!list.length) {
        const empty = doc.createElement('div');
        empty.className = 'ed-empty';
        const et = doc.createElement('div');
        et.className = 'ed-empty-title';
        et.textContent = t('popupPlayersNoMessagesTitle', [], 'No unread messages');
        const es = doc.createElement('p');
        es.className = 'ed-empty-sub';
        es.textContent = t(
          'popupPlayersNoMessagesSub',
          [],
          'Open your inbox on BGM or invite a player from Matches.'
        );
        empty.appendChild(et);
        empty.appendChild(es);
        container.appendChild(empty);
      } else {
        list.forEach((item) => {
          const row = doc.createElement('button');
          row.type = 'button';
          row.className = 'pl-row pl-row--clickable pl-row--btn';
          row.dataset.threadUsername = item.username;

          row.appendChild(createUnreadDot(Boolean(item.unread)));

          row.appendChild(createAvatarNode(item.displayName || item.username));

          const body = doc.createElement('div');
          body.className = 'pl-body';
          const title = doc.createElement('div');
          title.className = 'pl-title';
          title.textContent = item.displayName || item.username;
          const sub = doc.createElement('div');
          sub.className = 'pl-sub';
          sub.textContent =
            item.preview || t('popupPlayersNewMessagePreview', [], 'Sent you a message');
          body.appendChild(title);
          body.appendChild(sub);
          row.appendChild(body);

          const chevron = doc.createElement('span');
          chevron.className = 'ed-muted-arrow';
          chevron.setAttribute('aria-hidden', 'true');
          chevron.textContent = '›';
          row.appendChild(chevron);

          row.addEventListener('click', () => {
            openThread({
              username: item.username,
              displayName: item.displayName || item.username,
              preview: item.preview,
            });
          });
          container.appendChild(row);
        });
      }

      const footer = doc.createElement('a');
      footer.className = 'ed-footer-link';
      footer.href = '#';
      footer.textContent = t('popupPlayersOpenInbox', [], 'Open BGM messages ↗');
      footer.addEventListener('click', (e) => {
        e.preventDefault();
        openUrl('/messages');
      });
      container.appendChild(footer);
    }

    function renderThreadView(container) {
      const hdr = doc.createElement('div');
      hdr.className = 'pl-thread-hdr';

      const backBtn = doc.createElement('button');
      backBtn.type = 'button';
      backBtn.id = 'players-thread-back';
      backBtn.className = 'inpopup-back';
      backBtn.textContent = t('popupPlayersThreadBack', [], '← Back');
      backBtn.addEventListener('click', closeThread);
      hdr.appendChild(backBtn);

      const peer = doc.createElement('span');
      peer.className = 'pl-thread-peer';
      peer.textContent = activeThread.displayName || activeThread.username;
      hdr.appendChild(peer);

      const extLink = doc.createElement('button');
      extLink.type = 'button';
      extLink.className = 'ed-text-action pl-inline-btn';
      extLink.textContent = 'BGM ↗';
      extLink.addEventListener('click', () =>
        openUrl(`/messages/${encodeURIComponent(activeThread.username)}`)
      );
      hdr.appendChild(extLink);

      container.appendChild(hdr);

      const msgsBox = doc.createElement('div');
      msgsBox.className = 'pl-thread-messages';

      if (activeThread.preview) {
        const incoming = doc.createElement('div');
        incoming.className = 'pl-bubble pl-bubble--in';
        incoming.textContent = activeThread.preview;
        msgsBox.appendChild(incoming);
      }

      activeThread.messages.forEach((msg) => {
        const bubble = doc.createElement('div');
        bubble.className = 'pl-bubble pl-bubble--out';
        bubble.textContent = msg.body;
        msgsBox.appendChild(bubble);
      });

      if (!activeThread.preview && activeThread.messages.length === 0) {
        const hint = doc.createElement('div');
        hint.className = 'pl-thread-hint';
        hint.textContent = t(
          'popupPlayersThreadHint',
          [activeThread.displayName || activeThread.username],
          `Send a quick message to ${activeThread.displayName || activeThread.username}.`
        );
        msgsBox.appendChild(hint);
      }

      container.appendChild(msgsBox);

      const chips = doc.createElement('div');
      chips.className = 'pl-quick-chips';
      const quickReplies = [
        t('popupPlayersQuickTonight', [], 'Free tonight?'),
        t('popupPlayersQuickTomorrow', [], 'Up for a game tomorrow?'),
        t('popupPlayersQuickBga', [], 'Shall we play on BGA?'),
      ];
      quickReplies.forEach((chipText) => {
        const chip = doc.createElement('button');
        chip.type = 'button';
        chip.className = 'pl-quick-chip';
        chip.textContent = chipText;
        chip.addEventListener('click', () => {
          const input = doc.getElementById('players-thread-input');
          if (input) {
            input.value = chipText;
            input.focus();
          }
        });
        chips.appendChild(chip);
      });
      container.appendChild(chips);

      if (activeThread.error) {
        const errEl = doc.createElement('div');
        errEl.className = 'pl-thread-error';
        errEl.setAttribute('role', 'alert');
        errEl.textContent = activeThread.error;
        container.appendChild(errEl);
      }

      const form = doc.createElement('form');
      form.id = 'players-thread-form';
      form.className = 'pl-composer';

      const input = doc.createElement('input');
      input.type = 'text';
      input.id = 'players-thread-input';
      input.className = 'ed-search-input pl-composer-input';
      const replyPh = t('popupPlayersReplyPlaceholder', [], 'Write a quick reply…');
      input.placeholder = replyPh;
      input.setAttribute('aria-label', replyPh);
      if (activeThread.prefill) input.value = activeThread.prefill;
      input.disabled = activeThread.sending;

      const sendBtn = doc.createElement('button');
      sendBtn.type = 'submit';
      sendBtn.id = 'players-thread-send';
      sendBtn.className = 'ed-btn-pl ed-btn-pl--add';
      sendBtn.disabled = activeThread.sending;
      sendBtn.textContent = activeThread.sending
        ? t('popupPlayersSending', [], 'Sending…')
        : t('popupPlayersSendCta', [], 'Send');

      form.appendChild(input);
      form.appendChild(sendBtn);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        handleSendReply(input.value);
      });
      container.appendChild(form);
    }

    function renderInviteView(container) {
      const hdr = doc.createElement('div');
      hdr.className = 'pl-thread-hdr';

      const backBtn = doc.createElement('button');
      backBtn.type = 'button';
      backBtn.id = 'players-invite-back';
      backBtn.className = 'inpopup-back';
      backBtn.textContent = t('popupPlayersThreadBack', [], '← Back');
      backBtn.addEventListener('click', closeInviteComposer);
      hdr.appendChild(backBtn);

      const peer = doc.createElement('span');
      peer.className = 'pl-thread-peer';
      peer.textContent = activeInvite.displayName || activeInvite.username;
      hdr.appendChild(peer);

      const extLink = doc.createElement('button');
      extLink.type = 'button';
      extLink.className = 'ed-text-action pl-inline-btn';
      extLink.textContent = 'BGM ↗';
      extLink.addEventListener('click', () => openUrl('/play'));
      hdr.appendChild(extLink);

      container.appendChild(hdr);

      const form = doc.createElement('form');
      form.id = 'players-invite-form';
      form.className = 'pl-invite-form';

      const catchEl = doc.createElement('p');
      catchEl.className = 'ed-pane-sub pl-invite-catch';
      catchEl.textContent = t(
        'popupPlayersInviteCatch',
        [],
        'Propose a game on BGM — accepting opens a direct chat and lets you share a BGA table.'
      );
      form.appendChild(catchEl);

      // Game selector
      const gameField = doc.createElement('div');
      gameField.className = 'pl-invite-field';
      const gameLabel = doc.createElement('label');
      gameLabel.className = 'pl-invite-label';
      gameLabel.htmlFor = 'players-invite-game-input';
      gameLabel.textContent = t('popupPlayersInviteGameLabel', [], 'Game (optional — DM if empty)');
      gameField.appendChild(gameLabel);

      if (activeInvite.selectedGame) {
        const selectedWrap = doc.createElement('div');
        selectedWrap.className = 'pl-invite-selected';
        const selectedName = doc.createElement('span');
        selectedName.textContent = `✓ ${activeInvite.selectedGame.name}`;
        const clearBtn = doc.createElement('button');
        clearBtn.type = 'button';
        clearBtn.id = 'players-invite-clear-game';
        clearBtn.className = 'ed-ghost-icon';
        const clearLabel = t('popupPlayersInviteClearGame', [], 'Clear selected game');
        clearBtn.setAttribute('aria-label', clearLabel);
        clearBtn.title = clearLabel;
        clearBtn.textContent = '✕';
        clearBtn.addEventListener('click', () => {
          activeInvite.selectedGame = null;
          activeInvite.gameQuery = '';
          activeInvite.searchResults = [];
          render();
        });
        selectedWrap.appendChild(selectedName);
        selectedWrap.appendChild(clearBtn);
        gameField.appendChild(selectedWrap);
      } else {
        const gameInput = doc.createElement('input');
        gameInput.type = 'text';
        gameInput.id = 'players-invite-game-input';
        gameInput.className = 'ed-search-input';
        gameInput.placeholder = t('popupPlayersInviteGamePlaceholder', [], 'Search a board game…');
        gameInput.value = activeInvite.gameQuery || '';
        gameInput.disabled = activeInvite.sending;
        gameInput.addEventListener('input', (e) => {
          activeInvite.gameQuery = e.target.value || '';
          clearTimeout(inviteSearchTimer);
          inviteSearchTimer = setTimeout(() => {
            searchGamesForInvite(activeInvite.gameQuery, { autoSelectExact: false });
          }, 220);
        });
        gameField.appendChild(gameInput);

        if (activeInvite.searchResults.length > 0) {
          const resultsList = doc.createElement('div');
          resultsList.className = 'pl-invite-results';
          activeInvite.searchResults.forEach((g) => {
            const opt = doc.createElement('button');
            opt.type = 'button';
            opt.className = 'pl-invite-result-btn';
            opt.textContent = g.name;
            opt.addEventListener('click', () => {
              activeInvite.selectedGame = g;
              activeInvite.gameQuery = g.name;
              activeInvite.searchResults = [];
              render();
            });
            resultsList.appendChild(opt);
          });
          gameField.appendChild(resultsList);
        }
      }
      form.appendChild(gameField);

      // Pace selector (only relevant when sending a PlayInvitation)
      if (activeInvite.selectedGame) {
        const paceField = doc.createElement('div');
        paceField.className = 'pl-invite-field';
        const paceLabel = doc.createElement('label');
        paceLabel.className = 'pl-invite-label';
        paceLabel.htmlFor = 'players-invite-pace';
        paceLabel.textContent = t('popupPlayersInvitePaceLabel', [], 'Play pace');
        paceField.appendChild(paceLabel);

        const paceSelect = doc.createElement('select');
        paceSelect.id = 'players-invite-pace';
        paceSelect.className = 'ed-search-input';
        paceSelect.disabled = activeInvite.sending;
        [
          ['turn_based', t('playerExplPaceTurnBased', [], 'Turn-based')],
          ['realtime', t('playerExplPaceRealtime', [], 'Real-time')],
        ].forEach(([val, lbl]) => {
          const opt = doc.createElement('option');
          opt.value = val;
          opt.textContent = lbl;
          if (activeInvite.playPace === val) opt.selected = true;
          paceSelect.appendChild(opt);
        });
        paceSelect.addEventListener('change', (e) => {
          activeInvite.playPace = e.target.value;
        });
        paceField.appendChild(paceSelect);
        form.appendChild(paceField);
      }

      // Platform alias field when 422 platform_alias_required occurred
      if (activeInvite.aliasRequiredPlatform) {
        const aliasField = doc.createElement('div');
        aliasField.className = 'pl-invite-field';
        const aliasLabel = doc.createElement('label');
        aliasLabel.className = 'pl-invite-label';
        aliasLabel.htmlFor = 'players-invite-alias-input';
        aliasLabel.textContent = t(
          'popupPlayersInviteAliasLabel',
          [activeInvite.aliasRequiredPlatform],
          `Your ${activeInvite.aliasRequiredPlatform} username`
        );
        aliasField.appendChild(aliasLabel);

        const aliasInput = doc.createElement('input');
        aliasInput.type = 'text';
        aliasInput.id = 'players-invite-alias-input';
        aliasInput.className = 'ed-search-input';
        aliasInput.value = activeInvite.platformAlias || '';
        aliasInput.placeholder = t('popupPlayersInviteAliasPlaceholder', [], 'e.g. meeple_julien');
        aliasInput.disabled = activeInvite.sending;
        aliasInput.addEventListener('input', (e) => {
          activeInvite.platformAlias = e.target.value || '';
        });
        aliasField.appendChild(aliasInput);
        form.appendChild(aliasField);
      }

      // Optional message
      const msgField = doc.createElement('div');
      msgField.className = 'pl-invite-field';
      const msgInput = doc.createElement('input');
      msgInput.type = 'text';
      msgInput.id = 'players-invite-message';
      msgInput.className = 'ed-search-input';
      const msgPh = t(
        'popupPlayersInviteMessagePlaceholder',
        [],
        'Optional note (e.g. Free tonight?)…'
      );
      msgInput.placeholder = msgPh;
      msgInput.setAttribute('aria-label', msgPh);
      msgInput.value = activeInvite.message || '';
      msgInput.disabled = activeInvite.sending;
      msgInput.addEventListener('input', (e) => {
        activeInvite.message = e.target.value || '';
      });
      msgField.appendChild(msgInput);
      form.appendChild(msgField);

      if (activeInvite.error) {
        const errEl = doc.createElement('div');
        errEl.className = 'pl-thread-error';
        errEl.setAttribute('role', 'alert');
        errEl.textContent = activeInvite.error;
        form.appendChild(errEl);
      }

      const actionsRow = doc.createElement('div');
      actionsRow.className = 'pl-invite-actions';

      const submitBtn = doc.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.id = 'players-invite-submit';
      submitBtn.className = 'ed-cta-btn pl-invite-submit';
      submitBtn.disabled = activeInvite.sending;
      submitBtn.textContent = activeInvite.sending
        ? t('popupPlayersSending', [], 'Sending…')
        : activeInvite.selectedGame
          ? t('popupPlayersInviteSubmit', [], 'Send invitation')
          : t('popupPlayersInviteFallbackDm', [], 'Send DM instead');
      actionsRow.appendChild(submitBtn);
      form.appendChild(actionsRow);

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        handleSendPlayInvitation();
      });

      container.appendChild(form);
    }

    function render() {
      if (!doc) return;
      const subbar = doc.getElementById('players-subbar');
      const body = doc.getElementById('players-content');
      if (!body) return;

      if (subbar) {
        subbar.style.display = activeThread || activeInvite ? 'none' : '';
        subbar.querySelectorAll('.f-tab').forEach((btn) => {
          const isActive = btn.dataset.subtab === activeSubTab;
          btn.classList.toggle('active', isActive);
          btn.setAttribute('aria-selected', String(isActive));
          btn.setAttribute('tabindex', isActive ? '0' : '-1');
        });
      }
      if (activeThread || activeInvite) {
        body.setAttribute('role', 'dialog');
        body.setAttribute('aria-modal', 'true');
        body.setAttribute(
          'aria-label',
          (activeThread || activeInvite).displayName ||
            (activeThread || activeInvite).username ||
            ''
        );
        body.removeAttribute('aria-labelledby');
      } else {
        body.setAttribute('role', 'tabpanel');
        body.setAttribute('aria-labelledby', `players-tab-${activeSubTab}`);
        body.removeAttribute('aria-modal');
        body.removeAttribute('aria-label');
      }

      body.textContent = '';

      if (loading && !activeThread && !activeInvite) {
        const msg = doc.createElement('div');
        msg.className = 'ed-empty-sub pl-loading';
        msg.textContent = t('popupLoading', [], 'Loading…');
        body.appendChild(msg);
        return;
      }

      if (activeInvite) {
        renderInviteView(body);
        return;
      }

      if (activeThread) {
        renderThreadView(body);
        return;
      }

      if (activeSubTab === 'affinities') {
        renderMatchesView(body);
      } else if (activeSubTab === 'messages') {
        renderMessagesView(body);
      } else {
        renderActivityView(body);
      }
    }

    async function loadData() {
      loading = true;
      render();

      const [storedMsg, unreadRes, notifsRes, matchesRes] = await Promise.all([
        helpers
          ? helpers.storageGet(storageLocal, 'unreadMessages').catch(() => ({}))
          : Promise.resolve({}),
        bgmClient.request('/api/messages/unread-summary').catch(() => null),
        bgmClient.request('/api/notifications').catch(() => null),
        bgmClient.request('/api/matches/new').catch(() => null),
      ]);

      // 1. Unread messages
      let summary = storedMsg?.unreadMessages || null;
      if (unreadRes && unreadRes.ok) {
        try {
          summary = await unreadRes.json();
        } catch (_e) {
          // keep stored summary
        }
      }
      unreadCount = Number(summary?.count || 0);
      const rawSenders = Array.isArray(summary?.senders) ? summary.senders : [];
      unreadSenders = rawSenders
        .map((s) =>
          typeof s === 'string'
            ? { username: s, displayName: s, preview: '', unread: true }
            : {
                username: s.username || s.display_name || '',
                displayName: s.display_name || s.username || '',
                preview: s.preview || s.last_message || '',
                unread: true,
              }
        )
        .filter((s) => s.username);

      // 2. Notifications (JSON or HTMX HTML)
      notifications = [];
      if (notifsRes && notifsRes.ok) {
        const ct =
          typeof notifsRes.headers?.get === 'function'
            ? String(notifsRes.headers.get('content-type') || '')
            : '';
        try {
          if (ct.includes('application/json')) {
            const data = await notifsRes.json();
            notifications = Array.isArray(data?.notifications) ? data.notifications : [];
          } else if (typeof notifsRes.text === 'function') {
            const txt = await notifsRes.text();
            if (txt.trim().startsWith('{')) {
              const data = JSON.parse(txt);
              notifications = Array.isArray(data?.notifications) ? data.notifications : [];
            } else {
              notifications = parseNotificationsHtml(txt, doc);
            }
          } else if (typeof notifsRes.json === 'function') {
            const data = await notifsRes.json();
            notifications = Array.isArray(data?.notifications) ? data.notifications : [];
          }
        } catch (_e) {
          notifications = [];
        }
      }
      // Keep Players -> Activity focused on social/player events (platform arrivals belong in Discover)
      notifications = notifications.filter(isSocialNotification);

      // 3. Matches
      matches = [];
      matchesColdStart = false;
      if (matchesRes && matchesRes.ok) {
        try {
          const data = await matchesRes.json();
          matches = Array.isArray(data?.matches) ? data.matches : [];
          matchesColdStart = Boolean(data?.is_cold_start);
        } catch (_e) {
          matches = [];
          matchesColdStart = false;
        }
      }

      loading = false;
      updateNavBadges();
      render();
    }

    function onStateChange(snap) {
      const user = snap?.user || null;
      const key = user ? String(user.id || user.username || 'auth') : null;
      if (key && key !== loadedUserKey) {
        loadedUserKey = key;
        loadData();
      } else if (!key) {
        loadedUserKey = null;
        unreadSenders = [];
        unreadCount = 0;
        notifications = [];
        matches = [];
        matchesColdStart = false;
        activeThread = null;
        activeInvite = null;
        updateNavBadges();
      }
    }

    function handleBodyKeydown(e) {
      if (e.key === 'Tab' && (activeThread || activeInvite)) {
        helpers?.trapFocusTab?.(doc?.getElementById('players-content'), e, doc);
        return;
      }
      if (e.key !== 'Escape') return;
      if (activeInvite) {
        e.preventDefault();
        e.stopPropagation();
        closeInviteComposer();
      } else if (activeThread) {
        e.preventDefault();
        e.stopPropagation();
        closeThread();
      }
    }

    function init() {
      if (initialized || !doc) return;
      initialized = true;

      const subTabs = [...doc.querySelectorAll('#players-subbar .f-tab')];
      subTabs.forEach((btn, idx) => {
        btn.addEventListener('click', () => {
          setSubTab(btn.dataset.subtab || 'activity');
        });
        btn.addEventListener('keydown', (e) => {
          helpers?.handleTablistKeydown?.(subTabs, idx, e, (_nextIdx, target) => {
            setSubTab(target.dataset.subtab || 'activity');
            target.focus();
          });
        });
      });

      doc.getElementById('players-content')?.addEventListener('keydown', handleBodyKeydown);

      if (state && typeof state.subscribe === 'function') {
        unsubscribe = state.subscribe(onStateChange);
        onStateChange(state.getState ? state.getState() : { user: state.getUser?.() });
      }
    }

    function destroy() {
      clearTimeout(inviteSearchTimer);
      doc?.getElementById('players-content')?.removeEventListener('keydown', handleBodyKeydown);
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      initialized = false;
    }

    return {
      init,
      destroy,
      loadData,
      setSubTab,
      openThread,
      closeThread,
      openInviteComposer,
      closeInviteComposer,
      handleMarkAllRead,
      parseNotificationsHtml,
    };
  }

  root.createPlayersPanelWorkflow = createPlayersPanelWorkflow;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      createPlayersPanelWorkflow,
      parseNotificationsHtml,
      normalizeScorePercent,
      formatPlayerExplanationItem,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
