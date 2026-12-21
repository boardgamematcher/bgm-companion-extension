import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { extractListings } from './catalog-extract.mjs';

const [, , file, cacheFile, limit] = process.argv;
if (!cacheFile || !/^([0-9]|[1-4]\d|50)$/.test(limit))
  throw Error(
    'Usage: node scripts/catalog-check-bgm.mjs REPORT.json CACHE.json MAX_PRODUCTS(0-50)'
  );
const cache = new Map(existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : []);
const base = 'https://boardgamematcher.com';
const rows = JSON.parse(readFileSync(file, 'utf8')).filter((x) => x.decision === 'review');
const key = (x) => JSON.stringify([x.title, x.candidate]);
const batch = rows.filter((x) => !cache.has(key(x))).slice(0, Number(limit));
if (batch.length) {
  const games = batch.map((x) => ({ name: x.title, bgg_id: Number(x.candidate) }));
  const response = await fetch(base + '/api/extract/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ games }),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error('Preview HTTP ' + response.status);
  const preview = (await response.json()).games;
  if (preview.length !== batch.length || !preview.every((x, i) => x.name === games[i].name))
    throw Error('Preview response does not correspond to input');
  for (const [i, row] of batch.entries()) {
    const { slug, bgm_name } = preview[i];
    let ids = [];
    if (slug) {
      await sleep(1500);
      const url = base + '/game/' + encodeURIComponent(slug);
      const page = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
      if (!page.ok) throw Error('Game HTTP ' + page.status);
      ids = extractListings(url, await page.text())[0]?.bgg || [];
    }
    cache.set(key(row), { slug, bgm_name, ids });
    writeFileSync(cacheFile, JSON.stringify([...cache]));
  }
}
console.log(
  JSON.stringify(
    rows.map((row) => {
      const result = cache.get(key(row));
      const confirmed = result?.ids.length === 1 && result.ids[0] === row.candidate;
      return {
        ...row,
        check: !result ? 'pending' : confirmed ? 'same-bgg' : 'unconfirmed',
        slug: confirmed ? result.slug : null,
        bgm_name: confirmed ? result.bgm_name : null,
      };
    }),
    null,
    2
  )
);
