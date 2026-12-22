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
  /\b(?:sleeves?|protege[ -]cartes?|boosters?|deck box|play[ -]?mat|acrylic standees pack|premium first player token|tapis de jeu|boite de rangement|(?:insert|rangement) (?:[\w-]+ )?compatible|rangement pour boite|supply set|trial deck|starter deck|deck de demarrage|figurine pop)\b/;
const RETAIL_CASES_AND_COMPONENTS_RE =
  /\b(?:accessory pack|deck case|deluxe upgrade|dice (?:trays?|cups?|towers?|sets?)|token (?:silos?|trays?|box(?:es)?)|board game (?:backpack|shoulder bag|organizer)|spielmatten?|kartenhullen|sortier(?:kasten|einsatz)|aufbewahrungsbox|ersatz(?:block|teile)|stickerpack|wurfel(?:turm|tablett|becher))\b/;
const RETAIL_PL_IT_TCG_ACCESSORY_RE =
  /\b(?:koszulki (?:na karty|ochronne)|wyprask[ai]|insert (?:do |dla |kompatybiln\w*)|organizer do gry|segregator(?:y)? na karty|pude[lł]k[oa] na karty|mata do gry|zestaw kosci|kosci do gry|(?:znaczniki|zetony) akrylowe|bustine (?:protettive|(?:per )?carte)|inserto (?:per |compatibile)|tappetino (?:da gioco|neoprene)|portamazzo|portadadi|raccoglitore (?:per )?carte|set di dadi|(?:torre|vassoio) lanciadadi|segnalini (?:in legno|acrilici)|elite trainer box|pokebox|tripack|coffret dresseur|deck de structure|structure deck|carte a l[' ]unite|single cards?)\b/;
const RETAIL_NON_GAME_RE = /^(?:puzzles?|livres?)\b|\b\d+\s*(?:pieces|pcs)\b/;
const TCG_CARD_CODE_RE = /^[a-z0-9]+\/[a-z0-9]+-[a-z]*\d+[a-z]*\b/;

// Amazon titles often start with an imprint and a retailer model number.
// Check the full product for accessories first, before dropping sales copy.
const AMAZON_FR_ACCESSORY_RE =
  /\b(?:tapis (?:multijeux|(?:de )?jeux?|de cartes)|bloc de score|porte[ -]cartes a jouer|accessoires? (?:de jeux?|et protection|et fournitures)|sac (?:a dos )?jeux? de societe|kit de jeu de societe|rehausseur de cartes|plateau de cartes a jouer|etui a des|des? vierges?|jetons numerotes|pochettes zippees|distributeur de cartes|support a cartes|pions dada)\b/;
const AMAZON_ACCESSORY_RE =
  /\b(?:pochettes? de protection|play[ -]mats?|cartes? de remplacement|accessoires? pour|housses? de rangement|metal coins upgrade pack|puzzle (?:board|table)|(?:mahjong|battle|chipping) mat|token (?:keep|holder)|card (?:shuffler|tray|storage box)|board game (?:carrying bag|bag|storage bowls)|t-shirt|spielkartenstander|(?:spiel)?kartenhalter|brettspiel (?:rucksack|zubehor)|brettspielbander|brettspielmarken|puzzle sortier\w*|wurfel(?:matte|bretter|teller)|spielfiguren fur brettspiele|metallmunzen fur brettspiele|ratselbuch|spielbuch)\b/;
const AMAZON_IMPRINT_RE =
  /^(?:Catch Up Games|Lucky Egg|Unstable Games|Educational Insights|Stonemaier Games|USAopoly|Spin Master Games|Dynamite Games|Big Potato|ATM Gaming|ThinkFun|Hasbro(?!\s+(?:Gaming|Games)\b)|Jumbo(?!\s+Spiele\b)|Gigamic|Iello|Days of Wonder|Repos Production|Libellud|Space Cowboys|Game Factory|Piatnik|Pegasus Spiele|NSV)(?:\s*[-–—|:,]\s*|\s+)(?:\d{4,}[a-z]?(?:\s*[-–—|:]\s*|\s+))?/i;
const AMAZON_BLURB_RE =
  /(?:\s*[,;|]\s*|\s+[-–—]\s+|\s+I\s+)(?:version fran[çc]aise\s*\||jeu(?:x)? (?:de soci[ée]t[ée]|de cartes|de plateau|de strat[ée]gie|de dessin|[àa] identit[ée] secr[èe]te|d['’]ambiance)|[àa] partir de \d+ ans|nominiert zum spiel des jahres|familien quizspiel|aktionsspiel|der spieleklassiker|das (?:\p{L}+ )?(?:partyspiel|familienspiel|kartenspiel|strategiespiel)|a trivia game)(?!\p{L})/iu;
const AMAZON_GAME_TYPE_RE =
  /\s+(?:(?:party classic |classic |party |(?:mosaic tile-placement )?strategy )?board game|(?:fast family )?card game|kinderspiel|ratespiel|rasantes kartenspiel|jeu de cartes (?:science-fiction|tactique)|jeu de soci[ée]t[ée])(?=\s*(?:$|[,;|]|for\b|f[uü]r\b|pour\b|avec\b|with classic characters\b|family and kids\b|\d+\s*[-–]\s*\d+\s+joueurs\b))/i;

function cleanAmazonTitle(name) {
  const title = name
    .replace(AMAZON_IMPRINT_RE, '')
    .replace(/\s+by\s+\p{Lu}\p{L}+\s+\p{Lu}\p{L}+$/u, '')
    .replace(/\s+spiel(?=,\s*partyspiel\b)/i, '')
    .replace(/\s+I\s+kompetitives kommunikations-spiel$/i, '')
    .replace(/,\s*c-rahmenlos$/i, '')
    .replace(/\s+[-–—]\s+(?:Kosmos|Unexpected Games)(?=$|\s+[-–—]\s+jeu de )/i, '');
  const suffix = title.search(AMAZON_BLURB_RE);
  const type = title.search(AMAZON_GAME_TYPE_RE);
  const cut = Math.min(...[suffix, type].filter((i) => i > 0));
  if (!Number.isFinite(cut)) return title;
  // A product type may precede the actual expansion or a named edition.
  if (
    /(?<!\p{L})(?:expansion|extension|erweiterung|[ée]dition|ausgabe|deluxe|collector|bundle|pack)\b/iu.test(
      title.slice(cut)
    )
  )
    return title;
  return title
    .slice(0, cut)
    .replace(/\s+[-–—:|]$/, '')
    .trim();
}

function catalogSearchTitle(title, hostname) {
  const product = title.replace(/\s+\(eco[- ]sleeve\)$/i, '');
  const name = /(?:^|\.)parkage\.com$/i.test(hostname)
    ? product
        .replace(
          /\s+(?:[-–—]\s*|[[(]\s*)?(?:en stock|rupture de stock|precommande|précommande|hors stock|retour pr[ée]vu en [\p{L}]+ \d{4})[)\]]?$/iu,
          ''
        )
        .replace(/\s+[-–—]\s+nomm[ée] pour l['’]as d['’]or(?: expert)? \d{4}$/i, '')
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
    RETAIL_PL_IT_TCG_ACCESSORY_RE.test(folded) ||
    RETAIL_NON_GAME_RE.test(folded) ||
    TCG_CARD_CODE_RE.test(folded)
  ) {
    return null;
  }
  if (
    /^(?:www\.)?amazon\.(?:com|fr|de|co\.uk|es|it|nl|se|pl|ca|com\.au|co\.jp|be|at|com\.mx|com\.br)$/i.test(
      hostname
    )
  ) {
    if (AMAZON_ACCESSORY_RE.test(folded) || AMAZON_FR_ACCESSORY_RE.test(folded)) return null;
    return cleanAmazonTitle(name);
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
