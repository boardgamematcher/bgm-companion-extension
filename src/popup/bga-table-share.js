// Direction A (Prototype 1) — Contextual BGA Table Share Banner inside the popup
// for active boardgamearena.com/table* tabs (zero permanent DOM injection on BGA,
// zero clipboardRead permission — on-demand activeTab/scripting extraction + manual paste).
// Loaded via <script src="bga-table-share.js"> in popup.html and CommonJS require() in Jest.
(function (root) {
  function resolveHelpers() {
    if (root.BgmPopupHelpers) return root.BgmPopupHelpers;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('./popup-state.js').BgmPopupHelpers;
    }
    return null;
  }

  function isLaunchedTablePath(parsed) {
    return (
      /^\/[1-9]\d*\/[a-z0-9_-]+\/?$/i.test(parsed.pathname) &&
      /^[1-9]\d*$/.test(parsed.searchParams.get('table') || '')
    );
  }

  function isBgaTableUrl(urlString) {
    if (typeof urlString !== 'string' || !urlString) return false;
    try {
      const parsed = new URL(urlString);
      const host = parsed.hostname.toLowerCase();
      if (host !== 'boardgamearena.com' && !host.endsWith('.boardgamearena.com')) return false;
      if (/^\/table(?:\/|$)/i.test(parsed.pathname)) return true;
      // Launched table: /<num>/<game>?table=<id> (e.g. fr.boardgamearena.com/12/solstis?table=…)
      return isLaunchedTablePath(parsed);
    } catch {
      return false;
    }
  }

  function normalizeBgaTableLink(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') return null;
      const host = parsed.hostname.toLowerCase();
      if (host === 'bga.li') {
        const match = parsed.pathname.match(/^\/t\/([1-9]\d*)\/?$/);
        return match ? `https://bga.li/t/${match[1]}` : null;
      }
      if (host === 'boardgamearena.com' || host.endsWith('.boardgamearena.com')) {
        if (!/^\/table\/?$/i.test(parsed.pathname) && !isLaunchedTablePath(parsed)) return null;
        const values = parsed.searchParams.getAll('table');
        if (values.length !== 1) return null;
        const tableId = values[0];
        if (!/^[1-9]\d*$/.test(tableId)) return null;
        return `https://boardgamearena.com/table?table=${tableId}`;
      }
      return null;
    } catch {
      return null;
    }
  }

  function isValidBgaTableLink(raw) {
    return Boolean(normalizeBgaTableLink(raw));
  }

  // Serialized and injected on-demand into the active BGA /table* tab via chrome.scripting.executeScript.
  // Must stay self-contained (no outer closures).
  function extractBgaTableInfoFromPage() {
    const shortRe = /https:\/\/bga\.li\/t\/[1-9]\d*/;
    let inviteUrl = '';

    const linkCandidates = document.querySelectorAll('a[href*="bga.li/t/"]');
    for (const el of linkCandidates) {
      const m = String(el.href || el.getAttribute('href') || '').match(shortRe);
      if (m) {
        inviteUrl = m[0];
        break;
      }
    }

    if (!inviteUrl) {
      const inputCandidates = document.querySelectorAll('input, textarea');
      for (const el of inputCandidates) {
        const m = String(el.value || '').match(shortRe);
        if (m) {
          inviteUrl = m[0];
          break;
        }
      }
    }

    if (!inviteUrl && document.body) {
      const text = String(document.body.innerText || '');
      const m = text.match(shortRe);
      if (m) inviteUrl = m[0];
    }

    let gameName = '';
    const nameSelectors = [
      'a#table_name',
      '#table_name',
      'a#game_name',
      '#game_name',
      '.gamename',
      '.table_game_name',
      'a[href*="/gamepanel?game="]',
      'h1',
    ];
    for (const sel of nameSelectors) {
      const node = document.querySelector(sel);
      const txt = (node?.textContent || '').trim();
      if (txt && txt.length <= 120) {
        gameName = txt;
        break;
      }
    }
    if (!gameName && document.title) {
      gameName = document.title
        .replace(/\s*[•·|-]\s*Board Game Arena.*$/i, '')
        .replace(/^(?:Play|Jouer\s+à)\s+/i, '')
        .trim();
      const victoryMatch = gameName.match(/^(.+?):\s+[^:]+\s+victory!$/i);
      if (victoryMatch) gameName = victoryMatch[1].trim();
    }

    let bgaSlug = '';
    const slugSelectors = [
      'a#table_name[href*="gamepanel?game="]',
      'a#game_name[href*="gamepanel?game="]',
      'a[href*="/gamepanel?game="]',
      'a[href*="gamepanel?game="]',
    ];
    for (const sel of slugSelectors) {
      const node = document.querySelector(sel);
      const href = node?.getAttribute?.('href') || node?.href || '';
      if (!href) continue;
      try {
        const parsed = new URL(href, 'https://boardgamearena.com');
        const slug = (parsed.searchParams.get('game') || '').trim().toLowerCase();
        if (slug && /^[a-z0-9_-]+$/.test(slug)) {
          bgaSlug = slug;
          break;
        }
      } catch {
        // Ignore malformed href
      }
    }

    const isVisible = (el) => {
      if (!el) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.hidden === true) return false;
        if (cur.style && cur.style.display === 'none') return false;
        if (typeof getComputedStyle === 'function' && getComputedStyle(cur).display === 'none') {
          return false;
        }
        cur = cur.parentElement;
      }
      return true;
    };

    let isEndgame = false;
    const resultPanel = document.querySelector('#game_result_panel');
    if (isVisible(resultPanel)) {
      const resultContent = document.querySelector('#game_result_content');
      if (
        !resultContent ||
        resultContent.children?.length > 0 ||
        Boolean(resultContent.textContent?.trim())
      ) {
        isEndgame = true;
      }
    }
    if (!isEndgame && isVisible(document.querySelector('#game_end_links'))) {
      isEndgame = true;
    }
    if (!isEndgame) {
      const legacySelectors = [
        '#game_result',
        '#endgame_result',
        '#table_stats',
        '.table_stats',
        '.endgame_panel',
        '#ranking_result',
        '.game_result_box',
        '.bga-endgame',
        '[data-table-status="finished"]',
        '.table_status_finished',
        '.table_finished',
        '.board-score-entry',
        'table.statstable',
      ];
      for (const sel of legacySelectors) {
        if (isVisible(document.querySelector(sel))) {
          isEndgame = true;
          break;
        }
      }
    }

    return { gameName, bgaSlug, inviteUrl, isEndgame };
  }

  function createBgaTableShareWorkflow({
    state,
    bgmClient = typeof BgmClient !== 'undefined' ? BgmClient : null,
    doc = typeof document !== 'undefined' ? document : null,
    chromeApi = typeof chrome !== 'undefined' ? chrome : null,
    switchTab = () => {},
    showToast = () => {},
  } = {}) {
    const helpers = resolveHelpers();
    const tabsApi = chromeApi?.tabs || null;
    const scriptingApi = chromeApi?.scripting || null;
    const storageLocal = chromeApi?.storage?.local || null;

    let initialized = false;
    let unsubscribe = null;
    let activeKey = null;
    let collapsed = false;
    let loading = false;
    let tableIsEndgame = false;
    let detectedGameName = '';
    let detectedBgaSlug = '';
    let detectedInviteUrl = '';
    let manualUrl = '';
    let invitations = [];
    let recentSenders = [];
    let sharingId = null;
    let sentSummary = null; // { partnerName, partnerUsername, viaInvitation, messageUrl }
    let errorMsg = '';

    function t(key, substitutions, fallback = '') {
      if (helpers && typeof helpers.translateMessage === 'function') {
        return helpers.translateMessage(chromeApi, key, substitutions, fallback);
      }
      return fallback;
    }

    function openUrl(url) {
      if (!url) return;
      const target = /^https?:\/\//i.test(url) ? url : bgmClient.bgmUrl(url, 'bga-table-share');
      if (tabsApi && typeof tabsApi.create === 'function') {
        tabsApi.create({ url: target });
      }
    }

    function getActiveTableUrl() {
      const candidate = (detectedInviteUrl || manualUrl || '').trim();
      return normalizeBgaTableLink(candidate) || '';
    }

    function resolvePartner(inv, currentUser) {
      const myId = currentUser?.id ? String(currentUser.id) : '';
      const myUsername = (currentUser?.username || '').toLowerCase();
      const isSender =
        (myId && String(inv.sender_id || '') === myId) ||
        (myUsername && String(inv.sender_username || '').toLowerCase() === myUsername);
      if (isSender) {
        return {
          username: inv.recipient_username || '',
          displayName: inv.recipient_display_name || inv.recipient_username || '',
        };
      }
      return {
        username: inv.sender_username || '',
        displayName: inv.sender_display_name || inv.sender_username || '',
      };
    }

    async function markTableShareSeenLocally(invId, tableSharedAt) {
      if (!storageLocal || !invId || !tableSharedAt) return;
      try {
        const key = `table:${invId}:${tableSharedAt}`;
        const existing = await helpers.storageGet(storageLocal, 'notifiedPlayInviteIds');
        const list = Array.isArray(existing?.notifiedPlayInviteIds)
          ? existing.notifiedPlayInviteIds.slice()
          : [];
        if (!list.includes(key)) {
          list.push(key);
          await helpers.storageSet(storageLocal, {
            notifiedPlayInviteIds: list.slice(-100),
          });
        }
      } catch {
        // Non-fatal
      }
    }

    async function extractFromTab(tab) {
      if (!tab?.id || !scriptingApi || typeof scriptingApi.executeScript !== 'function') {
        return { gameName: '', bgaSlug: '', inviteUrl: '', isEndgame: false };
      }
      try {
        const results = await scriptingApi.executeScript({
          target: { tabId: tab.id },
          func: extractBgaTableInfoFromPage,
        });
        const res = results?.[0]?.result;
        const normalizedInvite =
          typeof res?.inviteUrl === 'string' ? normalizeBgaTableLink(res.inviteUrl) || '' : '';
        return {
          gameName: typeof res?.gameName === 'string' ? res.gameName.trim() : '',
          bgaSlug: typeof res?.bgaSlug === 'string' ? res.bgaSlug.trim().toLowerCase() : '',
          inviteUrl: normalizedInvite,
          isEndgame: Boolean(res?.isEndgame),
        };
      } catch {
        return { gameName: '', bgaSlug: '', inviteUrl: '', isEndgame: false };
      }
    }

    async function loadForTab(tab, user) {
      sentSummary = null;
      errorMsg = '';

      const pageInfo = await extractFromTab(tab);
      detectedGameName = pageInfo.gameName || '';
      detectedBgaSlug = pageInfo.bgaSlug || '';
      detectedInviteUrl = pageInfo.inviteUrl || '';
      tableIsEndgame = Boolean(pageInfo.isEndgame);

      if (tableIsEndgame) {
        loading = false;
        invitations = [];
        recentSenders = [];
        render();
        return;
      }

      loading = true;
      render();

      const [invRes, unreadRes, storedMsg] = await Promise.all([
        bgmClient && typeof bgmClient.listPlayInvitations === 'function'
          ? bgmClient
              .listPlayInvitations()
              .catch(() => ({ ok: false, incoming: [], outgoing: [], accepted: [] }))
          : bgmClient
            ? bgmClient
                .request('/api/play-invitations')
                .then(async (r) => (r.ok ? { ok: true, ...(await r.json()) } : { ok: false }))
                .catch(() => ({ ok: false }))
            : Promise.resolve({ ok: false }),
        bgmClient
          ? bgmClient
              .request('/api/messages/unread-summary')
              .then(async (r) => (r.ok ? await r.json() : null))
              .catch(() => null)
          : Promise.resolve(null),
        helpers
          ? helpers.storageGet(storageLocal, 'unreadMessages').catch(() => ({}))
          : Promise.resolve({}),
      ]);

      const rawAccepted = Array.isArray(invRes?.accepted) ? invRes.accepted : [];
      const lowerGame = detectedGameName.toLowerCase();
      invitations = rawAccepted
        .map((inv) => {
          const partner = resolvePartner(inv, user);
          const slugMatch =
            Boolean(detectedBgaSlug) &&
            String(inv.boardgame_slug || '')
              .replace(/-/g, '')
              .toLowerCase() === detectedBgaSlug.replace(/-/g, '');
          const nameMatch =
            Boolean(lowerGame) &&
            String(inv.boardgame_name || '')
              .toLowerCase()
              .includes(lowerGame);
          return {
            id: inv.id,
            boardgameName: inv.boardgame_name || '',
            partnerUsername: partner.username,
            partnerDisplayName: partner.displayName || partner.username,
            matchesGame: slugMatch || nameMatch,
          };
        })
        .filter((inv) => inv.id && inv.partnerUsername)
        .sort((a, b) => Number(b.matchesGame) - Number(a.matchesGame));

      const invPartners = new Set(invitations.map((i) => i.partnerUsername.toLowerCase()));
      const summary = unreadRes || storedMsg?.unreadMessages || null;
      const rawSenders = Array.isArray(summary?.senders) ? summary.senders : [];
      recentSenders = rawSenders
        .map((s) =>
          typeof s === 'string'
            ? { username: s, displayName: s }
            : {
                username: s.username || s.display_name || '',
                displayName: s.display_name || s.username || '',
              }
        )
        .filter((s) => s.username && !invPartners.has(s.username.toLowerCase()));

      loading = false;
      render();
    }

    async function handleShareToInvitation(inv) {
      const tableUrl = getActiveTableUrl();
      if (!tableUrl || !bgmClient) return;

      sharingId = inv.id;
      errorMsg = '';
      render();

      try {
        const res =
          typeof bgmClient.sharePlayInvitationTableLink === 'function'
            ? await bgmClient.sharePlayInvitationTableLink(inv.id, tableUrl)
            : await (async () => {
                const r = await bgmClient.request(
                  `/api/play-invitations/${encodeURIComponent(inv.id)}/table-link`,
                  { method: 'POST', body: { table_url: tableUrl } }
                );
                const data = await r.json().catch(() => ({}));
                return { ok: r.ok, status: r.status, data };
              })();

        if (!res.ok) {
          throw new Error(res.data?.error || `HTTP ${res.status}`);
        }

        await markTableShareSeenLocally(inv.id, res.data?.table_shared_at);
        sentSummary = {
          partnerName: inv.partnerDisplayName,
          partnerUsername: inv.partnerUsername,
          viaInvitation: true,
          messageUrl:
            res.data?.message_url || `/messages/${encodeURIComponent(inv.partnerUsername)}`,
        };
        showToast(
          t(
            'popupBgaShareSuccessToast',
            [inv.partnerDisplayName],
            `BGA table shared with ${inv.partnerDisplayName}`
          ),
          'success'
        );
      } catch (err) {
        errorMsg =
          err?.message ||
          t('popupBgaShareError', [], 'Could not share table link. Please try again.');
      } finally {
        sharingId = null;
        render();
      }
    }

    async function handleShareViaDm(sender) {
      const tableUrl = getActiveTableUrl();
      if (!tableUrl || !bgmClient) return;

      sharingId = `dm:${sender.username}`;
      errorMsg = '';
      render();

      try {
        const gameLabel = detectedGameName || 'Board Game Arena';
        const bodyMd = t(
          'popupBgaShareDmBody',
          [gameLabel, tableUrl],
          `I opened a BGA table for ${gameLabel}: ${tableUrl}`
        );
        const res = await bgmClient.request(
          `/api/messages/${encodeURIComponent(sender.username)}/send`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ body_md: bodyMd }).toString(),
          }
        );

        if (res.status === 403) {
          throw new Error(
            t('popupPlayersNotFriendsError', [], 'You can only message friends on BGM.')
          );
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        sentSummary = {
          partnerName: sender.displayName,
          partnerUsername: sender.username,
          viaInvitation: false,
          messageUrl: `/messages/${encodeURIComponent(sender.username)}`,
        };
        showToast(
          t(
            'popupBgaShareSuccessToast',
            [sender.displayName],
            `BGA table shared with ${sender.displayName}`
          ),
          'success'
        );
      } catch (err) {
        errorMsg =
          err?.message ||
          t('popupBgaShareError', [], 'Could not share table link. Please try again.');
      } finally {
        sharingId = null;
        render();
      }
    }

    function render() {
      if (!doc) return;
      const el = doc.getElementById('bga-table-share-banner');
      if (!el) return;

      const snap = state?.getState?.() || {};
      const shouldShow = Boolean(
        snap.user && isBgaTableUrl(snap.activeTab?.url) && !tableIsEndgame
      );
      const overlayOpen =
        doc.getElementById('view-settings')?.style.display === 'flex' ||
        doc.getElementById('view-account')?.style.display === 'flex';

      if (!shouldShow || overlayOpen) {
        el.style.display = 'none';
        return;
      }

      el.style.display = '';
      el.textContent = '';

      // Header row
      const hdr = doc.createElement('div');
      hdr.className = 'bga-share-hdr';

      const titleWrap = doc.createElement('div');
      titleWrap.className = 'bga-share-title-wrap';
      const dot = doc.createElement('span');
      dot.className = 'bga-share-dot';
      dot.setAttribute('aria-hidden', 'true');
      const title = doc.createElement('span');
      title.className = 'bga-share-title';
      title.textContent = detectedGameName
        ? t('popupBgaShareTitleGame', [detectedGameName], `BGA Table · ${detectedGameName}`)
        : t('popupBgaShareTitle', [], 'BGA Table');
      titleWrap.appendChild(dot);
      titleWrap.appendChild(title);

      const collapseBtn = doc.createElement('button');
      collapseBtn.type = 'button';
      collapseBtn.id = 'bga-share-collapse-btn';
      collapseBtn.className = 'ed-ghost-icon';
      collapseBtn.setAttribute('aria-expanded', String(!collapsed));
      collapseBtn.setAttribute(
        'aria-label',
        collapsed
          ? t('popupBgaShareExpand', [], 'Expand')
          : t('popupBgaShareCollapse', [], 'Collapse')
      );
      collapseBtn.textContent = collapsed ? '+' : '−';
      collapseBtn.addEventListener('click', () => {
        collapsed = !collapsed;
        render();
      });

      hdr.appendChild(titleWrap);
      hdr.appendChild(collapseBtn);
      el.appendChild(hdr);

      if (collapsed) return;

      const body = doc.createElement('div');
      body.className = 'bga-share-body';

      // Pedagogical 1-line catchphrase ("Toujours expliquer")
      const catchEl = doc.createElement('p');
      catchEl.className = 'ed-pane-sub bga-share-catch';
      catchEl.textContent = t(
        'popupBgaShareCatch',
        [],
        'Share this table with your BGM partners so they can join in 1 click — without leaving BGA.'
      );
      body.appendChild(catchEl);

      if (loading) {
        const loadEl = doc.createElement('div');
        loadEl.className = 'bga-share-hint';
        loadEl.textContent = t('popupLoading', [], 'Loading…');
        body.appendChild(loadEl);
        el.appendChild(body);
        return;
      }

      // Sent confirmation state
      if (sentSummary) {
        const doneBox = doc.createElement('div');
        doneBox.id = 'bga-share-sent-box';
        doneBox.className = 'bga-share-detected';
        const doneTitle = doc.createElement('div');
        doneTitle.className = 'bga-share-sent-title';
        doneTitle.textContent = t(
          'popupBgaShareSentTitle',
          [sentSummary.partnerName],
          `✓ Table link shared with ${sentSummary.partnerName}`
        );
        const doneSub = doc.createElement('div');
        doneSub.className = 'bga-share-hint';
        doneSub.textContent = sentSummary.viaInvitation
          ? t(
              'popupBgaShareSentInviteSub',
              [],
              'Updated on /play and sent in your direct conversation.'
            )
          : t('popupBgaShareSentDmSub', [], 'Sent to your direct conversation on BGM.');
        doneBox.appendChild(doneTitle);
        doneBox.appendChild(doneSub);
        body.appendChild(doneBox);

        const doneActions = doc.createElement('div');
        doneActions.className = 'bga-share-sent-actions';
        if (sentSummary.viaInvitation) {
          const playBtn = doc.createElement('button');
          playBtn.type = 'button';
          playBtn.className = 'ed-btn-pl ed-btn-pl--add bga-share-link-btn';
          playBtn.textContent = t('popupBgaShareViewPlay', [], 'View on /play ↗');
          playBtn.addEventListener('click', () => openUrl('/play'));
          doneActions.appendChild(playBtn);
        }
        const dmBtn = doc.createElement('button');
        dmBtn.type = 'button';
        dmBtn.className = 'ed-btn-pl ed-btn-pl--add bga-share-link-btn';
        dmBtn.textContent = t('popupBgaShareOpenDm', [], 'Open DM ↗');
        dmBtn.addEventListener('click', () => openUrl(sentSummary.messageUrl));
        doneActions.appendChild(dmBtn);
        body.appendChild(doneActions);
        el.appendChild(body);
        return;
      }

      // Link detection vs manual paste
      const activeUrl = getActiveTableUrl();
      if (detectedInviteUrl) {
        const detBox = doc.createElement('div');
        detBox.id = 'bga-share-detected-pill';
        detBox.className = 'bga-share-detected bga-share-detected--row';
        const urlSpan = doc.createElement('span');
        urlSpan.className = 'bga-share-url-text';
        urlSpan.textContent = `✓ ${detectedInviteUrl.replace(/^https:\/\//, '')}`;
        const badge = doc.createElement('span');
        badge.className = 'bga-share-badge-ok';
        badge.textContent = t('popupBgaShareDetected', [], 'Detected');
        detBox.appendChild(urlSpan);
        detBox.appendChild(badge);
        body.appendChild(detBox);
      } else {
        const manualWrap = doc.createElement('div');
        manualWrap.className = 'bga-share-manual';
        const hint = doc.createElement('div');
        hint.className = 'bga-share-hint';
        hint.textContent = t(
          'popupBgaShareManualHint',
          [],
          'On BGA: click + Available → Free place → Invitation link, then paste it here.'
        );
        manualWrap.appendChild(hint);

        const input = doc.createElement('input');
        input.type = 'url';
        input.id = 'bga-share-url-input';
        input.className = 'ed-search-input bga-share-input';
        const inputLabel = t(
          'popupBgaShareInputPlaceholder',
          [],
          'Paste https://bga.li/t/… or table URL'
        );
        input.placeholder = inputLabel;
        input.setAttribute('aria-label', inputLabel);
        input.value = manualUrl;
        input.addEventListener('input', (e) => {
          manualUrl = e.target.value || '';
          const valid = Boolean(getActiveTableUrl());
          el.querySelectorAll('.bga-share-partner-cta').forEach((btn) => {
            btn.disabled = !valid || Boolean(sharingId);
          });
        });
        manualWrap.appendChild(input);
        body.appendChild(manualWrap);
      }

      if (errorMsg) {
        const errEl = doc.createElement('div');
        errEl.className = 'pl-thread-error bga-share-error';
        errEl.setAttribute('role', 'alert');
        errEl.textContent = errorMsg;
        body.appendChild(errEl);
      }

      // Partner list: accepted PlayInvitations first, then recent DM senders (max 3 rows total)
      const partnersList = doc.createElement('div');
      partnersList.className = 'bga-share-partners';

      const rows = [
        ...invitations.map((inv) => ({ kind: 'invitation', data: inv })),
        ...recentSenders.map((s) => ({ kind: 'dm', data: s })),
      ].slice(0, 3);

      if (rows.length === 0) {
        const emptyBox = doc.createElement('div');
        emptyBox.id = 'bga-share-empty';
        emptyBox.className = 'bga-share-empty';
        const emptyTitle = doc.createElement('div');
        emptyTitle.className = 'bga-share-empty-title';
        emptyTitle.textContent = t(
          'popupBgaShareNoPartnersTitle',
          [],
          'No accepted invitation or recent DM yet'
        );
        const emptySub = doc.createElement('div');
        emptySub.className = 'bga-share-hint';
        emptySub.textContent = t(
          'popupBgaShareNoPartnersSub',
          [],
          'Invite a compatible player in the Social tab first.'
        );
        const pickBtn = doc.createElement('button');
        pickBtn.type = 'button';
        pickBtn.id = 'bga-share-pick-player-btn';
        pickBtn.className = 'ed-btn-pl ed-btn-pl--add';
        pickBtn.textContent = t('popupBgaSharePickPlayer', [], 'Pick a player →');
        pickBtn.addEventListener('click', () => switchTab('dashboard'));

        emptyBox.appendChild(emptyTitle);
        emptyBox.appendChild(emptySub);
        emptyBox.appendChild(pickBtn);
        partnersList.appendChild(emptyBox);
      } else {
        rows.forEach((entry) => {
          const row = doc.createElement('div');
          row.className = 'bga-share-partner-row';

          const isInv = entry.kind === 'invitation';
          const name = isInv ? entry.data.partnerDisplayName : entry.data.displayName;
          const username = isInv ? entry.data.partnerUsername : entry.data.username;

          const left = doc.createElement('div');
          left.className = 'bga-share-partner-left';
          const av = doc.createElement('span');
          av.className = 'bga-share-avatar';
          av.textContent = (name || '?').trim().charAt(0).toUpperCase() || '?';

          const info = doc.createElement('div');
          info.className = 'bga-share-partner-info';
          const nameEl = doc.createElement('div');
          nameEl.className = 'bga-share-partner-name';
          nameEl.textContent = name;
          const metaEl = doc.createElement('div');
          metaEl.className = 'bga-share-partner-meta';
          metaEl.textContent = isInv
            ? t(
                'popupBgaShareInviteMeta',
                [entry.data.boardgameName || ''],
                `${entry.data.boardgameName || 'Game'} · accepted`
              )
            : t('popupBgaShareDmMeta', [], 'Recent DM');
          info.appendChild(nameEl);
          info.appendChild(metaEl);

          left.appendChild(av);
          left.appendChild(info);
          row.appendChild(left);

          const cta = doc.createElement('button');
          cta.type = 'button';
          cta.className = isInv
            ? 'ed-cta-btn bga-share-partner-cta'
            : 'ed-btn-pl ed-btn-pl--add bga-share-partner-cta';
          cta.dataset.sharePartner = username;
          const busy = Boolean(sharingId);
          cta.disabled = !activeUrl || busy;
          const isThisBusy =
            (isInv && sharingId === entry.data.id) || (!isInv && sharingId === `dm:${username}`);
          cta.textContent = isThisBusy
            ? t('popupPlayersSending', [], 'Sending…')
            : isInv
              ? t('popupBgaShareAction', [name], `Share with ${name}`)
              : t('popupBgaShareDmAction', [], 'Send DM');
          cta.addEventListener('click', () => {
            if (isInv) {
              handleShareToInvitation(entry.data);
            } else {
              handleShareViaDm(entry.data);
            }
          });
          row.appendChild(cta);
          partnersList.appendChild(row);
        });
      }

      body.appendChild(partnersList);
      el.appendChild(body);
    }

    function onStateChange(snap) {
      const user = snap?.user || null;
      const tab = snap?.activeTab || null;
      if (user && isBgaTableUrl(tab?.url)) {
        const key = `${user.id || user.username}:${tab.id || ''}:${tab.url}`;
        if (key !== activeKey) {
          activeKey = key;
          loadForTab(tab, user);
        } else {
          render();
        }
      } else {
        activeKey = null;
        tableIsEndgame = false;
        render();
      }
    }

    function init() {
      if (initialized || !doc) return;
      initialized = true;
      if (state && typeof state.subscribe === 'function') {
        unsubscribe = state.subscribe(onStateChange);
        onStateChange(state.getState());
      }
    }

    function destroy() {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
        unsubscribe = null;
      }
      initialized = false;
    }

    return {
      init,
      destroy,
      render,
      loadForTab,
      getActiveTableUrl,
    };
  }

  root.isBgaTableUrl = isBgaTableUrl;
  root.normalizeBgaTableLink = normalizeBgaTableLink;
  root.isValidBgaTableLink = isValidBgaTableLink;
  root.extractBgaTableInfoFromPage = extractBgaTableInfoFromPage;
  root.createBgaTableShareWorkflow = createBgaTableShareWorkflow;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      isBgaTableUrl,
      normalizeBgaTableLink,
      isValidBgaTableLink,
      extractBgaTableInfoFromPage,
      createBgaTableShareWorkflow,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
