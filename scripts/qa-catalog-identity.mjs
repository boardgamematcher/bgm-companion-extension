import { readFileSync } from 'node:fs';

const [, , sampleFile] = process.argv;
if (!sampleFile) throw new Error('Usage: node scripts/qa-catalog-identity.mjs SAMPLE.json');

const sample = JSON.parse(readFileSync(sampleFile, 'utf8'));
if (!Array.isArray(sample) || !sample.length) throw new Error('The sample must contain listings');

const isIdentity = (value) => value === null || (typeof value === 'string' && value.trim() !== '');
const overall = { listings: 0, correct: 0, wrong: 0, missed: 0 };
const shops = new Map();
for (const [index, row] of sample.entries()) {
  if (
    typeof row?.shop !== 'string' ||
    !row.shop.trim() ||
    !isIdentity(row.expected) ||
    !isIdentity(row.actual)
  ) {
    throw new Error(`Invalid listing at index ${index}`);
  }
  const shop = row.shop.trim();
  if (!shops.has(shop)) shops.set(shop, { listings: 0, correct: 0, wrong: 0, missed: 0 });
  for (const counts of [overall, shops.get(shop)]) {
    counts.listings += 1;
    if (row.actual !== null && row.actual === row.expected) counts.correct += 1;
    if (row.actual !== null && row.actual !== row.expected) counts.wrong += 1;
    if (row.expected !== null && row.actual !== row.expected) counts.missed += 1;
  }
}

function score(counts, minimumPrecision, minimumRecall) {
  const { correct, wrong, missed } = counts;
  const precision = correct + wrong ? correct / (correct + wrong) : null;
  const recall = correct + missed ? correct / (correct + missed) : null;
  return {
    ...counts,
    precision,
    recall,
    passes:
      precision !== null &&
      recall !== null &&
      precision >= minimumPrecision &&
      recall >= minimumRecall,
  };
}

const report = {
  overall: score(overall, 0.95, 0.92),
  shops: Object.fromEntries([...shops].map(([shop, counts]) => [shop, score(counts, 0.93, 0.85)])),
};
console.log(JSON.stringify(report, null, 2));
process.exitCode =
  report.overall.passes && Object.values(report.shops).every((shop) => shop.passes) ? 0 : 1;
