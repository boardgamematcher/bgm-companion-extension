/**
 * @jest-environment jsdom
 */
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, expect, beforeEach } = require('@jest/globals');

const OPTIONS_HTML = fs.readFileSync(
  path.resolve(__dirname, '../src/options/options.html'),
  'utf8'
);

describe('Options shop theme setting (BGM-1560)', () => {
  let storageData;
  let changeListeners;

  beforeEach(() => {
    storageData = {};
    changeListeners = [];
    document.documentElement.innerHTML = OPTIONS_HTML;

    globalThis.chrome = {
      i18n: { getMessage: (k) => k },
      runtime: { sendMessage: async () => ({}) },
      storage: {
        local: {
          get: async (keys) => {
            if (typeof keys === 'string') {
              return keys in storageData ? { [keys]: storageData[keys] } : {};
            }
            return { ...storageData };
          },
          set: async (vals) => {
            Object.assign(storageData, vals);
          },
        },
        session: {
          get: async () => ({}),
          remove: async () => {},
        },
        onChanged: {
          addListener: (fn) => changeListeners.push(fn),
        },
      },
    };
    jest.resetModules();
  });

  test('defaults #shop-theme-mode to dark and persists follow-system on change', async () => {
    require('../src/options/options.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 0));

    const select = document.getElementById('shop-theme-mode');
    expect(select).not.toBeNull();
    expect(select.value).toBe('dark');
    expect([...select.options].map((o) => o.value)).toEqual(['dark', 'follow-system']);

    select.value = 'follow-system';
    select.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 0));
    expect(storageData.shopTheme).toBe('follow-system');

    for (const fn of changeListeners) {
      fn({ shopTheme: { oldValue: 'follow-system', newValue: 'dark' } }, 'local');
    }
    expect(select.value).toBe('dark');
  });

  test('scrollIntoView uses auto behavior when prefers-reduced-motion: reduce matches (BGM-1738)', async () => {
    globalThis.chrome.storage.session.get = async () => ({ optionsScrollTo: 'shop-theme-mode' });
    const scrollCalls = [];
    const target = document.getElementById('shop-theme-mode');
    target.scrollIntoView = (opts) => scrollCalls.push(opts);
    window.matchMedia = (q) => ({ matches: q.includes('prefers-reduced-motion') });

    require('../src/options/options.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 80));

    expect(scrollCalls.length).toBeGreaterThan(0);
    expect(scrollCalls.every((c) => c.behavior === 'auto' && c.block === 'start')).toBe(true);
  });
});
