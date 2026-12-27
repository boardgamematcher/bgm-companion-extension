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
globalThis.BgmBadge = require('../src/content/bgm-badge.js');

const { createTooltip, injectBadges, renderGame } = require('../src/content/catalog-badges.js');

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

  test('product card tooltip omits display mode footer while catalog tooltip includes it inside open Shadow DOM', () => {
    const productCard = createTooltip();
    expect(productCard.shadowRoot.mode).toBe('open');
    expect(productCard.shadowRoot.querySelector('.bgm-ct-footer')).toBeNull();

    const catalogTooltip = createTooltip({ showDisplayModeControl: true });
    expect(catalogTooltip.shadowRoot.mode).toBe('open');
    expect(catalogTooltip.shadowRoot.querySelector('.bgm-ct-footer')).not.toBeNull();
    expect(catalogTooltip.shadowRoot.querySelector('.bgm-ct-mode-btn')).not.toBeNull();
    expect(catalogTooltip.shadowRoot.querySelector('.bgm-ct-settings-btn')).not.toBeNull();
  });

  test('clicking "Switch to inline bar" in tooltip persists mode and live-switches Shadow DOM badges to inline strips', async () => {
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

    const compactHosts = document.querySelectorAll('.bgm-badge-host--compact');
    expect(compactHosts).toHaveLength(1);
    expect(compactHosts[0].shadowRoot.querySelector('.bgm-cat-badge')).not.toBeNull();
    expect(document.querySelectorAll('.bgm-badge-host--inline')).toHaveLength(0);

    const tooltip = document.getElementById('bgm-cat-tooltip');
    const modeBtn = tooltip.shadowRoot.querySelector('.bgm-ct-mode-btn');
    const settingsBtn = tooltip.shadowRoot.querySelector('.bgm-ct-settings-btn');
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
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(0);
    const inlineHosts = document.querySelectorAll('.bgm-badge-host--inline');
    expect(inlineHosts).toHaveLength(1);
    expect(inlineHosts[0].shadowRoot.querySelector('.bgm-cat-inline').textContent).toContain('4.1');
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
    expect(document.querySelectorAll('.bgm-badge-host--inline')).toHaveLength(1);
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(0);

    storageData.catalogDisplayMode = 'badge';
    for (const fn of listeners) {
      fn({ catalogDisplayMode: { oldValue: 'inline', newValue: 'badge' } }, 'local');
    }
    await new Promise((r) => setTimeout(r, 0));

    expect(document.querySelectorAll('.bgm-badge-host--inline')).toHaveLength(0);
    expect(document.querySelectorAll('.bgm-badge-host--compact')).toHaveLength(1);
  });

  test('renderGame forwards reportContext so retail catalog tooltips expose Wrong game? micro-report', () => {
    const tooltip = createTooltip({ showDisplayModeControl: true });
    renderGame(tooltip, {
      game: { id: 42, name: 'Wingspan', slug: 'wingspan', display_rating: 4.1 },
      collectionTypes: [],
      userRating: null,
      hasCover: false,
      reportContext: {
        shopDomain: 'philibertnet.com',
        externalId: '81887',
        gtin14: '03760146645790',
        suggestedTitle: 'Wingspan',
      },
    });
    expect(tooltip.shadowRoot.querySelector('.bgm-u-report-btn')).not.toBeNull();
  });
});
