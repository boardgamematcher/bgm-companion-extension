// BGM Catalog Badges — injects a BGM info badge on each game image of a
// catalog/listing page, showing game details on hover.
//  - Veepee (and Privalia): every image listed in __NEXT_DATA__.
//  - Profiles with `catalog_badges: true` (e.g. Parkage, Philibert): each card
//    (card_selector + image_selector, title from selector) whose title is a
//    game known to BoardGameMatcher.

(async function bgmCatalogBadges() {
  if (typeof chrome === 'undefined' || !chrome.runtime) return;
  await BgmClient.getBaseUrl().catch(() => {});

  // Get the matched pattern (for name cleanup config)
  let pattern;
  try {
    const res = await chrome.runtime.sendMessage({
      action: 'checkSiteSupport',
      domain: location.hostname,
      url: location.href,
    });
    if (res?.supported) pattern = res.pattern;
  } catch {
    return;
  }

  // Veepee's product page is outside the catalog profile
  if (isVeepeeHost()) watchVeepeeProductPage();
  if (!pattern) return;

  if (
    pattern?.catalog_badges &&
    pattern.card_selector &&
    pattern.selector &&
    pattern.image_selector
  ) {
    injectBadges(() => readDomGames(pattern));
    return;
  }

  if (!isVeepeeCatalog() || pattern?.data_source !== 'next_data') return;

  // __NEXT_DATA__ may not yet contain catalog items on SPA navigation; retry once
  let games = readNextDataGames(pattern);
  if (!games.length) {
    await new Promise((r) => setTimeout(r, 1500));
    games = readNextDataGames(pattern);
    if (!games.length) return;
  }

  injectNextDataBadges(games);
})();

// ── Helpers ────────────────────────────────────────────────────────────────

function isVeepeeHost() {
  return /veepee\.|privalia\.com/.test(location.hostname);
}

function isVeepeeCatalog() {
  return isVeepeeHost() && /\/catalog\//.test(location.pathname);
}

function isVeepeeProductPage() {
  return isVeepeeHost() && /\/product\/\d+\/\d+/.test(location.pathname);
}

function getPath(obj, path) {
  if (!path || obj == null) return undefined;
  for (const part of path.split('.')) {
    const m = part.match(/^([^[\]]+)((?:\[\d+\])*)$/);
    if (!m) return undefined;
    obj = obj[m[1]];
    if (obj == null) return undefined;
    for (const idx of m[2].match(/\d+/g) || []) {
      if (!Array.isArray(obj)) return undefined;
      obj = obj[parseInt(idx, 10)];
    }
  }
  return obj;
}

function buildCleanupFn(cfg) {
  if (!cfg) return (s) => s;
  const pre = cfg.strip_prefix_pattern ? new RegExp(cfg.strip_prefix_pattern) : null;
  const suf = cfg.strip_suffix_pattern ? new RegExp(cfg.strip_suffix_pattern) : null;
  return (name) => {
    if (typeof name !== 'string') return name;
    if (suf) name = name.replace(suf, '');
    if (pre) name = name.replace(pre, '');
    return name.trim();
  };
}

// Walk the React fiber tree to find the live Redux store state.
// Mirrors the same logic in content-script.js for SPA navigation.
function findReduxState() {
  const root = document.getElementById('__next');
  if (!root) return null;
  const key = Object.keys(root).find(
    (k) => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance')
  );
  if (!key) return null;
  let fiber = root[key];
  for (let i = 0; fiber && i < 200; i++, fiber = fiber.return) {
    const store =
      fiber.memoizedProps?.store ||
      fiber.pendingProps?.store ||
      fiber.memoizedProps?.value?.store ||
      fiber.pendingProps?.value?.store;
    if (store && typeof store.getState === 'function') return store.getState();
  }
  return null;
}

// Name and blurb of the current sale (Veepee: initialState.Sale.result), e.g.
// "Jeux de sociète et puzzles". Prefers the live Redux store over __NEXT_DATA__
// because Next.js leaves __NEXT_DATA__ frozen on client-side SPA navigation.
function readSaleText() {
  const path = 'props.initialState.Sale.result';
  let sale;
  const redux = findReduxState();
  if (redux) sale = getPath({ props: { initialState: redux } }, path);
  if (!sale) {
    try {
      sale = getPath(JSON.parse(document.getElementById('__NEXT_DATA__')?.textContent || ''), path);
    } catch {
      // ignore malformed __NEXT_DATA__
    }
  }
  return [sale?.name, sale?.brandInfo].filter((t) => typeof t === 'string').join(' ');
}

// Board-game sale keywords (FR/EN/DE/ES/IT/NL, including Veepee's "sociète" typo)
// and major board-game publishers commonly featured in Veepee flash sales.
// Uses explicit board-game phrases rather than bare "jeu"/"jeux"/"spiel" so
// fashion or beauty copy ("un jeu de matières", "jeu concours") never matches.
const VEEPEE_PUBLISHERS =
  'asmodee|gigamic|iello|blackrock\\s+games|matagot|libellud|repos\\s+production|space\\s+cowboys|days\\s+of\\s+wonder|ravensburger|kosmos|smartgames|blue\\s+orange|cocktail\\s+games|catch\\s+up\\s+games|dujardin|bioviva|hasbro\\s+gaming|haba|pegasus\\s+spiele|schmidt\\s+spiele|stonemaier|czech\\s+games|z-man\\s+games|fantasy\\s+flight|cmon|devir';

const VEEPEE_GAME_SALE_RE = new RegExp(
  `\\b(?:jeux?\\s+de\\s+(?:soci[eéè]t[eé]?|cartes?|plateau|strat[eé]gie|r[oô]le(?:s)?|famille|ambiance|r[eé]flexion|construction)|jeux\\s+(?:et|&)\\s+jouets|soci[eéè]t[eé]|puzzles?|board\\s*games?|card\\s*games?|tabletop|brettspiel(?:e)?|gesellschaftsspiel(?:e)?|kartenspiel(?:e)?|familienspiel(?:e)?|kinderspiel(?:e)?|juegos?\\s+de\\s+mesa|giochi\\s+da\\s+tavolo|gioco\\s+da\\s+tavolo|bordspel(?:len)?|${VEEPEE_PUBLISHERS})\\b`,
  'i'
);

// Stricter item-level markers used when sale metadata is absent (e.g. direct
// product-page loads or brand-only sales). Avoids matching generic words like
// "game" on apparel or accessories.
const VEEPEE_GAME_ITEM_RE = new RegExp(
  `(?:\\b(?:jeu(?:x)?\\s+de\\s+(?:soci[eéè]t[eé]?|cartes?|plateau|strat[eé]gie|r[oô]le(?:s)?)|board\\s*game|card\\s*game|brettspiel|gesellschaftsspiel|juego\\s+de\\s+mesa|gioco\\s+da\\s+tavolo|${VEEPEE_PUBLISHERS})\\b|\\b\\d+(?:\\s*(?:[àa–-]|to|bis)\\s*(?:plus\\s+de\\s+)?\\d+)?\\s*(?:joueurs?|players?|spieler|jugadores?|giocatori)\\b|jusqu'[àa]\\s*\\d+\\s*joueurs?)`,
  'i'
);

function isVeepeeBoardGameSale(rawNames = []) {
  const saleContext = `${readSaleText()} ${document.title || ''}`.trim();
  if (saleContext && VEEPEE_GAME_SALE_RE.test(saleContext)) return true;
  if (!rawNames.length) return false;
  const matched = rawNames.filter((n) => VEEPEE_GAME_ITEM_RE.test(n)).length;
  const minMatches = Math.min(2, rawNames.length);
  return matched >= minMatches && matched / rawNames.length >= 0.3;
}

function isVeepeeBoardGameProduct(title) {
  const saleText = readSaleText();
  if (saleText && VEEPEE_GAME_SALE_RE.test(saleText)) return true;
  const productContext = `${title || ''} ${document.title || ''}`.trim();
  return Boolean(productContext && VEEPEE_GAME_ITEM_RE.test(productContext));
}

function readNextDataGames(pattern) {
  const script = document.getElementById('__NEXT_DATA__');
  if (!script) return [];
  let data;
  try {
    data = JSON.parse(script.textContent || '');
  } catch {
    return [];
  }

  const ITEMS_PATH = 'props.initialState.CatalogItems.result.items';
  let items = getPath(data, ITEMS_PATH);

  if (!Array.isArray(items)) {
    const redux = findReduxState();
    if (redux) items = getPath({ props: { initialState: redux } }, ITEMS_PATH);
  }
  if (!Array.isArray(items)) return [];

  const cleanup = buildCleanupFn(pattern?.next_data?.name_cleanup);
  const seen = new Set();
  const results = [];

  for (const item of items) {
    const rawName = getPath(item, 'name');
    if (!rawName) continue;
    const name = cleanup(rawName);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    results.push({ name, rawName, imageUrl: getPath(item, 'medias[0].url') || null });
  }

  return results;
}

// Cards on the page as { img, name, game }, from the profile's selectors. Only
// games BGM knows about are returned (title lookups are cached per page).
const knownTitles = new Map();

async function readDomGames(pattern) {
  const cleanup = buildCleanupFn(pattern.name_cleanup);
  const targets = [];
  for (const card of document.querySelectorAll(pattern.card_selector)) {
    // Some shops (Ludiprix) put the cover in the cell before the card
    const imgRoot = pattern.image_in_previous_sibling ? card.previousElementSibling : card;
    const img = imgRoot?.querySelector(pattern.image_selector);
    const name = cleanup(card.querySelector(pattern.selector)?.textContent.trim() || '');
    if (img && name) targets.push({ img, name });
  }
  await lookupKnownGames(targets.map((t) => t.name));
  return targets
    .filter((t) => knownTitles.get(t.name))
    .map((t) => ({ ...t, game: knownTitles.get(t.name) }));
}

// Shorter title that found the game, when the retailer's full title did not
const searchTitles = new Map();

// Resolve titles to BGM games (cached in knownTitles: game, or null when
// BGM doesn't know the title / the match isn't confident).
async function lookupKnownGames(names) {
  const unchecked = [...new Set(names)].filter((n) => !knownTitles.has(n));
  if (!unchecked.length) return;
  const found = await findMatches(unchecked);
  if (!found) return;
  const scores = new Map();
  for (const name of unchecked) {
    const m = found.get(name);
    const score = m ? titleMatchScore(name, m.game.name, m.related) : 0;
    scores.set(name, score);
    knownTitles.set(name, score ? m.game : null);
  }

  // A title often leads with the publisher ("Blackrock Games - Enquêtes Express
  // - dès 10 ans"), which BGM's search then follows. Unless the full title is
  // already a solid match, also search what follows its first " - " and keep
  // whichever title shares more words with its result.
  const tails = new Map(
    unchecked
      .filter((n) => scores.get(n) < 2 && n.includes(' - '))
      .map((n) => [n, n.slice(n.indexOf(' - ') + 3)])
  );
  if (!tails.size) return;
  const foundTails = await findMatches([...new Set(tails.values())]);
  if (!foundTails) return;
  for (const [name, tail] of tails) {
    const m = foundTails.get(tail);
    if (m && titleMatchScore(tail, m.game.name, m.related) > scores.get(name)) {
      knownTitles.set(name, m.game);
      searchTitles.set(name, tail);
    }
  }
}

// Title -> { game, related } for a batch of titles, or null when the lookup failed.
async function findMatches(titles) {
  try {
    const res = await chrome.runtime.sendMessage({ action: 'findKnownGames', titles });
    return new Map((res?.matches || []).map((m) => [m.title, m]));
  } catch {
    return null;
  }
}

// Normalize an image URL to a stable key for matching.
// Handles Next.js image optimizer: /_next/image?url=ENCODED
function normalizeImgUrl(rawUrl) {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl, location.href);
    if (u.pathname === '/_next/image' && u.searchParams.has('url')) {
      try {
        return new URL(u.searchParams.get('url')).pathname;
      } catch {
        return u.searchParams.get('url');
      }
    }
    return u.pathname;
  } catch {
    return rawUrl;
  }
}

function getImgSrc(img) {
  return (
    img.src ||
    img.getAttribute('data-src') ||
    img.getAttribute('data-lazy-src') ||
    (img.getAttribute('srcset') || '').split(',')[0].trim().split(/\s+/)[0] ||
    ''
  );
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Rating helpers ─────────────────────────────────────────────────────────

function normBgg(r) {
  return r > 5 ? r / 2 : r;
}

// BGM-1231: soft Bayesian display_rating. Returns null when absent.
function pickDisplayRating(game) {
  if (!game) return null;
  const raw = game.display_rating ?? null;
  return raw == null ? null : normBgg(Number(raw));
}

// Compact vote-count formatter: 12,345 → "12K", 1,234,000 → "1.2M",
// < 10,000 → locale-grouped integer; empty when there are no votes.
function formatVotes(n) {
  if (n == null) return '';
  const c = Number(n);
  if (!Number.isFinite(c) || c <= 0) return '';
  if (c >= 1_000_000) return `${(c / 1_000_000).toFixed(1)}M`;
  if (c >= 10_000) return `${Math.round(c / 1000)}K`;
  return c.toLocaleString();
}

function ratingPct(r) {
  return Math.round(Math.min(5, Math.max(0, r)) * 20);
}
const TIERS = [
  [4.0, 'Outstanding'],
  [3.75, 'Excellent'],
  [3.5, 'Very good'],
  [3.25, 'Good'],
  [3.0, 'Solid'],
  [2.75, 'Mixed'],
  [2.5, 'Below average'],
  [0, 'Poor'],
];
function ratingTier(r) {
  return (TIERS.find(([t]) => r >= t) || TIERS.at(-1))[1];
}

// ── Tooltip ────────────────────────────────────────────────────────────────

function createTooltip() {
  const el = document.createElement('div');
  el.id = 'bgm-cat-tooltip';
  el.className = 'bgm-ct-hidden';
  el.innerHTML = `
    <div class="bgm-ct-header">
      <div class="bgm-ct-logo">BGM</div>
      <span class="bgm-ct-brand">BoardGameMatcher</span>
    </div>
    <div class="bgm-ct-body"></div>
  `;
  return el;
}

function positionTooltip(tooltip, badge) {
  const r = badge.getBoundingClientRect();
  const TW = 240;
  let left = r.left;
  let top = r.bottom + 6;

  if (left + TW > window.innerWidth - 8) left = Math.max(8, r.right - TW);
  if (top + 250 > window.innerHeight) top = Math.max(8, r.top - 6 - (tooltip.offsetHeight || 200));

  tooltip.style.left = `${Math.round(left)}px`;
  tooltip.style.top = `${Math.round(top)}px`;
}

function setLoading(tooltip) {
  tooltip.querySelector('.bgm-ct-body').innerHTML =
    '<div class="bgm-ct-loading"><div class="bgm-ct-spinner"></div></div>';
}

function setError(tooltip, code) {
  tooltip.querySelector('.bgm-ct-body').innerHTML = `<div class="bgm-ct-error">${esc(code)}</div>`;
}

function renderGame(tooltip, { game, collectionTypes, userRating, coverInjected }) {
  // BGM-1231: headline uses the soft Bayesian display_rating. Vote count
  // surfaces the confidence signal.
  const bgg = pickDisplayRating(game);
  const votesLabel = formatVotes(game.users_rated);
  const PILLS = [
    { type: 'wishlist', label: '★ Wishlist' },
    { type: 'wanttoplay', label: '▷ Want to play' },
    { type: 'own', label: '✓ Own' },
    { type: 'played', label: '● Played' },
  ];
  const active = new Set(collectionTypes || []);

  const starsHtml =
    bgg != null
      ? `<div class="bgm-ct-rating">
        <div class="bgm-ct-stars">
          <span class="bgm-ct-s-empty">★★★★★</span>
          <span class="bgm-ct-s-fill" style="width:${ratingPct(bgg)}%">★★★★★</span>
        </div>
        <span class="bgm-ct-rval">${bgg.toFixed(1)}<small>/5</small></span>
        <span class="bgm-ct-rtier">${esc(ratingTier(bgg))}${votesLabel ? ` · ${votesLabel} votes` : ''}</span>
      </div>`
      : '';

  const pillsHtml = PILLS.map(
    ({ type, label }) =>
      `<button class="bgm-ct-pill${active.has(type) ? ' bgm-ct-pill-on' : ''}" data-type="${type}">${label}</button>`
  ).join('');

  const myStarsHtml = [1, 2, 3, 4, 5]
    .map((n) => {
      const cls =
        userRating >= n
          ? 'bgm-ct-my-star bgm-ct-my-star-on'
          : userRating > n - 1
            ? 'bgm-ct-my-star bgm-ct-my-star-half'
            : 'bgm-ct-my-star';
      return `<button class="${cls}" data-value="${n}">★</button>`;
    })
    .join('');

  tooltip.querySelector('.bgm-ct-body').innerHTML = `
    <div class="bgm-ct-head">
      ${coverInjected ? `<div class="bgm-ct-cover" data-game-id="${esc(game.id)}"></div>` : ''}
      <p class="bgm-ct-name" title="${esc(game.name)}">${esc(game.name)}</p>
    </div>
    ${starsHtml}
    <div class="bgm-ct-pills">${pillsHtml}</div>
    <div class="bgm-ct-my-rating">
      <span class="bgm-ct-my-rating-label">Your rating</span>
      <div class="bgm-ct-my-stars">${myStarsHtml}</div>
    </div>
    <a class="bgm-ct-link" href="${esc(BgmClient.gameUrl(game.slug))}" target="_blank" rel="noopener noreferrer">Open on BoardGameMatcher →</a>
  `;

  // Collection pill toggles
  tooltip.querySelectorAll('.bgm-ct-pill').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const type = btn.dataset.type;
      const adding = !btn.classList.contains('bgm-ct-pill-on');
      btn.classList.add('bgm-ct-loading');
      try {
        const res = await chrome.runtime.sendMessage({
          action: 'setCollectionType',
          gameId: game.id,
          collectionType: type,
          add: adding,
        });
        if (res?.success) btn.classList.toggle('bgm-ct-pill-on', adding);
      } catch {
        // ignore
      }
      btn.classList.remove('bgm-ct-loading');
    });
  });

  // Personal star rating — mirrors game-overlay.js interaction
  let currentRating = userRating || 0;
  const starBtns = [...tooltip.querySelectorAll('.bgm-ct-my-star')];

  function applyStars(upTo) {
    starBtns.forEach((s) => {
      const n = Number(s.dataset.value);
      s.classList.remove('bgm-ct-my-star-on', 'bgm-ct-my-star-half');
      if (upTo >= n) s.classList.add('bgm-ct-my-star-on');
      else if (upTo > n - 1) s.classList.add('bgm-ct-my-star-half');
    });
  }

  starBtns.forEach((btn) => {
    const n = Number(btn.dataset.value);
    btn.addEventListener('mousemove', (e) => {
      applyStars(e.offsetX < btn.offsetWidth / 2 ? n - 0.5 : n);
    });
    btn.addEventListener('mouseleave', () => applyStars(currentRating));
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const value = e.offsetX < btn.offsetWidth / 2 ? n - 0.5 : n;
      const prev = currentRating;
      const next = value === currentRating ? 0 : value;
      applyStars(next);
      currentRating = next;
      try {
        const res = await chrome.runtime.sendMessage({
          action: 'setGameRating',
          gameId: game.id,
          rating: next || null,
        });
        if (!res?.success) {
          currentRating = prev;
          applyStars(prev);
          if (res?.status === 401) {
            chrome.runtime
              .sendMessage({ action: 'openTab', url: BgmClient.gameUrl(game.slug) })
              .catch(() => {});
          }
        }
      } catch {
        currentRating = prev;
        applyStars(prev);
      }
    });
  });

  // Bypass host-page link hijacking
  tooltip.querySelectorAll('a[href]').forEach((a) => {
    a.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        chrome.runtime
          .sendMessage({ action: 'openTab', url: a.href })
          .catch(() => window.open(a.href, '_blank', 'noopener'));
      },
      true
    );
  });
}

// ── Display mode ───────────────────────────────────────────────────────────

// 'badge' (default): BGM pill with a hover tooltip. 'inline': the BGM rating
// shown on the card with a "See more" link. Set in the options page.
async function readDisplayMode() {
  try {
    const { catalogDisplayMode } = await chrome.storage.local.get('catalogDisplayMode');
    return catalogDisplayMode === 'inline' ? 'inline' : 'badge';
  } catch {
    return 'badge';
  }
}

function msg(key, fallback) {
  return chrome.i18n?.getMessage(key) || fallback;
}

// Rating strip shown right under the card image.
function createInlineRating(game) {
  const rating = pickDisplayRating(game);
  const el = document.createElement('div');
  el.className = 'bgm-cat-inline';
  const ratingHtml =
    rating != null
      ? `<span class="bgm-cat-inline-rating">★ ${rating.toFixed(1)}<small>/5</small></span>`
      : `<span class="bgm-cat-inline-rating bgm-cat-inline-none">BGM</span>`;
  el.innerHTML = `${ratingHtml}<a class="bgm-cat-inline-link" href="${esc(BgmClient.gameUrl(game.slug))}" target="_blank" rel="noopener noreferrer">${esc(msg('catalogSeeMore', 'See more on BGM'))} →</a>`;
  // Bypass host-page link hijacking (same as the tooltip link)
  el.querySelector('a').addEventListener(
    'click',
    (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      chrome.runtime
        .sendMessage({ action: 'openTab', url: e.currentTarget.href })
        .catch(() => window.open(e.currentTarget.href, '_blank', 'noopener'));
    },
    true
  );
  return el;
}

// Where the inline strip goes: after the image's wrapper, but outside any
// wrapper that is no taller than the image itself (a carousel track, a
// fixed-height picture box). Inserted there it would be one more slide or be
// squashed to its 2px border, which is all Veepee showed.
function inlineAnchor(el) {
  for (let i = 0; i < 4; i++) {
    const parent = el.parentElement;
    const h = el.getBoundingClientRect().height;
    if (!parent || parent === document.body || !h) break;
    if (parent.getBoundingClientRect().height > h + 2) break;
    el = parent;
  }
  return el;
}

// ── Main badge injection ───────────────────────────────────────────────────

// Veepee: badge every <img> whose URL is listed in __NEXT_DATA__, strictly on
// board-game sales (never on fashion, wine, home, or travel sales).
function injectNextDataBadges(games) {
  const imageToGame = new Map();
  for (const g of games) {
    if (g.imageUrl) imageToGame.set(normalizeImgUrl(g.imageUrl), g);
  }
  if (!imageToGame.size) return;

  injectBadges(async () => {
    // The product page gets one card instead (watchVeepeeProductPage)
    if (isVeepeeProductPage()) return [];
    const targets = [];
    for (const img of document.querySelectorAll('img')) {
      const src = getImgSrc(img);
      const g = src && imageToGame.get(normalizeImgUrl(src));
      if (g) targets.push({ img, name: g.name, rawName: g.rawName });
    }
    if (!targets.length) return [];

    // Veepee sells far more than board games: stay completely silent (zero
    // lookups, zero badges) unless the sale itself is a board-game sale.
    const rawNames = [...new Set(targets.map((t) => t.rawName || t.name))];
    if (!isVeepeeBoardGameSale(rawNames)) return [];

    const names = [...new Set(targets.map((t) => t.name))];
    await lookupKnownGames(names);
    return targets.filter((t) => knownTitles.get(t.name));
  });
}

// ── Veepee product page ────────────────────────────────────────────────────

// One BGM card between the price and the add-to-cart button, when the product
// is a board game BGM knows. The page is a SPA: it is created, refreshed or
// removed as the visitor navigates.
const PRODUCT_CARD_ID = 'bgm-ct-product-card';
let productCardTitle = null;
let productCardBusy = false;

function watchVeepeeProductPage() {
  let timer;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(syncProductCard, 200);
  }).observe(document.body, { childList: true, subtree: true });
  syncProductCard();
}

async function syncProductCard() {
  if (productCardBusy) return;
  const existing = document.getElementById(PRODUCT_CARD_ID);
  if (!isVeepeeProductPage()) {
    existing?.remove();
    productCardTitle = null;
    return;
  }
  const anchor = document.querySelector('[data-facil-iti="product-sheet--price-container"]');
  const title = anchor?.querySelector('h1')?.textContent.trim();
  if (!anchor || !title) return;
  if (!isVeepeeBoardGameProduct(title)) {
    existing?.remove();
    productCardTitle = title;
    return;
  }
  if (title === productCardTitle && (existing || !knownTitles.get(title))) return;

  productCardBusy = true;
  try {
    existing?.remove();
    productCardTitle = title;
    await lookupKnownGames([title]);
    if (!knownTitles.get(title)) return;

    const card = createTooltip();
    card.id = PRODUCT_CARD_ID;
    card.className = '';
    anchor.insertAdjacentElement('afterend', card);
    setLoading(card);
    const res = await chrome.runtime.sendMessage({
      action: 'resolveGameOverlay',
      title: searchTitles.get(title) || title,
    });
    if (!res?.game) {
      card.remove();
      return;
    }
    renderGame(card, res);
  } catch {
    document.getElementById(PRODUCT_CARD_ID)?.remove();
  } finally {
    productCardBusy = false;
  }
}

// getTargets() returns (or resolves to) [{ img, name }] for the images to badge.
function injectBadges(getTargets) {
  const tooltip = createTooltip();
  document.body.appendChild(tooltip);
  let hideTimer = null;
  let currentGame = null;

  function keepTooltip() {
    clearTimeout(hideTimer);
  }
  function scheduleHide() {
    hideTimer = setTimeout(() => {
      tooltip.classList.add('bgm-ct-hidden');
      currentGame = null;
    }, 200);
  }

  tooltip.addEventListener('mouseenter', keepTooltip);
  tooltip.addEventListener('mouseleave', scheduleHide);

  function showFor(badge, gameName) {
    keepTooltip();
    tooltip.classList.remove('bgm-ct-hidden');
    positionTooltip(tooltip, badge);

    if (currentGame === gameName) return;
    currentGame = gameName;
    setLoading(tooltip);

    chrome.runtime
      .sendMessage({ action: 'resolveGameOverlay', title: searchTitles.get(gameName) || gameName })
      .then((res) => {
        if (currentGame !== gameName) return;
        if (!res?.game) {
          setError(tooltip, res?.error || 'not_found');
          return;
        }
        renderGame(tooltip, res);
        positionTooltip(tooltip, badge);
      })
      .catch(() => {
        if (currentGame === gameName) setError(tooltip, 'error');
      });
  }

  async function scanOnce() {
    const mode = await readDisplayMode();
    const targets = await getTargets();
    // Sources that list every image (Veepee) carry no game data; the inline
    // rating needs it, so resolve those titles here.
    if (mode === 'inline')
      await lookupKnownGames(targets.filter((t) => !t.game).map((t) => t.name));
    for (const { img, name: gameName, game: known } of targets) {
      const game = known || knownTitles.get(gameName);
      if (img.dataset.bgmBadged) continue;
      img.dataset.bgmBadged = '1';

      // The badge is positioned absolutely inside the image's closest
      // positioned ancestor; if there isn't one, make the parent relative.
      const wrap = img.parentElement;
      if (wrap && getComputedStyle(wrap).position === 'static') {
        wrap.style.position = 'relative';
      }

      if (mode === 'inline') {
        // Nothing to rate when BGM doesn't know the title.
        // Below the image, not over it: shops put their own labels on the image.
        if (game)
          inlineAnchor(wrap || img).insertAdjacentElement('afterend', createInlineRating(game));
        continue;
      }

      const badge = document.createElement('button');
      badge.className = 'bgm-cat-badge';
      badge.setAttribute('aria-label', `BoardGameMatcher: ${gameName}`);
      badge.innerHTML = '<span>BGM</span>';
      badge.addEventListener('mouseenter', () => showFor(badge, gameName));
      badge.addEventListener('mouseleave', scheduleHide);
      (wrap || img.parentElement).appendChild(badge);
    }
  }

  // Serialize scans: a scan may await title lookups while the DOM keeps changing.
  let scanning = false;
  let rescan = false;
  async function scanAndBadge() {
    if (scanning) {
      rescan = true;
      return;
    }
    scanning = true;
    try {
      do {
        rescan = false;
        await scanOnce();
      } while (rescan);
    } finally {
      scanning = false;
    }
  }

  scanAndBadge();

  // Re-scan on DOM changes (lazy loading, SPA navigation within catalog)
  let scanTimer;
  new MutationObserver(() => {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanAndBadge, 200);
  }).observe(document.body, { childList: true, subtree: true });
}
