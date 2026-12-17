/* global createPopupState, detectSiteContext, createShopExtractionWorkflow, createGameQuickSearchWorkflow, createDashboardMoreWorkflow */
// BGM Companion — Thin popup bootstrap & workflow wiring (BGM-1487).

function createTabSwitcher(doc = document) {
  return function switchTab(tabId) {
    doc.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
    doc.querySelectorAll('.bn-item').forEach((b) => b.classList.remove('active'));
    doc.getElementById(`tab-${tabId}`)?.classList.add('active');
    doc.getElementById(`bn-${tabId}`)?.classList.add('active');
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
  shopExtraction.init();
  gameQuickSearch.init();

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

  await gameQuickSearch.applyPendingPopupSearch();
});
