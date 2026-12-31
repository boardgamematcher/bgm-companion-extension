/**
 * Tests for Yucata played-opponents opt-in flow (BGM-1945):
 * - Popup checkbox #yucataOpponentsOptIn defaults to false and persists to chrome.storage.local
 * - play-import.js passes options.includeOpponents only when opted in
 * - play-import-bridge.js sends postYucataOpponents only when opponents are returned
 * - BgmClient.postYucataOpponents posts to /api/me/yucata-opponents
 */

const { createPlayImportController } = require('../src/popup/play-import');
const { createPlayImportBridge } = require('../src/content/play-import-bridge');
const { createBgmClient } = require('../src/lib/bgm-client');

describe('Yucata opponents opt-in flow (BGM-1945)', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="yucataPanel">
        <input type="checkbox" id="yucataOpponentsOptIn" />
        <button id="yucataImportBtn">Import</button>
        <div id="yucataStatus"></div>
        <a id="yucataSigninCta" style="display:none"></a>
        <a id="yucataPostImportCta" style="display:none"></a>
      </div>
    `;
  });

  test('passes includeOpponents=true only when #yucataOpponentsOptIn is checked', async () => {
    const store = {};
    const storageApi = {
      get: jest.fn(async (defaults) => ({ ...defaults, ...store })),
      set: jest.fn(async (obj) => Object.assign(store, obj)),
    };
    const sendMessage = jest.fn((_tabId, _msg, cb) =>
      cb({
        success: true,
        data: { imported: 1, duplicates: 0, skipped: 0 },
      })
    );
    const controller = createPlayImportController({
      getCurrentUser: () => ({ id: 'user-1' }),
      tabsApi: {
        query: jest.fn(async () => [{ id: 10, url: 'https://www.yucata.de/en' }]),
        sendMessage,
      },
      storageApi,
    });

    await controller.init();
    const cb = document.getElementById('yucataOpponentsOptIn');
    expect(cb.checked).toBe(false);

    const yucataDesc = controller.syncPanelVisibility ? undefined : null;
    void yucataDesc;

    // Click without opt-in
    document.getElementById('yucataImportBtn').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(sendMessage).toHaveBeenCalledWith(
      10,
      {
        action: 'runPlatformImport',
        platform: 'yucata',
        mode: 'plays',
      },
      expect.any(Function)
    );

    // Enable opt-in checkbox
    cb.checked = true;
    cb.dispatchEvent(new Event('change'));
    expect(storageApi.set).toHaveBeenCalledWith({ yucataOpponentsOptIn: true });

    sendMessage.mockClear();
    document.getElementById('yucataImportBtn').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(sendMessage).toHaveBeenCalledWith(
      10,
      {
        action: 'runPlatformImport',
        platform: 'yucata',
        mode: 'plays',
        options: { includeOpponents: true },
      },
      expect.any(Function)
    );

    controller.destroy();
  });

  test('play-import-bridge sends postYucataOpponents only when opponents array is present', async () => {
    const sendRuntimeMessage = jest.fn((msg, cb) => {
      if (msg.action === 'postPlays') {
        cb({ success: true, results: { posted: 1, duplicates: 0, skipped: [] } });
        return;
      }
      if (msg.action === 'postYucataOpponents') {
        cb({ success: true, result: { matched_count: 2 } });
        return;
      }
      cb({ success: false });
    });

    const bridge = createPlayImportBridge({
      fetchImpl: jest.fn(async () => ({ ok: true, json: async () => ({}) })),
      runtimeApi: {
        getURL: (p) => p,
        sendMessage: sendRuntimeMessage,
      },
      scrapers: {
        yucata: {
          platform: 'yucata',
          platformSlug: 'yucata',
          mappingFile: 'patterns/yucata-mapping.json',
          scrapePlays: async (ctx) => ({
            plays: [{ gameName: 'Maori', boardgame_id: 266192, played_at: '2026-04-09' }],
            totalScraped: 1,
            preSkipped: 0,
            ...(ctx.options?.includeOpponents
              ? { opponents: [{ username: 'FriendYucata', games_count: 4 }] }
              : {}),
          }),
        },
      },
    });

    const withoutOptIn = await bridge.handleRequest({ platform: 'yucata', mode: 'plays' });
    expect(withoutOptIn.success).toBe(true);
    expect(sendRuntimeMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'postYucataOpponents' })
    );

    const withOptIn = await bridge.handleRequest({
      platform: 'yucata',
      mode: 'plays',
      options: { includeOpponents: true },
    });
    expect(withOptIn.success).toBe(true);
    expect(withOptIn.data.matchedOpponentsCount).toBe(2);
    expect(sendRuntimeMessage).toHaveBeenCalledWith(
      {
        action: 'postYucataOpponents',
        opponents: [{ username: 'FriendYucata', games_count: 4 }],
      },
      expect.any(Function)
    );
  });

  test('BgmClient.postYucataOpponents posts to /api/me/yucata-opponents', async () => {
    const fetchMock = jest.fn(async (url) => {
      if (url.endsWith('/api/csrf')) {
        return { ok: true, status: 200, json: async () => ({ csrftoken: 'tok-1' }) };
      }
      if (url.endsWith('/api/me/yucata-opponents')) {
        return { ok: true, status: 200, json: async () => ({ matched_count: 1 }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const client = createBgmClient({ fetchImpl: fetchMock });
    const res = await client.postYucataOpponents([{ username: 'Alice', games_count: 3 }]);
    expect(res).toEqual({ matched_count: 1 });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://boardgamematcher.com/api/me/yucata-opponents',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ opponents: [{ username: 'Alice', games_count: 3 }] }),
      })
    );
  });
});
