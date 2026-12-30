/**
 * BGAScraper
 * Extracts play history data from Board Game Arena using their AJAX API
 */
function BGAScraper(fetchFn, tokenOverride) {
  // Use provided fetch or default to global fetch
  const _fetch = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);

  return {
    /**
     * Get the x-request-token from the TournoiEnLigneidt cookie
     * @returns {string|null} The request token or null if not found
     */
    getRequestToken() {
      // Search page scripts for the requestToken value
      // bgaConfig is set in an inline script, content scripts can read DOM text
      const scripts = document.querySelectorAll('script:not([src])');
      for (const script of scripts) {
        const text = script.textContent;
        // Match patterns like: requestToken: "xxx" or requestToken:"xxx"
        const match = text.match(/requestToken\s*[:=]\s*["']([^"']+)["']/);
        if (match) return match[1];
      }
      // Fallback: try cookie
      const cookieMatch = document.cookie.match(/TournoiEnLigneidt=([^;]+)/);
      return cookieMatch ? cookieMatch[1] : null;
    },

    /**
     * Parse the HTML fragment from a BGA game result to extract play details
     * @param {string} html - HTML fragment from a BGA news item
     * @param {string} playerId - The current player's BGA ID
     * @returns {Object} Parsed play details { gameName, playerCount, outcome, bgaTableId }
     *   outcome is 'win' | 'loss' | 'draw' | null. null means the source didn't
     *   give us enough to decide (co-op with unknown label, player not listed,
     *   empty HTML). Never guess — downstream stores null rather than a false
     *   loss.
     */
    parseResultHtml(html, playerId) {
      // Use DOMParser if available (browser), otherwise use regex fallback (tests)
      let gameName = '';
      let tableHref = null;
      let playerCount = 0;
      let outcome = null;

      if (typeof DOMParser !== 'undefined') {
        const doc = new DOMParser().parseFromString(html, 'text/html');

        const gameNameEl = doc.querySelector('.gamename');
        gameName = gameNameEl ? gameNameEl.textContent.trim() : '';
        tableHref = gameNameEl?.closest('a')?.getAttribute('href');

        const scoreEntries = Array.from(doc.querySelectorAll('.board-score-entry'));
        playerCount = scoreEntries.length;

        const labels = scoreEntries.map((e) => extractLabel(e.textContent));
        let playerIndex = -1;
        for (let i = 0; i < scoreEntries.length; i++) {
          const playerLink = scoreEntries[i].querySelector('a.playername');
          if (!playerLink) continue;
          const href = playerLink.getAttribute('href') || '';
          const idMatch = href.match(/id=(\d+)/);
          if (idMatch && idMatch[1] === String(playerId)) {
            playerIndex = i;
            break;
          }
        }

        outcome = resolveOutcome(labels, playerIndex);
      } else {
        // Regex fallback for Node.js/test environments
        const gameNameMatch = html.match(/<span class="gamename">([^<]+)<\/span>/);
        gameName = gameNameMatch ? gameNameMatch[1].trim() : '';
        tableHref = html.match(
          /<a\b[^>]*?href=["']([^"']+)["'][^>]*>\s*<span class="gamename">/i
        )?.[1];

        const entryRegex = /<div class="board-score-entry">([\s\S]*?)<\/div>/g;
        const entries = [];
        let entryMatch;
        while ((entryMatch = entryRegex.exec(html)) !== null) {
          entries.push(entryMatch[1]);
        }
        playerCount = entries.length;

        const labels = entries.map((e) => extractLabel(e));
        const playerIdPattern = new RegExp('id=' + playerId + '"');
        let playerIndex = -1;
        for (let i = 0; i < entries.length; i++) {
          if (playerIdPattern.test(entries[i])) {
            playerIndex = i;
            break;
          }
        }

        outcome = resolveOutcome(labels, playerIndex);
      }

      // The news ID and subject ID are not table IDs. Only use the table link.
      const idMatch = tableHref?.match(
        /^(?:https?:\/\/(?:[a-z0-9-]+\.)*boardgamearena\.com)?\/?table\?table=([1-9]\d*)(?:[&#]|$)/i
      );
      const id = idMatch ? Number(idMatch[1]) : null;
      const bgaTableId = Number.isSafeInteger(id) ? id : null;
      return { gameName, playerCount, outcome, bgaTableId };
    },

    /**
     * Fetch all plays for a player by paginating through the BGA API
     * @param {string} playerId - The BGA player ID
     * @returns {Promise<Object[]>} Array of play objects
     */
    async extractPlays(playerId) {
      if (!_fetch) {
        throw new Error('No fetch function available');
      }

      const requestToken = tokenOverride !== undefined ? tokenOverride : this.getRequestToken();
      if (!requestToken) {
        throw new Error('Could not find BGA request token. Make sure you are logged in.');
      }

      const plays = [];
      let page = 1;
      let fromTime = null;
      let fromId = null;
      let hasMore = true;

      while (hasMore) {
        let url = `/message/board?type=playerresult&id=${playerId}&social=false&page=${page}&per_page=100`;
        if (fromTime && fromId) {
          url += `&from_time=${fromTime}&from_id=${fromId}`;
        }

        let response;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            response = await _fetch(url, {
              credentials: 'include',
              headers: {
                'x-request-token': requestToken,
                'x-requested-with': 'XMLHttpRequest',
              },
            });
            break;
          } catch (e) {
            if (attempt === 2) throw e;
            await new Promise((r) => setTimeout(r, 2000));
          }
        }

        if (!response.ok) {
          throw new Error(`BGA API error: ${response.status} ${response.statusText}`);
        }

        const data = await response.json();
        if (!data || data.status !== 1 || !data.data || !data.data.news) {
          break;
        }

        const newsItems = data.data.news;
        if (newsItems.length === 0) {
          hasMore = false;
          break;
        }

        // Filter for game results only (news_type === "2")
        const gameResults = newsItems.filter((item) => String(item.news_type) === '2');

        for (const item of gameResults) {
          const play = parseBgaNewsPlay(item, this, playerId);
          if (play) plays.push(play);
        }

        // Set up pagination cursor from the last item
        const lastItem = newsItems[newsItems.length - 1];
        fromTime = lastItem.timestamp;
        fromId = lastItem.id;
        page++;

        // If we got fewer items than requested, we've reached the end
        if (newsItems.length < 100) {
          hasMore = false;
        }
      }

      return plays;
    },
  };
}

/**
 * Resolve outcome for the current player from the label layout.
 *
 * BGA returns a score entry per player. Layout falls into two shapes:
 *
 *   - Competitive (rank labels contain a digit, e.g. "1ᵉʳ", "2ᵉ", "1st").
 *     Entries are ordered by rank. The top label is whatever appears at
 *     index 0. A tie for top shows the SAME top label on multiple entries.
 *       player not at top label → 'loss'
 *       player at top label, alone → 'win'
 *       player at top label, shared → 'draw'
 *
 *   - Co-op (all entries share a non-rank word label, e.g. "Gagnant"/"Perdant").
 *     Word-match the shared label; unknown label yields null (never guess).
 *
 * If labels mix rank-like and word-like forms (unusual), we fall back to
 * position: index 0 wins, others lose. Empty labels or a player not found
 * in any entry yields null.
 *
 * @param {string[]} labels
 * @param {number} playerIndex - Index of current player's entry, or -1 if absent
 * @returns {'win'|'loss'|'draw'|null}
 */
function resolveOutcome(labels, playerIndex) {
  if (!labels.length || playerIndex < 0 || playerIndex >= labels.length) return null;

  const topLabel = labels[0];
  const topLooksLikeRank = /\d/.test(topLabel);

  if (topLooksLikeRank) {
    const playerLabel = labels[playerIndex];
    if (playerLabel !== topLabel) return 'loss';
    const topCount = labels.filter((l) => l === topLabel).length;
    return topCount === 1 ? 'win' : 'draw';
  }

  const allSame = labels.every((l) => l === topLabel);
  if (allSame) return coopOutcomeFromLabel(topLabel);

  return playerIndex === 0 ? 'win' : 'loss';
}

/**
 * Check if a co-op label indicates a win.
 * Only used when all players share the same label (co-op game).
 * BGA co-op results use simple words: Winner/Gagnant/Ganador/Gewinner/etc.
 * @param {string} label - The shared label text
 * @returns {boolean} True if the label indicates a win
 */
function isWinLabel(label) {
  const lower = label.toLowerCase();
  // Known win labels across major BGA languages
  const winWords = [
    'winner',
    'gagnant',
    'ganador',
    'gewinner',
    'vincitore',
    'vencedor',
    'winnaar',
    'zwycięzca',
    'победитель',
    'vítěz',
    'győztes',
    '승자',
    '胜者',
    '勝者',
    'kazanan',
  ];
  return winWords.some((w) => lower.includes(w));
}

/**
 * Check if a co-op label indicates a loss.
 * @param {string} label - The shared label text
 * @returns {boolean} True if the label indicates a loss
 */
function isLossLabel(label) {
  const lower = label.toLowerCase();
  const lossWords = [
    'loser',
    'perdant',
    'perdedor',
    'verlierer',
    'perdente',
    'verliezer',
    'przegrany',
    'проигравший',
    'poražený',
    'vesztes',
    '패자',
    '败者',
    '敗者',
    'kaybeden',
  ];
  return lossWords.some((w) => lower.includes(w));
}

/**
 * Resolve the outcome for a co-op game from the shared label.
 * Returns null when the label matches neither win nor loss words — the source
 * isn't explicit, so we refuse to guess.
 * @param {string} label - The shared label text
 * @returns {'win'|'loss'|null}
 */
function coopOutcomeFromLabel(label) {
  if (isWinLabel(label)) return 'win';
  if (isLossLabel(label)) return 'loss';
  return null;
}

/**
 * Extract the rank/status label from a score entry's text.
 * BGA entries look like "Gagnant - PlayerName - 5" or "1er - PlayerName - 42".
 * The label is the text before the first " - " separator, trimmed.
 * Used for position-based win detection (language-independent).
 * @param {string} text - Full text content of a score entry
 * @returns {string} The label portion (e.g. "Gagnant", "1er", "Winner")
 */
function extractLabel(text) {
  const sep = text.indexOf(' - ');
  const raw = sep >= 0 ? text.substring(0, sep) : text;
  return raw.trim().replace(/\s+/g, ' ');
}

/**
 * Resolve the current player's BGA ID from whatever logged-in page they're
 * looking at. The import only needs the ID + auth (both available
 * everywhere on BGA), so the user never needs to be on a stats page.
 *
 * Prefer account metadata and cookies over the player shown in the URL.
 * Profile and stats links are a fallback for pages without account metadata.
 *
 * @returns {string|null}
 */
function readInlineBgaScriptField(scriptFilterRegex, fieldRegex) {
  if (typeof document === 'undefined') return null;
  const scripts = document.querySelectorAll('script:not([src])');
  for (const script of scripts) {
    const text = script.textContent || '';
    if (!scriptFilterRegex.test(text)) continue;
    const m = text.match(fieldRegex);
    if (m && m[1].trim()) return m[1].trim();
  }
  return null;
}

function extractPlayerId() {
  if (document.body) {
    const bodyId = document.body.getAttribute('data-current-user-id');
    if (bodyId && bodyId !== '0') return bodyId;
  }

  const scriptId = readInlineBgaScriptField(
    /bgaConfig|globalUserInfos/i,
    /(?:bgaConfig|globalUserInfos)[\s\S]{0,500}?(?:["']id["']|\bid)\s*:\s*["']?(\d+)/i
  );
  if (scriptId) return scriptId;

  const cookieId = readPlayerIdFromCookie(document.cookie || '');
  if (cookieId) return cookieId;

  const playerIdMeta = document.querySelector('meta[name="player_id"]');
  if (playerIdMeta) {
    const v = playerIdMeta.getAttribute('content');
    if (v) return v;
  }

  const url = new URL(window.location.href);
  const page = url.pathname.replace(/\/$/, '');
  const profileId =
    page === '/gamestats'
      ? url.searchParams.get('player')
      : page === '/player'
        ? url.searchParams.get('id')
        : null;
  return profileId && /^[1-9]\d*$/.test(profileId) ? profileId : null;
}

/**
 * Resolve the logged-in player's BGA display username from inline `globalUserInfos`.
 * @returns {string|null}
 */
function extractUsername() {
  return readInlineBgaScriptField(
    /globalUserInfos/i,
    /globalUserInfos[\s\S]{0,500}?["']name["']\s*:\s*["']([^"']+)["']/i
  );
}

/**
 * Pull a numeric BGA player ID out of a cookie header string.
 * BGA's `TournoiEnLigne_sso_user` cookie value is sometimes a bare integer
 * and sometimes URL-encoded JSON like `%7B%22id%22%3A%2284147370%22%7D`;
 * be defensive about both shapes.
 * @param {string} cookieStr
 * @returns {string|null}
 */
function readPlayerIdFromCookie(cookieStr) {
  const m = cookieStr.match(/TournoiEnLigne_sso_user=([^;]+)/);
  if (!m) return null;
  const raw = m[1];
  if (/^\d+$/.test(raw)) return raw;
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const idMatch = decoded.match(/"?id"?\s*[:=]\s*"?(\d+)/);
  return idMatch ? idMatch[1] : null;
}

/**
 * Convert a BGA news item (from playerresult or playerstat lastresult) into
 * the normalized play shape expected by the BGM import pipeline.
 */
function parseBgaNewsPlay(item, scraper, playerId) {
  const parsed = scraper.parseResultHtml(item.html || '', playerId);
  if (!parsed.gameName) return null;

  const imgUrl = item.img || '';
  const slugMatch = imgUrl.match(/gamemedia\/([^/]+)\//);
  const bgaSlug = slugMatch ? slugMatch[1] : '';

  const date = new Date(item.timestamp * 1000);
  const dateStr =
    date.getFullYear() +
    '-' +
    String(date.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(date.getDate()).padStart(2, '0');

  return {
    bgaTableId: parsed.bgaTableId,
    bgaSlug,
    gameName: parsed.gameName,
    date: dateStr,
    playerCount: parsed.playerCount,
    outcome: parsed.outcome,
  };
}

/**
 * Pure scraper adapter consumed by play-import-bridge.js.
 * Preserves BGM-1461 table-ID deduplication and exposes an optional
 * BGAPlayerStatScraper fallback/supplement hook when loaded.
 */
async function scrapeBgaPlays(ctx = {}) {
  const playerId = extractPlayerId();
  if (!playerId) {
    const err = new Error('Sign in to BoardGameArena and try again.');
    err.code = 'NOT_LOGGED_IN_BGA';
    throw err;
  }
  const bgaUsername = extractUsername();

  const mappings = ctx.mappingData?.mappings || {};
  const scraper = ctx.scraper || BGAScraper(ctx.fetchImpl, ctx.tokenOverride);
  let plays = await scraper.extractPlays(playerId);

  const playerstatOptions = ctx.playerstatOptions || ctx.options?.playerstat;
  const PlayerStatCtor =
    ctx.playerStatScraper ||
    (typeof globalThis !== 'undefined' ? globalThis.BGAPlayerStatScraper : null);
  let playerStats = null;

  if (typeof PlayerStatCtor === 'function' && playerstatOptions) {
    const statScraper = PlayerStatCtor(ctx.fetchImpl, ctx.tokenOverride);
    if (plays.length === 0 && Array.isArray(playerstatOptions.gameIds)) {
      const recovered = [];
      for (const gameId of playerstatOptions.gameIds) {
        const news = await statScraper.getLastResults(playerId, gameId, playerstatOptions.perPage);
        for (const item of news) {
          const play = parseBgaNewsPlay(item, scraper, playerId);
          if (play && play.bgaTableId) recovered.push(play);
        }
      }
      plays = recovered;
    }
    if (playerstatOptions.rankGameId != null) {
      playerStats = await statScraper.getRankEvolution(playerId, playerstatOptions.rankGameId);
    }
  }

  if (plays.length === 0) {
    const err = new Error('No plays found. Make sure you are on the correct BGA profile page.');
    err.code = 'NO_PLAYS_FOUND';
    throw err;
  }

  const mappedPlays = [];
  let unmapped = 0;
  let missingTableId = 0;

  for (const play of plays) {
    if (!play.bgaTableId) {
      missingTableId++;
      continue;
    }
    const bggId = mappings[play.bgaSlug] || mappings[play.gameName];
    if (!bggId) {
      unmapped++;
      continue;
    }
    mappedPlays.push({
      gameName: play.gameName,
      boardgame_id: bggId,
      bga_table_id: play.bgaTableId,
      played_at: play.date,
      player_count: play.playerCount,
      outcome: play.outcome,
    });
  }

  return {
    plays: mappedPlays,
    totalScraped: plays.length,
    preSkipped: unmapped,
    missingTableId,
    legacyReviewTableIds: [],
    allowEmptySummary: true,
    playerStats,
    bgaPlayerId: String(playerId),
    ...(bgaUsername ? { bgaUsername } : {}),
  };
}

function registerBgaPlayScraper(registry = globalThis) {
  registry.__bgmPlayScrapers = registry.__bgmPlayScrapers || {};
  registry.__bgmPlayScrapers.bga = {
    platform: 'bga',
    platformSlug: 'board-game-arena',
    mappingFile: 'patterns/bga-mapping.json',
    requireBgaTableId: true,
    scrapePlays: scrapeBgaPlays,
  };
  return registry.__bgmPlayScrapers.bga;
}

registerBgaPlayScraper();

// Export to global scope for use in content scripts
if (typeof window !== 'undefined') {
  window.BGAScraper = BGAScraper;
  window.extractLabel = extractLabel;
  window.isWinLabel = isWinLabel;
  window.isLossLabel = isLossLabel;
  window.coopOutcomeFromLabel = coopOutcomeFromLabel;
  window.resolveOutcome = resolveOutcome;
  window.extractPlayerId = extractPlayerId;
  window.extractUsername = extractUsername;
  window.readPlayerIdFromCookie = readPlayerIdFromCookie;
}

// Export for Node.js/Jest tests (CommonJS)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    BGAScraper,
    extractLabel,
    isWinLabel,
    isLossLabel,
    coopOutcomeFromLabel,
    resolveOutcome,
    extractPlayerId,
    extractUsername,
    readPlayerIdFromCookie,
    scrapeBgaPlays,
    registerBgaPlayScraper,
  };
}
