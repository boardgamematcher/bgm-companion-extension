import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectPages } from './catalog-pages.mjs';

const [, , directory, seeds, pages, lookups, ...inputs] = process.argv;
if (!seeds || ![pages, lookups].every((v) => /^\d+$/.test(v) && Number.isSafeInteger(Number(v))))
  throw Error(
    'Usage: node scripts/catalog-harvest.mjs RUN URLS.json MAX_PAGES MAX_LOOKUPS [INPUT.json ...]'
  );
const file = (name) => join(directory, name + '.json');
const outputs = [
  'pages-cache',
  'pages',
  'initial',
  'targets',
  'ludiprix-cache',
  'ludiprix',
  'joined',
  'gtin',
  'summary',
];
const reserved = new Set(
  outputs.flatMap((name) => [resolve(file(name)), resolve(file(name) + '.part')])
);
if ([seeds, ...inputs].some((path) => reserved.has(resolve(path))))
  throw Error('Input path overlaps harvest output');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const urls = read(seeds);
if (!Array.isArray(urls) || !urls.every((url) => typeof url === 'string'))
  throw Error('Expected a JSON array of public catalog URLs');
mkdirSync(directory, { recursive: true });

function save(name, value) {
  const path = file(name);
  writeFileSync(path + '.part', JSON.stringify(value, null, 2));
  renameSync(path + '.part', path);
}

// Stream large catalogs to disk. A stopped child must not replace a completed result.
function run(script, args, output) {
  const path = file(output);
  const fd = openSync(path + '.part', 'w');
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], {
      stdio: ['ignore', fd, 'inherit'],
    });
  } finally {
    closeSync(fd);
  }
  renameSync(path + '.part', path);
}

const { rows, pending, requests } = await collectPages(urls, file('pages-cache'), Number(pages));
save('pages', rows);
const sources = [file('pages'), ...inputs];
run('qa-catalog-links.mjs', sources, 'initial');
const targets = read(file('initial')).filter(
  (row) => row.shop !== 'Ludiprix' && row.decision === 'unresolved' && row.gtin14
);
save('targets', targets);
run('catalog-ludiprix.mjs', [file('targets'), file('ludiprix-cache'), lookups], 'ludiprix');
run('qa-catalog-links.mjs', [...sources, file('ludiprix')], 'joined');

const joined = read(file('joined'));
const index = new Map();
for (const row of joined) {
  if (!row.gtin14 || row.excluded) continue;
  if (!index.has(row.gtin14)) index.set(row.gtin14, []);
  index.get(row.gtin14).push(row);
}
const codes = [];
for (const [gtin14, observations] of index) {
  const conflict = observations.some((row) => row.decision === 'conflict');
  // Never promote a title hit, a sameAs-only link or an inferred ID into barcode evidence.
  const proposal = observations.find(
    (row) => row.decision === 'review' && row.sources.some((source) => source.via === 'gtin')
  );
  codes.push({
    gtin14,
    decision: conflict ? 'conflict' : proposal ? 'review' : 'unresolved',
    candidate: conflict ? null : (proposal?.candidate ?? null),
    observations: observations.map(({ shop, key, bgg }) => ({ shop, key, bgg })),
  });
}
save('gtin', codes);
const summary = {
  requests,
  pending,
  listings: joined.length,
  codes: codes.length,
  review: codes.filter((c) => c.decision === 'review').length,
  conflicts: codes.filter((c) => c.decision === 'conflict').length,
  excluded: joined.filter((r) => r.excluded).length,
  uncoded: joined.filter((r) => !r.gtin14).length,
};
save('summary', summary);
console.log(JSON.stringify(summary));
