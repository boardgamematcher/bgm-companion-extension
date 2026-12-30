/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach } = require('@jest/globals');
const fs = require('fs');
const path = require('path');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const {
  createPopupState,
  classifyTabUrl,
  detectSiteContext,
} = require('../src/popup/popup-state.js');
const {
  DEFAULT_PLATFORMS,
  matchPlatformForUrl,
  createPlayImportController,
} = require('../src/popup/play-import.js');
const {
  createPlayImportBridge,
  validateAndNormalizeOutcome,
  isValidPlayDate,
  normalizePlayRecord,
} = require('../src/content/play-import-bridge.js');
const {
  BGAScraper,
  extractPlayerId,
  readPlayerIdFromCookie,
  scrapeBgaPlays,
  registerBgaPlayScraper,
} = require('../src/content/bga-scraper.js');
const { BGAPlayerStatScraper } = require('../src/content/bga-playerstat-scraper.js');
const YucataScraper = require('../src/content/yucata-scraper.js');
const YucataMapper = require('../src/lib/yucata-mapper.js');
const { BGGScraper, registerBggPlayScraper } = require('../src/content/bgg-scraper.js');
const {
  TabletopiasScraper,
  registerTabletopiaPlayScraper,
} = require('../src/content/tabletopia-scraper.js');
const {
  LudopediaScraper,
  registerLudopediaPlayScraper,
} = require('../src/content/ludopedia-scraper.js');

const popupHtmlPath = path.resolve(__dirname, '../src/popup/popup.html');
const popupHtml = fs.readFileSync(popupHtmlPath, 'utf8');
const enMessages = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../_locales/en/messages.json'), 'utf8')
);

function makeI18n() {
  return {
    getMessage(key, substitutions) {
      const entry = enMessages[key];
      if (!entry || typeof entry.message !== 'string') return '';
      const args = Array.isArray(substitutions)
        ? substitutions
        : substitutions != null
          ? [substitutions]
          : [];
      let out = entry.message;
      if (entry.placeholders) {
        for (const [name, def] of Object.entries(entry.placeholders)) {
          const resolved = (def.content || '').replace(/\$(\d+)/g, (_, n) => {
            const idx = parseInt(n, 10) - 1;
            return idx >= 0 && idx < args.length ? args[idx] : '';
          });
          out = out.split(`$${name}$`).join(resolved);
        }
      }
      return out.replace(/\$(\d+)/g, (_, n) => {
        const idx = parseInt(n, 10) - 1;
        return idx >= 0 && idx < args.length ? args[idx] : '';
      });
    },
  };
}

function resetDom() {
  document.documentElement.innerHTML = '<head></head><body></body>';
  document.cookie.split(';').forEach((c) => {
    const name = c.split('=')[0].trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });
  window.history.replaceState({}, '', '/');
}

function setUrl(urlPath) {
  window.history.replaceState({}, '', urlPath);
}

function addInlineScript(text) {
  const s = document.createElement('script');
  s.textContent = text;
  document.head.appendChild(s);
}

function createRuntimeMock() {
  const listeners = [];
  const sentMessages = [];
  return {
    sentMessages,
    lastError: null,
    getURL: (p) => `chrome-extension://test-id/${p}`,
    onMessage: {
      addListener: (fn) => listeners.push(fn),
      removeListener: (fn) => {
        const idx = listeners.indexOf(fn);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    },
    emitMessage: (msg) => {
      for (const fn of [...listeners]) fn(msg, {}, () => {});
    },
    sendMessage: (msg, cb) => {
      sentMessages.push(msg);
      if (cb) cb({ success: true });
      return Promise.resolve({ success: true });
    },
  };
}

// ── 1. Preserved BGA player ID extraction tests (formerly tests/bga-listener.test.js) ──

describe('BGA extractPlayerId & readPlayerIdFromCookie', () => {
  beforeEach(resetDom);

  test('returns ?player= from URL when present (gamestats page)', () => {
    setUrl('/gamestats?player=84147370');
    expect(extractPlayerId()).toBe('84147370');
  });

  test('returns ?id= from URL when present (player profile)', () => {
    setUrl('/player?id=84147370');
    expect(extractPlayerId()).toBe('84147370');
  });

  test('reads body[data-current-user-id] when URL params are absent', () => {
    setUrl('/');
    document.body.setAttribute('data-current-user-id', '84147370');
    expect(extractPlayerId()).toBe('84147370');
  });

  test('treats body[data-current-user-id]="0" as logged-out and falls through', () => {
    setUrl('/');
    document.body.setAttribute('data-current-user-id', '0');
    document.cookie = 'TournoiEnLigne_sso_user=99999; path=/';
    expect(extractPlayerId()).toBe('99999');
  });

  test('reads bgaConfig inline-script id', () => {
    setUrl('/welcome');
    addInlineScript('var bgaConfig = {"requestToken":"abc","id":"84147370","lang":"fr"};');
    expect(extractPlayerId()).toBe('84147370');
  });

  test('reads globaluserinfos inline-script id', () => {
    setUrl('/welcome');
    addInlineScript('window.globaluserinfos = { "name": "GreenVelvet", "id": "84147370" };');
    expect(extractPlayerId()).toBe('84147370');
  });

  test('reads TournoiEnLigne_sso_user cookie (bare integer)', () => {
    setUrl('/');
    document.cookie = 'TournoiEnLigne_sso_user=84147370; path=/';
    expect(extractPlayerId()).toBe('84147370');
  });

  test('falls back to <meta name="player_id"> as last resort', () => {
    setUrl('/');
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'player_id');
    meta.setAttribute('content', '84147370');
    document.head.appendChild(meta);
    expect(extractPlayerId()).toBe('84147370');
  });

  test('returns null when no source can resolve the ID (logged out)', () => {
    setUrl('/table?id=84147370');
    expect(extractPlayerId()).toBeNull();
  });

  test('prefers the signed-in player on a different profile and ignores unrelated scripts', () => {
    setUrl('/gamestats?player=11111');
    document.body.setAttribute('data-current-user-id', '22222');
    expect(extractPlayerId()).toBe('22222');
    setUrl('/player?id=11111');
    expect(extractPlayerId()).toBe('22222');

    setUrl('/');
    expect(extractPlayerId()).toBe('22222');

    document.body.removeAttribute('data-current-user-id');
    addInlineScript('var unrelated = {"id":"99999"};');
    document.cookie = 'TournoiEnLigne_sso_user=84147370; path=/';
    expect(extractPlayerId()).toBe('84147370');

    addInlineScript('var bgaConfig = {"id":"33333"};');
    expect(extractPlayerId()).toBe('33333');
  });

  test('scrapeBgaPlays throws code=NOT_LOGGED_IN_BGA when no player ID is resolvable', async () => {
    setUrl('/');
    await expect(scrapeBgaPlays()).rejects.toMatchObject({
      code: 'NOT_LOGGED_IN_BGA',
      message: expect.stringContaining('BoardGameArena'),
    });
  });

  test('readPlayerIdFromCookie handles bare int, encoded JSON, key=value, and invalid', () => {
    expect(readPlayerIdFromCookie('foo=bar; baz=qux')).toBeNull();
    expect(readPlayerIdFromCookie('TournoiEnLigne_sso_user=84147370; foo=bar')).toBe('84147370');
    const encoded = encodeURIComponent('{"id":"84147370","name":"GreenVelvet"}');
    expect(readPlayerIdFromCookie(`TournoiEnLigne_sso_user=${encoded}`)).toBe('84147370');
    const raw = encodeURIComponent('id=84147370&token=abc');
    expect(readPlayerIdFromCookie(`TournoiEnLigne_sso_user=${raw}`)).toBe('84147370');
    expect(readPlayerIdFromCookie('TournoiEnLigne_sso_user=garbage_no_id_here')).toBeNull();
  });
});

// ── 2. URL & siteContext matching ──

describe('Platform URL matching & popup.js checkSiteSupport detection', () => {
  test.each([
    ['https://boardgamearena.com/gamestats?player=1', 'bga'],
    ['https://en.boardgamearena.com/player?id=1', 'bga'],
    ['https://www.yucata.de/en/GameHistory', 'yucata'],
    ['https://boardgamegeek.com/user/alice/plays', 'bgg'],
    ['https://tabletopia.com/games/terraforming-mars', 'tabletopia'],
    ['https://www.tabletopia.com/profile/alice', 'tabletopia'],
    ['https://ludopedia.com.br/usuario/alice', 'ludopedia'],
    ['https://www.ludopedia.com.br/partidas', 'ludopedia'],
  ])('matchPlatformForUrl matches %s → %s', (url, expected) => {
    expect(matchPlatformForUrl(url)?.id).toBe(expected);
  });

  test.each([
    'https://example.com/',
    'https://not-tabletopia.com/',
    'https://fake-ludopedia.com.br/',
    'chrome://extensions',
    '',
  ])('matchPlatformForUrl returns null for %s', (url) => {
    expect(matchPlatformForUrl(url)).toBeNull();
  });

  test('detectSiteContext handles tabletopia.com and ludopedia.com.br via popupState', async () => {
    expect(classifyTabUrl('https://tabletopia.com/games/catan')).toMatchObject({
      context: 'tabletopia',
      domain: 'tabletopia.com',
    });
    expect(classifyTabUrl('https://www.ludopedia.com.br/partidas')).toMatchObject({
      context: 'ludopedia',
      domain: 'www.ludopedia.com.br',
    });

    const popupState = createPopupState();
    await detectSiteContext({
      state: popupState,
      tabsApi: { query: async () => [{ id: 1, url: 'https://tabletopia.com/profile/alice' }] },
    });
    expect(popupState.getState().siteContext).toBe('tabletopia');

    await detectSiteContext({
      state: popupState,
      tabsApi: { query: async () => [{ id: 2, url: 'https://ludopedia.com.br/usuario/alice' }] },
    });
    expect(popupState.getState().siteContext).toBe('ludopedia');

    const controller = createPlayImportController({
      state: popupState,
      bgmClient: createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' }),
      tabsApi: { query: async () => [{ id: 2, url: 'https://ludopedia.com.br/usuario/alice' }] },
      runtimeApi: createRuntimeMock(),
      i18nApi: makeI18n(),
    });
    await controller.init();
    const res = await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'ludopedia'));
    expect(res).toEqual({ success: false, reason: 'bgm_auth_required' });
    controller.destroy();
  });
});

// ── 3. Popup Play Import Controller (5 platforms, auth preflight, progress, summaries) ──

describe('createPlayImportController (popup/play-import.js)', () => {
  let runtimeMock;
  let tabsCalls;
  let scriptingCalls;
  let bgmClient;

  beforeEach(() => {
    document.documentElement.innerHTML = popupHtml;
    runtimeMock = createRuntimeMock();
    tabsCalls = { query: 0, sendMessage: [] };
    scriptingCalls = [];
    bgmClient = createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' });
  });

  function makeTabsApi(activeUrl, sendImpl) {
    return {
      query: (_q, cb) => {
        tabsCalls.query += 1;
        const tabs = [{ id: 77, url: activeUrl }];
        if (cb) cb(tabs);
        return Promise.resolve(tabs);
      },
      sendMessage: (tabId, msg, cb) => {
        tabsCalls.sendMessage.push({ tabId, msg });
        const res = sendImpl ? sendImpl(tabId, msg) : { success: true, data: {} };
        if (cb) cb(res);
        return Promise.resolve(res);
      },
    };
  }

  test.each([
    ['bga', 'https://boardgamearena.com/player?id=1', 'bgaImportBtn', 'bgaStatus', 'bgaSigninCta'],
    [
      'yucata',
      'https://www.yucata.de/en/GameHistory',
      'yucataImportBtn',
      'yucataStatus',
      'yucataSigninCta',
    ],
    ['bgg', 'https://boardgamegeek.com/user/alice', 'bggImportBtn', 'bggStatus', 'bggSigninCta'],
    [
      'tabletopia',
      'https://tabletopia.com/profile/alice',
      'tabletopiaImportBtn',
      'tabletopiaStatus',
      'tabletopiaSigninCta',
    ],
    [
      'ludopedia',
      'https://www.ludopedia.com.br/usuario/alice',
      'ludopediaImportBtn',
      'ludopediaStatus',
      'ludopediaSigninCta',
    ],
  ])(
    'preflight when signed out on %s renders localized CTA and sends zero scrape messages',
    async (platformId, url, btnId, statusId, ctaId) => {
      const controller = createPlayImportController({
        getCurrentUser: () => null,
        bgmClient,
        tabsApi: makeTabsApi(url),
        scriptingApi: {
          executeScript: async (args) => {
            scriptingCalls.push(args);
          },
        },
        runtimeApi: runtimeMock,
        i18nApi: makeI18n(),
      });

      await controller.init();
      const queryCountAtInit = tabsCalls.query;

      document.getElementById(btnId).click();
      await Promise.resolve();

      expect(tabsCalls.query).toBe(queryCountAtInit);
      expect(tabsCalls.sendMessage).toHaveLength(0);
      expect(scriptingCalls).toHaveLength(0);

      const statusEl = document.getElementById(statusId);
      expect(statusEl.textContent).toBe('Sign in to BoardGameMatcher to import plays.');
      expect(statusEl.classList.contains('is-error')).toBe(true);

      const ctaEl = document.getElementById(ctaId);
      expect(ctaEl.style.display).not.toBe('none');
      expect(ctaEl.textContent).toBe('Sign in to BoardGameMatcher');
      expect(ctaEl.href).toBe(
        `https://boardgamematcher.com/auth/login?utm_source=extension&utm_medium=companion&utm_content=import-${platformId}`
      );
      controller.destroy();
    }
  );

  test('playsImportProgress is strictly platform-scoped and never mutates sibling panels', async () => {
    let resolveTabMsg;
    const tabsApi = {
      query: (_q, cb) => {
        const tabs = [{ id: 88, url: 'https://www.yucata.de/en/GameHistory' }];
        if (cb) cb(tabs);
        return Promise.resolve(tabs);
      },
      sendMessage: (_tabId, msg, cb) => {
        tabsCalls.sendMessage.push(msg);
        return new Promise((resolve) => {
          resolveTabMsg = (payload) => {
            if (cb) cb(payload);
            resolve(payload);
          };
        });
      },
    };

    const controller = createPlayImportController({
      getCurrentUser: () => ({ id: 1, username: 'alice' }),
      bgmClient,
      tabsApi,
      runtimeApi: runtimeMock,
      i18nApi: makeI18n(),
    });

    await controller.init();
    expect(document.getElementById('yucataPanel').style.display).toBe('block');

    const runPromise = controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'yucata'));
    await new Promise((r) => setTimeout(r, 0));

    // Unscoped progress (missing platform) and wrong-platform progress must be ignored
    runtimeMock.emitMessage({ action: 'playsImportProgress', current: 5, total: 20 });
    runtimeMock.emitMessage({
      action: 'playsImportProgress',
      platform: 'bgg',
      sent: 10,
      total: 20,
    });
    expect(document.getElementById('yucataStatus').textContent).toBe(
      'Fetching all plays from Yucata… please wait'
    );
    expect(document.getElementById('bggStatus').textContent).toBe('');
    expect(document.getElementById('tabletopiaStatus').textContent).toBe('');
    expect(document.getElementById('ludopediaStatus').textContent).toBe('');
    expect(document.getElementById('bgaStatus').textContent).toBe('');

    // Matching platform progress updates ONLY the active platform status
    runtimeMock.emitMessage({
      action: 'playsImportProgress',
      platform: 'yucata',
      sent: 12,
      total: 20,
    });
    expect(document.getElementById('yucataStatus').textContent).toBe('Sending plays to BGM… 12/20');
    expect(document.getElementById('bgaStatus').textContent).toBe('');
    expect(document.getElementById('bggStatus').textContent).toBe('');
    expect(document.getElementById('tabletopiaStatus').textContent).toBe('');
    expect(document.getElementById('ludopediaStatus').textContent).toBe('');

    resolveTabMsg({ success: true, data: { imported: 18, duplicates: 1, skipped: 1 } });
    await runPromise;
    expect(document.getElementById('yucataStatus').textContent).toBe(
      '✓ Imported 18 plays! · 1 duplicates skipped · 1 not found on BGM'
    );
    controller.destroy();
  });

  test.each([
    ['bga', 'https://boardgamearena.com/', 'bgaImportBtn', 'bgaStatus'],
    ['yucata', 'https://www.yucata.de/', 'yucataImportBtn', 'yucataStatus'],
    ['bgg', 'https://boardgamegeek.com/user/alice', 'bggImportBtn', 'bggStatus'],
    ['tabletopia', 'https://tabletopia.com/', 'tabletopiaImportBtn', 'tabletopiaStatus'],
    ['ludopedia', 'https://ludopedia.com.br/', 'ludopediaImportBtn', 'ludopediaStatus'],
  ])(
    'renders uniform { imported, duplicates, skipped } summary for %s',
    async (platformId, url, btnId, statusId) => {
      const tabsApi = makeTabsApi(url, () => ({
        success: true,
        data: { imported: 9, duplicates: 4, skipped: 2 },
      }));

      const controller = createPlayImportController({
        getCurrentUser: () => ({ id: 1, username: 'alice' }),
        bgmClient,
        tabsApi,
        runtimeApi: runtimeMock,
        i18nApi: makeI18n(),
      });
      await controller.init();

      document.getElementById(btnId).click();
      await new Promise((r) => setTimeout(r, 0));

      expect(tabsCalls.sendMessage[0].msg).toEqual({
        action: 'runPlatformImport',
        platform: platformId,
        mode: 'plays',
      });
      const status = document.getElementById(statusId);
      expect(status.textContent).toBe(
        '✓ Imported 9 plays! · 4 duplicates skipped · 2 not found on BGM'
      );
      expect(status.classList.contains('is-success')).toBe(true);
      controller.destroy();
    }
  );

  test('injects content scripts via chrome.scripting.executeScript when tab has no listener', async () => {
    let attempt = 0;
    const tabsApi = {
      query: (_q, cb) => {
        const tabs = [{ id: 55, url: 'https://tabletopia.com/games/dune' }];
        if (cb) cb(tabs);
        return Promise.resolve(tabs);
      },
      sendMessage: (_tabId, _msg, cb) => {
        attempt += 1;
        const res =
          attempt === 1
            ? null
            : { success: true, data: { imported: 3, duplicates: 1, skipped: 0 } };
        if (cb) cb(res);
        return Promise.resolve(res);
      },
    };
    const scriptingApi = {
      executeScript: async (args) => {
        scriptingCalls.push(args);
        return [];
      },
    };

    const controller = createPlayImportController({
      getCurrentUser: () => ({ id: 1, username: 'alice' }),
      bgmClient,
      tabsApi,
      scriptingApi,
      runtimeApi: runtimeMock,
      i18nApi: makeI18n(),
    });
    await controller.init();

    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'tabletopia'));
    expect(scriptingCalls).toHaveLength(1);
    expect(scriptingCalls[0]).toEqual({
      target: { tabId: 55 },
      files: ['src/content/tabletopia-scraper.js', 'src/content/play-import-bridge.js'],
    });
    expect(document.getElementById('tabletopiaStatus').textContent).toBe(
      '✓ Imported 3 plays! · 1 duplicates skipped'
    );
    controller.destroy();
  });

  test('handles structured error codes (NOT_LOGGED_IN_BGA, NOT_ON_YUCATA_HISTORY, BGM_AUTH_REQUIRED)', async () => {
    const responses = {
      bga: { success: false, errorCode: 'NOT_LOGGED_IN_BGA', error: 'Sign in to BGA' },
      yucata: { success: false, errorCode: 'NOT_ON_YUCATA_HISTORY', error: 'fallback' },
      ludopedia: { success: false, errorCode: 'BGM_AUTH_REQUIRED', error: '401' },
    };
    const tabsApi = makeTabsApi(
      'https://boardgamearena.com/',
      (_id, msg) => responses[msg.platform]
    );

    const controller = createPlayImportController({
      getCurrentUser: () => ({ id: 1, username: 'alice' }),
      bgmClient,
      tabsApi,
      runtimeApi: runtimeMock,
      i18nApi: makeI18n(),
    });
    await controller.init();

    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'bga'));
    expect(document.getElementById('bgaStatus').textContent).toBe(
      'Sign in to BoardGameArena to import plays.'
    );
    expect(document.getElementById('bgaSigninCta').href).toBe(
      'https://en.boardgamearena.com/account'
    );

    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'yucata'));
    expect(document.getElementById('yucataStatus').textContent).toContain(
      'Yucata Game History page'
    );

    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'ludopedia'));
    expect(document.getElementById('ludopediaStatus').textContent).toBe(
      'Sign in to BoardGameMatcher to import plays.'
    );
    expect(document.getElementById('ludopediaSigninCta').href).toContain('import-ludopedia');
    controller.destroy();
  });

  test('truncates long legacyReviewTableIds lists to 5 IDs plus (+N) in BGA summary', async () => {
    const legacyIds = [8401, 8402, 8403, 8404, 8405, 8406, 8407, 8408];
    const tabsApi = makeTabsApi('https://boardgamearena.com/gamestats?player=1', () => ({
      success: true,
      data: {
        imported: 3,
        duplicates: 244,
        skipped: 0,
        legacyReviewTableIds: legacyIds,
      },
    }));

    const controller = createPlayImportController({
      getCurrentUser: () => ({ id: 1, username: 'alice' }),
      bgmClient,
      tabsApi,
      runtimeApi: runtimeMock,
      i18nApi: makeI18n(),
    });
    await controller.init();

    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'bga'));
    const statusText = document.getElementById('bgaStatus').textContent;
    expect(statusText).toContain('8401, 8402, 8403, 8404, 8405 (+3)');
    expect(statusText).not.toContain('8406');
    controller.destroy();
  });

  test('supports BGG secondary collection sync button through the same preflight & runner', async () => {
    const syncBtn = document.createElement('button');
    syncBtn.id = 'bgg-sync-collection-btn';
    document.getElementById('bggPanel').appendChild(syncBtn);

    let signedIn = false;
    const tabsApi = makeTabsApi('https://boardgamegeek.com/user/alice', (_id, msg) => ({
      success: true,
      data: {
        imported: msg.mode === 'collection' ? 14 : 3,
        duplicates: 2,
        skipped: 1,
      },
    }));

    const controller = createPlayImportController({
      getCurrentUser: () => (signedIn ? { id: 1, username: 'alice' } : null),
      bgmClient,
      tabsApi,
      runtimeApi: runtimeMock,
      i18nApi: makeI18n(),
    });
    await controller.init();

    // Signed out → zero tab messages, shows BGM CTA
    syncBtn.click();
    await Promise.resolve();
    expect(tabsCalls.sendMessage).toHaveLength(0);
    expect(document.getElementById('bggSigninCta').href).toContain('import-bgg');

    // Signed in → sends mode:'collection'
    signedIn = true;
    syncBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(tabsCalls.sendMessage[0].msg).toEqual({
      action: 'runPlatformImport',
      platform: 'bgg',
      mode: 'collection',
    });
    expect(document.getElementById('bggStatus').textContent).toBe(
      '✓ Imported 14 plays! · 2 duplicates skipped · 1 not found on BGM'
    );
    expect(document.getElementById('bggPostImportCta').style.display).toBe('none');
    controller.destroy();
  });

  test('post-import primary CTA renders next_url (or /onboarding/imported fallback) only when imported > 0', async () => {
    let payload = {
      imported: 4,
      duplicates: 0,
      skipped: 0,
      nextUrl: '/onboarding/imported?platform=board-game-arena',
    };
    const tabsApi = makeTabsApi('https://boardgamearena.com/player?id=1', () => ({
      success: true,
      data: payload,
    }));

    const controller = createPlayImportController({
      getCurrentUser: () => ({ id: 1, username: 'alice' }),
      bgmClient,
      tabsApi,
      runtimeApi: runtimeMock,
      i18nApi: makeI18n({
        importPostRateMatchesCta: 'Rate & see your matches on BGM →',
      }),
    });
    await controller.init();

    // Case 1: created > 0 with next_url from server
    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'bga'));
    const bgaCta = document.getElementById('bgaPostImportCta');
    expect(bgaCta.style.display).not.toBe('none');
    expect(bgaCta.textContent).toBe('Rate & see your matches on BGM →');
    expect(bgaCta.href).toBe(
      'https://boardgamematcher.com/onboarding/imported?platform=board-game-arena&utm_source=extension&utm_medium=companion&utm_content=post-import-bga'
    );

    // Case 2: created > 0 without next_url falls back to /onboarding/imported
    payload = { imported: 2, duplicates: 1, skipped: 0 };
    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'yucata'));
    const yucataCta = document.getElementById('yucataPostImportCta');
    expect(yucataCta.style.display).not.toBe('none');
    expect(yucataCta.href).toBe(
      'https://boardgamematcher.com/onboarding/imported?utm_source=extension&utm_medium=companion&utm_content=post-import-yucata'
    );

    // Case 3: non-relative next_url is sanitized to /onboarding/imported
    payload = { imported: 1, duplicates: 0, skipped: 0, nextUrl: 'https://evil.example/phish' };
    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'bga'));
    expect(bgaCta.href).toBe(
      'https://boardgamematcher.com/onboarding/imported?utm_source=extension&utm_medium=companion&utm_content=post-import-bga'
    );

    // Case 4: imported === 0 (all duplicates) hides CTA
    payload = { imported: 0, duplicates: 5, skipped: 0 };
    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'bga'));
    expect(bgaCta.style.display).toBe('none');

    controller.destroy();
  });
});

// ── 4. Content-Side Bridge & All 5 Scraper Adapters ──

describe('createPlayImportBridge + 5 platform scraper adapters', () => {
  beforeEach(resetDom);

  test('validateAndNormalizeOutcome accepts win/loss/draw/tie/completed/na/null and rejects bogus', () => {
    expect(validateAndNormalizeOutcome('win')).toEqual({ valid: true, value: 'win' });
    expect(validateAndNormalizeOutcome('loss')).toEqual({ valid: true, value: 'loss' });
    expect(validateAndNormalizeOutcome('draw')).toEqual({ valid: true, value: 'draw' });
    expect(validateAndNormalizeOutcome('tie')).toEqual({ valid: true, value: 'draw' });
    expect(validateAndNormalizeOutcome('completed')).toEqual({ valid: true, value: null });
    expect(validateAndNormalizeOutcome('na')).toEqual({ valid: true, value: null });
    expect(validateAndNormalizeOutcome(null)).toEqual({ valid: true, value: null });
    expect(validateAndNormalizeOutcome(undefined)).toEqual({ valid: true, value: null });
    expect(validateAndNormalizeOutcome('ragequit')).toEqual({ valid: false, value: null });
    expect(validateAndNormalizeOutcome(42)).toEqual({ valid: false, value: null });
  });

  test('isValidPlayDate & normalizePlayRecord validate dates, IDs, titles, and BGA table IDs', () => {
    expect(isValidPlayDate('2026-12-16')).toBe(true);
    expect(isValidPlayDate('not-a-date')).toBe(false);

    expect(
      normalizePlayRecord({
        gameName: 'Sky Team',
        boardgame_id: 373106,
        played_at: '2026-12-16',
        outcome: 'tie',
      }).record.outcome
    ).toBe('draw');

    expect(
      normalizePlayRecord(
        { gameName: 'Sky Team', boardgame_id: 373106, played_at: '2026-12-16' },
        { requireBgaTableId: true }
      )
    ).toEqual({ valid: false, reason: 'missing_table_id' });
  });

  test('BGA adapter preserves table-ID deduplication (BGM-1461) and legacyReviewTableIds', async () => {
    setUrl('/gamestats?player=111');
    addInlineScript('var bgaConfig = { requestToken: "tok" };');

    const mockFetch = async (url) => {
      if (url.startsWith('chrome-extension://')) {
        return {
          ok: true,
          json: async () => ({ mappings: { skyteam: 373106 } }),
        };
      }
      if (url.includes('page=1')) {
        return {
          ok: true,
          json: async () => ({
            status: 1,
            data: {
              news: [
                {
                  id: '1',
                  news_type: '2',
                  timestamp: 1712620800,
                  img: 'https://x.boardgamearena.net/data/gamemedia/skyteam/icon/default.png',
                  html: '<a href="/table?table=801"><span class="gamename">Sky Team</span></a><div class="board-score-entry">Gagnant - <a href="player?id=111" class="playername">Me</a></div>',
                },
                {
                  id: '2',
                  news_type: '2',
                  timestamp: 1712620800,
                  img: 'https://x.boardgamearena.net/data/gamemedia/skyteam/icon/default.png',
                  html: '<a href="/gamepanel?game=skyteam"><span class="gamename">Sky Team</span></a>',
                },
                {
                  id: '3',
                  news_type: '2',
                  timestamp: 1712620800,
                  img: 'https://x.boardgamearena.net/data/gamemedia/unmapped/icon/default.png',
                  html: '<a href="/table?table=802"><span class="gamename">Unmapped Game</span></a>',
                },
              ],
            },
          }),
        };
      }
      return { ok: true, json: async () => ({ status: 1, data: { news: [] } }) };
    };

    const runtime = createRuntimeMock();
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        return {
          success: true,
          results: {
            posted: [{ id: 1 }],
            skipped: [],
            duplicates: 1,
            legacyReviewTableIds: [801],
          },
        };
      }
      return { success: true };
    };

    registerBgaPlayScraper();
    const bridge = createPlayImportBridge({
      runtimeApi: runtime,
      fetchImpl: mockFetch,
    });

    const res = await bridge.handleRequest({ action: 'runPlatformImport', platform: 'bga' });
    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({
      imported: 1,
      duplicates: 1,
      skipped: 1,
      missingTableId: 1,
      legacyReviewTableIds: [801],
      total: 3,
    });

    const postMsg = runtime.sentMessages.find((m) => m.action === 'postPlays');
    expect(postMsg.platformSlug).toBe('board-game-arena');
    expect(postMsg.plays).toHaveLength(1);
    expect(postMsg.plays[0].bga_table_id).toBe(801);

    const progressMsgs = runtime.sentMessages.filter((m) => m.action === 'playsImportProgress');
    expect(progressMsgs.length).toBeGreaterThan(0);
    expect(progressMsgs.every((m) => m.platform === 'bga')).toBe(true);
  });

  test('BGA adapter invokes BGAPlayerStatScraper fallback/rank hook when supplied', async () => {
    setUrl('/gamestats?player=111');
    addInlineScript('var bgaConfig = { requestToken: "tok" };');

    const mockFetch = async (url) => {
      if (url.startsWith('chrome-extension://')) {
        return { ok: true, json: async () => ({ mappings: { formulad: 37904 } }) };
      }
      if (url.includes('type=playerresult')) {
        return { ok: true, json: async () => ({ status: 1, data: { news: [] } }) };
      }
      if (url.includes('type=lastresult')) {
        return {
          ok: true,
          json: async () => ({
            status: 1,
            data: {
              news: [
                {
                  id: '9',
                  news_type: '2',
                  timestamp: 1712620800,
                  img: 'https://x.boardgamearena.net/data/gamemedia/formulad/icon/default.png',
                  html: '<a href="/table?table=909"><span class="gamename">Formula D</span></a><div class="board-score-entry">1er - <a href="player?id=111" class="playername">Me</a></div>',
                },
              ],
            },
          }),
        };
      }
      if (url.includes('getrankevol.html')) {
        return {
          ok: true,
          json: async () => ({
            status: 1,
            data: {
              rank_evolution: {
                labels: [{ value: 0, text: '03 May' }],
                values: [{ x: 0, y: 1500 }],
              },
              hide_y: false,
            },
          }),
        };
      }
      return { ok: true, json: async () => ({ status: 1, data: {} }) };
    };

    const runtime = createRuntimeMock();
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        return { success: true, results: { posted: [{ id: 1 }], skipped: [], duplicates: 0 } };
      }
      return { success: true };
    };

    globalThis.BGAPlayerStatScraper = BGAPlayerStatScraper;
    registerBgaPlayScraper();
    const bridge = createPlayImportBridge({ runtimeApi: runtime, fetchImpl: mockFetch });

    const res = await bridge.handleRequest({
      action: 'runPlatformImport',
      platform: 'bga',
      options: { playerstat: { gameIds: [1845], rankGameId: 1845 } },
    });

    expect(res.success).toBe(true);
    expect(res.data.imported).toBe(1);
    expect(res.data.playerStats).toEqual({
      hideY: false,
      points: [{ daysFromToday: 0, elo: 1500, date: '03 May' }],
    });
    delete globalThis.BGAPlayerStatScraper;
  });

  test('Yucata adapter skips invalid outcomes and reports uniform { imported, duplicates, skipped }', async () => {
    const runtime = createRuntimeMock();
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        return {
          success: true,
          results: { posted: [{ id: 1 }, { id: 2 }], skipped: ['Unknown'], duplicates: 2 },
        };
      }
      return { success: true };
    };

    const scrapers = {
      yucata: {
        platform: 'yucata',
        platformSlug: 'yucata',
        mappingFile: 'patterns/yucata-mapping.json',
        scrapePlays: (ctx) =>
          YucataScraper.scrapeYucataPlays({
            ...ctx,
            mapper: YucataMapper(ctx.mappingData),
            scraper: {
              extractPlays: async () => [
                {
                  yucataId: '1',
                  gameName: 'Carcassonne',
                  date: '2026-04-09',
                  playerCount: 2,
                  outcome: 'win',
                  external_play_id: 'yucata:101',
                },
                {
                  yucataId: '1',
                  gameName: 'Carcassonne',
                  date: '2026-04-09',
                  playerCount: 2,
                  outcome: 'loss',
                  external_play_id: 'yucata:102',
                },
                {
                  yucataId: '1',
                  gameName: 'Carcassonne',
                  date: '2026-04-08',
                  playerCount: 2,
                  outcome: 'bogus_outcome',
                },
                {
                  yucataId: '999',
                  gameName: 'Unmapped',
                  date: '2026-04-07',
                  playerCount: 2,
                  outcome: 'loss',
                },
              ],
            },
          }),
      },
    };

    const bridge = createPlayImportBridge({
      scrapers,
      runtimeApi: runtime,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ mappings: { 1: 822 } }),
      }),
    });

    const res = await bridge.handleRequest({ action: 'runPlatformImport', platform: 'yucata' });
    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({
      imported: 2,
      duplicates: 2,
      skipped: 3, // 1 unmapped + 1 invalid outcome + 1 server skipped
    });
    const postMsg = runtime.sentMessages.find((m) => m.action === 'postPlays');
    expect(postMsg.plays.map((play) => play.external_play_id)).toEqual(['yucata:101', 'yucata:102']);
    expect(postMsg.platformSlug).toBe('yucata');
  });

  test('Tabletopia adapter preserves duplicates, counts repeated unmapped plays, and caches mapping JSON', async () => {
    let mappingFetches = 0;
    const mockFetch = async (url) => {
      if (url.startsWith('chrome-extension://')) {
        mappingFetches += 1;
        return {
          ok: true,
          json: async () => ({ mappings: { 'ticket-to-ride': 9209 } }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          items: [
            {
              game: { title: 'Ticket to Ride' },
              finished_at: '2026-04-01T10:00:00Z',
              is_win: true,
              players_count: 3,
            },
            {
              game: { title: 'Mystery Game' },
              finished_at: '2026-04-02T10:00:00Z',
              is_win: false,
              players_count: 2,
            },
            {
              game: { title: 'Mystery Game' },
              finished_at: '2026-04-03T10:00:00Z',
              is_win: false,
              players_count: 2,
            },
          ],
          has_more: false,
        }),
      };
    };

    const runtime = createRuntimeMock();
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        return { success: true, results: { posted: [], skipped: [], duplicates: 1 } };
      }
      return { success: true };
    };

    registerTabletopiaPlayScraper();
    const bridge = createPlayImportBridge({ runtimeApi: runtime, fetchImpl: mockFetch });

    const res1 = await bridge.handleRequest({
      action: 'runPlatformImport',
      platform: 'tabletopia',
    });
    const res2 = await bridge.handleRequest({
      action: 'runPlatformImport',
      platform: 'tabletopia',
    });

    expect(mappingFetches).toBe(1);
    expect(res1.success).toBe(true);
    expect(res1.data).toMatchObject({ imported: 0, duplicates: 1, skipped: 2, total: 3 });
    expect(res2.data.duplicates).toBe(1);
  });

  test('Ludopedia adapter preserves duplicates and skips plays without id_bgg', async () => {
    const mockFetch = async (url) => {
      if (url.includes('/api/v1/usuario/me')) {
        return { ok: true, json: async () => ({ id_usuario: 42 }) };
      }
      return {
        ok: true,
        json: async () => ({
          partidas: [
            {
              id_bgg: 174430,
              nm_jogo: 'Gloomhaven',
              dt_partida: '2026-04-01',
              qt_jogadores: 2,
              fl_vencedor: 1,
            },
            {
              id_bgg: null,
              nm_jogo: 'Local Brazilian Game',
              dt_partida: '2026-04-02',
              qt_jogadores: 4,
              fl_vencedor: 0,
            },
          ],
        }),
      };
    };

    const runtime = createRuntimeMock();
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        return { success: true, results: { posted: [], skipped: [], duplicates: 1 } };
      }
      return { success: true };
    };

    registerLudopediaPlayScraper();
    const bridge = createPlayImportBridge({ runtimeApi: runtime, fetchImpl: mockFetch });

    const res = await bridge.handleRequest({ action: 'runPlatformImport', platform: 'ludopedia' });
    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({ imported: 0, duplicates: 1, skipped: 1, total: 2 });
  });

  test('BGG adapter handles plays pagination progress and mode=collection syncCollection hook', async () => {
    setUrl('/user/alice/plays');
    const xml = `
      <plays username="alice" total="2">
        <play id="1" date="2026-04-01" quantity="2">
          <item name="Catan" objectid="13" subtype="boardgame" numplayers="4" />
          <players><player username="alice" win="1" /></players>
        </play>
        <play id="2" date="2026-04-01" quantity="1">
          <item name="Catan" objectid="13" subtype="boardgame" numplayers="4" />
        </play>
      </plays>
    `;
    const mockFetch = async () => ({ ok: true, status: 200, text: async () => xml });

    const runtime = createRuntimeMock();
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        return { success: true, results: { posted: [{ id: 1 }, { id: 2 }, { id: 3 }], skipped: [], duplicates: 0 } };
      }
      if (msg.action === 'syncCollection') {
        return { success: true, results: { imported: 12, duplicates: 3, skipped: 1 } };
      }
      return { success: true };
    };

    const bggAdapter = registerBggPlayScraper();
    bggAdapter.syncCollection = async (ctx) => {
      ctx.onProgress({ phase: 'fetching', fetched: 16, total: 16 });
      return { payload: { bggUsername: 'alice', items: 16 } };
    };

    const bridge = createPlayImportBridge({ runtimeApi: runtime, fetchImpl: mockFetch });

    const playsRes = await bridge.handleRequest({ action: 'runPlatformImport', platform: 'bgg' });
    expect(playsRes.success).toBe(true);
    expect(playsRes.data).toMatchObject({ imported: 3, duplicates: 0, skipped: 0 });

    const postMsg = runtime.sentMessages.find((m) => m.action === 'postPlays');
    expect(postMsg.plays.map((play) => play.external_play_id)).toEqual(['bgg:1', 'bgg:1:1', 'bgg:2']);
    expect(postMsg.sourceUsername).toBe('alice');

    const colRes = await bridge.handleRequest({
      action: 'runPlatformImport',
      platform: 'bgg',
      mode: 'collection',
    });
    expect(colRes.success).toBe(true);
    expect(colRes.data).toMatchObject({ imported: 12, duplicates: 3, skipped: 1 });

    const progressPlatforms = runtime.sentMessages
      .filter((m) => m.action === 'playsImportProgress')
      .map((m) => m.platform);
    expect(progressPlatforms.length).toBeGreaterThan(0);
    expect(progressPlatforms.every((p) => p === 'bgg')).toBe(true);
  });

  test('bridge chunks >200 plays and maps 401 errors to BGM_AUTH_REQUIRED', async () => {
    const runtime = createRuntimeMock();
    let chunkCalls = 0;
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        chunkCalls += 1;
        return {
          success: true,
          results: {
            posted: msg.plays.map((_, idx) => ({ id: idx + 1 })),
            skipped: [],
            duplicates: 0,
            nextUrl: '/onboarding/imported?platform=boardgamegeek',
          },
        };
      }
      return { success: true };
    };

    const manyPlays = Array.from({ length: 205 }, (_, i) => ({
      gameName: `Game ${i}`,
      boardgame_id: i + 1,
      played_at: '2026-04-01',
      player_count: 2,
      outcome: 'win',
    }));

    const bridge = createPlayImportBridge({
      scrapers: {
        bgg: { platform: 'bgg', platformSlug: 'boardgamegeek', scrapePlays: async () => manyPlays },
      },
      runtimeApi: runtime,
      batchSize: 200,
    });

    const okRes = await bridge.handleRequest({ action: 'runPlatformImport', platform: 'bgg' });
    expect(okRes.success).toBe(true);
    expect(chunkCalls).toBe(2);
    expect(okRes.data.imported).toBe(205);
    expect(okRes.data.nextUrl).toBe('/onboarding/imported?platform=boardgamegeek');

    const failRuntime = createRuntimeMock();
    failRuntime.sendMessage = async (msg) => {
      if (msg.action === 'postPlays') {
        return { success: false, error: 'Not logged in to BGM' };
      }
      return { success: true };
    };
    const failBridge = createPlayImportBridge({
      scrapers: {
        bgg: {
          platform: 'bgg',
          platformSlug: 'boardgamegeek',
          scrapePlays: async () => manyPlays.slice(0, 1),
        },
      },
      runtimeApi: failRuntime,
    });
    const authRes = await failBridge.handleRequest({
      action: 'runPlatformImport',
      platform: 'bgg',
    });
    expect(authRes.success).toBe(false);
    expect(authRes.errorCode).toBe('BGM_AUTH_REQUIRED');
  });
});
