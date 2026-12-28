// Privacy-first organic GTIN-14 observation reporter (BGM-1514).
// Loaded in service-worker (importScripts) and Jest (CommonJS).

const GTIN_OBSERVED_CACHE_KEY = 'gtinObservedCache';
const STORE_LINK_OBSERVED_CACHE_KEY = 'storeLinkObservedCache';
const GTIN_ENRICHMENT_SETTING_KEY = 'gtinEnrichmentEnabled';
const GTIN_OBSERVED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GTIN_OBSERVED_MAX_ENTRIES = 500;
const MIN_TITLE_EXACT_CONFIDENCE = 0.94;
const NON_RETAIL_DOMAINS = [
  'boardgamearena.com',
  'boardgamegeek.com',
  'boardgamematcher.com',
  'tabletopia.com',
  'ludopedia.com.br',
  'yucata.de',
];
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function isNonRetailDomain(domain) {
  return NON_RETAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

function normalizeRetailDomain(rawDomain) {
  if (typeof rawDomain !== 'string') return null;
  let cleaned = rawDomain.trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned.startsWith('www.')) cleaned = cleaned.slice(4);
  if (!DOMAIN_RE.test(cleaned)) return null;
  if (isNonRetailDomain(cleaned)) return null;
  return cleaned;
}

function normalizePersonName(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function designersMatchGame(shopDesigner, game) {
  const catalogList = Array.isArray(game?.designers)
    ? game.designers
    : typeof game?.designer === 'string' && game.designer.trim()
      ? [game.designer]
      : null;
  if (!catalogList || catalogList.length === 0) return true;
  const known = new Set(catalogList.map(normalizePersonName).filter(Boolean));
  if (known.size === 0) return true;
  const whole = normalizePersonName(shopDesigner);
  if (known.has(whole)) return true;
  const parts = String(shopDesigner)
    .split(/\s*(?:,|\/|&|\band\b|\bet\b)\s*/i)
    .map(normalizePersonName)
    .filter(Boolean);
  return parts.length > 0 && parts.every((p) => known.has(p));
}

function publishersMatchGame(shopPublisher, game) {
  const catalogList = Array.isArray(game?.publishers)
    ? game.publishers
    : typeof game?.publisher === 'string' && game.publisher.trim()
      ? [game.publisher]
      : null;
  if (!catalogList || catalogList.length === 0) return true;
  const target = normalizePersonName(shopPublisher);
  if (!target) return false;
  for (const pub of catalogList) {
    const known = normalizePersonName(pub);
    if (!known) continue;
    if (
      target === known ||
      (target.length >= 4 &&
        known.length >= 4 &&
        (target.includes(known) || known.includes(target)))
    ) {
      return true;
    }
  }
  return false;
}

function normalizeExternalId(raw) {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    return String(raw);
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (
    !cleaned ||
    cleaned.length > 128 ||
    cleaned.includes('://') ||
    cleaned.includes('/') ||
    /\s/.test(cleaned)
  ) {
    return null;
  }
  return cleaned;
}

function normalizeGtin14String(raw) {
  return typeof raw === 'string' && /^\d{14}$/.test(raw.trim()) ? raw.trim() : null;
}

function hasStrictPlayerRange(opts, game) {
  const range = opts.playerRange;
  return Boolean(
    range &&
    Number.isSafeInteger(range.min) &&
    Number.isSafeInteger(range.max) &&
    range.min >= 1 &&
    range.max >= range.min &&
    game.min_players === range.min &&
    game.max_players === range.max
  );
}

function createGtinObserver({ bgmClient, storageLocal, now = Date.now } = {}) {
  const client = bgmClient || globalThis.BgmClient;
  const storage = storageLocal || globalThis.chrome?.storage?.local;
  const pendingKeys = new Set();

  async function isEnabled() {
    if (!storage || typeof storage.get !== 'function') return true;
    try {
      const res = await storage.get(GTIN_ENRICHMENT_SETTING_KEY);
      return res?.[GTIN_ENRICHMENT_SETTING_KEY] !== false;
    } catch {
      return true;
    }
  }

  async function readObservedCache(cacheKey = GTIN_OBSERVED_CACHE_KEY) {
    if (!storage || typeof storage.get !== 'function') return {};
    try {
      const res = await storage.get(cacheKey);
      const raw = res?.[cacheKey];
      if (!raw || typeof raw !== 'object') return {};
      const cutoff = now() - GTIN_OBSERVED_TTL_MS;
      const pruned = {};
      for (const [k, ts] of Object.entries(raw)) {
        if (typeof ts === 'number' && ts > cutoff) {
          pruned[k] = ts;
        }
      }
      return pruned;
    } catch {
      return {};
    }
  }

  async function markObserved(dedupeKey, cacheKey = GTIN_OBSERVED_CACHE_KEY) {
    if (!storage || typeof storage.set !== 'function') return;
    try {
      const cache = await readObservedCache(cacheKey);
      cache[dedupeKey] = now();
      const entries = Object.entries(cache);
      if (entries.length > GTIN_OBSERVED_MAX_ENTRIES) {
        entries.sort((a, b) => b[1] - a[1]);
        const trimmed = Object.fromEntries(entries.slice(0, GTIN_OBSERVED_MAX_ENTRIES));
        await storage.set({ [cacheKey]: trimmed });
        return;
      }
      await storage.set({ [cacheKey]: cache });
    } catch {
      // Ignore storage write failures
    }
  }

  function buildStrictDesignerEvidence(opts, game) {
    const validTitle = typeof opts.title === 'string' && opts.title.trim().length > 0;
    const validDesigner = typeof opts.designer === 'string' && opts.designer.trim().length > 0;
    if (
      opts.resolvedBy === 'title_exact' &&
      validTitle &&
      validDesigner &&
      hasStrictPlayerRange(opts, game) &&
      designersMatchGame(opts.designer, game)
    ) {
      return {
        title: opts.title.trim(),
        designer: opts.designer.trim(),
        min_players: opts.playerRange.min,
        max_players: opts.playerRange.max,
      };
    }
    return null;
  }

  function buildPayload(opts) {
    const gtin14 = normalizeGtin14String(opts?.gtin);
    if (!gtin14) return { skipReason: 'invalid_gtin' };
    if (opts.resolvedBy === 'gtin' || opts.resolvedBy === 'gtin14' || opts.gtinKnown === true) {
      return { skipReason: 'already_known_gtin' };
    }

    const shopDomain = normalizeRetailDomain(opts.shopDomain);
    if (!shopDomain) return { skipReason: 'invalid_domain' };

    const game = opts.game;
    if (!game || game.id == null) return { skipReason: 'missing_game' };

    if (opts.resolvedBy === 'bgg_id' && Number.isSafeInteger(opts.bggId) && opts.bggId > 0) {
      return {
        shopDomain,
        payload: {
          gtin14,
          bgg_id: opts.bggId,
          boardgame_id: String(game.id),
          confidence_signal: 'direct_bgg_link',
          shop_domain: shopDomain,
        },
      };
    }

    const evidence = buildStrictDesignerEvidence(opts, game);
    if (evidence) {
      return {
        shopDomain,
        payload: {
          gtin14,
          boardgame_id: String(game.id),
          confidence_signal: 'strict_title_designer_players',
          shop_domain: shopDomain,
          evidence,
        },
      };
    }

    return { skipReason: 'low_confidence' };
  }

  function collectValidGtin14s(opts) {
    const seen = new Set();
    for (const candidate of [opts?.gtin, ...(Array.isArray(opts?.gtins) ? opts.gtins : [])]) {
      const normalized = normalizeGtin14String(candidate);
      if (normalized) seen.add(normalized);
    }
    return [...seen];
  }

  function buildStoreLinkPayload(opts, overrideGtin14 = null) {
    if (opts?.pageType && opts.pageType !== 'product') return { skipReason: 'not_pdp' };

    const externalId = normalizeExternalId(opts?.externalId);
    if (!externalId) return { skipReason: 'invalid_external_id' };

    const shopDomain = normalizeRetailDomain(opts?.shopDomain);
    if (!shopDomain) return { skipReason: 'invalid_domain' };

    const game = opts?.game;
    if (!game || game.id == null) return { skipReason: 'missing_game' };

    const gtinList = collectValidGtin14s(opts);
    const gtin14 = overrideGtin14 || gtinList[0] || null;
    const hasVerifiedBggId =
      opts.resolvedBy === 'bgg_id' && Number.isSafeInteger(opts?.bggId) && opts.bggId > 0;
    const base = {
      shop_domain: shopDomain,
      external_id: externalId,
      boardgame_id: String(game.id),
      ...(gtin14 ? { gtin14 } : {}),
      ...(hasVerifiedBggId ? { bgg_id: opts.bggId } : {}),
    };

    if (hasVerifiedBggId) {
      return {
        shopDomain,
        payload: { ...base, confidence_signal: 'direct_bgg_link' },
      };
    }

    if (
      (opts.resolvedBy === 'gtin' || opts.resolvedBy === 'gtin14' || opts.gtinKnown === true) &&
      gtin14
    ) {
      return {
        shopDomain,
        gtinCandidates: gtinList,
        payload: { ...base, confidence_signal: 'verified_gtin14' },
      };
    }

    const validSku = typeof opts.sku === 'string' && opts.sku.trim() ? opts.sku.trim() : null;
    if (opts.resolvedBy === 'sku' && validSku) {
      return {
        shopDomain,
        payload: { ...base, sku: validSku, confidence_signal: 'verified_sku' },
      };
    }

    const designerEvidence = buildStrictDesignerEvidence(opts, game);
    if (designerEvidence) {
      return {
        shopDomain,
        payload: {
          ...base,
          confidence_signal: 'strict_title_designer_players',
          evidence: designerEvidence,
        },
      };
    }

    const validTitle = typeof opts.title === 'string' && opts.title.trim().length > 0;
    const validPublisher = typeof opts.publisher === 'string' && opts.publisher.trim().length > 0;
    if (
      opts.resolvedBy === 'title_exact' &&
      validTitle &&
      validPublisher &&
      hasStrictPlayerRange(opts, game) &&
      publishersMatchGame(opts.publisher, game)
    ) {
      return {
        shopDomain,
        payload: {
          ...base,
          confidence_signal: 'title_exact_publisher_players',
          evidence: {
            title: opts.title.trim(),
            publisher: opts.publisher.trim(),
            min_players: opts.playerRange.min,
            max_players: opts.playerRange.max,
          },
        },
      };
    }

    const confidence = typeof opts.confidence === 'number' ? opts.confidence : 0;
    if (
      opts.resolvedBy === 'title_exact' &&
      validTitle &&
      confidence >= MIN_TITLE_EXACT_CONFIDENCE &&
      confidence <= 1.0 &&
      opts.isBoardgameCategory === true &&
      Boolean(opts.isBundle) === false
    ) {
      return {
        shopDomain,
        payload: {
          ...base,
          confidence_signal: 'title_exact_boardgame_category',
          evidence: {
            title: opts.title.trim(),
            page_type: 'product',
            resolved_by: 'title_exact',
            confidence,
            is_boardgame_category: true,
            is_bundle: false,
          },
        },
      };
    }

    return { skipReason: 'low_confidence' };
  }

  async function submitWithDedupe(built, dedupeKey, cacheKey, submitFn, { alternateGtins } = {}) {
    if (built.skipReason) {
      return { sent: false, reason: built.skipReason };
    }
    if (!(await isEnabled())) {
      return { sent: false, reason: 'opted_out' };
    }
    if (pendingKeys.has(dedupeKey)) {
      return { sent: false, reason: 'deduped' };
    }
    const cache = await readObservedCache(cacheKey);
    if (Object.prototype.hasOwnProperty.call(cache, dedupeKey)) {
      return { sent: false, reason: 'deduped' };
    }

    pendingKeys.add(dedupeKey);
    try {
      const candidates =
        Array.isArray(alternateGtins) && alternateGtins.length > 1
          ? alternateGtins
          : [built.payload.gtin14];
      let lastRes = null;
      for (const candidateGtin of candidates) {
        const payload =
          candidateGtin && candidateGtin !== built.payload.gtin14
            ? { ...built.payload, gtin14: candidateGtin }
            : built.payload;
        lastRes = await submitFn(payload);
        if (lastRes?.ok) {
          await markObserved(dedupeKey, cacheKey);
          return {
            sent: true,
            status: lastRes.status ?? 200,
            signal: built.payload.confidence_signal,
          };
        }
        const status = lastRes?.status ?? 0;
        if (status !== 422) {
          if (status === 400) await markObserved(dedupeKey, cacheKey);
          return {
            sent: false,
            status,
            signal: built.payload.confidence_signal,
          };
        }
      }
      const finalStatus = lastRes?.status ?? 0;
      if (finalStatus === 400 || finalStatus === 422) {
        await markObserved(dedupeKey, cacheKey);
      }
      return {
        sent: false,
        status: finalStatus,
        signal: built.payload.confidence_signal,
      };
    } catch {
      return { sent: false, reason: 'network_error' };
    } finally {
      pendingKeys.delete(dedupeKey);
    }
  }

  async function maybeObserve(opts = {}) {
    if (!client || typeof client.submitGtinObservation !== 'function') {
      return { sent: false, reason: 'unavailable' };
    }
    const built = buildPayload(opts);
    const dedupeKey = built.payload
      ? `${built.payload.gtin14}:${built.payload.boardgame_id}:${built.shopDomain}`
      : '';
    return submitWithDedupe(built, dedupeKey, GTIN_OBSERVED_CACHE_KEY, (p) =>
      client.submitGtinObservation(p)
    );
  }

  async function maybeObserveStoreLink(opts = {}) {
    if (!client || typeof client.submitStoreLinkObservation !== 'function') {
      return { sent: false, reason: 'unavailable' };
    }
    const built = buildStoreLinkPayload(opts);
    const dedupeKey = built.payload
      ? `store:${built.shopDomain}:${built.payload.external_id}:${built.payload.boardgame_id}`
      : '';
    return submitWithDedupe(
      built,
      dedupeKey,
      STORE_LINK_OBSERVED_CACHE_KEY,
      (p) => client.submitStoreLinkObservation(p),
      { alternateGtins: built.gtinCandidates }
    );
  }

  return { maybeObserve, maybeObserveStoreLink };
}

globalThis.createGtinObserver = createGtinObserver;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GTIN_ENRICHMENT_SETTING_KEY,
    GTIN_OBSERVED_CACHE_KEY,
    STORE_LINK_OBSERVED_CACHE_KEY,
    GTIN_OBSERVED_TTL_MS,
    createGtinObserver,
    normalizeRetailDomain,
  };
}
