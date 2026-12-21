import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { extractListings } from './catalog-extract.mjs';

function values(value) {
  return [
    ...new Set(
      [value ?? '']
        .flat()
        .flatMap((v) => String(v).split('|'))
        .map((v) => v.trim())
        .filter(Boolean)
    ),
  ];
}

function gtin(code) {
  if (!/^(?:\d{8}|\d{12,14})$/.test(code) || /^0+$/.test(code)) return null;
  const sum = [...code].reverse().reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return sum % 10 === 0 ? code.padStart(14, '0') : null;
}

function read(file) {
  return JSON.parse(readFileSync(file, 'utf8')).flatMap((row) => {
    if (row.file)
      return extractListings(row.url, readFileSync(resolve(dirname(file), row.file), 'utf8'));
    if (row.data?.list && row.shop === 'Parkage')
      return row.data.list.map((item) => ({
        shop: 'Parkage',
        key: item.id,
        title: item.name,
        codes: item.barcode,
        category: item.composite ? 'composite' : '',
      }));
    return [row];
  });
}

function blocked(row) {
  return /\b(?:accessoires?|accessories|composite|bundle|pkgamepack|sleeves?|protège-cartes|playmat|pochettes|tapis|insert|boosters?|rangement|figurines?)\b/i.test(
    row.category + ' ' + row.title
  );
}

// Collapse repeated captures of the same listing before checking disagreements.
const files = process.argv.slice(2);
if (!files.length)
  throw Error('Usage: node scripts/qa-catalog-links.mjs LISTINGS.json [MORE.json ...]');
const products = new Map();
for (const row of files.flatMap(read)) {
  if (!row.shop || !row.key || !row.title) throw Error('Missing shop, key or title');
  const key = JSON.stringify([row.shop, String(row.key)]);
  const old = products.get(key);
  const codes = values([...(old?.codes || []), ...values(row.codes), ...values(row.gtin14)]);
  const bgg = values([...(old?.bgg || []), ...values(row.bgg)]);
  const ids = [...new Set(codes.map(gtin))];
  products.set(key, {
    ...old,
    ...row,
    codes,
    bgg,
    links: values([...(old?.links || []), ...values(row.links)]),
    gtin14: ids.length === 1 ? ids[0] : null,
    excluded: old?.excluded || blocked(row),
    ambiguous: ids.length > 1 || bgg.length > 1 || bgg.some((id) => !/^[1-9]\d*$/.test(id)),
  });
}
const rows = [...products.values()];
const byCode = new Map();
const byUrl = new Map();
for (const row of rows) {
  for (const code of new Set(row.codes.map(gtin).filter(Boolean))) {
    if (!byCode.has(code)) byCode.set(code, []);
    byCode.get(code).push(row);
  }
  if (typeof row.key === 'string' && row.key.startsWith('https://')) byUrl.set(row.key, row);
}

// One hop only. Never feed an inferred ID back into the reference index.
const report = rows.map((row) => {
  const peers = new Set([
    ...(byCode.get(row.gtin14) || []),
    ...row.links.map((link) => byUrl.get(link)).filter(Boolean),
  ]);
  peers.delete(row);
  const references = [...peers].filter((peer) => !peer.excluded && peer.bgg.length);
  const evidence = references.filter((peer) => peer.shop !== row.shop);
  const ids = new Set([...row.bgg, ...references.flatMap((peer) => peer.bgg)]);
  const conflict =
    row.ambiguous ||
    ids.size > 1 ||
    references.some(
      (peer) => peer.ambiguous || (peer.gtin14 && row.gtin14 && row.gtin14 !== peer.gtin14)
    );
  const decision = row.excluded
    ? 'excluded'
    : conflict
      ? 'conflict'
      : row.bgg.length
        ? 'direct'
        : evidence.length
          ? 'review'
          : 'unresolved';
  return {
    ...row,
    decision,
    candidate: decision === 'review' ? [...ids][0] : null,
    sources: (conflict ? references : evidence).map((peer) => ({
      shop: peer.shop,
      key: peer.key,
      bgg: peer.bgg,
      via: row.gtin14 && peer.codes.some((c) => gtin(c) === row.gtin14) ? 'gtin' : 'sameAs',
    })),
  };
});
console.log(JSON.stringify(report, null, 2));
