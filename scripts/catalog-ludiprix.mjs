import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { extractListings } from './catalog-extract.mjs';

const [, , input, cacheFile, budget] = process.argv;
if (!cacheFile || !/^\d+$/.test(budget))
  throw Error('Usage: node scripts/catalog-ludiprix.mjs TARGETS.json CACHE.json MAX_REQUESTS');
const cache = new Map(existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : []);
let remaining = Number(budget);
const base = 'https://ludiprix.fr';

function remember(path, result) {
  cache.set(path, result);
  writeFileSync(cacheFile + '.part', JSON.stringify([...cache]));
  renameSync(cacheFile + '.part', cacheFile);
  return result;
}

async function get(path, parse) {
  if (cache.has(path)) return cache.get(path);
  if (!remaining) return null;
  remaining--;
  await sleep(1600);
  if (!path.startsWith('/item/')) throw Error('Invalid product path');
  const url = base + path;
  const response = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
    headers: { 'User-Agent': 'BGM Companion public catalogue QA' },
  });
  if (
    parse === search &&
    response.status >= 300 &&
    response.status < 400 &&
    response.headers.has('location')
  ) {
    const target = new URL(response.headers.get('location'), url);
    if (target.origin === base && /^\/item\/show\/\d+\//.test(target.pathname)) {
      return remember(path, [[target.pathname, '']]);
    }
    throw Error('Unsupported search redirect: ' + target.origin + target.pathname);
  }
  if (!response.ok) throw Error(`Ludiprix HTTP ${response.status}. Stopping.`);
  return remember(path, parse(url, await response.text()));
}

function search(url, html) {
  const { window } = new JSDOM(html, { url });
  const results = new Map();
  for (const a of window.document.querySelectorAll('a[href^="/item/show/"]')) {
    if (a.origin !== base || !/^\/item\/show\/\d+\//.test(a.pathname)) continue;
    const title = a.textContent.trim();
    if (title && title !== 'Voir les prix') results.set(a.pathname, title);
  }
  window.close();
  return [...results];
}

// A title only prioritizes requests. The offline join requires a matching GTIN.
function fold(title) {
  return title
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}
const found = new Map();
for (const { title, decision, gtin14, slug, filtered } of JSON.parse(readFileSync(input, 'utf8'))) {
  if (slug || filtered || (decision && (decision !== 'unresolved' || !gtin14))) continue;
  const hits = await get('/item/search?search=' + encodeURIComponent(title), search);
  if (!hits?.length) continue;
  const [path] = hits.find(([, name]) => fold(name) === fold(title)) || hits[0];
  const listings = await get(path, extractListings);
  if (listings?.length) found.set(path, listings[0]);
}
console.error(`${Number(budget) - remaining} new requests, ${found.size} products`);
console.log(JSON.stringify([...found.values()], null, 2));
