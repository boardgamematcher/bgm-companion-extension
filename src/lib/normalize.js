// Shared game-title normalization for wishlist matching.
// Used by wishlist-badge.js and catalog-badges.js (content scripts) and popup.js.
function normalizeName(name) {
  if (typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Retailer product types that fuzzy search can confuse with the underlying game.
const RETAIL_ACCESSORY_RE =
  /\b(?:sleeves?|protege[ -]cartes?|boosters?|deck box|playmat|tapis de jeu|boite de rangement|(?:insert|rangement) (?:[\w-]+ )?compatible|rangement pour boite|supply set|trial deck|starter deck|deck de demarrage|figurine pop)\b/;
const RETAIL_NON_GAME_RE = /^(?:puzzles?|livres?)\b|\b\d+\s*(?:pieces|pcs)\b/;
const TCG_CARD_CODE_RE = /^[a-z0-9]+\/[a-z0-9]+-[a-z]*\d+[a-z]*\b/;

function catalogSearchTitle(title, hostname) {
  const name = /(?:^|\.)parkage\.com$/i.test(hostname)
    ? title
        .replace(
          /\s+(?:[-–—]\s*|[[(]\s*)?(?:en stock|rupture de stock|precommande|précommande|hors stock)[)\]]?$/i,
          ''
        )
        .replace(/^PKGamePack\s+(.+?)(?:\s+\(jeux?\b[^()]*\))?$/i, '$1')
        .trim()
    : title;
  const folded = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (
    RETAIL_ACCESSORY_RE.test(folded) ||
    RETAIL_NON_GAME_RE.test(folded) ||
    TCG_CARD_CODE_RE.test(folded)
  ) {
    return null;
  }
  return name;
}

// BGM's title search is fuzzy: it returns *something* for almost any query
// (accessories, sleeves, ...). Decide whether the top result really is the
// retailer's product, from the shared distinctive words of the two titles.
const TITLE_STOPWORDS = new Set(
  (
    'the and for with les des une aux pour par sur dans avec jeu jeux game games de du la le un et ' +
    'en of to sleeves sleeve standard booster display classeur puzzle cartes carte promo box set ' +
    'ans joueurs joueur players'
  ).split(' ')
);

function titleTokens(title) {
  return String(title || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length >= 3 && !TITLE_STOPWORDS.has(t));
}

function isConfidentTitleMatch(retailerTitle, gameName) {
  const a = titleTokens(retailerTitle);
  const b = titleTokens(gameName);
  if (!a.length || !b.length) return false;
  const inB = new Set(b);
  const shared = a.filter((t) => inB.has(t));
  if (shared.length >= 2) return true;
  // Everything distinctive in the shorter title appears in the longer one
  const [shorter, longer] = a.length <= b.length ? [a, new Set(b)] : [b, new Set(a)];
  if (shorter.every((t) => longer.has(t))) return true;
  // A single shared word counts only when it leads both titles (a series name)
  return shared.length === 1 && a[0] === b[0] && a[0].length >= 5;
}

// Strength of a retailer title's match with a search result: how many
// distinctive words it shares with the top result (its canonical `name` or the
// API's `matched_name` alternate title) or, failing that, with the other
// results (0 = no confident match).
function candidateNamesForGame(gameOrName) {
  if (gameOrName && typeof gameOrName === 'object') {
    return [gameOrName.name, gameOrName.matched_name].filter(
      (n) => typeof n === 'string' && n.length > 0
    );
  }
  return typeof gameOrName === 'string' && gameOrName.length > 0 ? [gameOrName] : [];
}

function titleMatchScore(retailerTitle, gameOrName, related = []) {
  const a = titleTokens(retailerTitle);
  let best = 0;
  for (const name of [...candidateNamesForGame(gameOrName), ...related]) {
    if (!isConfidentTitleMatch(retailerTitle, name)) continue;
    const inName = new Set(titleTokens(name));
    best = Math.max(best, a.filter((t) => inName.has(t)).length, 1);
  }
  return best;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { catalogSearchTitle, normalizeName, isConfidentTitleMatch, titleMatchScore };
}
