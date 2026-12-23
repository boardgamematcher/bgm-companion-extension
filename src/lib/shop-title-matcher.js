// Unified shop-title matcher: cleaning, accessory rejection, candidate expansion,
// identity matching, and progressive BgmClient lookup.
// Loaded in service-worker (importScripts) and Jest (CommonJS).

const normalizeLib =
  typeof normalizeName === 'function' &&
  typeof catalogSearchTitle === 'function' &&
  typeof buildCatalogTitleCandidates === 'function'
    ? { normalizeName, catalogSearchTitle, buildCatalogTitleCandidates }
    : typeof module !== 'undefined'
      ? module.require('./normalize.js')
      : null;

const shopNormalizeName = normalizeLib.normalizeName;
const shopCatalogSearchTitle = normalizeLib.catalogSearchTitle;
const shopBuildCatalogTitleCandidates = normalizeLib.buildCatalogTitleCandidates;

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

function createShopTitleMatcher({ bgmClient, readCache, writeCache } = {}) {
  const client = bgmClient || globalThis.BgmClient;

  async function match(
    rawTitle,
    { bggId, gtin, catalog = false, hostname = '', playerRange } = {}
  ) {
    if (!rawTitle || typeof rawTitle !== 'string' || !rawTitle.trim()) {
      return { error: 'invalid_title' };
    }

    const trimmed = rawTitle.trim();
    const byId = !catalog && Number.isSafeInteger(bggId) && bggId > 0;
    const validGtin = typeof gtin === 'string' && /^\d{14}$/.test(gtin.trim()) ? gtin.trim() : null;
    let cleanedTitle = trimmed;
    if (!byId && (catalog || hostname)) {
      const filtered = shopCatalogSearchTitle(trimmed, hostname);
      if (!filtered) {
        return { error: 'not_found' };
      }
      cleanedTitle = filtered;
    }

    const range =
      catalog &&
      Number.isSafeInteger(playerRange?.min) &&
      Number.isSafeInteger(playerRange.max) &&
      playerRange.min > 0 &&
      playerRange.max >= playerRange.min
        ? playerRange
        : null;
    const cacheKey = byId
      ? `bgmOverlayBgg:${bggId}`
      : validGtin
        ? `bgmOverlayGtin:${validGtin}`
        : range
          ? `bgmCatalogPlayers:${range.min}-${range.max}:${trimmed}`
          : catalog
            ? `bgmCatalogGame:${trimmed}`
            : `bgmOverlayGame:${shopNormalizeName(trimmed)}`;

    if (typeof readCache === 'function') {
      const cached = await readCache(cacheKey);
      if (cached?.game) {
        return cached;
      }
    }

    let slug;
    let resolvedByGtin = false;
    let gtinKnown = false;
    try {
      let candidates;
      if (byId) {
        const previewItem = validGtin
          ? { name: trimmed, bgg_id: bggId, gtin: validGtin }
          : { name: trimmed, bgg_id: bggId };
        const preview = await client.previewExtraction([previewItem]);
        if (!preview) return { error: 'preview_failed' };
        const found = preview.games?.[0];
        if (!found?.slug || !found.bgm_name) return { error: 'not_found' };
        slug = found.slug;
        gtinKnown = found.gtin_matched === true;
        candidates = [found.bgm_name];
      } else {
        if (validGtin && typeof client.previewExtraction === 'function') {
          try {
            const preview = await client.previewExtraction([{ name: trimmed, gtin: validGtin }]);
            const found = preview?.games?.[0];
            if (
              found?.slug &&
              found.bgm_name &&
              found.status !== 'unrecognised' &&
              found.gtin_matched !== false
            ) {
              slug = found.slug;
              candidates = [found.bgm_name];
              resolvedByGtin = true;
              gtinKnown = true;
            }
          } catch {
            // Fall back to title search when GTIN preview fails
          }
        }
        if (!resolvedByGtin) {
          candidates = catalog
            ? shopBuildCatalogTitleCandidates(cleanedTitle)
            : buildTitleCandidates(cleanedTitle);
        }
      }
      let bestCatalogMatch = null;
      const exactCatalogIdentity = catalog ? normalizeCatalogIdentity(cleanedTitle) : '';
      for (const [index, candidate] of candidates.entries()) {
        const path = `/api/games/search?q=${encodeURIComponent(candidate)}`;
        const res = await client.request(path);
        if (!res.ok) {
          return { error: `search_${res.status}` };
        }

        const data = await res.json();
        const games = Array.isArray(data?.games) ? data.games : [];
        if (games.length === 0 && !catalog) continue;

        const wanted = shopNormalizeName(candidate);
        const wantedExact = normalizeExactTitle(candidate);
        let game;
        let resolvedBy;
        if (byId || resolvedByGtin) {
          game = games.find((g) => g.slug === slug);
          if (!game) return { error: 'not_found' };
          resolvedBy = byId ? 'bgg_id' : 'gtin';
        } else if (catalog) {
          for (const [rank, name] of candidates.entries()) {
            if (bestCatalogMatch && rank >= bestCatalogMatch.rank) break;
            game = findCatalogCandidate(games, name, range);
            if (game === AMBIGUOUS_TITLE) return { error: 'not_found' };
            if (game) {
              bestCatalogMatch = { rank, game, games };
              break;
            }
          }
          if (!bestCatalogMatch || bestCatalogMatch.rank > index) continue;
          game = bestCatalogMatch.game;
          const isExact =
            bestCatalogMatch.rank === 0 &&
            (normalizeCatalogIdentity(game.name) === exactCatalogIdentity ||
              normalizeCatalogIdentity(game.matched_name) === exactCatalogIdentity);
          resolvedBy = isExact ? 'title_exact' : 'title_variant';
        } else {
          game =
            games.find(
              (g) =>
                normalizeExactTitle(g.name) === wantedExact || shopNormalizeName(g.name) === wanted
            ) ||
            games.find(
              (g) => g.matched_name && normalizeExactTitle(g.matched_name) === wantedExact
            ) ||
            games[0];
          const isExact =
            index === 0 &&
            (normalizeExactTitle(game.name) === wantedExact ||
              normalizeExactTitle(game.matched_name) === wantedExact);
          resolvedBy = isExact ? 'title_exact' : 'title_variant';
        }

        const related = [
          ...new Set(
            (catalog && !resolvedByGtin ? bestCatalogMatch.games : games)
              .filter((g) => g !== game)
              .slice(0, 5)
              .flatMap((g) => [g.name, g.matched_name])
              .filter((n) => typeof n === 'string' && n.length > 0)
          ),
        ];

        if (typeof writeCache === 'function') {
          await writeCache(cacheKey, game, related, resolvedBy, gtinKnown);
        }
        return { game, related, resolvedBy, gtinKnown };
      }
      return { error: 'not_found' };
    } catch (e) {
      console.warn('[BGM overlay] search failed:', e.message);
      return { error: `network: ${e.message}` };
    }
  }

  return { match };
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
