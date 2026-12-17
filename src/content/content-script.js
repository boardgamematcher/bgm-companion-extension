// Content script for extracting games from webpages.
// Listener is only registered in the extension context (chrome.runtime exists),
// so the module can be required from Node tests without crashing.
function getProfileExtractor() {
  if (typeof ProfileExtractor !== 'undefined') return ProfileExtractor;
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    return module.require('../lib/profile-extractor.js');
  }
  return null;
}

if (
  typeof chrome !== 'undefined' &&
  chrome.runtime &&
  chrome.runtime.onMessage &&
  !globalThis.__bgmContentScriptReady
) {
  globalThis.__bgmContentScriptReady = true;
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'extractGames') {
      const games = extractGames(message.pattern);
      sendResponse({
        success: true,
        games: games,
        count: games.length,
      });
      return false;
    }

    if (message.action === 'countGames') {
      const count = countGames(message.pattern);
      sendResponse({
        success: true,
        count: count,
      });
      return false;
    }

    if (message.action === 'extractPageNames') {
      const names = extractPageNames(message.pattern);
      sendResponse({
        success: true,
        names: names,
      });
      return false;
    }

    if (message.action === 'getCurrentDomain') {
      sendResponse({ domain: window.location.hostname });
      return false;
    }
  });
}

function extractGames(pattern) {
  if (!pattern) {
    console.error('Invalid pattern:', pattern);
    return [];
  }
  const extractor = getProfileExtractor();
  return extractor ? extractor.extractShopItems(document, pattern) : [];
}

function countGames(pattern) {
  const extractor = getProfileExtractor();
  return extractor ? extractor.countShopItems(document, pattern) : 0;
}

function extractPageNames(pattern) {
  const extractor = getProfileExtractor();
  return extractor ? extractor.extractPageNames(document, pattern) : [];
}

function extractFromNextData(pattern) {
  const cfg = pattern?.next_data;
  if (!cfg || !cfg.items_path) {
    console.error('Pattern data_source=next_data requires next_data.items_path');
    return [];
  }
  const extractor = getProfileExtractor();
  return extractor
    ? extractor.extractShopItems(document, { ...pattern, data_source: 'next_data' })
    : [];
}

function getByPath(obj, path) {
  const extractor = getProfileExtractor();
  return extractor ? extractor.walkPath(obj, path) : undefined;
}

function formatPrice(value, currency) {
  if (value == null || value === '') return null;
  return currency ? `${value} ${currency}` : String(value);
}

function cleanName(name, cleanup) {
  const extractor = getProfileExtractor();
  return extractor ? extractor.cleanGameTitle(name, cleanup) : name;
}

function getReactReduxState() {
  const extractor = getProfileExtractor();
  return extractor ? extractor.findReactReduxState(document) : null;
}

// Export for Node.js/Jest tests (CommonJS)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    extractGames,
    extractFromNextData,
    countGames,
    extractPageNames,
    getByPath,
    formatPrice,
    cleanName,
    getReactReduxState,
  };
}
