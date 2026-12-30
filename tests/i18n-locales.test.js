const fs = require('fs');
const path = require('path');
const { describe, test, expect } = require('@jest/globals');

const ROOT = path.resolve(__dirname, '..');
const LOCALES = ['en', 'fr', 'de', 'es', 'it'];

function loadLocale(lang) {
  const file = path.join(ROOT, '_locales', lang, 'messages.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

describe('i18n locale bundles', () => {
  const bundles = Object.fromEntries(LOCALES.map((lang) => [lang, loadLocale(lang)]));
  const enKeys = Object.keys(bundles.en).sort();

  test.each(LOCALES.filter((l) => l !== 'en'))(
    '%s has exact key parity with en (no missing or orphan keys)',
    (lang) => {
      const keys = Object.keys(bundles[lang]).sort();
      const missing = enKeys.filter((k) => !bundles[lang][k]);
      const extra = keys.filter((k) => !bundles.en[k]);
      expect(missing).toEqual([]);
      expect(extra).toEqual([]);
    }
  );

  test.each(LOCALES.filter((l) => l !== 'en'))(
    '%s preserves all placeholder definitions from en',
    (lang) => {
      for (const key of enKeys) {
        const enPh = Object.keys(bundles.en[key].placeholders || {}).sort();
        const langPh = Object.keys(bundles[lang][key].placeholders || {}).sort();
        expect({ key, langPh }).toEqual({ key, langPh: enPh });
      }
    }
  );

  test('every data-i18n* attribute in popup.html and options.html exists in _locales/en', () => {
    const htmlFiles = [
      path.join(ROOT, 'src/popup/popup.html'),
      path.join(ROOT, 'src/options/options.html'),
    ];
    const missing = [];
    for (const file of htmlFiles) {
      const html = fs.readFileSync(file, 'utf8');
      const re = /data-i18n(?:-(?:placeholder|title|html|aria-label))?="([^"]+)"/g;
      let match;
      while ((match = re.exec(html)) !== null) {
        const key = match[1];
        if (!bundles.en[key]) {
          missing.push(`${path.basename(file)}:${key}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  test('extName uses explicit BGM — BoardGameMatcher Companion branding within CWS 45-char limit across all 5 locales (BGM-1882)', () => {
    for (const lang of LOCALES) {
      const extName = bundles[lang].extName?.message;
      expect(extName).toBe('BGM — BoardGameMatcher Companion');
      expect(extName.length).toBeLessThanOrEqual(45);
    }
  });

  test('cardViewOnBgm uses full BoardGameMatcher brand name across all 5 locales (BGM-1882)', () => {
    const expected = {
      en: 'View on BoardGameMatcher ↗',
      fr: 'Voir sur BoardGameMatcher ↗',
      de: 'Auf BoardGameMatcher ansehen ↗',
      es: 'Ver en BoardGameMatcher ↗',
      it: 'Vedi su BoardGameMatcher ↗',
    };
    for (const lang of LOCALES) {
      expect(bundles[lang].cardViewOnBgm?.message).toBe(expected[lang]);
    }
  });
});
