/* global ProfileEngine */
// Unified shop-title matcher: accessory rejection, canonical cache keys,
// and single-batch POST /api/companion/resolve lookup (BGM-1707).
// Loaded in service-worker (importScripts) and Jest (CommonJS).

const normalizeLib =
  typeof normalizeName === 'function' &&
  typeof catalogSearchTitle === 'function' &&
  typeof buildCatalogTitleCandidates === 'function' &&
  typeof normalizeTitleVariants === 'function'
    ? { normalizeName, catalogSearchTitle, buildCatalogTitleCandidates, normalizeTitleVariants }
    : typeof module !== 'undefined'
      ? module.require('./normalize.js')
      : null;

const shopNormalizeName = normalizeLib.normalizeName;
const shopCatalogSearchTitle = normalizeLib.catalogSearchTitle;
const engineLib =
  typeof ProfileEngine !== 'undefined'
    ? ProfileEngine
    : typeof module !== 'undefined'
      ? module.require('./profile-engine.js')
      : null;

function normalizeExactTitle(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/[^a-z0-9+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCatalogIdentity(name) {
  return (
    String(name || '')
      // Some catalog names give a romanized title in parentheses after a CJK title.
      .replace(
        /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\s]+\s+\(([a-z][^()]+)\)$/iu,
        '$1'
      )
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/ß/g, 'ss')
      .replace(/[:–—-]\s*extension\s+(?=[\p{L}\p{N}])/gu, ' ')
      .replace(/['’`]/g, '')
      .replace(/[^\p{L}\p{N}+]+/gu, ' ')
      .trim()
      .replace(/\bedition speciale (\d+) ans$/, 'anniversaire $1')
  );
}

function catalogVariant(title) {
  const name = normalizeCatalogIdentity(
    title
      .replace(/\s+double extension\s*:\s*(?=[\p{L}\p{N}])/iu, ': ')
      .replace(/\s*[:–—-]\s*the board game(?=\s*(?:$|[:–—-]))/i, '')
      .replace(/\bmercenary pack(?=\s+[-–—]\s+\S)/i, 'mercenary')
      .replace(/^(.+?(?::| [–—-] )\s*.+?)\s+(?:mini|unit) expansion$/i, '$1')
  );
  return name
    .replace(/ final fantasy (commander deck .+)$/, ' $1 final fantasy')
    .replace(/ set de base vert$/, ' boite verte')
    .replace(/ set de base rouge$/, ' boite rouge')
    .replace(/ les aventuriers du deck building$/, '')
    .replace(/ collectors edition$/, ' collector')
    .replace(/ anniversary edition$/, ' anniversary')
    .replace(/ edition collector$/, ' collector')
    .replace(/ edition champion$/, ' champion edition')
    .replace(/\b2vs2\b/g, '2v2');
}

const AMBIGUOUS_TITLE = Symbol('ambiguous title');

function findCatalogCandidate(games, title, range) {
  const name = normalizeCatalogIdentity(title);
  if (!name) return null;
  if (range) {
    // A localized alias can share a name with a different game's canonical title.
    const homonyms = games.filter(
      (game) =>
        normalizeCatalogIdentity(game.name) === name ||
        normalizeCatalogIdentity(game.matched_name) === name
    );
    if (new Set(homonyms.map((game) => game.id)).size > 1) {
      const matching = homonyms.filter(
        (game) => game.min_players === range.min && game.max_players === range.max
      );
      return matching[0]?.id != null && new Set(matching.map((game) => game.id)).size === 1
        ? matching[0]
        : AMBIGUOUS_TITLE;
    }
  }
  const exact =
    games.find((game) => normalizeCatalogIdentity(game.name) === name) ||
    games.find((game) => normalizeCatalogIdentity(game.matched_name) === name);
  if (exact) return exact;

  const variant = catalogVariant(title);
  const matches = games.filter((game) =>
    [game.name, game.matched_name].some((alias) => {
      if (!alias) return false;
      if (catalogVariant(alias) === variant) return true;
      if (!name.endsWith(' anniversaire')) return false;
      const identity = normalizeCatalogIdentity(alias);
      return identity.startsWith(`${name} `) && /^\d+$/.test(identity.slice(name.length + 1));
    })
  );
  return matches[0]?.id != null && new Set(matches.map((game) => game.id)).size === 1
    ? matches[0]
    : null;
}

function buildTitleCandidates(rawTitle) {
  const trimmed = String(rawTitle || '').trim();
  if (!trimmed) return [];

  const candidates = [trimmed];
  const seen = new Set([trimmed]);
  let current = trimmed;

  for (let step = 0; step < 10; step += 1) {
    let cutIndex = -1;

    const bracketMatch = current.match(/\s+[([][^()[\]]*[)\]]\s*$/);
    if (bracketMatch && typeof bracketMatch.index === 'number') {
      cutIndex = Math.max(cutIndex, bracketMatch.index);
    }

    const sepRegex = /\s*:\s+|\s+[-–—|]\s+/g;
    let sepMatch;
    while ((sepMatch = sepRegex.exec(current)) !== null) {
      cutIndex = Math.max(cutIndex, sepMatch.index);
    }

    if (cutIndex <= 0) break;

    const next = current.slice(0, cutIndex).trim();
    if (!next || next.length < 2 || next === current) break;

    if (!seen.has(next)) {
      seen.add(next);
      candidates.push(next);
    }
    current = next;
  }

  return candidates;
}

function normalizeResolveDomain(raw) {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim().toLowerCase();
  if (cleaned.startsWith('www.')) cleaned = cleaned.slice(4);
  return cleaned || null;
}

function collectValidGtins(input) {
  const norm =
    typeof engineLib?.normalizeGtin14 === 'function'
      ? engineLib.normalizeGtin14
      : (v) => (typeof v === 'string' && /^\d{14}$/.test(v.trim()) ? v.trim() : null);

  const seen = new Set();
  const list = Array.isArray(input?.gtins) ? input.gtins : [];
  for (const g of [...list, input?.gtin14, input?.gtin, input?.ean, input?.isbn]) {
    const normalized = norm(g);
    if (normalized) seen.add(normalized);
  }
  return [...seen];
}

function collectTitleVariants(input, cleanedTitle, shopDomain, publisher) {
  if (!cleanedTitle) return [];
  const rawVariants = input?.titleVariants ?? input?.title_variants;
  let sourceList = [];
  if (Array.isArray(rawVariants) && rawVariants.length > 0) {
    sourceList = rawVariants;
  } else if (typeof normalizeLib?.buildCatalogTitleCandidates === 'function') {
    sourceList = normalizeLib.buildCatalogTitleCandidates(cleanedTitle, {
      ...(shopDomain ? { hostname: shopDomain } : {}),
      ...(publisher ? { publisher } : {}),
    });
  }
  const out = normalizeLib.normalizeTitleVariants(sourceList, 10);
  if (!Array.isArray(rawVariants) && out.length === 1 && out[0] === cleanedTitle) {
    return [];
  }
  return out;
}

function sanitizePlayerRange(rawRange) {
  if (!rawRange || typeof rawRange !== 'object') return null;
  const min = rawRange.min != null ? Number(rawRange.min) : null;
  const max = rawRange.max != null ? Number(rawRange.max) : null;
  const validMin = min != null && Number.isSafeInteger(min) && min > 0 ? min : null;
  const validMax = max != null && Number.isSafeInteger(max) && max > 0 ? max : null;
  if (validMin == null && validMax == null) return null;
  if (validMin != null && validMax != null && validMax < validMin) return null;
  return {
    ...(validMin != null ? { min: validMin } : {}),
    ...(validMax != null ? { max: validMax } : {}),
  };
}

function buildCanonicalCacheKey({
  bggId,
  gtins,
  shopDomain,
  externalId,
  sku,
  publisher,
  designer,
  cleanedTitle,
  playerRange,
  isExpansion,
}) {
  if (bggId) return `bgmResolve:bgg:${bggId}`;
  if (gtins.length > 0) return `bgmResolve:gtin:${gtins[0]}`;
  if (shopDomain && externalId) return `bgmResolve:ext:${shopDomain}:${externalId}`;
  const expFlag = isExpansion ? 'exp' : 'base';
  const titleNorm =
    normalizeCatalogIdentity(cleanedTitle) ||
    String(cleanedTitle || '')
      .trim()
      .toLowerCase();
  if (sku) {
    const normSku = sku.toUpperCase();
    const isWeakSku = normSku.length < 6 || /^\d+$/.test(normSku);
    const corroborator = isWeakSku
      ? `:${normalizeCatalogIdentity(publisher || '') || titleNorm}`
      : '';
    return `bgmResolve:sku:${shopDomain || 'any'}:${expFlag}:${normSku}${corroborator}`;
  }
  const rangeFlag = playerRange ? `${playerRange.min ?? ''}-${playerRange.max ?? ''}` : 'any';
  const extraHint = [designer, publisher]
    .filter(Boolean)
    .map((s) => normalizeCatalogIdentity(s))
    .filter(Boolean)
    .join('|');
  const suffix = extraHint ? `:${extraHint}` : '';
  return `bgmResolve:title:${expFlag}:${rangeFlag}:${titleNorm}${suffix}`;
}

function prepareCandidate(rawInput, defaultOpts = {}) {
  const input =
    typeof rawInput === 'string'
      ? { title: rawInput }
      : rawInput && typeof rawInput === 'object'
        ? rawInput
        : {};

  const rawTitle =
    typeof input.title === 'string'
      ? input.title.trim()
      : typeof input.name === 'string'
        ? input.name.trim()
        : '';

  const rawBgg = input.bggId ?? input.bgg_id;
  const bggNum = typeof rawBgg === 'number' ? rawBgg : Number(rawBgg);
  const bggId =
    rawBgg != null && rawBgg !== '' && Number.isSafeInteger(bggNum) && bggNum > 0 ? bggNum : null;

  const gtins = collectValidGtins(input);
  const rawExt = input.externalId ?? input.external_id ?? input.asin;
  const externalId =
    typeof rawExt === 'number' && Number.isSafeInteger(rawExt) && rawExt > 0
      ? String(rawExt)
      : typeof rawExt === 'string' && rawExt.trim()
        ? rawExt.trim()
        : null;
  const rawSku = input.sku ?? input.mpn;
  const sku = typeof rawSku === 'string' && rawSku.trim() ? rawSku.trim() : null;
  const publisher =
    typeof input.publisher === 'string' && input.publisher.trim() ? input.publisher.trim() : null;
  const designer =
    typeof input.designer === 'string' && input.designer.trim() ? input.designer.trim() : null;
  const playerRange = sanitizePlayerRange(input.playerRange ?? input.player_range);
  const isExpansion = Boolean(input.isExpansion ?? input.is_expansion);
  const catalog = Boolean(input.catalog ?? defaultOpts.catalog);
  const shopDomain = normalizeResolveDomain(
    input.shopDomain ?? input.hostname ?? defaultOpts.shopDomain ?? defaultOpts.hostname
  );
  const pageType = input.pageType ?? defaultOpts.pageType ?? (catalog ? 'catalog' : 'product');
  const isBundle = Boolean(
    input.isBundle ??
    input.is_bundle ??
    (shopDomain && rawTitle && engineLib?.detectIsBundle?.(rawTitle, shopDomain))
  );
  const rawBgCat = input.isBoardgameCategory ?? input.is_boardgame_category;
  const isBoardgameCategory = typeof rawBgCat === 'boolean' ? rawBgCat : null;
  const hasStrongId = Boolean(bggId || gtins.length > 0 || externalId);

  if (!rawTitle && !bggId && gtins.length === 0 && !externalId && !sku) {
    return { error: 'invalid_title' };
  }

  let cleanedTitle = rawTitle;
  if (rawTitle && !bggId && (catalog || shopDomain)) {
    const filtered = shopCatalogSearchTitle(rawTitle, shopDomain || '');
    if (!filtered) {
      if (!hasStrongId) {
        return { error: 'not_found' };
      }
      cleanedTitle = '';
    } else {
      cleanedTitle = filtered;
    }
  }

  const titleVariants =
    !isBundle && isBoardgameCategory !== false
      ? collectTitleVariants(input, cleanedTitle, shopDomain, publisher)
      : [];

  const cacheKey = buildCanonicalCacheKey({
    bggId,
    gtins,
    shopDomain,
    externalId,
    sku,
    publisher,
    designer,
    cleanedTitle,
    playerRange,
    isExpansion,
  });

  const apiItem = {
    name: cleanedTitle,
    is_expansion: isExpansion,
    ...(titleVariants.length > 0 ? { title_variants: titleVariants } : {}),
    ...(isBundle ? { is_bundle: true } : {}),
    ...(isBoardgameCategory !== null ? { is_boardgame_category: isBoardgameCategory } : {}),
    ...(bggId ? { bgg_id: bggId } : {}),
    ...(gtins.length > 0 ? { gtins } : {}),
    ...(externalId ? { external_id: externalId } : {}),
    ...(sku ? { sku } : {}),
    ...(publisher ? { publisher } : {}),
    ...(designer ? { designer } : {}),
    ...(playerRange ? { player_range: playerRange } : {}),
    ...(shopDomain ? { shop_domain: shopDomain } : {}),
    ...(pageType ? { page_type: pageType } : {}),
  };

  return { cacheKey, apiItem };
}

function hydrateResolvedGame(res) {
  if (!res || res.matched === false || !res.id || !res.slug || res.resolved_by === 'miss') {
    return null;
  }
  const game = {
    id: res.id,
    slug: res.slug,
    name: res.name,
    display_rating: res.display_rating ?? null,
    users_rated: res.users_rated ?? null,
    image_url: res.image_url || '',
    image_url_large: res.image_url_large || '',
    min_players: res.min_players ?? null,
    max_players: res.max_players ?? null,
    playing_time: res.playing_time ?? null,
    weight_average: res.weight_average ?? null,
    item_type: res.item_type ?? null,
    digital_platforms: Array.isArray(res.digital_platforms) ? res.digital_platforms : [],
  };
  return {
    game,
    related: [],
    resolvedBy: res.resolved_by || 'title_exact',
    gtinKnown: Boolean(res.gtin_matched),
    confidence: typeof res.confidence === 'number' ? res.confidence : 0,
  };
}

function createShopTitleMatcher({ bgmClient, readCache, writeCache } = {}) {
  const client = bgmClient || globalThis.BgmClient;

  async function matchBatch(rawItems, opts = {}) {
    const items = Array.isArray(rawItems) ? rawItems : [];
    const results = new Array(items.length);
    const prepared = items.map((item) => prepareCandidate(item, opts));

    const cacheCandidates = [];
    for (let i = 0; i < prepared.length; i += 1) {
      if (prepared[i].error) {
        results[i] = { error: prepared[i].error };
      } else {
        cacheCandidates.push(i);
      }
    }

    const missesByKey = new Map();
    if (cacheCandidates.length > 0 && typeof readCache === 'function') {
      const uniqueKeys = [...new Set(cacheCandidates.map((idx) => prepared[idx].cacheKey))];
      const cachedMap = new Map(
        await Promise.all(uniqueKeys.map(async (k) => [k, await readCache(k)]))
      );
      for (const idx of cacheCandidates) {
        const key = prepared[idx].cacheKey;
        const cached = cachedMap.get(key);
        if (cached?.game) {
          results[idx] = cached;
        } else {
          if (!missesByKey.has(key)) missesByKey.set(key, []);
          missesByKey.get(key).push(idx);
        }
      }
    } else {
      for (const idx of cacheCandidates) {
        const key = prepared[idx].cacheKey;
        if (!missesByKey.has(key)) missesByKey.set(key, []);
        missesByKey.get(key).push(idx);
      }
    }

    if (missesByKey.size === 0) {
      return results;
    }

    if (!client || typeof client.resolveShopItems !== 'function') {
      for (const indices of missesByKey.values()) {
        for (const idx of indices) results[idx] = { error: 'resolve_unavailable' };
      }
      return results;
    }

    const missEntries = [...missesByKey.entries()];
    const payloadItems = missEntries.map(([, indices]) => prepared[indices[0]].apiItem);
    const batchShopDomain = normalizeResolveDomain(opts.shopDomain ?? opts.hostname);
    const batchPageType = opts.pageType ?? (opts.catalog ? 'catalog' : 'unknown');

    try {
      const response = await client.resolveShopItems(payloadItems, {
        ...(batchShopDomain ? { shopDomain: batchShopDomain } : {}),
        pageType: batchPageType,
      });
      const resolvedList = Array.isArray(response?.items) ? response.items : [];

      for (let m = 0; m < missEntries.length; m += 1) {
        const [cacheKey, indices] = missEntries[m];
        const rawResolved = resolvedList[m];
        const hydrated = hydrateResolvedGame(rawResolved);
        if (!hydrated) {
          const isIgnored = rawResolved?.resolved_by === 'ignored';
          for (const idx of indices) {
            results[idx] = isIgnored
              ? { error: 'not_found', ignored: true }
              : { error: 'not_found' };
          }
          continue;
        }
        if (typeof writeCache === 'function') {
          await writeCache(
            cacheKey,
            hydrated.game,
            hydrated.related,
            hydrated.resolvedBy,
            hydrated.gtinKnown,
            hydrated.confidence
          );
        }
        for (const idx of indices) results[idx] = hydrated;
      }
    } catch (e) {
      const errCode = e?.status ? `resolve_${e.status}` : `network: ${e?.message || 'failed'}`;
      console.warn('[BGM overlay] batch resolve failed:', e?.message || e);
      for (const [, indices] of missEntries) {
        for (const idx of indices) results[idx] = { error: errCode };
      }
    }

    return results;
  }

  async function match(rawTitle, opts = {}) {
    if (!rawTitle || typeof rawTitle !== 'string' || !rawTitle.trim()) {
      const hasStructured = Boolean(
        opts?.bggId ||
        opts?.bgg_id ||
        opts?.gtin ||
        opts?.gtin14 ||
        opts?.ean ||
        opts?.isbn ||
        opts?.gtins?.length ||
        opts?.externalId ||
        opts?.external_id ||
        opts?.asin ||
        opts?.sku ||
        opts?.mpn
      );
      if (!hasStructured) return { error: 'invalid_title' };
    }
    const [result] = await matchBatch([{ title: rawTitle || '', ...opts }], opts);
    return result || { error: 'not_found' };
  }

  return { match, matchBatch };
}

globalThis.createShopTitleMatcher = createShopTitleMatcher;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    AMBIGUOUS_TITLE,
    buildTitleCandidates,
    catalogVariant,
    createShopTitleMatcher,
    findCatalogCandidate,
    normalizeCatalogIdentity,
    normalizeExactTitle,
    normalizeForMatch: shopNormalizeName,
  };
}
