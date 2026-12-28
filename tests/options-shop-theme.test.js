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

  test('defaults #shop-theme-mode to auto and persists dark / follow-system on change', async () => {
    require('../src/options/options.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 0));

    const select = document.getElementById('shop-theme-mode');
    expect(select).not.toBeNull();
    expect(select.value).toBe('auto');
    expect([...select.options].map((o) => o.value)).toEqual(['auto', 'dark', 'follow-system']);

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

  test('options.html declares lang="en", ARIA tablist with arrow keys, and accessible #pattern-modal with focus trap & Escape restore', async () => {
    expect(OPTIONS_HTML).toMatch(/<html\b[^>]*\blang="en"/i);
    storageData.bgmDevMode = true;
    storageData.customPatterns = [
      { domain: 'philibertnet.com', name: 'Philibert', selector: '.title' },
    ];

    require('../src/options/options.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 0));

    const tablist = document.querySelector('.tabs');
    expect(tablist.getAttribute('role')).toBe('tablist');
    const tabs = [...tablist.querySelectorAll('.tab-btn')];
    expect(tabs.every((t) => t.getAttribute('role') === 'tab')).toBe(true);

    // ArrowRight on active tab moves to next tab
    const activeTab = tabs.find((t) => t.classList.contains('active'));
    expect(activeTab.getAttribute('aria-selected')).toBe('true');
    expect(activeTab.getAttribute('tabindex')).toBe('0');
    activeTab.focus();
    activeTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const helpTab = document.querySelector('.tab-btn[data-tab="help"]');
    expect(helpTab.classList.contains('active')).toBe(true);
    expect(helpTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(helpTab);

    // Switch to Custom Patterns and verify contextualized Edit/Delete aria-labels
    const customTabBtn = document.querySelector('.tab-btn[data-tab="custom"]');
    customTabBtn.click();
    const editBtn = document.querySelector('#custom-list .icon-btn:not(.delete)');
    const delBtn = document.querySelector('#custom-list .icon-btn.delete');
    expect(editBtn.getAttribute('aria-label')).toContain('Philibert');
    expect(delBtn.getAttribute('aria-label')).toContain('Philibert');

    // Hint aria-describedby wiring
    expect(document.getElementById('domain-input').getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById('selector-input').getAttribute('aria-describedby')).toBeTruthy();

    // #pattern-modal dialog semantics, focus move, Tab trap, and Escape focus restore
    const modal = document.getElementById('pattern-modal');
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');
    expect(modal.getAttribute('aria-labelledby')).toBe('modal-title');

    const addBtn = document.getElementById('add-pattern-btn');
    addBtn.focus();
    addBtn.click();
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(modal.contains(document.activeElement)).toBe(true);

    // Shift+Tab on first focusable wraps to last focusable (Save button)
    const closeBtn = document.getElementById('modal-close');
    const saveBtn = document.querySelector('#pattern-form button[type="submit"]');
    closeBtn.focus();
    closeBtn.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(saveBtn);

    // Tab on last focusable wraps to first focusable (close button)
    saveBtn.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(closeBtn);

    // Escape closes modal and restores focus to addBtn
    closeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(modal.classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(addBtn);
  });
});
