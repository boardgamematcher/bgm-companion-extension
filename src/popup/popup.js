/* global createPopupState, detectSiteContext, resolveInitialPopupTab, createShopExtractionWorkflow, createGameQuickSearchWorkflow, createDashboardMoreWorkflow, createDiscoverPlaylistWorkflow, createPlayersPanelWorkflow, createImportPanelWorkflow, createBgaTableShareWorkflow */
// BGM Companion — Thin popup bootstrap & workflow wiring (BGM-1487, BGM-1578).

function createTabSwitcher(doc = document) {
  return function switchTab(tabId) {
    doc.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
    doc.querySelectorAll('.bn-item').forEach((b) => {
      const active = b.id === `bn-${tabId}`;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
      b.setAttribute('tabindex', active ? '0' : '-1');
    });
    doc.getElementById(`tab-${tabId}`)?.classList.add('active');
  };
}

function createToastMessenger(doc = document) {
  let hideTimer = null;
  return function showToast(text, type) {
    const message = doc.getElementById('message');
    if (!message) return;
    clearTimeout(hideTimer);
    message.textContent = text;
    message.className = `message ${type}`;
    message.setAttribute('role', type === 'error' ? 'alert' : 'status');
    message.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
    hideTimer = setTimeout(() => {
      message.className = 'message hidden';
    }, 3000);
  };
}

document.addEventListener('DOMContentLoaded', async () => {
  await BgmClient.getBaseUrl().catch(() => {});

  const popupState = createPopupState();
  const switchTab = createTabSwitcher(document);
  const showToast = createToastMessenger(document);

  const dashboardMore = createDashboardMoreWorkflow({
    state: popupState,
    bgmClient: BgmClient,
    i18n: window.bgmI18n,
    doc: document,
    chromeApi: chrome,
    switchTab,
  });

  const discoverPlaylist =
    typeof createDiscoverPlaylistWorkflow === 'function'
      ? createDiscoverPlaylistWorkflow({
          state: popupState,
          bgmClient: BgmClient,
          doc: document,
          chromeApi: chrome,
          switchTab,
          showToast,
        })
      : null;

  const playersPanel =
    typeof createPlayersPanelWorkflow === 'function'
      ? createPlayersPanelWorkflow({
          state: popupState,
          bgmClient: BgmClient,
          doc: document,
          chromeApi: chrome,
          showToast,
        })
      : null;

  const importPanel =
    typeof createImportPanelWorkflow === 'function'
      ? createImportPanelWorkflow({
          state: popupState,
          bgmClient: BgmClient,
          doc: document,
          chromeApi: chrome,
          showToast,
        })
      : null;

  const bgaTableShare =
    typeof createBgaTableShareWorkflow === 'function'
      ? createBgaTableShareWorkflow({
          state: popupState,
          bgmClient: BgmClient,
          doc: document,
          chromeApi: chrome,
          switchTab,
          showToast,
        })
      : null;

  const shopExtraction = createShopExtractionWorkflow({
    state: popupState,
    bgmClient: BgmClient,
    doc: document,
    chromeApi: chrome,
    win: window,
    showToast,
  });

  const gameQuickSearch = createGameQuickSearchWorkflow({
    state: popupState,
    bgmClient: BgmClient,
    doc: document,
    chromeApi: chrome,
    switchTab,
  });

  dashboardMore.init();
  discoverPlaylist?.init();
  playersPanel?.init();
  importPanel?.init();
  bgaTableShare?.init();
  shopExtraction.init();
  gameQuickSearch.init();

  document.getElementById('bn-discover')?.addEventListener('click', () => {
    discoverPlaylist?.setOverlayView(null);
    switchTab('discover');
  });
  document.getElementById('bn-reco')?.addEventListener('click', () => {
    discoverPlaylist?.setOverlayView(null);
    discoverPlaylist?.openRecommendationsTab?.();
    switchTab('reco');
  });
  document.getElementById('bn-playlist')?.addEventListener('click', () => {
    discoverPlaylist?.setOverlayView(null);
    switchTab('playlist');
  });
  document.getElementById('bn-dashboard')?.addEventListener(
    'click',
    () => {
      discoverPlaylist?.setOverlayView(null);
      switchTab('dashboard');
    },
    true
  );
  document.getElementById('bn-extract')?.addEventListener(
    'click',
    () => {
      discoverPlaylist?.setOverlayView(null);
      switchTab('extract');
    },
    true
  );

  const navTabs = [...document.querySelectorAll('#bottom-nav .bn-item')];
  navTabs.forEach((btn, idx) => {
    btn.addEventListener('keydown', (e) => {
      globalThis.BgmPopupHelpers?.handleTablistKeydown?.(navTabs, idx, e, (nextIdx, nextBtn) => {
        nextBtn.click();
        nextBtn.focus();
      });
    });
  });

  if (discoverPlaylist) {
    document.getElementById('settings-btn')?.addEventListener(
      'click',
      (e) => {
        e.stopImmediatePropagation();
        discoverPlaylist.setOverlayView('settings');
        bgaTableShare?.render();
      },
      true
    );
    document.getElementById('user-avatar')?.addEventListener(
      'click',
      (e) => {
        e.stopImmediatePropagation();
        discoverPlaylist.setOverlayView('account');
        bgaTableShare?.render();
      },
      true
    );
    document.getElementById('settings-back-btn')?.addEventListener('click', () => {
      bgaTableShare?.render();
    });
    document.getElementById('account-back-btn')?.addEventListener('click', () => {
      bgaTableShare?.render();
    });
  }

  if (typeof createPlayImportController === 'function') {
    createPlayImportController({
      state: popupState,
      bgmClient: BgmClient,
    }).init();
  }

  await Promise.all([
    dashboardMore.checkAuth(),
    detectSiteContext({
      state: popupState,
      tabsApi: chrome.tabs,
      scriptingApi: chrome.scripting,
      runtimeApi: chrome.runtime,
    }),
  ]);

  // Open Import directly on BGA tabs (BGM-1551); otherwise Discover when signed in or Dashboard when signed out
  switchTab(resolveInitialPopupTab(popupState.getState()));

  await gameQuickSearch.applyPendingPopupSearch();
});
