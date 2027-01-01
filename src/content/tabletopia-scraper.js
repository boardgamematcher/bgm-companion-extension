/**
 * TabletopiasScraper
 * Scrapes played games from the user's Tabletopia profile HTML (/profile → /players/<username>)
 * and merges Tabletopia's JSON API (readyToTeach, readyToPlay, rooms/playing) on
 * https://api.tabletopia.com/ without inventing play dates.
 */
const TABLETOPIA_API_BASE = 'https://api.tabletopia.com';

function slugifyTabletopiaTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function extractShortUrlFromHref(href) {
  if (typeof href !== 'string' || !href) return null;
  const match = href.match(/\/games\/([^/?#]+)/i);
  if (!match || !match[1]) return null;
  const slug = match[1].trim().toLowerCase();
  if (!slug || slug === 'shorturl') return null;
  return slug;
}

function normalizeText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function createTabletopiaAuthError() {
  const err = new Error('Not logged in to Tabletopia. Please log in and try again.');
  err.code = 'NOT_LOGGED_IN_TABLETOPIA';
  return err;
}

function buildGameEntry({ shortUrl, gameName }) {
  const cleanName = normalizeText(gameName);
  const cleanShortUrl =
    typeof shortUrl === 'string' && shortUrl.trim() ? shortUrl.trim().toLowerCase() : null;
  const slug = cleanShortUrl || slugifyTabletopiaTitle(cleanName);
  if (!cleanName || !slug) return null;
  return {
    shortUrl: cleanShortUrl,
    gameSlug: slug,
    gameName: cleanName,
    date: null,
    playerCount: null,
    outcome: null,
  };
}

function extractPathname(urlOrPath) {
  if (typeof urlOrPath !== 'string' || !urlOrPath) return '';
  if (urlOrPath.startsWith('/')) return urlOrPath.split(/[?#]/)[0];
  try {
    return new URL(urlOrPath).pathname;
  } catch {
    return '';
  }
}

function parseHtmlDocument(html, fallbackDoc) {
  if (typeof DOMParser !== 'undefined') {
    return new DOMParser().parseFromString(html, 'text/html');
  }
  if (fallbackDoc?.implementation?.createHTMLDocument) {
    const doc = fallbackDoc.implementation.createHTMLDocument('');
    doc.documentElement.innerHTML = html;
    return doc;
  }
  return null;
}

function parseInlineProfileMeta(doc, urlHint = '') {
  if (!doc) {
    return {
      profileId: null,
      currentUserId: null,
      shortUrl: null,
      isMyProfile: false,
      isAuthenticated: null,
    };
  }

  let profileId = null;
  let currentUserId = null;
  let shortUrl = null;
  let isMyProfile = false;
  let isAuthenticated = null;

  const bookmarksEl = doc.querySelector?.('bookmarks[profile-user-id]');
  const attrProfileId = bookmarksEl?.getAttribute?.('profile-user-id');
  if (attrProfileId && /^\d+$/.test(attrProfileId.trim())) {
    profileId = attrProfileId.trim();
  }

  const readyEl = doc.querySelector?.('ready-to-component[profile-user]');
  const readyAttr = readyEl?.getAttribute?.('profile-user');
  if (readyAttr) {
    try {
      const parsed = JSON.parse(readyAttr);
      if (!profileId && parsed?.id != null && /^\d+$/.test(String(parsed.id))) {
        profileId = String(parsed.id);
      }
      if (!shortUrl && typeof parsed?.shortUrl === 'string' && parsed.shortUrl.trim()) {
        shortUrl = parsed.shortUrl.trim();
      }
    } catch {
      // Ignore malformed JSON attribute
    }
  }

  const scripts = doc.querySelectorAll ? [...doc.querySelectorAll('script:not([src])')] : [];
  const scriptText = scripts.map((s) => s.textContent || '').join('\n');

  const profileIdMatch =
    scriptText.match(/window\.profile\.id\s*=\s*['"]?(\d+)['"]?/) ||
    scriptText.match(/window\.profile\s*=\s*\{[^}]*\bid\s*:\s*['"]?(\d+)['"]?/);
  if (!profileId && profileIdMatch) {
    profileId = profileIdMatch[1];
  }

  const userIdMatch = scriptText.match(/window\.user\.id\s*=\s*['"]?(\d+)['"]?/);
  if (userIdMatch && userIdMatch[1] !== '0') {
    currentUserId = userIdMatch[1];
    if (!profileId) profileId = currentUserId;
  }

  const shortUrlMatch =
    scriptText.match(/window\.profile\.shortUrl\s*=\s*['"]([^'"]+)['"]/) ||
    scriptText.match(/window\.profile\s*=\s*\{[^}]*\bshortUrl\s*:\s*['"]([^'"]+)['"]/) ||
    scriptText.match(/window\.user\.shortUrl\s*=\s*['"]([^'"]+)['"]/);
  if (shortUrlMatch && shortUrlMatch[1]) {
    shortUrl = shortUrlMatch[1].trim();
  }

  if (
    /window\.profile\.isMyProfile\s*=\s*true\b/i.test(scriptText) ||
    /window\.profile\s*=\s*\{[^}]*\bisMyProfile\s*:\s*true\b/i.test(scriptText)
  ) {
    isMyProfile = true;
  }

  if (
    /window\.user\.isAuthenticated\s*=\s*0\b/.test(scriptText) ||
    /window\.user\s*=\s*\{[^}]*\bisAuthenticated\s*:\s*0\b/.test(scriptText)
  ) {
    isAuthenticated = false;
  } else if (
    /window\.user\.isAuthenticated\s*=\s*1\b/.test(scriptText) ||
    /window\.user\s*=\s*\{[^}]*\bisAuthenticated\s*:\s*1\b/.test(scriptText)
  ) {
    isAuthenticated = true;
  }

  const pathname = extractPathname(urlHint || doc.location?.pathname || '');
  if (!shortUrl && pathname) {
    const pathMatch = pathname.match(/^\/players\/([^/?#]+)/i);
    if (pathMatch && pathMatch[1] && pathMatch[1] !== '0' && pathMatch[1] !== 'user-short-url') {
      shortUrl = decodeURIComponent(pathMatch[1]);
    }
  }

  if (!shortUrl) {
    const titleSpan = doc.querySelector?.('.profile .profile__title span, .profile__title span');
    const displayName = normalizeText(titleSpan?.textContent);
    if (displayName) shortUrl = displayName;
  }

  return { profileId, currentUserId, shortUrl, isMyProfile, isAuthenticated };
}

function isLoginHtmlDoc(doc, finalUrl = '') {
  if (typeof finalUrl === 'string' && /\/login(?:[/?#]|$)/i.test(finalUrl)) {
    return true;
  }
  if (!doc) return false;
  const hasProfileBlock = Boolean(
    doc.querySelector?.(
      '.profile, .experience-wrapper, .experience-wrapper_full, #ready-to-component'
    )
  );
  if (hasProfileBlock) return false;
  return Boolean(doc.querySelector?.('form[action*="/login"], a[href*="/login?redirect"]'));
}

function isOwnProfileDoc(doc, meta) {
  if (!doc || meta.isAuthenticated === false || isLoginHtmlDoc(doc, doc.location?.href || '')) {
    return false;
  }
  const pathname = doc.location?.pathname || '';
  if (/^\/profile\/?$/i.test(pathname)) {
    return Boolean(doc.querySelector?.('.profile'));
  }
  if (/^\/players\/[^/]+/i.test(pathname)) {
    if (meta.isMyProfile) return true;
    if (meta.currentUserId && meta.profileId && meta.currentUserId === meta.profileId) return true;
  }
  return false;
}

function extractCardGame(card, link) {
  const shortUrl =
    (link && extractShortUrlFromHref(link.getAttribute('href'))) ||
    extractShortUrlFromHref(card?.getAttribute?.('data-game-url') || '') ||
    extractShortUrlFromHref(card?.getAttribute?.('data-href') || '') ||
    normalizeText(card?.getAttribute?.('data-short-url')).toLowerCase() ||
    null;
  const titleEl = card?.querySelector?.('.item__title, .game-title, h3, h4');
  const gameName =
    titleEl?.getAttribute?.('title') ||
    titleEl?.textContent ||
    link?.getAttribute?.('title') ||
    link?.getAttribute?.('data-game-name') ||
    link?.textContent ||
    card?.getAttribute?.('data-game-name') ||
    '';
  return buildGameEntry({ shortUrl, gameName });
}

function extractGamesFromProfileDoc(doc) {
  if (!doc?.querySelectorAll) return [];
  const containers = [
    ...doc.querySelectorAll(
      '.experience-wrapper, .experience-wrapper_full, .profile-most, #experience, [data-section="experience"], .profile-played'
    ),
  ];
  if (containers.length === 0) return [];

  const games = [];
  for (const container of containers) {
    const links = [...container.querySelectorAll('a[href*="/games/"]')];
    for (const link of links) {
      if (!extractShortUrlFromHref(link.getAttribute('href'))) continue;
      const card =
        link.closest?.('.profile-most__item, .item, .game-short-item, .experience-item') || link;
      const entry = extractCardGame(card, link);
      if (entry) games.push(entry);
    }

    const cardsWithoutLinks = [
      ...container.querySelectorAll(
        '.item._exp, .game-short-item._profile, .profile-most__item, .item._most, .experience-item'
      ),
    ];
    for (const card of cardsWithoutLinks) {
      if (card.querySelector?.('a[href*="/games/"]') || card.closest?.('a[href*="/games/"]')) {
        continue;
      }
      const entry = extractCardGame(card, null);
      if (entry) games.push(entry);
    }
  }

  return games;
}

function extractGamesFromApiPayload(payload) {
  const list = Array.isArray(payload)
    ? payload
    : payload?.items || payload?.records || payload?.games || payload?.data || [];
  if (!Array.isArray(list)) return [];

  const games = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const game = item.game && typeof item.game === 'object' ? item.game : item;
    const shortUrl =
      game.shortUrl ||
      game.short_url ||
      item.gameShortUrl ||
      item.game_short_url ||
      extractShortUrlFromHref(game.url || item.url || '');
    const gameName = game.name || game.title || item.gameName || item.title;
    const entry = buildGameEntry({ shortUrl, gameName });
    if (entry) games.push(entry);
  }
  return games;
}

function TabletopiasScraper(fetchFn, docOpt) {
  const _fetch = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
  const _doc = docOpt || (typeof document !== 'undefined' ? document : null);

  async function fetchApiJson(url) {
    if (!_fetch) return null;
    try {
      const res = await _fetch(url, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      if (!res || !res.ok || typeof res.json !== 'function') return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async function resolveProfileDocument() {
    const currentMeta = parseInlineProfileMeta(_doc);
    if (isOwnProfileDoc(_doc, currentMeta)) {
      return { doc: _doc, meta: currentMeta };
    }

    if (!_fetch) {
      throw new Error('No fetch function available');
    }

    let res;
    try {
      res = await _fetch('/profile', { credentials: 'include' });
    } catch (e) {
      throw new Error(`Network error fetching Tabletopia profile: ${e.message}`);
    }

    if (!res || res.status === 401 || res.status === 403 || /\/login/i.test(res.url || '')) {
      throw createTabletopiaAuthError();
    }

    if (!res.ok) {
      throw new Error(`Tabletopia profile error: ${res.status} ${res.statusText || ''}`.trim());
    }

    const html = typeof res.text === 'function' ? await res.text() : '';
    const parsedDoc = parseHtmlDocument(html, _doc);
    const meta = parseInlineProfileMeta(parsedDoc, res.url || '');
    if (meta.isAuthenticated === false || isLoginHtmlDoc(parsedDoc, res.url || '')) {
      throw createTabletopiaAuthError();
    }

    return { doc: parsedDoc, meta };
  }

  return {
    slugify(title) {
      return slugifyTabletopiaTitle(title);
    },

    async extractProfileGames() {
      const { doc, meta } = await resolveProfileDocument();
      const userQuery = meta.profileId ? `?userId=${encodeURIComponent(meta.profileId)}` : '';
      const [teachPayload, playPayload, playingPayload] = await Promise.all([
        fetchApiJson(`${TABLETOPIA_API_BASE}/games/readyToTeach${userQuery}`),
        fetchApiJson(`${TABLETOPIA_API_BASE}/games/readyToPlay${userQuery}`),
        fetchApiJson(`${TABLETOPIA_API_BASE}/rooms/playing`),
      ]);

      const merged = [];
      const seen = new Set();
      const sources = [
        extractGamesFromProfileDoc(doc),
        extractGamesFromApiPayload(teachPayload),
        extractGamesFromApiPayload(playPayload),
        extractGamesFromApiPayload(playingPayload),
      ];
      for (const entries of sources) {
        for (const entry of entries) {
          if (seen.has(entry.gameSlug)) continue;
          seen.add(entry.gameSlug);
          merged.push(entry);
        }
      }

      return {
        plays: merged,
        username: meta.shortUrl || null,
      };
    },

    async extractPlays() {
      const result = await this.extractProfileGames();
      return result.plays;
    },
  };
}

async function scrapeTabletopiaPlays(ctx = {}) {
  const mappings = ctx.mappingData?.mappings || {};
  const scraper = ctx.scraper || TabletopiasScraper(ctx.fetchImpl, ctx.doc);
  const profileRes =
    typeof scraper.extractProfileGames === 'function'
      ? await scraper.extractProfileGames()
      : { plays: await scraper.extractPlays(), username: null };
  const rawPlays = Array.isArray(profileRes?.plays) ? profileRes.plays : [];
  const sourceUsername = profileRes?.username || null;

  if (rawPlays.length === 0) {
    const err = new Error(
      'No played games found on your Tabletopia profile. Make sure you are logged in and have played games.'
    );
    err.code = 'NO_PLAYS_FOUND';
    throw err;
  }

  const mappedPlays = [];
  const unmappedNames = new Set();
  let unmappedCount = 0;

  for (const play of rawPlays) {
    const slug =
      (play.shortUrl && String(play.shortUrl).toLowerCase()) ||
      play.gameSlug ||
      slugifyTabletopiaTitle(play.gameName);
    const bggId =
      (play.shortUrl && mappings[play.shortUrl]) ||
      mappings[slug] ||
      mappings[slugifyTabletopiaTitle(play.gameName)] ||
      mappings[String(play.gameName || '').toLowerCase()];

    if (!bggId) {
      unmappedNames.add(`${play.gameName} (${slug})`);
      unmappedCount++;
      continue;
    }

    mappedPlays.push({
      gameName: play.gameName,
      boardgame_id: bggId,
      played_at: play.date ?? null,
      player_count: play.playerCount ?? null,
      outcome: play.outcome ?? null,
      external_play_id: `tabletopia:${slug}`,
    });
  }

  if (unmappedNames.size > 0) {
    console.debug('[BGM] Tabletopia import: unmapped games:', [...unmappedNames].join(', '));
  }

  if (mappedPlays.length === 0) {
    const err = new Error(
      `None of your ${rawPlays.length} Tabletopia played games could be matched to BGM games. The game mapping may need to be expanded.`
    );
    err.code = 'NO_MAPPED_PLAYS';
    throw err;
  }

  return {
    plays: mappedPlays,
    totalScraped: rawPlays.length,
    preSkipped: unmappedCount,
    ...(sourceUsername ? { sourceUsername } : {}),
  };
}

function registerTabletopiaPlayScraper(registry = globalThis) {
  registry.__bgmPlayScrapers = registry.__bgmPlayScrapers || {};
  registry.__bgmPlayScrapers.tabletopia = {
    platform: 'tabletopia',
    platformSlug: 'tabletopia',
    mappingFile: 'patterns/tabletopia-mapping.json',
    allowMissingDate: true,
    scrapePlays: scrapeTabletopiaPlays,
  };
  return registry.__bgmPlayScrapers.tabletopia;
}

registerTabletopiaPlayScraper();

if (typeof window !== 'undefined') window.TabletopiasScraper = TabletopiasScraper;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    TabletopiasScraper,
    scrapeTabletopiaPlays,
    registerTabletopiaPlayScraper,
  };
}
