/**
 * @jest-environment jsdom
 */
const { describe, test, expect, beforeEach } = require('@jest/globals');

globalThis.pickDisplayRating = (g) =>
  g?.display_rating != null && g.display_rating > 0 ? Number(g.display_rating) / 2 : null;
globalThis.BgmClient = {
  gameUrl: (slug) => `https://boardgamematcher.com/game/${encodeURIComponent(slug)}`,
};
globalThis.BgmGameCard = require('../src/content/bgm-game-card.js');

const { createTooltip, injectBadges } = require('../src/content/catalog-badges.js');

describe('catalog-badges display mode discoverability', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="card">
        <div class="img-wrap">
          <img src="https://shop.example/wingspan.jpg" alt="Wingspan" />
        </div>
      </div>
    `;
  });

  test('product card tooltip omits display mode footer while catalog tooltip includes it', () => {
    const productCard = createTooltip();
    expect(productCard.querySelector('.bgm-ct-footer')).toBeNull();

    const catalogTooltip = createTooltip({ showDisplayModeControl: true });
    expect(catalogTooltip.querySelector('.bgm-ct-footer')).not.toBeNull();
    expect(catalogTooltip.querySelector('.bgm-ct-mode-btn')).not.toBeNull();
    expect(catalogTooltip.querySelector('.bgm-ct-settings-btn')).not.toBeNull();
  });

  test('clicking "Switch to inline bar" in tooltip persists mode and live-switches badges to inline strips', async () => {
    const storageData = {};
    const sentMessages = [];
    const sampleGame = { id: 42, name: 'Wingspan', slug: 'wingspan', display_rating: 8.2 };

    injectBadges(
      async () => [{ img: document.querySelector('img'), name: 'Wingspan', game: sampleGame }],
      {
        storageLocal: {
          get: async () => ({ ...storageData }),
          set: async (vals) => Object.assign(storageData, vals),
        },
        sendMessage: async (msg) => {
          sentMessages.push(msg);
          return { game: sampleGame, collectionTypes: [], userRating: null };
        },
      }
    );

    await new Promise((r) => setTimeout(r, 0));

    expect(document.querySelectorAll('.bgm-cat-badge')).toHaveLength(1);
    expect(document.querySelectorAll('.bgm-cat-inline')).toHaveLength(0);

    const tooltip = document.getElementById('bgm-cat-tooltip');
    const modeBtn = tooltip.querySelector('.bgm-ct-mode-btn');
    const settingsBtn = tooltip.querySelector('.bgm-ct-settings-btn');
    expect(modeBtn).not.toBeNull();
    expect(settingsBtn).not.toBeNull();

    settingsBtn.click();
    expect(sentMessages).toContainEqual({
      action: 'openOptions',
      scrollTo: 'catalog-display-mode',
    });

    modeBtn.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(storageData.catalogDisplayMode).toBe('inline');
    expect(storageData.bgmDisplayModeHintDismissed).toBe(true);
    expect(document.querySelectorAll('.bgm-cat-badge')).toHaveLength(0);
    expect(document.querySelectorAll('.bgm-cat-inline')).toHaveLength(1);
    expect(document.querySelector('.bgm-cat-inline').textContent).toContain('4.1');
  });

  test('storage.onChanged for catalogDisplayMode live-switches inline bars back to badges', async () => {
    const storageData = { catalogDisplayMode: 'inline' };
    const listeners = [];
    const sampleGame = { id: 42, name: 'Wingspan', slug: 'wingspan', display_rating: 8.2 };

    injectBadges(
      async () => [{ img: document.querySelector('img'), name: 'Wingspan', game: sampleGame }],
      {
        storageLocal: {
          get: async () => ({ ...storageData }),
          set: async (vals) => Object.assign(storageData, vals),
        },
        storageChanged: {
          addListener: (fn) => listeners.push(fn),
        },
        sendMessage: async () => ({ game: sampleGame, collectionTypes: [], userRating: null }),
      }
    );

    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelectorAll('.bgm-cat-inline')).toHaveLength(1);
    expect(document.querySelectorAll('.bgm-cat-badge')).toHaveLength(0);

    storageData.catalogDisplayMode = 'badge';
    for (const fn of listeners) {
      fn({ catalogDisplayMode: { oldValue: 'inline', newValue: 'badge' } }, 'local');
    }
    await new Promise((r) => setTimeout(r, 0));

    expect(document.querySelectorAll('.bgm-cat-inline')).toHaveLength(0);
    expect(document.querySelectorAll('.bgm-cat-badge')).toHaveLength(1);
  });
});
