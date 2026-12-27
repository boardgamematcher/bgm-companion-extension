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
    async resolveShopItems(items) {
      return {
        items: items.map((it) => {
          if (it.bgg_id != null) {
            const result = byId.get(String(it.bgg_id));
            if (!result?.bgm_name) throw Error('Missing preview ' + it.bgg_id);
            const path = '/api/games/search?q=' + encodeURIComponent(result.bgm_name);
            if (!Object.hasOwn(cache, path)) throw Error('Missing capture ' + path);
            const games = cache[path]?.games || [];
            const game = games.find((g) => g.slug === result.slug);
            return game
              ? { matched: true, id: game.id || game.slug, ...game, resolved_by: 'bgg_id' }
              : { matched: false, resolved_by: 'miss' };
          }
          const candidates = context.buildCatalogTitleCandidates(it.name);
          for (const candidate of candidates) {
            const path = '/api/games/search?q=' + encodeURIComponent(candidate);
            if (!Object.hasOwn(cache, path)) throw Error('Missing capture ' + path);
            const games = cache[path]?.games || [];
            for (const name of candidates) {
              const hit = context.findCatalogCandidate(games, name, it.player_range || null);
              if (hit === context.AMBIGUOUS_TITLE) return { matched: false, resolved_by: 'miss' };
              if (hit) {
                return { matched: true, id: hit.id || hit.slug, ...hit, resolved_by: 'title_exact' };
              }
            }
          }
          return { matched: false, resolved_by: 'miss' };
        }),
      };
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
