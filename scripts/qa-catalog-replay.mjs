import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const [, , sample, checked, searches] = process.argv;
if (!searches)
  throw Error('Usage: node scripts/qa-catalog-replay.mjs SAMPLE.json CHECKED.json SEARCH.json');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const context = vm.createContext({ console });
for (const file of [
  'lib/profile-engine.js',
  'lib/normalize.js',
  'lib/shop-title-matcher.js',
  'background/overlay-resolver.js',
])
  vm.runInContext(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), context);

const cache = read(searches);
const evidence = new Map(read(checked).map((row) => [row.key, row]));
const byId = new Map(
  [...evidence.values()]
    .filter((row) => row.check === 'same-bgg')
    .map((row) => [row.candidate, row])
);
const resolver = context.createOverlayResolver({
  bgmClient: {
    async request(path) {
      if (!Object.hasOwn(cache, path)) throw Error('Missing capture ' + path);
      return { ok: true, json: async () => cache[path] };
    },
    async previewExtraction([game]) {
      const result = byId.get(String(game.bgg_id));
      if (!result?.bgm_name) throw Error('Missing preview ' + game.bgg_id);
      return { games: [result] };
    },
  },
});
async function resolve(title, options) {
  const result = await resolver.searchGameByTitle(title, options);
  if (result.error && result.error !== 'not_found') throw Error(result.error);
  return result.game?.slug || null;
}
const results = [];
for (const row of read(sample)) {
  const title = !row.filtered && context.catalogSearchTitle(row.title, new URL(row.url).hostname);
  const before = title ? await resolve(title, { catalog: true, playerRange: row.range }) : null;
  let after = before;
  const link = evidence.get(row.url);
  if (
    title &&
    !before &&
    link?.check === 'same-bgg' &&
    link.decision === 'review' &&
    link.slug &&
    link.title === row.title
  ) {
    const slug = await resolve(title, { bggId: Number(link.candidate) });
    if (slug === link.slug) after = slug;
  }
  results.push({ url: row.url, title: row.title, before, after });
}
console.log(JSON.stringify(results, null, 2));
