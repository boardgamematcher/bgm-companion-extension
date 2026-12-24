// Shared game-title normalization & retail title cleaning adapter over ProfileEngine (BGM-1600).
// Loaded after src/lib/profile-engine.js in content scripts, service-worker, popup, and Jest.
(function (global) {
  const engine =
    global.ProfileEngine ||
    (typeof module !== 'undefined' && typeof module.require === 'function'
      ? module.require('./profile-engine.js')
      : null);

  const normalizeName = engine.normalizeName;
  const catalogSearchTitle = engine.cleanTitle;
  const buildCatalogTitleCandidates = engine.buildTitleVariants;

  global.normalizeName = normalizeName;
  global.catalogSearchTitle = catalogSearchTitle;
  global.buildCatalogTitleCandidates = buildCatalogTitleCandidates;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      buildCatalogTitleCandidates,
      catalogSearchTitle,
      normalizeName,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
