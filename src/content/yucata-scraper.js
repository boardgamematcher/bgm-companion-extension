/**
 * YucataScraper
 * Extracts play history data from the Yucata Game History page
 * Uses the DataTable API (via page-context script injection) to access all rows,
 * including those not currently visible due to pagination.
 */
function YucataScraper() {
  return {
    /**
     * Parse DataTable row objects into play objects
     * @param {Object[]} rows - Array of DataTable row data
     * @returns {Object[]} Array of parsed play objects
     */
    parseDataTableRows(rows) {
      return rows
        .map((row) => {
          if (!row.GameTypeId || !row.FinishedOnString) {
            return null;
          }

          // GameTypeId === -1 is Yucata's "Secret Mystery Game" — tournament
          // plays with the game identity intentionally masked. No real game to
          // map; drop them at the scraper so they never pollute imports or
          // unmapped logs.
          if (row.GameTypeId === -1) {
            return null;
          }

          // Convert DD.MM.YYYY to YYYY-MM-DD
          const dateParts = row.FinishedOnString.split('.');
          if (dateParts.length !== 3) {
            return null;
          }
          const date = `${dateParts[2]}-${dateParts[1]}-${dateParts[0]}`;

          // Yucata's RankingResult explicitly distinguishes all three outcomes:
          //   2 → 'win'  (sole first place)
          //   1 → 'draw' (shared first place — both players have FinalPosition=1)
          //   0 → 'loss'
          // Present on every finished game in practice. Fall back to
          // FinalPosition only if RankingResult is absent (defensive; not
          // observed in production data). FinalPosition alone can't
          // distinguish win from draw, so the fallback collapses draws into
          // 'win' — acceptable only because it never fires.
          let outcome = null;
          if (row.RankingResult === 2) {
            outcome = 'win';
          } else if (row.RankingResult === 1) {
            outcome = 'draw';
          } else if (row.RankingResult === 0) {
            outcome = 'loss';
          } else if (row.FinalPosition === 1) {
            outcome = 'win';
          } else if (typeof row.FinalPosition === 'number' && row.FinalPosition >= 2) {
            outcome = 'loss';
          }

          const rawGameId = row.GameId ?? row.ID ?? row.Id ?? null;
          const play = {
            yucataId: String(row.GameTypeId),
            gameName: row.GameTypeName,
            date,
            playerCount: row.NumPlayers,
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
     * Extract all plays from the page using DataTable API
     * Injects a script into the page context to access jQuery DataTable data,
     * which gives access to all rows regardless of pagination state.
     * @returns {Promise<Object[]>} Array of play objects
     */
    extractPlays() {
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

  const scraper = ctx.scraper || YucataScraper();
  const rawPlays = await scraper.extractPlays();

  if (rawPlays.length === 0) {
    const err = new Error(
      'No plays found on the page. Make sure you are on the Yucata Game History page.'
    );
    err.code = 'NOT_ON_YUCATA_HISTORY';
    throw err;
  }

  const mappedPlays = [];
  let unmapped = 0;

  for (const play of rawPlays) {
    const bggId = mapper.mapGameId(play.yucataId);
    if (!bggId) {
      console.warn(`Skipping unmapped Yucata game: ${play.gameName} (ID: ${play.yucataId})`);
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

  if (mappedPlays.length === 0) {
    const err = new Error('No plays could be mapped to BGG. Check the mapping table.');
    err.code = 'NO_MAPPED_PLAYS';
    throw err;
  }

  return {
    plays: mappedPlays,
    totalScraped: rawPlays.length,
    preSkipped: unmapped,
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
