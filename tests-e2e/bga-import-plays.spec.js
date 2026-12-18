import { test, expect } from './fixtures/extension.js';
import { mockJson } from './helpers/routes.js';

test('BGA import uses the table link and distinguishes duplicate, unkeyed and legacy plays', async ({
  context,
  extensionId,
}) => {
  const bgaUrl = 'https://boardgamearena.com/gamestats?player=999';
  await context.route(bgaUrl, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<body data-current-user-id="111"><script>var bgaConfig={requestToken:"test"};</script></body>',
    })
  );
  const news = [801, 802, 803, null].map((table, i) => ({
    id: 501 + i,
    subject_id: '10',
    news_type: '2',
    timestamp: 1712620800,
    img: 'https://x.boardgamearena.net/data/gamemedia/skyteam/icon/default.png',
    html: `<a href="${table ? '/table?table=' + table : '/gamepanel?game=skyteam'}"><span class="gamename">Sky Team</span></a>`,
  }));
  const historyPlayerIds = [];
  await mockJson(context, '**/message/board?**', (request) => {
    historyPlayerIds.push(new URL(request.url()).searchParams.get('id'));
    return { status: 1, data: { news } };
  });
  await mockJson(context, '**/api/me', { id: 1, username: 'test' });
  let token = 'first-import-token';
  await mockJson(context, '**/api/csrf', () => ({ csrftoken: token }));
  const requests = [];
  await context.route('**/api/plays/bga/batch', async (route, request) => {
    if (!token || request.headers()['x-csrftoken'] !== token) {
      await route.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
      return;
    }
    requests.push(request.postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        play_sessions: requests.length === 1 ? [{ id: 1 }, { id: 2 }] : [],
        skipped_duplicates: requests.length === 1 ? 0 : 2,
        legacy_review_table_ids: [803],
      }),
    });
  });

  const page = await context.newPage();
  await page.goto(bgaUrl);
  const worker = context.serviceWorkers()[0];
  // Intercepted Playwright routes do not expose Chrome's outgoing cookie header.
  // Check that the actual worker opts into cookies for both requests.
  await worker.evaluate(() => {
    const originalFetch = self.fetch;
    self.fetch = (url, options) => {
      if (new URL(url).pathname.match(/^\/api\/(csrf|plays\/bga\/batch)$/)) {
        if (options?.credentials !== 'include') throw new Error('BGM credentials omitted');
      }
      return originalFetch(url, options);
    };
  });
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({ url }))[0].id,
    bgaUrl
  );
  const popup = await context.newPage();
  await popup.addInitScript(
    ({ url, id }) => {
      const query = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = (params, callback) => {
        if (!params.active) return query(params, callback);
        const tabs = [{ id, url }];
        callback?.(tabs);
        return Promise.resolve(tabs);
      };
    },
    { url: bgaUrl, id: tabId }
  );
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
  const button = popup.locator('#bgaImportBtn');
  const status = popup.locator('#bgaStatus');
  await button.click();
  await expect(status).toContainText(/Imported 2 plays|2 parties importées/);
  await expect(status).toContainText(/1 skipped without a table ID|1 ignorées? sans numéro de table/);
  await expect(status).toContainText('tables 803');
  token = 'second-import-token';
  await button.click();
  await expect(status).toContainText(/Imported 0 plays|0 parties? importées?/);
  await expect(status).toContainText(/2 duplicates skipped|2 doublons/i);
  token = '';
  await button.click();
  await expect(status).toContainText('BGM did not return a CSRF token');
  expect(historyPlayerIds).toEqual(['111', '111', '111']);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0].plays.map((p) => p.bga_table_id)).toEqual([801, 802, 803]);
  expect(requests[0].plays.every((p) => p.bgg_id === 373106)).toBe(true);
});
