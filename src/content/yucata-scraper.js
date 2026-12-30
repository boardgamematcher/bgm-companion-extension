/**
 * YucataScraper
 * Extracts play history data from the Yucata Game History page
 * Uses the DataTable API (via page-context script injection) to access all rows,
 * including those not currently visible due to pagination.
 */
function YucataScraper(fetchFn) {
  const _fetch = fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);

  return {
    /**
     * Detect logged-in Yucata username from the portal menu or current URL.
     * @returns {string|null}
     */
    getLoggedInUsername() {
      if (typeof document !== 'undefined') {
        const link = document.querySelector(
          '#playerMenu a[href*="/Ranking/"], #playerMenu a[href*="/User/"]'
        );
        const href = link?.getAttribute?.('href') || '';
        const m = href.match(/\/(?:Ranking|User)\/([^/?#]+)/i);
        if (m && m[1]) return decodeURIComponent(m[1]);
      }
      if (typeof window !== 'undefined' && window.location?.pathname) {
        const m = window.location.pathname.match(/\/(?:Ranking|User)\/([^/?#]+)/i);
        if (m && m[1]) return decodeURIComponent(m[1]);
      }
      return null;
    },

    /**
     * Parse DataTable row objects (new camelCase API or legacy PascalCase) into play objects
     * @param {Object[]} rows - Array of DataTable row data
     * @returns {Object[]} Array of parsed play objects
     */
    parseDataTableRows(rows) {
      return rows
        .map((row) => {
          const gameTypeId = row.GameTypeId ?? row.gameTypeId;
          const finishedOnString = row.FinishedOnString ?? row.finishedOnString;
          const finishedOnIso = row.FinishedOn ?? row.finishedOn;
          if (!gameTypeId || (!finishedOnString && !finishedOnIso)) {
            return null;
          }

          // GameTypeId === -1 is Yucata's "Secret Mystery Game" — tournament
          // plays with the game identity intentionally masked. No real game to
          // map; drop them at the scraper so they never pollute imports or
          // unmapped logs.
          if (gameTypeId === -1) {
            return null;
          }

          let date = null;
          if (finishedOnString) {
            // Convert DD.MM.YYYY to YYYY-MM-DD
            const dateParts = String(finishedOnString).split('.');
            if (dateParts.length === 3) {
              date = `${dateParts[2]}-${dateParts[1]}-${dateParts[0]}`;
            }
          }
          if (!date && finishedOnIso) {
            const isoMatch = String(finishedOnIso).match(/^(\d{4}-\d{2}-\d{2})/);
            if (isoMatch) date = isoMatch[1];
          }
          if (!date) return null;

          // Yucata's RankingResult explicitly distinguishes all three outcomes:
          //   2 → 'win'  (sole first place)
          //   1 → 'draw' (shared first place — both players have FinalPosition=1)
          //   0 → 'loss'
          const rankingResult = row.RankingResult ?? row.rankingResult;
          const finalPosition = row.FinalPosition ?? row.finalPosition;
          let outcome = null;
          if (rankingResult === 2) {
            outcome = 'win';
          } else if (rankingResult === 1) {
            outcome = 'draw';
          } else if (rankingResult === 0) {
            outcome = 'loss';
          } else if (finalPosition === 1) {
            outcome = 'win';
          } else if (typeof finalPosition === 'number' && finalPosition >= 2) {
            outcome = 'loss';
          }

          const rawGameId = row.GameId ?? row.gameId ?? row.ID ?? row.Id ?? null;
          const gameName = row.GameTypeName ?? row.gameName ?? row.gameTypeName ?? '';
          const playerCount = row.NumPlayers ?? row.numPlayers ?? row.totalNumPlayers ?? null;
          const play = {
            yucataId: String(gameTypeId),
            gameName,
            date,
            playerCount,
            outcome,
          };
          if (rawGameId !== null && rawGameId !== undefined && String(rawGameId).trim()) {
            play.external_play_id = `yucata:${String(rawGameId).trim()}`;
          }
          return play;
        })
        .filter((play) => play !== null);
    },

    /**
     * Fetch all plays directly via Yucata's JSON API (/api/user/by-login +
     * POST /api/datatables/{userId}/ranking-details). Works on any logged-in
     * Yucata page without requiring the legacy /en/GameHistory route or jQuery.
     */
    async extractPlaysFromApi(login, onProgress) {
      if (!_fetch) throw new Error('Fetch API unavailable');
      const userRes = await _fetch(`/api/user/by-login/${encodeURIComponent(login)}`, {
        credentials: 'same-origin',
      });
      if (userRes.status === 401 || userRes.status === 403) {
        const err = new Error('Not logged in to Yucata.');
        err.code = 'NOT_LOGGED_IN_YUCATA';
        throw err;
      }
      if (!userRes.ok) {
        throw new Error(`Yucata user lookup failed: HTTP ${userRes.status}`);
      }
      const userData = await userRes.json();
      const userId = userData?.userId ?? userData?.userID ?? userData?.id;
      if (!userId) {
        const err = new Error('Could not resolve Yucata user ID.');
        err.code = 'NOT_LOGGED_IN_YUCATA';
        throw err;
      }

      const PAGE_SIZE = 1000;
      const endpoint = `/api/datatables/${encodeURIComponent(String(userId))}/ranking-details`;
      const fetchPage = async (draw, start) => {
        const res = await _fetch(endpoint, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            draw,
            start,
            length: PAGE_SIZE,
            search: { value: '', regex: false },
            order: [],
            columns: [],
          }),
        });
        if (res.status === 401 || res.status === 403) {
          const err = new Error('Not logged in to Yucata.');
          err.code = 'NOT_LOGGED_IN_YUCATA';
          throw err;
        }
        if (!res.ok) {
          throw new Error(`Yucata history fetch failed: HTTP ${res.status}`);
        }
        return res.json();
      };

      const firstPage = await fetchPage(1, 0);
      const total = Number(firstPage?.recordsTotal || 0);
      const allRows = Array.isArray(firstPage?.data)
        ? [...firstPage.data]
        : Array.isArray(firstPage?.aaData)
          ? [...firstPage.aaData]
          : [];

      if (typeof onProgress === 'function') {
        onProgress({ phase: 'fetching', current: allRows.length, total });
      }

      let draw = 2;
      for (let start = PAGE_SIZE; start < total; start += PAGE_SIZE) {
        const page = await fetchPage(draw++, start);
        const rows = Array.isArray(page?.data)
          ? page.data
          : Array.isArray(page?.aaData)
            ? page.aaData
            : [];
        allRows.push(...rows);
        if (typeof onProgress === 'function') {
          onProgress({ phase: 'fetching', current: allRows.length, total });
        }
        if (rows.length < PAGE_SIZE) break;
      }

      return this.parseDataTableRows(allRows);
    },

    /**
     * Extract all plays from Yucata.
     * Prefers the new Yucata JSON API (works from any logged-in page); falls
     * back to legacy DataTable page-context injection if a DataTable is mounted.
     * @returns {Promise<Object[]>} Array of play objects
     */
    extractPlays(onProgress) {
      const login = this.getLoggedInUsername();
      if (login && _fetch) {
        return this.extractPlaysFromApi(login, onProgress);
      }

      const hasLegacyTable =
        typeof document !== 'undefined' &&
        Boolean(document.getElementById('divPlayerRankingListTable'));
      if (!hasLegacyTable && !login) {
        const err = new Error('Not logged in to Yucata.');
        err.code = 'NOT_LOGGED_IN_YUCATA';
        return Promise.reject(err);
      }

      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          window.removeEventListener('message', handler);
          reject(new Error('Timed out waiting for Yucata DataTable data'));
        }, 60000);

        const handler = (event) => {
          if (event.data && event.data.type === 'bgm-yucata-data') {
            window.removeEventListener('message', handler);
            clearTimeout(timeout);
            if (event.data.error) {
              const err = new Error(event.data.error);
              if (event.data.errorCode) err.code = event.data.errorCode;
              reject(err);
            } else {
              resolve(this.parseDataTableRows(event.data.plays));
            }
          }
        };
        window.addEventListener('message', handler);

        // Inject script into page context to access DataTable API
        const script = document.createElement('script');
        script.src = chrome.runtime.getURL('src/content/yucata-page-extract.js');
        document.documentElement.appendChild(script);
        script.remove();
      });
    },
  };
}

async function scrapeYucataPlays(ctx = {}) {
  const mapper =
    ctx.mapper || (typeof YucataMapper === 'function' ? YucataMapper(ctx.mappingData || {}) : null);
  if (!mapper) {
    throw new Error('YucataMapper is unavailable.');
  }

  const scraper = ctx.scraper || YucataScraper(ctx.fetchImpl);
  const rawLogin =
    typeof scraper.getLoggedInUsername === 'function' ? scraper.getLoggedInUsername() : null;
  const sourceUsername = typeof rawLogin === 'string' && rawLogin.trim() ? rawLogin.trim() : null;
  const rawPlays = await scraper.extractPlays(ctx.onProgress);

  if (rawPlays.length === 0) {
    const err = new Error(
      'No plays found on the page. Make sure you are on the Yucata Game History page.'
    );
    err.code = 'NOT_ON_YUCATA_HISTORY';
    throw err;
  }

  const mappedPlays = [];
  let unmapped = 0;
  const unmappedGames = new Set();

  for (const play of rawPlays) {
    const bggId = mapper.mapGameId(play.yucataId);
    if (!bggId) {
      unmappedGames.add(`${play.gameName} (ID: ${play.yucataId})`);
      unmapped++;
      continue;
    }
    mappedPlays.push({
      gameName: play.gameName,
      boardgame_id: bggId,
      played_at: play.date,
      player_count: play.playerCount,
      outcome: play.outcome,
      ...(play.external_play_id && { external_play_id: play.external_play_id }),
    });
  }

  if (unmappedGames.size > 0) {
    console.debug('[BGM] Yucata import: skipped unmapped games:', [...unmappedGames].join(', '));
  }

  if (mappedPlays.length === 0) {
    const err = new Error('No plays could be mapped to BGG. Check the mapping table.');
    err.code = 'NO_MAPPED_PLAYS';
    throw err;
  }

  return {
    plays: mappedPlays,
    totalScraped: rawPlays.length,
    preSkipped: unmapped,
    ...(sourceUsername ? { sourceUsername } : {}),
  };
}

function registerYucataPlayScraper(registry = globalThis) {
  registry.__bgmPlayScrapers = registry.__bgmPlayScrapers || {};
  registry.__bgmPlayScrapers.yucata = {
    platform: 'yucata',
    platformSlug: 'yucata',
    mappingFile: 'patterns/yucata-mapping.json',
    scrapePlays: scrapeYucataPlays,
  };
  return registry.__bgmPlayScrapers.yucata;
}

registerYucataPlayScraper();

YucataScraper.scrapeYucataPlays = scrapeYucataPlays;
YucataScraper.registerYucataPlayScraper = registerYucataPlayScraper;

// Export to global scope for use in content scripts
if (typeof window !== 'undefined') {
  window.YucataScraper = YucataScraper;
}

// Export for Node.js/Jest tests (CommonJS)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = YucataScraper;
}
