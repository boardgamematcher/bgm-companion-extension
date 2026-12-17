const fs = require('fs');
const path = require('path');

describe('Extension i18n completeness', () => {
  const root = path.resolve(__dirname, '..');
  const locales = ['en', 'fr', 'de', 'es', 'it'];
  const htmlFiles = ['src/popup/popup.html', 'src/options/options.html'];

  const usedKeys = new Set();
  for (const rel of htmlFiles) {
    const html = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const match of html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) {
      usedKeys.add(match[1]);
    }
  }

  test.each(locales)('all HTML data-i18n keys exist in _locales/%s/messages.json', (lang) => {
    const msgs = JSON.parse(
      fs.readFileSync(path.join(root, `_locales/${lang}/messages.json`), 'utf8')
    );
    const missing = [...usedKeys].filter((k) => !msgs[k] || !msgs[k].message);
    expect(missing).toEqual([]);
  });
});
