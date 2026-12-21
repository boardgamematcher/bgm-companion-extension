/** @jest-environment node */
const { execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

let folder;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'catalog-test-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function run(rows) {
  const file = join(folder, 'input.json');
  writeFileSync(file, JSON.stringify(rows));
  return JSON.parse(execFileSync(process.execPath, ['scripts/qa-catalog-links.mjs', file]));
}
const target = {
  shop: 'Philibert',
  key: 'https://www.philibertnet.com/fr/1-test.html',
  title: 'Test',
  codes: '841333140229',
};
const source = {
  shop: 'Ludiprix',
  key: 'https://ludiprix.fr/item/show/1/test',
  title: 'Test',
  codes: '0841333140229',
  bgg: '42',
};

test('replays catalog cards and scoped BGG actions without following links', () => {
  writeFileSync(
    join(folder, 'catalog.html'),
    '<div class="product-card"><a class="product-card__title" href="/fr/1-test-841333140229.html">Test</a></div>'
  );
  writeFileSync(
    join(folder, 'product.html'),
    `<script type="application/ld+json">{"@graph":[{"@type":"Product","name":"Test","gtin13":"0841333140229"}]}</script>
    <div class="actions"><a href="https://boardgamegeek.com/boardgame/42/foo"></a><a href="https://fakeboardgamegeek.com/boardgame/11"></a></div>
    <a href="https://boardgamegeek.com/boardgame/99/related"></a>`
  );
  const [row, detail] = run([
    { url: 'https://www.philibertnet.com/fr/list', file: 'catalog.html' },
    { url: source.key, file: 'product.html' },
  ]);
  expect(row).toMatchObject({
    gtin14: '00841333140229',
    decision: 'review',
    candidate: '42',
    sources: [{ key: source.key, via: 'gtin' }],
  });
  expect(detail).toMatchObject({ decision: 'direct', candidate: null, bgg: ['42'] });
});

test('rejects invalid codes, unrelated namesakes, bundles and conflicting IDs', () => {
  const variants = ['000000000000', '841333140228', 'X841333140229'].map((codes, i) => ({
    ...target,
    key: i + 1,
    codes,
  }));
  const rows = run([
    ...variants,
    { ...target, key: 4, category: 'Accessoires' },
    target,
    source,
    { ...source, key: 'other', bgg: '44' },
  ]);
  expect(rows.map((r) => r.decision)).toEqual([
    'unresolved',
    'unresolved',
    'unresolved',
    'excluded',
    'conflict',
    'conflict',
    'conflict',
  ]);
  expect(rows.every((r) => !r.candidate)).toBe(true);
});

test('uses explicit sameAs once, never chains or treats a redirect as a product', () => {
  const rows = run([
    { ...target, links: [source.key], codes: [] },
    source,
    { shop: 'Knapix', key: 'redirect', title: 'Test', links: [target.key] },
  ]);
  expect(rows[0].sources[0].via).toBe('sameAs');
  expect(rows[2].decision).toBe('unresolved');
});

test('multiple captures of a product cannot silently replace conflicting BGG links', () => {
  const rows = run([target, source, { ...source, bgg: '99' }]);
  expect(rows.map((r) => r.decision)).toEqual(['conflict', 'conflict']);
});

test('opaque Knapix redirects supply no ID, while explicit BGM links retain their source', () => {
  writeFileSync(
    join(folder, 'knapix.html'),
    '<a href="/r/42"><h3>Test</h3><span class="boutique-jeu">Chez X</span></a>'
  );
  const url = 'https://boardgamematcher.com/game/test';
  writeFileSync(
    join(folder, 'game.html'),
    '<script type="application/ld+json">{"@type":"Game","name":"Test","sameAs":"https://boardgamegeek.com/boardgame/42"}</script>'
  );
  const [offer, game, product] = run([
    { url: 'https://www.knapix.com/', file: 'knapix.html' },
    { url, file: 'game.html' },
    { ...target, links: [url] },
  ]);
  expect(offer).toMatchObject({ merchant: 'X', decision: 'unresolved', candidate: null });
  expect(game.bgg).toEqual(['42']);
  expect(product.candidate).toBe('42');
});

test('both collectors replay from caches with zero network budget', () => {
  const write = (name, data) => {
    const file = join(folder, name);
    writeFileSync(file, JSON.stringify(data));
    return file;
  };
  const call = (name, input, cache) =>
    JSON.parse(
      execFileSync(process.execPath, [
        'scripts/catalog-' + name + '.mjs',
        write('rows.json', input),
        write('cache.json', cache),
        '0',
      ])
    );
  const path = '/item/show/1/test';
  expect(
    call(
      'ludiprix',
      [target, { title: 'Unknown' }],
      [
        ['/item/search?search=Test', [[path, 'Test']]],
        [path, [source]],
      ]
    )
  ).toEqual([source]);
  const rows = run([target, source]);
  expect(
    call('check-bgm', rows, [[JSON.stringify(['Test', '42']), { slug: 'test', ids: ['99'] }]])[0]
  ).toMatchObject({ check: 'unconfirmed', slug: null });
});

test('offline replay only fills abstentions with the verified slug and never overrides a match', () => {
  const listing = { title: 'Test', url: target.key };
  const link = {
    ...target,
    check: 'same-bgg',
    decision: 'review',
    slug: 'localized',
    bgm_name: 'Localized',
    candidate: '42',
  };
  function replay(games, filtered = false) {
    const files = [
      [{ ...listing, filtered }],
      [link],
      {
        '/api/games/search?q=Test': { games },
        '/api/games/search?q=Localized': { games: [{ name: 'Localized', slug: 'localized' }] },
      },
    ].map((data, i) => {
      const file = join(folder, i + '.json');
      writeFileSync(file, JSON.stringify(data));
      return file;
    });
    return JSON.parse(
      execFileSync(process.execPath, ['scripts/qa-catalog-replay.mjs', ...files])
    )[0];
  }
  expect(replay([])).toMatchObject({ before: null, after: 'localized' });
  expect(replay([], true)).toMatchObject({ before: null, after: null });
  expect(replay([{ name: 'Test', slug: 'original' }])).toMatchObject({
    before: 'original',
    after: 'original',
  });
});
