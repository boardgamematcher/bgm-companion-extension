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
  ])('matchPlatformForUrl matches %s → %s', (url, expected) => {
    expect(matchPlatformForUrl(url)?.id).toBe(expected);
  });

  test.each([
    'https://example.com/',
    'https://not-tabletopia.com/',
    'https://ludopedia.com.br/usuario/alice',
    'chrome://extensions',
    '',
  ])('matchPlatformForUrl returns null for %s', (url) => {
    expect(matchPlatformForUrl(url)).toBeNull();
  });

  test('detectSiteContext handles tabletopia.com via popupState and ignores ludopedia.com.br', async () => {
    expect(classifyTabUrl('https://tabletopia.com/games/catan')).toMatchObject({
      context: 'tabletopia',
      domain: 'tabletopia.com',
    });
    expect(classifyTabUrl('https://www.ludopedia.com.br/partidas')).toMatchObject({
      context: null,
      domain: 'www.ludopedia.com.br',
    });

    const popupState = createPopupState();
    await detectSiteContext({
      state: popupState,
      tabsApi: { query: async () => [{ id: 1, url: 'https://tabletopia.com/profile/alice' }] },
    });
    expect(popupState.getState().siteContext).toBe('tabletopia');

    const controller = createPlayImportController({
      state: popupState,
      bgmClient: createBgmClient({ defaultBaseUrl: 'https://boardgamematcher.com' }),
      tabsApi: { query: async () => [{ id: 1, url: 'https://tabletopia.com/profile/alice' }] },
      runtimeApi: createRuntimeMock(),
      i18nApi: makeI18n(),
    });
    await controller.init();
    const res = await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'tabletopia'));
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
      tabletopia: { success: false, errorCode: 'BGM_AUTH_REQUIRED', error: '401' },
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

    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'tabletopia'));
    expect(document.getElementById('tabletopiaStatus').textContent).toBe(
      'Sign in to BoardGameMatcher to import plays.'
    );
    expect(document.getElementById('tabletopiaSigninCta').href).toContain('import-tabletopia');
    controller.destroy();
  });

  test('handles NOT_LOGGED_IN_TABLETOPIA with Tabletopia login CTA and updated i18n labels (BGM-2007)', async () => {
    const tabsApi = makeTabsApi('https://tabletopia.com/', () => ({
      success: false,
      errorCode: 'NOT_LOGGED_IN_TABLETOPIA',
      error: 'Not logged in to Tabletopia',
    }));

    const controller = createPlayImportController({
      getCurrentUser: () => ({ id: 1, username: 'alice' }),
      bgmClient,
      tabsApi,
      runtimeApi: runtimeMock,
      i18nApi: makeI18n(),
    });
    await controller.init();

    await controller.runImport(DEFAULT_PLATFORMS.find((p) => p.id === 'tabletopia'));
    expect(document.getElementById('tabletopiaStatus').textContent).toBe(
      'Sign in to Tabletopia to import your played games.'
    );
    expect(document.getElementById('tabletopiaSigninCta').href).toBe(
      'https://tabletopia.com/login'
    );

    const frMessages = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../_locales/fr/messages.json'), 'utf8')
    );
    expect(frMessages.popupTabletopiaButton.message).toBe('Importer mes jeux joués Tabletopia');
    expect(enMessages.popupTabletopiaButton.message).toBe('Import my played Tabletopia games');
    expect(popupHtml).toContain('Import my played Tabletopia games');

    const manifest = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../manifest.json'), 'utf8')
    );
    expect(manifest.host_permissions).toContain('https://api.tabletopia.com/*');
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

  test('normalizePlayRecord and bridge accept null/missing dates only when allowMissingDate is enabled (BGM-2007)', async () => {
    expect(normalizePlayRecord({ gameName: 'Catan', boardgame_id: 13, played_at: null })).toEqual({
      valid: false,
      reason: 'invalid_date',
    });

    expect(
      normalizePlayRecord(
        {
          gameName: 'Catan',
          boardgame_id: 13,
          played_at: null,
          external_play_id: 'tabletopia:catan',
        },
        { allowMissingDate: true }
      )
    ).toEqual({
      valid: true,
      record: {
        gameName: 'Catan',
        boardgame_id: 13,
        played_at: null,
        player_count: null,
        outcome: null,
        external_play_id: 'tabletopia:catan',
      },
    });

    expect(
      normalizePlayRecord(
        { gameName: 'Catan', boardgame_id: 13, played_at: 'not-a-date' },
        { allowMissingDate: true }
      )
    ).toEqual({ valid: false, reason: 'invalid_date' });

    const runtime = createRuntimeMock();
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        return { success: true, results: { posted: [{ id: 1 }], skipped: [], duplicates: 0 } };
      }
      return { success: true };
    };
    const bridge = createPlayImportBridge({
      scrapers: {
        tabletopia: {
          platform: 'tabletopia',
          platformSlug: 'tabletopia',
          allowMissingDate: true,
          scrapePlays: async () => ({
            plays: [
              {
                gameName: 'Catan',
                boardgame_id: 13,
                played_at: null,
                external_play_id: 'tabletopia:catan',
              },
            ],
            totalScraped: 1,
            preSkipped: 0,
          }),
        },
      },
      runtimeApi: runtime,
    });
    const res = await bridge.handleRequest({ action: 'runPlatformImport', platform: 'tabletopia' });
    expect(res.success).toBe(true);
    const postMsg = runtime.sentMessages.find((m) => m.action === 'postPlays');
    expect(postMsg.plays).toEqual([
      {
        gameName: 'Catan',
        boardgame_id: 13,
        played_at: null,
        player_count: null,
        outcome: null,
        external_play_id: 'tabletopia:catan',
      },
    ]);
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
    expect(postMsg.plays.map((play) => play.external_play_id)).toEqual([
      'yucata:101',
      'yucata:102',
    ]);
    expect(postMsg.platformSlug).toBe('yucata');
  });

  test('Tabletopia adapter scrapes profile HTML and api.tabletopia.com without inventing play dates (BGM-2007)', async () => {
    let mappingFetches = 0;
    const requestedUrls = [];
    const profileHtml = `
      <!doctype html>
      <html>
        <body>
          <div class="profile box _opacity-alt">
            <div class="profile__title"><span>AliceTT</span></div>
          </div>
          <div id="bookmarks"><bookmarks profile-user-id="4242"></bookmarks></div>
          <div class="box _margin-top">
            <section class="section _small-padding" style="display: flex;">
              <div class="experience-wrapper">
                <div class="profile-most">
                  <div class="profile-most__title">Most Played Games</div>
                  <div class="profile-most__list">
                    <a href="/games/ticket-to-ride">
                      <div class="carousel__item profile-most__item item _most">
                        <h3 class="item__title" title="Ticket to Ride">Ticket to Ride</h3>
                        <div class="played-time">4h</div>
                        <span class="rank-text rank_veteran">Veteran</span>
                      </div>
                    </a>
                    <a href="/games/mystery-game">
                      <div class="carousel__item profile-most__item item _most">
                        <h3 class="item__title">Mystery Game</h3>
                        <div class="played-time">1h</div>
                        <span class="rank-text rank_beginner">Beginner</span>
                      </div>
                    </a>
                  </div>
                </div>
              </div>
              <div id="ready-to-component" class="readyto-wrapper">
                <ready-to-component profile-user='{"id":4242,"name":"AliceTT"}'></ready-to-component>
              </div>
            </section>
          </div>
          <script>
            window.profile = { id: '4242', shortUrl: 'alicett', isMyProfile: true };
          </script>
        </body>
      </html>
    `;

    const mockFetch = async (url) => {
      requestedUrls.push(url);
      if (url.startsWith('chrome-extension://')) {
        mappingFetches += 1;
        return {
          ok: true,
          json: async () => ({
            mappings: { 'ticket-to-ride': 9209, catan: 13, wingspan: 266192, scythe: 169786 },
          }),
        };
      }
      if (url === '/profile') {
        return {
          ok: true,
          status: 200,
          url: 'https://tabletopia.com/players/alicett',
          text: async () => profileHtml,
        };
      }
      if (url.startsWith('https://api.tabletopia.com/games/readyToTeach')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { shortUrl: 'catan', name: 'Catan', time: '1h-2h' },
            { shortUrl: 'ticket-to-ride', name: 'Ticket to Ride', time: '1h' },
          ],
        };
      }
      if (url.startsWith('https://api.tabletopia.com/games/readyToPlay')) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ shortUrl: 'wingspan', name: 'Wingspan', time: '1h' }],
        };
      }
      if (url === 'https://api.tabletopia.com/rooms/playing') {
        return {
          ok: true,
          status: 200,
          json: async () => [{ game: { shortUrl: 'scythe', name: 'Scythe' } }],
        };
      }
      if (url.includes('favorites')) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ shortUrl: 'azul', name: 'Azul' }],
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const runtime = createRuntimeMock();
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        return {
          success: true,
          results: {
            posted: msg.plays.slice(1).map((p, idx) => ({ id: idx + 1, ...p })),
            skipped: [],
            duplicates: 1,
          },
        };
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
    expect(res1.data).toMatchObject({ imported: 3, duplicates: 1, skipped: 1, total: 5 });
    expect(res2.data.duplicates).toBe(1);

    const postMsg = runtime.sentMessages.find((m) => m.action === 'postPlays');
    expect(postMsg.platformSlug).toBe('tabletopia');
    expect(postMsg.source).toBe('tabletopia_import');
    expect(postMsg.sourceUsername).toBe('alicett');
    expect(postMsg.plays).toEqual([
      {
        gameName: 'Ticket to Ride',
        boardgame_id: 9209,
        played_at: null,
        player_count: null,
        outcome: null,
        external_play_id: 'tabletopia:ticket-to-ride',
      },
      {
        gameName: 'Catan',
        boardgame_id: 13,
        played_at: null,
        player_count: null,
        outcome: null,
        external_play_id: 'tabletopia:catan',
      },
      {
        gameName: 'Wingspan',
        boardgame_id: 266192,
        played_at: null,
        player_count: null,
        outcome: null,
        external_play_id: 'tabletopia:wingspan',
      },
      {
        gameName: 'Scythe',
        boardgame_id: 169786,
        played_at: null,
        player_count: null,
        outcome: null,
        external_play_id: 'tabletopia:scythe',
      },
    ]);
    expect(requestedUrls.some((u) => u.includes('favorites'))).toBe(false);
    expect(requestedUrls.some((u) => u.includes('/api/v2/players/current/matches'))).toBe(false);
  });

  test('Tabletopia scraper throws NOT_LOGGED_IN_TABLETOPIA when /profile redirects to /login (BGM-2007)', async () => {
    const mockFetch = async (url) => {
      if (url.startsWith('chrome-extension://')) {
        return { ok: true, json: async () => ({ mappings: { catan: 13 } }) };
      }
      if (url === '/profile') {
        return {
          ok: true,
          status: 200,
          url: 'https://tabletopia.com/login?redirect=%2fprofile',
          text: async () => '<html><body><form action="/login"></form></body></html>',
        };
      }
      return { ok: false, status: 404 };
    };

    const runtime = createRuntimeMock();
    registerTabletopiaPlayScraper();
    const bridge = createPlayImportBridge({ runtimeApi: runtime, fetchImpl: mockFetch });
    const res = await bridge.handleRequest({ action: 'runPlatformImport', platform: 'tabletopia' });
    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('NOT_LOGGED_IN_TABLETOPIA');
  });

  test('Tabletopia scraper works from current own-profile DOM even when api.tabletopia.com fails (BGM-2007)', async () => {
    setUrl('/players/alice');
    document.body.innerHTML = `
      <div class="profile box _opacity-alt">
        <div class="profile__title"><span>alice</span></div>
      </div>
      <div class="experience-wrapper">
        <div class="profile-most">
          <div class="profile-most__list">
            <div class="profile-most__item item _most">
              <a href="/games/terraforming-mars"><h3 class="item__title">Terraforming Mars</h3></a>
              <div class="played-time">12h</div>
            </div>
          </div>
        </div>
      </div>
    `;
    addInlineScript("window.profile = { id: '99', shortUrl: 'alice', isMyProfile: true };");

    const scraper = TabletopiasScraper(async () => {
      throw new Error('network blocked');
    }, document);
    const plays = await scraper.extractPlays();
    expect(plays).toEqual([
      {
        gameSlug: 'terraforming-mars',
        shortUrl: 'terraforming-mars',
        gameName: 'Terraforming Mars',
        date: null,
        playerCount: null,
        outcome: null,
      },
    ]);
  });

  test('Tabletopia scraper extracts sourceUsername from redirected /profile URL and rejects isAuthenticated=0 (BGM-2007)', async () => {
    const redirectFetch = async (url) => {
      if (url === '/profile') {
        return {
          ok: true,
          status: 200,
          url: 'https://tabletopia.com/players/redirected-user',
          text: async () =>
            '<div class="profile"></div><div class="experience-wrapper"><a href="/games/catan"><h3 class="item__title">Catan</h3></a></div>',
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    };
    const resOk = await TabletopiasScraper(redirectFetch).extractProfileGames();
    expect(resOk.username).toBe('redirected-user');
    expect(resOk.plays).toHaveLength(1);

    const unauthFetch = async (url) => {
      if (url === '/profile') {
        return {
          ok: true,
          status: 200,
          url: 'https://tabletopia.com/players/guest',
          text: async () =>
            '<div class="profile"></div><script>window.user = { isAuthenticated: 0 };</script>',
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    };
    await expect(TabletopiasScraper(unauthFetch).extractProfileGames()).rejects.toMatchObject({
      code: 'NOT_LOGGED_IN_TABLETOPIA',
    });
  });

  test('Tabletopia scraper parses live .experience-wrapper .item._exp cards with data-game-url (BGM-2007)', async () => {
    const liveProfileHtml = `
      <div class="profile box _opacity-alt">
        <div class="profile__title"><span>julien</span></div>
      </div>
      <div class="experience-wrapper">
        <div class="catalog__item item _exp col-xs-3 game-short-item _profile" data-item="" data-game-url="/games/dreamscape_2019">
          <div class="item__bottom _more-offset">
            <span class="item__title-wrapper"><h3 class="item__title">Dreamscape</h3></span>
          </div>
          <div class="item__indications">
            <div class="item-indication _exp">9h 59min</div>
            <div class="rank_expert"><span class="played-time">Expert</span></div>
          </div>
        </div>
        <div class="catalog__item item _exp col-xs-3 game-short-item _profile" data-item="" data-game-url="/games/wingspan">
          <div class="item__bottom _more-offset">
            <span class="item__title-wrapper"><h3 class="item__title">Wingspan</h3></span>
          </div>
          <div class="item__indications">
            <div class="item-indication _exp">1h 52min</div>
            <div class="rank_beginner"><span class="played-time">Beginner</span></div>
          </div>
        </div>
        <div class="catalog__item item _exp col-xs-3 game-short-item _profile" data-item="" data-game-url="/games/wingspan-european-expansion">
          <div class="item__bottom _more-offset">
            <span class="item__title-wrapper"><h3 class="item__title">Wingspan: European Expansion</h3></span>
          </div>
        </div>
      </div>
    `;
    const mockFetch = async (url) => {
      if (url.startsWith('chrome-extension://')) {
        return {
          ok: true,
          json: async () => ({
            mappings: { wingspan: 266192, 'wingspan-european-expansion': 302264 },
          }),
        };
      }
      if (url === '/profile') {
        return {
          ok: true,
          status: 200,
          url: 'https://tabletopia.com/profile',
          text: async () => liveProfileHtml,
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    const runtime = createRuntimeMock();
    runtime.sendMessage = async (msg) => {
      runtime.sentMessages.push(msg);
      if (msg.action === 'postPlays') {
        return {
          success: true,
          results: {
            posted: msg.plays.map((p, i) => ({ id: i + 1, ...p })),
            skipped: [],
            duplicates: 0,
          },
        };
      }
      return { success: true };
    };

    registerTabletopiaPlayScraper();
    const bridge = createPlayImportBridge({ runtimeApi: runtime, fetchImpl: mockFetch });
    const res = await bridge.handleRequest({ action: 'runPlatformImport', platform: 'tabletopia' });

    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({ imported: 2, duplicates: 0, skipped: 1, total: 3 });
    const postMsg = runtime.sentMessages.find((m) => m.action === 'postPlays');
    expect(postMsg.plays).toEqual([
      {
        gameName: 'Wingspan',
        boardgame_id: 266192,
        played_at: null,
        player_count: null,
        outcome: null,
        external_play_id: 'tabletopia:wingspan',
      },
      {
        gameName: 'Wingspan: European Expansion',
        boardgame_id: 302264,
        played_at: null,
        player_count: null,
        outcome: null,
        external_play_id: 'tabletopia:wingspan-european-expansion',
      },
    ]);
  });

  test('Tabletopia scraper fetches /profile instead of scraping another player profile and throws NO_PLAYS_FOUND / NO_MAPPED_PLAYS (BGM-2007)', async () => {
    setUrl('/players/bob');
    document.body.innerHTML = `
      <div class="profile box _opacity-alt"><div class="profile__title"><span>bob</span></div></div>
      <div class="experience-wrapper">
        <div class="profile-most">
          <a href="/games/catan"><h3 class="item__title">Catan</h3></a>
        </div>
      </div>
    `;
    addInlineScript("window.profile = { id: '77', shortUrl: 'bob', isMyProfile: false };");

    const requested = [];
    const mockFetch = async (url) => {
      requested.push(url);
      if (url.startsWith('chrome-extension://')) {
        return { ok: true, json: async () => ({ mappings: { catan: 13 } }) };
      }
      if (url === '/profile') {
        return {
          ok: true,
          status: 200,
          url: 'https://tabletopia.com/players/alice',
          text: async () =>
            '<div class="profile"><div class="profile__title"><span>alice</span></div></div><script>window.profile={id:"10",shortUrl:"alice",isMyProfile:true};</script>',
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    const runtime = createRuntimeMock();
    registerTabletopiaPlayScraper();
    const bridge = createPlayImportBridge({ runtimeApi: runtime, fetchImpl: mockFetch });
    const emptyRes = await bridge.handleRequest({
      action: 'runPlatformImport',
      platform: 'tabletopia',
    });
    expect(requested).toContain('/profile');
    expect(emptyRes.success).toBe(false);
    expect(emptyRes.errorCode).toBe('NO_PLAYS_FOUND');

    const unmappedFetch = async (url) => {
      if (url.startsWith('chrome-extension://')) {
        return { ok: true, json: async () => ({ mappings: { catan: 13 } }) };
      }
      if (url === '/profile') {
        return {
          ok: true,
          status: 200,
          url: 'https://tabletopia.com/players/alice',
          text: async () =>
            '<div class="profile"></div><div class="experience-wrapper"><a href="/games/unknown-game"><h3 class="item__title">Unknown Game</h3></a></div>',
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    };
    const unmappedBridge = createPlayImportBridge({
      runtimeApi: createRuntimeMock(),
      fetchImpl: unmappedFetch,
    });
    const unmappedRes = await unmappedBridge.handleRequest({
      action: 'runPlatformImport',
      platform: 'tabletopia',
    });
    expect(unmappedRes.success).toBe(false);
    expect(unmappedRes.errorCode).toBe('NO_MAPPED_PLAYS');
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
        return {
          success: true,
          results: { posted: [{ id: 1 }, { id: 2 }, { id: 3 }], skipped: [], duplicates: 0 },
        };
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
    expect(postMsg.plays.map((play) => play.external_play_id)).toEqual([
      'bgg:1',
      'bgg:1:1',
      'bgg:2',
    ]);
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
