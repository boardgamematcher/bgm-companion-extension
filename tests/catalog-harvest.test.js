/** @jest-environment node */
const { execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('offline harvest merges sources, rejects conflicts and never infers IDs from titles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gtin-harvest-'));
  const save = (name, value) => {
    const path = join(dir, name + '.json');
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const read = (name) => JSON.parse(readFileSync(join(dir, name + '.json')));
  try {
    const url = 'https://www.philibertnet.com/fr/jeux';
    const seeds = save('urls', [url, 'https://www.knapix.com/2026/12/20/list']);
    const product = { shop: 'Philibert', key: 'p', title: 'Test', codes: ['841333140229'] };
    save('pages-cache', [[url, [product, product]]]);
    const peer = {
      shop: 'Ludiprix',
      key: 'l',
      title: 'Test',
      codes: ['0841333140229'],
      bgg: ['42'],
    };
    const inputs = save('inputs', [
      peer,
      {
        shop: 'Parkage',
        data: {
          list: [
            { id: 8, name: 'Test', barcode: '3760146645165' },
            { id: 9, name: 'Test', barcode: '841333140229', composite: true },
          ],
        },
      },
      { ...product, key: 'bad', codes: ['841333140228'] },
      { ...product, key: 'linked', codes: ['4006381333931'], links: ['https://example.org/ref'] },
      { shop: 'Other', key: 'https://example.org/ref', title: 'Test', bgg: ['33'] },
    ]);
    const run = () =>
      execFileSync(process.execPath, ['scripts/catalog-harvest.mjs', dir, seeds, '0', '0', inputs]);
    expect(() =>
      execFileSync(
        process.execPath,
        ['scripts/catalog-harvest.mjs', dir, seeds, '0', '0', join(dir, 'pages.json')],
        { stdio: 'pipe' }
      )
    ).toThrow();
    run();
    expect(read('summary')).toMatchObject({
      requests: 0,
      review: 1,
      excluded: 1,
      pending: ['https://www.knapix.com/2026/12/20/list'],
    });
    const index = read('gtin');
    expect(index[0]).toMatchObject({ gtin14: '00841333140229', candidate: '42' });
    expect(index[0].observations).toHaveLength(2);
    expect(index.filter((x) => x.decision === 'unresolved')).toHaveLength(2);
    expect(read('targets').map((x) => x.key)).toEqual([8]);
    save('inputs', [peer, { ...peer, key: 'other', bgg: ['43'] }]);
    run();
    expect(read('gtin')).toEqual([
      expect.objectContaining({ decision: 'conflict', candidate: null }),
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
