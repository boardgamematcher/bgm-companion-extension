// Shared game-title normalization & retail title cleaning adapter over ProfileEngine (BGM-1600).
// Loaded after src/lib/profile-engine.js in content scripts, service-worker, popup, and Jest.
(function (global) {
  const engine =
    global.ProfileEngine ||
    (typeof module !== 'undefined' && typeof module.require === 'function'
      ? module.require('./profile-engine.js')
      : null);

  const normalizeName = engine.normalizeName;
  function catalogSearchTitle(rawTitle, hostname = '', options = {}) {
    const cleaned = engine.cleanTitle(rawTitle, hostname, options);
    return cleaned ? cleaned.replace(/,\s*schnelles\s*$/i, '').trim() : null;
  }
  const buildCatalogTitleCandidates = engine.buildTitleVariants;

  const AMAZON_HOST_RE =
    /^(?:www\.)?amazon\.(?:com|fr|de|co\.uk|es|it|nl|se|pl|ca|com\.au|co\.jp|be|com\.be|at|com\.mx|com\.br|in|sg)$/i;

  function isAmazonDomain(domain) {
    return typeof domain === 'string' && AMAZON_HOST_RE.test(domain.trim());
  }

  function sanitizeMissTitle(rawTitle) {
    return String(rawTitle || '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 500);
  }

  function normalizeTitleVariants(rawVariants, max = 10) {
    if (!Array.isArray(rawVariants) || rawVariants.length === 0) return [];
    const seen = new Set();
    const out = [];
    for (const entry of rawVariants) {
      if (typeof entry !== 'string') continue;
      const val = entry.trim().slice(0, 500);
      if (!val || seen.has(val)) continue;
      seen.add(val);
      out.push(val);
      if (out.length >= max) break;
    }
    return out;
  }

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
  global.isAmazonDomain = isAmazonDomain;
  global.sanitizeMissTitle = sanitizeMissTitle;
  global.normalizeTitleVariants = normalizeTitleVariants;
  global.normalizeMatchScorePercent = normalizeMatchScorePercent;
  global.getMatchConfidence = getMatchConfidence;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      buildCatalogTitleCandidates,
      catalogSearchTitle,
      isAmazonDomain,
      normalizeName,
      normalizeTitleVariants,
      sanitizeMissTitle,
      normalizeMatchScorePercent,
      getMatchConfidence,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
