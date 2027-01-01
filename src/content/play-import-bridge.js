/**
 * Unified content-side play history import bridge (BGM-1485).
 * Listens for { action: 'runPlatformImport', platform, mode: 'plays' | 'collection' },
 * invokes globalThis.__bgmPlayScrapers[platform], loads any configured mapping JSON,
 * validates/normalizes play records, emits platform-scoped playsImportProgress events,
 * and submits batches to the background service worker.
 */
(function (root) {
  const OUTCOME_MAP = {
    win: 'win',
    loss: 'loss',
    draw: 'draw',
    tie: 'draw',
    completed: null,
    na: null,
  };

  function validateAndNormalizeOutcome(outcome) {
    if (outcome === null || outcome === undefined) {
      return { valid: true, value: null };
    }
    if (typeof outcome !== 'string') {
      return { valid: false, value: null };
    }
    const key = outcome.trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(OUTCOME_MAP, key)) {
      return { valid: true, value: OUTCOME_MAP[key] };
    }
    return { valid: false, value: null };
  }

  function isValidPlayDate(raw) {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(trimmed)) return false;
    const parsed = new Date(trimmed);
    return !Number.isNaN(parsed.getTime());
  }

  function normalizePlayRecord(play, { requireBgaTableId = false, allowMissingDate = false } = {}) {
    if (!play || typeof play !== 'object') {
      return { valid: false, reason: 'invalid_record' };
    }

    const gameName = String(play.gameName ?? play.name ?? '').trim();
    if (!gameName) {
      return { valid: false, reason: 'missing_game_name' };
    }

    const gameId = play.boardgame_id ?? play.bgg_id ?? play.bggId;
    const hasValidId =
      (typeof gameId === 'number' && Number.isFinite(gameId) && gameId > 0) ||
      (typeof gameId === 'string' && gameId.trim().length > 0);
    if (!hasValidId) {
      return { valid: false, reason: 'missing_game_id' };
    }

    const rawDate = play.played_at ?? play.date;
    const hasDate = rawDate !== null && rawDate !== undefined && String(rawDate).trim() !== '';
    if (!hasDate) {
      if (!allowMissingDate) {
        return { valid: false, reason: 'invalid_date' };
      }
    } else if (!isValidPlayDate(rawDate)) {
      return { valid: false, reason: 'invalid_date' };
    }

    const outcomeRes = validateAndNormalizeOutcome(play.outcome);
    if (!outcomeRes.valid) {
      return { valid: false, reason: 'invalid_outcome' };
    }

    const tableId = play.bga_table_id ?? play.bgaTableId;
    if (requireBgaTableId && (!Number.isSafeInteger(tableId) || tableId <= 0)) {
      return { valid: false, reason: 'missing_table_id' };
    }

    const record = {
      gameName,
      boardgame_id: gameId,
      played_at: hasDate ? String(rawDate).trim() : null,
      player_count: play.player_count ?? play.playerCount ?? null,
      outcome: outcomeRes.value,
    };

    if (tableId !== undefined && tableId !== null) {
      record.bga_table_id = tableId;
    }

    const externalPlayId = play.external_play_id ?? play.externalPlayId;
    if (typeof externalPlayId === 'string' && externalPlayId.trim()) {
      record.external_play_id = externalPlayId.trim();
    }

    return { valid: true, record };
  }

  function extractCount(val) {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (Array.isArray(val)) return val.length;
    return 0;
  }

  function extractResultStats(bgRes) {
    const r = bgRes?.results || bgRes?.data || bgRes || {};
    const imported =
      typeof r.imported === 'number' ? r.imported : extractCount(r.posted ?? r.play_sessions);
    const duplicates =
      typeof r.duplicates === 'number'
        ? r.duplicates
        : typeof r.skipped_duplicates === 'number'
          ? r.skipped_duplicates
          : 0;
    const skipped = extractCount(r.skipped ?? r.skippedGames);
    const legacyReviewTableIds = Array.isArray(r.legacyReviewTableIds)
      ? r.legacyReviewTableIds
      : Array.isArray(r.legacy_review_table_ids)
        ? r.legacy_review_table_ids
        : [];
    const nextUrl =
      typeof r.nextUrl === 'string' && r.nextUrl.trim()
        ? r.nextUrl.trim()
        : typeof r.next_url === 'string' && r.next_url.trim()
          ? r.next_url.trim()
          : null;
    const rawPosted = Array.isArray(r.posted)
      ? r.posted
      : Array.isArray(r.play_sessions)
        ? r.play_sessions
        : [];
    const importedGames = [];
    const seenGames = new Set();
    for (const item of rawPosted) {
      const name = item?.gameName || item?.boardgame_name || item?.name || '';
      if (!name || seenGames.has(name.toLowerCase())) continue;
      seenGames.add(name.toLowerCase());
      importedGames.push({
        id: item?.boardgame_id ?? item?.id ?? item?.bgg_id ?? null,
        name,
        slug: item?.boardgame_slug || item?.slug || '',
        image: item?.boardgame_image || item?.image || item?.image_url || '',
        user_rating: item?.user_rating ?? null,
      });
      if (importedGames.length >= 5) break;
    }
    return { imported, duplicates, skipped, legacyReviewTableIds, nextUrl, importedGames };
  }

  function createPlayImportBridge({
    scrapers,
    runtimeApi = typeof chrome !== 'undefined' ? chrome.runtime : null,
    fetchImpl = typeof fetch !== 'undefined' ? fetch : null,
    postAction = 'postPlays',
    collectionAction = 'syncCollection',
    batchSize = 200,
  } = {}) {
    const mappingCache = new Map();
    let boundListener = null;

    function resolveScraper(platform) {
      const registry = scrapers || root.__bgmPlayScrapers || {};
      return registry[platform] || null;
    }

    function doFetch(...args) {
      if (typeof fetchImpl === 'function') return fetchImpl(...args);
      if (typeof globalThis.fetch === 'function') return globalThis.fetch(...args);
      throw new Error('No fetch function available');
    }

    async function loadMapping(mappingFile) {
      if (!mappingFile) return null;
      if (mappingCache.has(mappingFile)) return mappingCache.get(mappingFile);
      const url = runtimeApi?.getURL ? runtimeApi.getURL(mappingFile) : mappingFile;
      const res = await doFetch(url);
      if (!res || !res.ok) {
        throw new Error(`Failed to load mapping file: ${mappingFile}`);
      }
      const data = await res.json();
      mappingCache.set(mappingFile, data);
      return data;
    }

    function sendRuntimeMessage(message) {
      if (!runtimeApi || typeof runtimeApi.sendMessage !== 'function') {
        return Promise.reject(new Error('Extension runtime messaging is unavailable.'));
      }
      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err, res) => {
          if (settled) return;
          settled = true;
          if (err) reject(err);
          else resolve(res);
        };
        try {
          const maybePromise = runtimeApi.sendMessage(message, (cbRes) => {
            if (runtimeApi.lastError) {
              finish(new Error(runtimeApi.lastError.message));
            } else {
              finish(null, cbRes);
            }
          });
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(
              (res) => finish(null, res),
              (err) => finish(err)
            );
          }
        } catch (err) {
          finish(err);
        }
      });
    }

    function emitProgress(platform, mode, progress = {}) {
      if (!runtimeApi || typeof runtimeApi.sendMessage !== 'function') return;
      const payload = {
        action: 'playsImportProgress',
        platform,
        mode,
        ...progress,
      };
      try {
        const res = runtimeApi.sendMessage(payload);
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_e) {
        // Popup may be closed while import runs
      }
    }

    function buildError(err) {
      const msg = err?.message || String(err);
      let code = err?.code || err?.errorCode || null;
      if (!code && /not logged in to bgm|401/i.test(msg)) {
        code = 'BGM_AUTH_REQUIRED';
      }
      return { code, message: msg };
    }

    async function runCollectionSync(adapter, platform, ctx) {
      if (typeof adapter.syncCollection !== 'function') {
        const err = new Error(`Collection sync is not supported on ${platform}.`);
        err.code = 'UNSUPPORTED_MODE';
        throw err;
      }

      const syncRes = await adapter.syncCollection(ctx);
      let bgStats = null;
      if (syncRes && syncRes.forwardToBackground !== false && syncRes.payload) {
        const bgRes = await sendRuntimeMessage({
          action: collectionAction,
          platform,
          platformSlug: adapter.platformSlug,
          ...syncRes.payload,
        });
        if (!bgRes || !bgRes.success) {
          const err = new Error(bgRes?.error || 'Collection sync failed');
          err.code = bgRes?.errorCode || bgRes?.code || null;
          throw err;
        }
        bgStats = extractResultStats(bgRes);
      }

      const base = syncRes || {};
      const imported = bgStats
        ? bgStats.imported
        : typeof base.imported === 'number'
          ? base.imported
          : (base.owned ?? 0) + (base.wishlist ?? 0) + (base.ratings ?? 0);
      const duplicates = bgStats ? bgStats.duplicates : (base.duplicates ?? 0);
      const skipped = bgStats ? bgStats.skipped : (base.skipped ?? 0);
      const total = typeof base.total === 'number' ? base.total : imported + duplicates + skipped;

      return {
        success: true,
        platform,
        mode: 'collection',
        data: {
          ...base,
          imported,
          posted: imported,
          duplicates,
          skipped,
          total,
        },
      };
    }

    async function runPlaysImport(adapter, platform, ctx) {
      const raw = await adapter.scrapePlays(ctx);
      const rawObj = Array.isArray(raw) ? { plays: raw } : raw || {};
      const rawPlays = Array.isArray(rawObj.plays) ? rawObj.plays : [];
      const requireTableId = Boolean(adapter.requireBgaTableId || platform === 'bga');
      const allowMissingDate = Boolean(adapter.allowMissingDate);

      const validPlays = [];
      let invalidSkipped = 0;
      let extraMissingTableId = 0;

      for (const play of rawPlays) {
        const check = normalizePlayRecord(play, {
          requireBgaTableId: requireTableId,
          allowMissingDate,
        });
        if (check.valid) {
          validPlays.push(check.record);
        } else if (check.reason === 'missing_table_id') {
          extraMissingTableId++;
        } else {
          invalidSkipped++;
        }
      }

      const preSkipped = (rawObj.preSkipped ?? 0) + invalidSkipped;
      const missingTableId = (rawObj.missingTableId ?? 0) + extraMissingTableId;
      const totalScraped = rawObj.totalScraped ?? rawPlays.length + preSkipped + missingTableId;

      if (validPlays.length === 0) {
        if (rawObj.allowEmptySummary) {
          return {
            success: true,
            platform,
            mode: 'plays',
            data: {
              imported: 0,
              posted: 0,
              duplicates: 0,
              skipped: preSkipped,
              total: totalScraped,
              scraped: totalScraped,
              missingTableId,
              legacyReviewTableIds: rawObj.legacyReviewTableIds || [],
              ...(rawObj.playerStats !== undefined ? { playerStats: rawObj.playerStats } : {}),
            },
          };
        }
        const err = new Error('No plays found.');
        err.code = 'NO_PLAYS_FOUND';
        throw err;
      }

      const totalToSend = validPlays.length;
      const chunkSize = Math.max(1, Number(batchSize) || 200);
      emitProgress(platform, 'plays', {
        phase: 'sending',
        fetched: totalToSend,
        current: 0,
        sent: 0,
        total: totalToSend,
      });

      let totalImported = 0;
      let totalDuplicates = 0;
      let backendSkipped = 0;
      let nextUrl = null;
      const legacyReviewTableIds = [...(rawObj.legacyReviewTableIds || [])];
      const importedGames = [];
      const seenImportedGames = new Set();
      let sentSoFar = 0;

      for (let i = 0; i < totalToSend; i += chunkSize) {
        const chunk = validPlays.slice(i, i + chunkSize);
        const msg = {
          action: postAction,
          platform,
          source: `${platform}_import`,
          platformSlug: adapter.platformSlug,
          plays: chunk,
        };
        if (i === 0 && rawObj.bgaPlayerId) {
          msg.bgaPlayerId = String(rawObj.bgaPlayerId);
          if (rawObj.bgaUsername) msg.bgaUsername = String(rawObj.bgaUsername);
        }
        if (i === 0 && typeof rawObj.sourceUsername === 'string' && rawObj.sourceUsername.trim()) {
          msg.sourceUsername = rawObj.sourceUsername.trim();
        }
        const bgRes = await sendRuntimeMessage(msg);

        if (!bgRes || !bgRes.success) {
          const err = new Error(bgRes?.error || 'Play import failed');
          err.code = bgRes?.errorCode || bgRes?.code || null;
          throw err;
        }

        const chunkStats = extractResultStats(bgRes);
        totalImported += chunkStats.imported;
        totalDuplicates += chunkStats.duplicates;
        backendSkipped += chunkStats.skipped;
        if (!nextUrl && chunkStats.nextUrl) {
          nextUrl = chunkStats.nextUrl;
        }
        legacyReviewTableIds.push(...chunkStats.legacyReviewTableIds);
        for (const game of chunkStats.importedGames || []) {
          const key = game.name.toLowerCase();
          if (seenImportedGames.has(key) || importedGames.length >= 5) continue;
          seenImportedGames.add(key);
          importedGames.push(game);
        }

        sentSoFar += chunk.length;
        emitProgress(platform, 'plays', {
          phase: 'sending',
          fetched: totalToSend,
          current: sentSoFar,
          sent: sentSoFar,
          total: totalToSend,
        });
      }

      let matchedOpponentsCount;
      if (platform === 'yucata' && Array.isArray(rawObj.opponents)) {
        try {
          const oppRes = await sendRuntimeMessage({
            action: 'postYucataOpponents',
            opponents: rawObj.opponents,
          });
          if (oppRes?.success && typeof oppRes.result?.matched_count === 'number') {
            matchedOpponentsCount = oppRes.result.matched_count;
          }
        } catch (_err) {
          // Non-fatal: play import succeeded; opponent matching is best-effort.
        }
      }

      if (
        platform === 'yucata' &&
        Array.isArray(rawObj.unmappedGames) &&
        rawObj.unmappedGames.length > 0
      ) {
        sendRuntimeMessage({
          action: 'reportYucataUnmappedGames',
          games: rawObj.unmappedGames,
        }).catch(() => {});
      }

      return {
        success: true,
        platform,
        mode: 'plays',
        data: {
          imported: totalImported,
          posted: totalImported,
          duplicates: totalDuplicates,
          skipped: preSkipped + backendSkipped,
          total: totalScraped,
          scraped: totalScraped,
          missingTableId,
          legacyReviewTableIds,
          ...(importedGames.length ? { importedGames } : {}),
          ...(nextUrl ? { nextUrl } : {}),
          ...(rawObj.playerStats !== undefined ? { playerStats: rawObj.playerStats } : {}),
          ...(matchedOpponentsCount !== undefined ? { matchedOpponentsCount } : {}),
        },
      };
    }

    async function handleRequest(request) {
      const platform = request?.platform;
      const mode = request?.mode || 'plays';
      const adapter = resolveScraper(platform);

      if (!adapter) {
        return {
          success: false,
          platform,
          mode,
          errorCode: 'UNKNOWN_PLATFORM',
          error: `Unsupported platform: ${platform}`,
        };
      }

      try {
        const mappingData = await loadMapping(adapter.mappingFile);
        const ctx = {
          mappingData,
          fetchImpl,
          runtimeApi,
          options: request?.options,
          onProgress: (progress) => emitProgress(platform, mode, progress),
        };

        if (mode === 'collection') {
          return await runCollectionSync(adapter, platform, ctx);
        }
        return await runPlaysImport(adapter, platform, ctx);
      } catch (err) {
        if (
          platform === 'yucata' &&
          Array.isArray(err?.unmappedGames) &&
          err.unmappedGames.length > 0
        ) {
          sendRuntimeMessage({
            action: 'reportYucataUnmappedGames',
            games: err.unmappedGames,
          }).catch(() => {});
        }
        const { code, message } = buildError(err);
        return {
          success: false,
          platform,
          mode,
          errorCode: code,
          code,
          error: message,
        };
      }
    }

    function attach() {
      if (!runtimeApi?.onMessage?.addListener || boundListener) return;
      boundListener = (request, _sender, sendResponse) => {
        if (request?.action === 'pingPlayImportBridge') {
          sendResponse({ pong: true, ready: Boolean(resolveScraper(request.platform)) });
          return false;
        }
        if (request?.action !== 'runPlatformImport') return;
        handleRequest(request).then(sendResponse);
        return true;
      };
      runtimeApi.onMessage.addListener(boundListener);
    }

    function detach() {
      if (boundListener && runtimeApi?.onMessage?.removeListener) {
        runtimeApi.onMessage.removeListener(boundListener);
      }
      boundListener = null;
    }

    return {
      handleRequest,
      attach,
      detach,
    };
  }

  root.createPlayImportBridge = createPlayImportBridge;

  // Auto-attach once in browser content-script contexts (skip when required by Jest).
  if (
    typeof module === 'undefined' &&
    typeof chrome !== 'undefined' &&
    chrome.runtime?.onMessage &&
    !root.__bgmPlayImportBridgeBound
  ) {
    root.__bgmPlayImportBridgeBound = true;
    createPlayImportBridge().attach();
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      createPlayImportBridge,
      validateAndNormalizeOutcome,
      isValidPlayDate,
      normalizePlayRecord,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
