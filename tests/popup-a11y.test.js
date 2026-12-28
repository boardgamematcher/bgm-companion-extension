/**
 * @jest-environment jsdom
 */
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, expect, beforeEach } = require('@jest/globals');

const { createBgmClient } = require('../src/lib/bgm-client.js');
const ratingHelpers = require('../src/lib/rating.js');
const { createPopupState } = require('../src/popup/popup-state.js');
const { createDiscoverPlaylistWorkflow } = require('../src/popup/discover-playlist.js');
const { createPlayersPanelWorkflow } = require('../src/popup/players-panel.js');
const { createGameQuickSearchWorkflow } = require('../src/popup/game-quick-search.js');
const { createShopExtractionWorkflow } = require('../src/popup/shop-extraction.js');
const { createBgaTableShareWorkflow } = require('../src/popup/bga-table-share.js');
const { createImportPanelWorkflow } = require('../src/popup/import-panel.js');

const popupHtml = fs.readFileSync(path.resolve(__dirname, '../src/popup/popup.html'), 'utf8');
const popupCss = fs.readFileSync(path.resolve(__dirname, '../src/popup/popup.css'), 'utf8');
const enMessages = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../_locales/en/messages.json'), 'utf8')
);

function makeChrome(overrides = {}) {
  return {
    i18n: {
      getMessage(key, subs) {
        const entry = enMessages[key];
        if (!entry) return '';
        const args = Array.isArray(subs) ? subs : subs != null ? [subs] : [];
        return entry.message.replace(/\$(\d+)/g, (_, n) => args[Number(n) - 1] ?? '');
      },
    },
    tabs: { create: () => {}, query: (_q, cb) => cb?.([]) },
    runtime: { sendMessage: async () => ({}) },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: { get: async () => ({}), remove: async () => {} },
    },
    ...overrides,
  };
}

describe('Companion popup WCAG 2.2 AA accessibility (BGM-1741)', () => {
  beforeEach(() => {
    document.documentElement.innerHTML = popupHtml;
  });

  test('popup.html exposes heading hierarchy, tablists, dialogs, aria-live regions, icon labels, input labels, and sr-only dot', () => {
    expect(document.querySelectorAll('h1').length).toBe(1);
    expect(document.querySelectorAll('h2').length).toBeGreaterThanOrEqual(5);

    const nav = document.getElementById('bottom-nav');
    expect(nav.getAttribute('role')).toBe('tablist');
    expect(nav.getAttribute('aria-label')).toBeTruthy();

    const navTabs = [...nav.querySelectorAll('.bn-item')];
    expect(navTabs).toHaveLength(5);
    navTabs.forEach((tab) => {
      expect(tab.getAttribute('role')).toBe('tab');
      expect(tab.getAttribute('aria-controls')).toBeTruthy();
      expect(tab.hasAttribute('aria-selected')).toBe(true);
    });

    const playersTablist = document.querySelector('#players-subbar .f-tabs');
    expect(playersTablist.getAttribute('role')).toBe('tablist');
    expect(playersTablist.getAttribute('aria-label')).toBeTruthy();
    playersTablist.querySelectorAll('.f-tab').forEach((t) => {
      expect(t.getAttribute('role')).toBe('tab');
      expect(t.hasAttribute('aria-selected')).toBe(true);
    });

    for (const id of ['view-settings', 'view-account', 'card-review', 'card-bulk-progress', 'gd-card']) {
      const dlg = document.getElementById(id);
      expect(dlg.getAttribute('role')).toBe('dialog');
      expect(dlg.getAttribute('aria-modal')).toBe('true');
      expect(dlg.getAttribute('aria-labelledby')).toBeTruthy();
    }

    expect(document.getElementById('tab-games').hasAttribute('role')).toBe(false);
    expect(document.getElementById('tab-more').hasAttribute('role')).toBe(false);
    document.querySelectorAll('.ed-sort-seg[role="group"]').forEach((grp) => {
      expect(grp.getAttribute('aria-label')).toBeTruthy();
    });

    expect(document.getElementById('message').getAttribute('aria-live')).toBe('polite');
    expect(document.getElementById('playlist-undo-toast').getAttribute('aria-live')).toBe('polite');
    expect(document.getElementById('wl-loading').getAttribute('aria-live')).toBe('polite');
    expect(document.getElementById('bulk-status').getAttribute('aria-live')).toBe('polite');
    expect(document.getElementById('bgaStatus').getAttribute('aria-live')).toBe('polite');

    for (const id of [
      'theme-toggle-btn',
      'settings-btn',
      'user-avatar',
      'review-back',
      'wl-prev',
      'wl-next',
      'setting-toggle-overlays',
      'setting-toggle-notifs',
      'playlist-search-input',
      'wishlist-input',
    ]) {
      expect(document.getElementById(id).getAttribute('aria-label')).toBeTruthy();
    }

    expect(document.getElementById('gd-prev').getAttribute('data-i18n-aria-label')).toBe(
      'popupPrevGame'
    );
    expect(document.getElementById('gd-next').getAttribute('data-i18n-aria-label')).toBe(
      'popupNextGame'
    );

    expect(document.querySelector('#bn-extract .bn-dot .sr-only')?.textContent?.trim()).toBeTruthy();
    expect(document.getElementById('setting-theme-dark').getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('setting-theme-light').getAttribute('aria-pressed')).toBe(
      'false'
    );
  });

  test('popup.css keeps focus-visible on form controls, focus-within on hover actions, and >=24px targets', () => {
    expect(popupCss).toMatch(/input:focus-visible/);
    expect(popupCss).toMatch(/select:focus-visible/);
    expect(popupCss).toMatch(/textarea:focus-visible/);
    expect(popupCss).toMatch(/\.ed-row:focus-within\s+\.ed-hover-actions/);
    expect(popupCss).not.toMatch(/\.wl-input-row input:focus\s*\{[^}]*outline:\s*none/s);
    expect(popupCss).not.toMatch(/\.ed-search-input\s*\{[^}]*outline:\s*none/s);
    expect(popupCss).toMatch(/\.ed-ghost-icon\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px/s);
    expect(popupCss).toMatch(/\.ed-toggle\s*\{[^}]*height:\s*24px/s);
  });

  test('discover-playlist removes coverLink double focus, adds labels/aria-pressed, and traps/restores focus in Settings/Account dialogs', async () => {
    const state = createPopupState();
    const bgmClient = createBgmClient({
      defaultBaseUrl: 'https://boardgamematcher.com',
      fetchImpl: async (url) => {
        if (url.includes('/api/me/platform-arrivals')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [
                {
                  boardgame_id: 'g1',
                  name: 'Wingspan',
                  slug: 'wingspan',
                  display_rating: 4.1,
                  platform_slug: 'board-game-arena',
                  platform_name: 'Board Game Arena',
                },
              ],
            }),
          };
        }
        if (url.includes('/api/me/want-to-play')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [
                { boardgame_id: 'g1', name: 'Wingspan', slug: 'wingspan', display_rating: 4.1 },
                { boardgame_id: 'g2', name: 'Azul', slug: 'azul', display_rating: 4.0 },
              ],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ items: [] }) };
      },
    });

    const wf = createDiscoverPlaylistWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi: makeChrome(),
    });
    wf.init();
    state.setUser({ id: 'u1', username: 'julien', display_name: 'Julien' });
    await new Promise((r) => setTimeout(r, 20));

    const coverLink = document.querySelector('#discover-list .ed-cover-link');
    expect(coverLink.getAttribute('tabindex')).toBe('-1');
    expect(coverLink.getAttribute('aria-hidden')).toBe('true');

    const filterBtn = document.querySelector('#discover-filters .f-tab');
    expect(filterBtn.getAttribute('aria-pressed')).toBe('true');

    const rmBtn = document.querySelector('#playlist-list .ed-ghost-icon');
    expect(rmBtn.getAttribute('aria-label')).toBeTruthy();

    // Settings dialog focus move, Escape close, and focus restore
    const settingsBtn = document.getElementById('settings-btn');
    settingsBtn.focus();
    wf.setOverlayView('settings');
    const viewSettings = document.getElementById('view-settings');
    expect(viewSettings.contains(document.activeElement)).toBe(true);

    document.getElementById('setting-theme-light').click();
    expect(document.getElementById('setting-theme-light').getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(document.getElementById('setting-theme-dark').getAttribute('aria-pressed')).toBe(
      'false'
    );

    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(viewSettings.style.display).toBe('none');
    expect(document.activeElement).toBe(settingsBtn);
    wf.destroy();
  });

  test('players-panel makes DM/unread/notification rows keyboard accessible, supports sub-tab arrows, and handles Escape/focus in thread & invite views', async () => {
    const state = createPopupState({ user: { id: 'u1', username: 'julien' } });
    const bgmClient = createBgmClient({
      defaultBaseUrl: 'https://boardgamematcher.com',
      fetchImpl: async (url) => {
        if (url.endsWith('/api/messages/unread-summary')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ count: 1, senders: [{ username: 'claire', display_name: 'Claire' }] }),
          };
        }
        if (url.endsWith('/api/notifications')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              notifications: [
                { id: 1, title: 'Marc commented', url: '/game/azul', is_read: false },
              ],
            }),
          };
        }
        if (url.endsWith('/api/matches/new')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              matches: [{ user_id: 'u2', username: 'lucas', display_name: 'Lucas', score: 0.9 }],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });

    const wf = createPlayersPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi: makeChrome(),
    });
    wf.init();
    await new Promise((r) => setTimeout(r, 20));

    const unreadRow = document.querySelector('[data-username="claire"]');
    expect(unreadRow.tagName).toBe('BUTTON');
    expect(unreadRow.querySelector('.pl-unread-dot .sr-only')?.textContent?.trim()).toBeTruthy();

    // ArrowRight on Players sub-tablist switches from Activity to Matches
    const actTab = document.getElementById('players-tab-activity');
    actTab.focus();
    actTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const affTab = document.getElementById('players-tab-affinities');
    expect(affTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(affTab);

    // ArrowRight again -> Messages sub-tab
    affTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const msgTab = document.getElementById('players-tab-messages');
    expect(msgTab.getAttribute('aria-selected')).toBe('true');

    const threadRow = document.querySelector('[data-thread-username="claire"]');
    expect(threadRow.tagName).toBe('BUTTON');
    threadRow.focus();
    threadRow.click();

    const threadInput = document.getElementById('players-thread-input');
    expect(threadInput.getAttribute('aria-label')).toBeTruthy();
    expect(document.activeElement).toBe(threadInput);

    // Escape closes DM thread and restores focus to Messages list
    threadInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('players-thread-input')).toBeNull();
    expect(document.getElementById('players-subbar').style.display).toBe('');

    // Open invite composer -> verify aria-labels and Escape
    wf.openInviteComposer({
      recipientId: 'u2',
      username: 'lucas',
      displayName: 'Lucas',
      gameName: 'Azul',
      boardgameId: 'g2',
    });
    expect(document.getElementById('players-invite-clear-game').getAttribute('aria-label')).toBeTruthy();
    expect(document.getElementById('players-invite-message').getAttribute('aria-label')).toBeTruthy();
    document.getElementById('players-invite-message').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(document.getElementById('players-invite-form')).toBeNull();
    wf.destroy();
  });

  test('gd-card closes on Escape from any element inside #gd-card and restores focus to #wishlist-input', async () => {
    const state = createPopupState({ user: { id: 1, username: 'alice' } });
    const bgmClient = createBgmClient({
      defaultBaseUrl: 'https://boardgamematcher.com',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    });
    const wf = createGameQuickSearchWorkflow({
      state,
      bgmClient,
      ratingHelpers,
      doc: document,
      chromeApi: makeChrome(),
    });
    wf.init();
    wf.toggleChip('own');
    const chips = [...document.querySelectorAll('#col-chips .col-chip')];
    expect(chips.length).toBeGreaterThan(0);
    chips.forEach((chip) => {
      expect(['true', 'false']).toContain(chip.getAttribute('aria-pressed'));
    });

    await wf.renderGameDetail({ id: 42, name: 'Wingspan', slug: 'wingspan', display_rating: 8.2 });

    const gdCard = document.getElementById('gd-card');
    expect(gdCard.getAttribute('role')).toBe('dialog');
    expect(gdCard.getAttribute('aria-modal')).toBe('true');
    expect(gdCard.getAttribute('aria-labelledby')).toBe('gd-name');

    const cta = document.getElementById('gd-cta');
    cta.focus();
    cta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(gdCard.style.display).toBe('none');
    expect(document.activeElement).toBe(document.getElementById('wishlist-input'));
    wf.destroy();
  });

  test('shop-extraction #card-review moves focus in and restores focus on Escape, bga-table-share & import-panel set ARIA attrs', async () => {
    const state = createPopupState({
      user: { id: 1, username: 'julien' },
      activeTab: { id: 1, url: 'https://boardgamearena.com/table?table=123' },
    });
    const bgmClient = createBgmClient({
      defaultBaseUrl: 'https://boardgamematcher.com',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ games: [] }) }),
    });

    const shopWf = createShopExtractionWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi: makeChrome(),
    });
    shopWf.init();

    const extractBtn = document.getElementById('extract-btn');
    extractBtn.disabled = false;
    extractBtn.focus();
    await shopWf.showReviewPanel(
      [{ name: 'Catan' }, { name: 'Azul' }],
      { domain: 'philibertnet.com', tab: { url: 'https://philibertnet.com' } }
    );
    const reviewCard = document.getElementById('card-review');
    expect(reviewCard.style.display).toBe('');
    expect(reviewCard.contains(document.activeElement)).toBe(true);

    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(reviewCard.style.display).toBe('none');
    expect(document.activeElement).toBe(extractBtn);
    shopWf.destroy();

    const shareWf = createBgaTableShareWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi: makeChrome(),
    });
    shareWf.render();
    expect(document.getElementById('bga-share-collapse-btn').getAttribute('aria-label')).toBeTruthy();
    expect(document.getElementById('bga-share-url-input').getAttribute('aria-label')).toBeTruthy();
    expect(document.querySelector('.bga-share-dot').getAttribute('aria-hidden')).toBe('true');
    shareWf.destroy();

    const impWf = createImportPanelWorkflow({
      state,
      bgmClient,
      doc: document,
      chromeApi: makeChrome(),
    });
    impWf.init();
    await new Promise((r) => setTimeout(r, 10));
    const statusEl = document.querySelector('#import-panel .imp-status');
    expect(statusEl.getAttribute('aria-live')).toBe('polite');
    impWf.destroy();
  });
});
