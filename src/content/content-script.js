// Content script for extracting games from webpages.
// Listener is only registered in the extension context (chrome.runtime exists),
// so the module can be required from Node tests without crashing.
function getProfileEngine() {
  if (typeof ProfileEngine !== 'undefined') return ProfileEngine;
  if (typeof module !== 'undefined' && typeof module.require === 'function') {
    return module.require('../lib/profile-engine.js');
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
  const engine = getProfileEngine();
  return engine ? engine.extractPage(document, window.location?.href || '', pattern).items : [];
}

function countGames(pattern) {
  const engine = getProfileEngine();
  return engine ? engine.countItems(document, window.location?.href || '', pattern) : 0;
}

function extractPageNames(pattern) {
  return extractGames(pattern).map((item) => item.name);
}

function extractFromNextData(pattern) {
  const cfg = pattern?.next_data;
  if (!cfg || !cfg.items_path) {
    console.error('Pattern data_source=next_data requires next_data.items_path');
    return [];
  }
  return extractGames({ ...pattern, data_source: 'next_data' });
}

// Export for Node.js/Jest tests (CommonJS)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    extractGames,
    extractFromNextData,
    countGames,
    extractPageNames,
  };
}
