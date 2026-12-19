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
const RETAIL_CASES_AND_COMPONENTS_RE =
  /\b(?:accessory pack|deck case|deluxe upgrade|dice (?:trays?|cups?|towers?|sets?)|token (?:silos?|trays?|box(?:es)?)|board game (?:backpack|shoulder bag|organizer)|spielmatten?|kartenhullen|sortier(?:kasten|einsatz)|aufbewahrungsbox|ersatz(?:block|teile)|stickerpack|wurfel(?:turm|tablett|becher))\b/;
const RETAIL_NON_GAME_RE = /^(?:puzzles?|livres?)\b|\b\d+\s*(?:pieces|pcs)\b/;
const TCG_CARD_CODE_RE = /^[a-z0-9]+\/[a-z0-9]+-[a-z]*\d+[a-z]*\b/;

function catalogSearchTitle(title, hostname) {
  const product = title.replace(/\s+\(eco[- ]sleeve\)$/i, '');
  const name = /(?:^|\.)parkage\.com$/i.test(hostname)
    ? product
        .replace(
          /\s+(?:[-–—]\s*|[[(]\s*)?(?:en stock|rupture de stock|precommande|précommande|hors stock|retour pr[ée]vu en [\p{L}]+ \d{4})[)\]]?$/iu,
          ''
        )
        .replace(/^PKGamePack\s+(.+?)(?:\s+\(jeux?\b[^()]*\))?$/i, '$1')
        .trim()
    : product;
  const folded = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (
    RETAIL_ACCESSORY_RE.test(folded) ||
    RETAIL_CASES_AND_COMPONENTS_RE.test(folded) ||
    RETAIL_NON_GAME_RE.test(folded) ||
    TCG_CARD_CODE_RE.test(folded)
  ) {
    return null;
  }
  return name;
}

const CATALOG_PUBLISHER_RE =
  /^(?:Official\s+)?(?:Blackrock Games|Blue Orange|Mattel Games|Kosmos|Jumbo Spiele(?: Original)?|Schmidt Spiele(?:\s+\d{4,})?|CGE|Czech Games Edition|Asmodee|CMYK|Hasbro (?:Gaming|Games)|Ravensburger(?:\s+(?:Gesellschaftsspiel|Brettspiel|Kartenspiel))?(?:\s+\d{4,})?)(?:\s*[,|:]\s*|\s*[-–—]\s+|\s+)/i;
const CATALOG_NOTE_RE =
  /\s+(?:[-–—|]\s*|[[(]\s*)?(?:en stock|rupture de stock|pr[ée]commande|hors stock|pre[- ]?order|see price in cart|deutsche version|version fran[çc]aise|version anglaise|english version|german edition)[)\]]?$|\s+[[(](?:fr|en|de|vf|vo|englisch|deutsch|fran[çc]ais)[)\]]$/i;
const CATALOG_MARKETING_RE =
  /\s*(?:[,;]|\s[-–—|])\s*(?:(?:board games?|party games?|family games?|familienspiel|gesellschaftsspiel|brettspiel|kartenspiel|partyspiel|w[uü]rfelspiel|silvesterspiel|schnelles partyspiel|digital die)\b|(?:award[- ]winning|preisgekr[oö]nt\p{L}*|(?:nomm[ée]|recommand[ée]) (?:à l['’]|au\s+)\p{L}+|spiel des jahres|d[eè]s \d+ ans|a mind reading|vibrant color guessing)\b).*$/iu;
const CATALOG_GAME_DESCRIPTOR_RE =
  /(?:\s+|\s*,\s*)(?:(?:classic )?board game|game(?=\s*\|)|(?:interaktives quizshow-)?brettspiel|karten-?spiel|w[uü]rfelspiel|strategiespiel|gesellschaftsspiel)(?=\s*(?:$|[,;|]|\([^)]*\)\s*(?:$|[-–—,;|])|[-–—]\s|for\b|f[uü]r\b|ages?\b|ab\b|aus der\b|in (?:der|einer|dose)\b|mit\b|\d+\b|:\s*(?:#\d+|award[- ]winning|gleich gedacht)\b)).*$/i;
const CATALOG_PLAYERS_RE =
  /(?:\s*[,;|]\s*|\s+)(?:(?:for|f[uü]r|pour)\s+)?\d+(?:\s*(?:[-–—]|to|bis|[àa])\s*\d+)?\+?\s+(?:players?|spieler|joueurs?)\s*$/i;

function stripCatalogNotes(title) {
  let cleaned = title;
  while (CATALOG_NOTE_RE.test(cleaned)) cleaned = cleaned.replace(CATALOG_NOTE_RE, '').trim();
  return cleaned;
}

function buildCatalogTitleCandidates(title) {
  const withoutNotes = stripCatalogNotes(title);
  const withoutPublisher = withoutNotes.replace(CATALOG_PUBLISHER_RE, '').trim();
  const withoutMarketing = withoutPublisher
    .replace(/[™®]/g, '')
    .replace(CATALOG_MARKETING_RE, '')
    .replace(CATALOG_GAME_DESCRIPTOR_RE, '')
    .replace(/[,;]\s*ab \d+ jahren?\b.*$/i, '')
    .replace(CATALOG_PLAYERS_RE, '')
    .replace(/^(.+?) Game$/i, /^Official Hasbro Games\b/i.test(withoutNotes) ? '$1' : '$&')
    .trim();
  // An expansion needs a distinctive subtitle before we discard its product type.
  const withoutExpansion = /\S\s*[：:]\s+\S|\S\s+[-–—|]\s+\S/.test(withoutMarketing)
    ? withoutMarketing.replace(/(?:\s+[-–—|])?\s+(?:expansion|erweiterung)\s*$/i, '').trim()
    : withoutMarketing;
  const candidates = [title, withoutPublisher, withoutMarketing, withoutExpansion];
  return [...new Set(candidates.filter(Boolean))];
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { buildCatalogTitleCandidates, catalogSearchTitle, normalizeName };
}
