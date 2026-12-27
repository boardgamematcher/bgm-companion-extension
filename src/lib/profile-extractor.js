// Unified shop profile extractor adapter over shared ProfileEngine (BGM-1483, BGM-1600).
// Loaded via manifest.json / chrome.scripting.executeScript after src/lib/profile-engine.js,
// and via CommonJS require() in Jest unit tests.
(function (global) {
  if (global.ProfileExtractor) {
    if (typeof module !== 'undefined' && module.exports) {
      module.exports = global.ProfileExtractor;
    }
    return;
  }

  const engine =
    global.ProfileEngine ||
    (typeof module !== 'undefined' && typeof module.require === 'function'
      ? module.require('./profile-engine.js')
      : null);

  function extractShopItems(rootDoc, profile, options = {}) {
    if (!engine || !rootDoc || !profile) return [];
    return engine.extractPage(rootDoc, rootDoc.location?.href || '', profile, options).items;
  }

  function extractPageNames(rootDoc, profile) {
    return extractShopItems(rootDoc, profile).map((item) => item.name);
  }

  function countShopItems(rootDoc, profile) {
    if (!engine || !rootDoc || !profile) return 0;
    return engine.countItems(rootDoc, rootDoc.location?.href || '', profile);
  }

  const ProfileExtractor = {
    normalizeGtin14: engine.normalizeGtin14,
    normalizeGtinsList: engine.normalizeGtinsList,
    extractExternalId: engine.extractExternalId,
    extractGtinFromUrl: engine.extractGtinFromUrl,
    extractGtinsFromDoc: engine.extractGtinsFromDoc,
    extractGtinFromDoc: engine.extractGtinFromDoc,
    collectPrimaryProductJsonLd: engine.collectPrimaryProductJsonLd,
    collectSingleProductJsonLd: engine.collectSingleProductJsonLd,
    extractDesignerFromDoc: engine.extractDesignerFromDoc,
    extractPublisherFromDoc: engine.extractPublisherFromDoc,
    extractSkuFromDoc: engine.extractSkuFromDoc,
    extractPlayerRangeFromDoc: engine.extractPlayerRangeFromDoc,
    extractJsonLdTitle: engine.extractJsonLdTitle,
    detectIsExpansion: engine.detectIsExpansion,
    philibertProduct: engine.philibertProduct,
    walkPath: engine.walkPath,
    findReactReduxState: engine.findReactReduxState,
    cleanGameTitle: engine.cleanGameTitle,
    extractShopItems,
    extractPageNames,
    countShopItems,
  };

  global.ProfileExtractor = ProfileExtractor;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ProfileExtractor;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
