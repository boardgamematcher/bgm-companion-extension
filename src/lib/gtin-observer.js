// Privacy-first organic GTIN-14 observation reporter (BGM-1514).
// Loaded in service-worker (importScripts) and Jest (CommonJS).

const GTIN_OBSERVED_CACHE_KEY = 'gtinObservedCache';
const GTIN_ENRICHMENT_SETTING_KEY = 'gtinEnrichmentEnabled';
const GTIN_OBSERVED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GTIN_OBSERVED_MAX_ENTRIES = 500;
const NON_RETAIL_DOMAINS = new Set([
  'boardgamearena.com',
  'en.boardgamearena.com',
  'boardgamegeek.com',
  'boardgamematcher.com',
  'tabletopia.com',
  'ludopedia.com.br',
  'yucata.de',
]);
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function normalizeRetailDomain(rawDomain) {
  if (typeof rawDomain !== 'string') return null;
  let cleaned = rawDomain.trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned.startsWith('www.')) cleaned = cleaned.slice(4);
  if (!DOMAIN_RE.test(cleaned)) return null;
  if (NON_RETAIL_DOMAINS.has(cleaned)) return null;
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

  async function readObservedCache() {
    if (!storage || typeof storage.get !== 'function') return {};
    try {
      const res = await storage.get(GTIN_OBSERVED_CACHE_KEY);
      const raw = res?.[GTIN_OBSERVED_CACHE_KEY];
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

  async function markObserved(dedupeKey) {
    if (!storage || typeof storage.set !== 'function') return;
    try {
      const cache = await readObservedCache();
      cache[dedupeKey] = now();
      const entries = Object.entries(cache);
      if (entries.length > GTIN_OBSERVED_MAX_ENTRIES) {
        entries.sort((a, b) => b[1] - a[1]);
        const trimmed = Object.fromEntries(entries.slice(0, GTIN_OBSERVED_MAX_ENTRIES));
        await storage.set({ [GTIN_OBSERVED_CACHE_KEY]: trimmed });
        return;
      }
      await storage.set({ [GTIN_OBSERVED_CACHE_KEY]: cache });
    } catch {
      // Ignore storage write failures
    }
  }

  function buildPayload(opts) {
    const gtin14 =
      typeof opts?.gtin === 'string' && /^\d{14}$/.test(opts.gtin.trim()) ? opts.gtin.trim() : null;
    if (!gtin14) return { skipReason: 'invalid_gtin' };
    if (opts.resolvedBy === 'gtin' || opts.gtinKnown === true) {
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

    const validTitle = typeof opts.title === 'string' && opts.title.trim().length > 0;
    const validDesigner = typeof opts.designer === 'string' && opts.designer.trim().length > 0;
    const range = opts.playerRange;
    const validRange =
      range &&
      Number.isSafeInteger(range.min) &&
      Number.isSafeInteger(range.max) &&
      range.min >= 1 &&
      range.max >= range.min &&
      game.min_players === range.min &&
      game.max_players === range.max;

    if (
      opts.resolvedBy === 'title_exact' &&
      validTitle &&
      validDesigner &&
      validRange &&
      designersMatchGame(opts.designer, game)
    ) {
      return {
        shopDomain,
        payload: {
          gtin14,
          boardgame_id: String(game.id),
          confidence_signal: 'strict_title_designer_players',
          shop_domain: shopDomain,
          evidence: {
            title: opts.title.trim(),
            designer: opts.designer.trim(),
            min_players: range.min,
            max_players: range.max,
          },
        },
      };
    }

    return { skipReason: 'low_confidence' };
  }

  async function maybeObserve(opts = {}) {
    if (!client || typeof client.submitGtinObservation !== 'function') {
      return { sent: false, reason: 'unavailable' };
    }

    const built = buildPayload(opts);
    if (built.skipReason) {
      return { sent: false, reason: built.skipReason };
    }

    if (!(await isEnabled())) {
      return { sent: false, reason: 'opted_out' };
    }

    const { payload, shopDomain } = built;
    const dedupeKey = `${payload.gtin14}:${payload.boardgame_id}:${shopDomain}`;
    if (pendingKeys.has(dedupeKey)) {
      return { sent: false, reason: 'deduped' };
    }
    const cache = await readObservedCache();
    if (Object.prototype.hasOwnProperty.call(cache, dedupeKey)) {
      return { sent: false, reason: 'deduped' };
    }

    pendingKeys.add(dedupeKey);
    try {
      const res = await client.submitGtinObservation(payload);
      const status = res?.status ?? 0;
      if (res?.ok || status === 400 || status === 422) {
        await markObserved(dedupeKey);
      }
      return {
        sent: Boolean(res?.ok),
        status,
        signal: payload.confidence_signal,
      };
    } catch {
      return { sent: false, reason: 'network_error' };
    } finally {
      pendingKeys.delete(dedupeKey);
    }
  }

  return { maybeObserve };
}

globalThis.createGtinObserver = createGtinObserver;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GTIN_ENRICHMENT_SETTING_KEY,
    GTIN_OBSERVED_CACHE_KEY,
    GTIN_OBSERVED_TTL_MS,
    createGtinObserver,
    normalizeRetailDomain,
  };
}
