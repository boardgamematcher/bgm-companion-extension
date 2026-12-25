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

  function normalizeMatchScorePercent(rawScore) {
    if (rawScore === null || rawScore === undefined || rawScore === '') return null;
    const num = Number(rawScore);
    if (!Number.isFinite(num) || num < 0) return null;
    if (num > 0 && num < 1) return Math.round(num * 100);
    return Math.min(100, Math.round(num));
  }

  function getMatchConfidence(match) {
    return match?.confidence ?? match?.taste_similarity?.confidence ?? null;
  }

  global.normalizeName = normalizeName;
  global.catalogSearchTitle = catalogSearchTitle;
  global.buildCatalogTitleCandidates = buildCatalogTitleCandidates;
  global.normalizeMatchScorePercent = normalizeMatchScorePercent;
  global.getMatchConfidence = getMatchConfidence;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      buildCatalogTitleCandidates,
      catalogSearchTitle,
      normalizeName,
      normalizeMatchScorePercent,
      getMatchConfidence,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
