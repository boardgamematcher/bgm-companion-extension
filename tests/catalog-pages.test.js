/** @jest-environment node */
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

let folder;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'catalog-pages-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const philibert = 'https://www.philibertnet.com/fr/list';
const knapix = 'https://www.knapix.com/2026/12/18/games';
const ludiprix = 'https://ludiprix.fr/item/show/1/test';
const cache = () => join(folder, 'cache.json');

function run(urls, budget, responses) {
  const script = `
    import { collectPages } from './scripts/catalog-pages.mjs';
    const { urls, budget, responses, file } = JSON.parse(process.argv[1]);
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, time: Date.now(), redirect: options.redirect,
        credentials: options.credentials, timeout: options.signal instanceof AbortSignal });
      const response = responses[calls.length - 1];
      if (!response) throw Error('Unexpected fetch');
      return { ok: response.status === 200, status: response.status,
        text: async () => response.html };
    };
    try {
      const result = await collectPages(urls, file, budget);
      console.log(JSON.stringify({ result, calls }));
    } catch (error) {
      console.log(JSON.stringify({ error: error.message, calls }));
    }
  `;
  return JSON.parse(
    execFileSync(process.execPath, [
      '--input-type=module',
      '-e',
      script,
      JSON.stringify({ urls, budget, responses, file: cache() }),
    ])
  );
}

const catalog =
  '<div class="product-card"><a class="product-card__title" href="/fr/test.html">Test</a></div>';
const knapixCatalog = '<a href="/r/42"><h3>Other</h3></a>';

test('deduplicates, paces requests, persists each page and replays cached rows', () => {
  const { result, calls } = run([philibert, philibert, knapix, ludiprix], 2, [
    { status: 200, html: catalog },
    { status: 200, html: knapixCatalog },
  ]);
  expect(calls.map((call) => call.url)).toEqual([philibert, knapix]);
  expect(calls[1].time - calls[0].time).toBeGreaterThanOrEqual(1500);
  expect(
    calls.every((call) => call.redirect === 'manual' && call.credentials === 'omit' && call.timeout)
  ).toBe(true);
  expect(result).toMatchObject({
    rows: [
      { shop: 'Philibert', title: 'Test' },
      { shop: 'Knapix', title: 'Other' },
    ],
    pending: [ludiprix],
    requests: 2,
  });
  const replay = run([knapix, philibert], 0, []);
  expect(replay.calls).toEqual([]);
  expect(replay.result).toMatchObject({
    rows: [
      { shop: 'Knapix', title: 'Other' },
      { shop: 'Philibert', title: 'Test' },
    ],
    pending: [],
    requests: 0,
  });
}, 10000);

test('rejects unsupported URLs before fetching anything', () => {
  for (const url of [
    'http://www.philibertnet.com/fr/list',
    'https://user@www.philibertnet.com/fr/list',
    'https://www.philibertnet.com:443/fr/list',
    'https://www.philibertnet.com/fr/list#',
    'https://www.philibertnet.com.evil.test/fr/list',
    'https://www.knapix.com/r/42',
    'https://ludiprix.fr/item/search?search=test',
    'https://ludiprix.fr/item/show/1/../../search',
  ]) {
    const result = run([philibert, url], 2, []);
    expect(result.error).toMatch(/Unsupported/);
    expect(result.calls).toEqual([]);
  }
}, 20000);

test('stops on HTTP errors or empty extraction without caching the failure', () => {
  for (const response of [
    { status: 302, html: '' },
    { status: 200, html: '<p>Empty</p>' },
  ]) {
    const result = run([philibert], 1, [response]);
    expect(result.error).toMatch(/HTTP 302|Empty catalogue extraction/);
  }
  writeFileSync(cache(), JSON.stringify([[philibert, [{ title: 'Cached' }]]]));
  const result = run([philibert, knapix], 1, [{ status: 500, html: '' }]);
  expect(result.error).toMatch(/HTTP 500/);
  expect(JSON.parse(readFileSync(cache(), 'utf8'))).toEqual([[philibert, [{ title: 'Cached' }]]]);
}, 15000);

test('persists a successful page before a later failure', () => {
  const result = run([philibert, knapix], 2, [
    { status: 200, html: catalog },
    { status: 500, html: '' },
  ]);
  expect(result.error).toMatch(/HTTP 500/);
  expect(JSON.parse(readFileSync(cache(), 'utf8'))).toMatchObject([
    [philibert, [{ title: 'Test' }]],
  ]);
}, 10000);
