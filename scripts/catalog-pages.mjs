import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { extractListings } from './catalog-extract.mjs';

function allowed(url) {
  if (typeof url !== 'string' || /[\s\\#]/.test(url)) return false;
  const match = url.match(/^https:\/\/(www\.philibertnet\.com|www\.knapix\.com|ludiprix\.fr)\//);
  if (!match) return false;
  const { pathname } = new URL(url);
  if (match[1] === 'www.philibertnet.com')
    return pathname.startsWith('/fr/') && pathname.length > 4;
  if (match[1] === 'www.knapix.com') return /^\/\d{4}\/\d{2}\/\d{2}\/.+/.test(pathname);
  return /^\/item\/show\/[1-9]\d*\/.+/.test(pathname);
}

function persist(cacheFile, cache) {
  const temp = cacheFile + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify([...cache]), { flag: 'wx' });
    renameSync(temp, cacheFile);
  } finally {
    rmSync(temp, { force: true });
  }
}

export async function collectPages(urls, cacheFile, budget) {
  if (!Number.isSafeInteger(budget) || budget < 0) throw Error('Invalid request budget');
  const unique = [...new Set(urls)];
  if (!unique.every(allowed)) throw Error('Unsupported public catalogue URL');
  const cache = new Map(existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : []);
  let requests = 0;
  for (const url of unique) {
    if (cache.has(url) || requests >= budget) continue;
    if (requests) await sleep(1500);
    requests++;
    const response = await fetch(url, {
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(20000),
      headers: { 'User-Agent': 'BGM Companion public catalogue QA' },
    });
    if (!response.ok || response.redirected) throw Error('Catalogue HTTP ' + response.status);
    const rows = extractListings(url, await response.text());
    if (!rows.length) throw Error('Empty catalogue extraction: ' + url);
    cache.set(url, rows);
    persist(cacheFile, cache);
  }
  return {
    rows: unique.flatMap((url) => cache.get(url) || []),
    pending: unique.filter((url) => !cache.has(url)),
    requests,
  };
}
