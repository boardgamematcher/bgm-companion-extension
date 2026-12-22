// Unified shop profile extractor (BGM-1483).
// Loaded via manifest.json / chrome.scripting.executeScript before
// content-script.js, catalog-badges.js, and wishlist-badge.js, and via
// CommonJS require() in Jest unit tests.
(function (global) {
  if (global.ProfileExtractor) {
    if (typeof module !== 'undefined' && module.exports) {
      module.exports = global.ProfileExtractor;
    }
    return;
  }

  function walkPath(obj, path) {
    if (!path || typeof path !== 'string' || obj == null) return undefined;
    const parts = path.split('.');
    let cur = obj;
    for (const part of parts) {
      const m = part.match(/^([^[\]]*)((?:\[\d+\])*)$/);
      if (!m || (!m[1] && !m[2])) return undefined;
      if (m[1]) {
        cur = cur == null ? undefined : cur[m[1]];
      }
      if (m[2]) {
        const indexes = m[2].match(/\d+/g) || [];
        for (const idx of indexes) {
          if (!Array.isArray(cur)) return undefined;
          cur = cur[parseInt(idx, 10)];
        }
      }
      if (cur === undefined) return undefined;
    }
    return cur;
  }

  function findReactReduxState(rootDoc = typeof document !== 'undefined' ? document : null) {
    if (!rootDoc || typeof rootDoc.getElementById !== 'function') return null;
    const root = rootDoc.getElementById('__next');
    if (!root) return null;
    const fiberKey = Object.keys(root).find(
      (k) => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance')
    );
    if (!fiberKey) return null;
    let fiber = root[fiberKey];
    for (let i = 0; fiber && i < 200; i++, fiber = fiber.return) {
      const store =
        fiber.memoizedProps?.store ||
        fiber.pendingProps?.store ||
        fiber.memoizedProps?.value?.store ||
        fiber.pendingProps?.value?.store;
      if (store && typeof store.getState === 'function') {
        return store.getState();
      }
    }
    return null;
  }

  function cleanGameTitle(rawName, cleanupConfig) {
    if (!cleanupConfig || typeof rawName !== 'string') return rawName;
    let cleaned = rawName;
    // Strip suffix before prefix so a trailing descriptor ("Ark Nova - de 2 à 4 joueurs")
    // is removed before prefix matching ("Publisher - ...") can swallow the game title.
    if (cleanupConfig.strip_suffix_pattern) {
      cleaned = cleaned.replace(new RegExp(cleanupConfig.strip_suffix_pattern), '');
    }
    if (cleanupConfig.strip_prefix_pattern) {
      cleaned = cleaned.replace(new RegExp(cleanupConfig.strip_prefix_pattern), '');
    }
    return cleaned.trim();
  }

  function formatPrice(value, currency) {
    if (value == null || value === '') return null;
    return currency ? `${value} ${currency}` : String(value);
  }

  function getImageUrl(img) {
    if (!img) return null;
    const hasAttrFn = typeof img.getAttribute === 'function';
    const srcAttr = hasAttrFn ? img.getAttribute('src') : img.src;
    const src = srcAttr ? img.src || srcAttr : '';
    const lazy = hasAttrFn
      ? img.getAttribute('data-src') ||
        img.getAttribute('data-lazy-src') ||
        (img.getAttribute('srcset') || '').split(',')[0].trim().split(/\s+/)[0]
      : '';
    return src || lazy || null;
  }

  function compileRegexList(patterns) {
    if (!Array.isArray(patterns) || patterns.length === 0) return [];
    return patterns.map((pat) => new RegExp(pat));
  }

  function compileFilterConfig(filters = {}, options = {}) {
    return {
      shouldTrim: filters.trim !== false,
      excludeRegexes: compileRegexList(filters.exclude),
      includeRegexes: compileRegexList(filters.include),
      shouldDedupe:
        options.deduplicate !== undefined ? options.deduplicate : filters.deduplicate !== false,
    };
  }

  function acceptName(rawName, cleanup, filterCfg, seen) {
    if (typeof rawName !== 'string') return null;
    const cleaned = cleanGameTitle(rawName, cleanup);
    const name = filterCfg.shouldTrim ? cleaned.trim() : cleaned;
    if (!name) return null;
    if (filterCfg.excludeRegexes.some((re) => re.test(name))) return null;
    if (
      filterCfg.includeRegexes.length > 0 &&
      !filterCfg.includeRegexes.some((re) => re.test(name))
    ) {
      return null;
    }
    if (filterCfg.shouldDedupe) {
      if (seen.has(name)) return null;
      seen.add(name);
    }
    return name;
  }

  function resolveNextDataState(rootDoc, itemsPaths, { silent = false } = {}) {
    const script = rootDoc.getElementById('__NEXT_DATA__');
    let data = null;

    if (!script) {
      if (!silent) console.warn('__NEXT_DATA__ script tag not found');
    } else {
      try {
        data = JSON.parse(script.textContent || '');
      } catch (e) {
        if (!silent) console.error('Failed to parse __NEXT_DATA__:', e);
        data = null;
      }
    }

    const hasItems = data != null && itemsPaths.some((p) => Array.isArray(walkPath(data, p)));
    if (!hasItems) {
      const reduxState = findReactReduxState(rootDoc);
      if (reduxState) {
        // Wrap to preserve the 'props.initialState.*' path convention.
        data = { props: { initialState: reduxState } };
      }
    }

    return data;
  }

  function extractFromNextData(rootDoc, profile, options = {}) {
    const cfg = profile.next_data;
    if (!cfg || !cfg.items_path) {
      console.error('Pattern data_source=next_data requires next_data.items_path');
      return [];
    }

    const itemsPaths = Array.isArray(cfg.items_path) ? cfg.items_path : [cfg.items_path];
    const data = resolveNextDataState(rootDoc, itemsPaths);
    if (!data) return [];

    const fields = cfg.fields || {};
    const cleanup = cfg.name_cleanup || profile.name_cleanup || null;
    const filterCfg = compileFilterConfig(profile.filters, options);
    const seen = new Set();
    const results = [];

    for (const itemsPath of itemsPaths) {
      const items = walkPath(data, itemsPath);
      if (!Array.isArray(items)) continue;

      for (const item of items) {
        const rawName = fields.name ? walkPath(item, fields.name) : null;
        const name = acceptName(rawName, cleanup, filterCfg, seen);
        if (!name) continue;

        const currency = fields.currency ? walkPath(item, fields.currency) : null;
        const price = fields.price ? formatPrice(walkPath(item, fields.price), currency) : null;
        const sale_price = fields.sale_price
          ? formatPrice(walkPath(item, fields.sale_price), currency)
          : null;
        const image = fields.image ? walkPath(item, fields.image) : null;

        const record = {
          name,
          image: image || null,
          price: price || null,
          sale_price: sale_price || null,
        };
        if (options.includeRawName) {
          record.rawName = rawName;
        }
        results.push(record);
      }
    }

    return results;
  }

  function extractBggId(card, rootDoc, bggSelector) {
    if (!bggSelector) return null;
    const bggEl = card.querySelector(bggSelector) || rootDoc.querySelector(bggSelector);
    if (!bggEl) return null;
    const href =
      bggEl.href ||
      (typeof bggEl.getAttribute === 'function' ? bggEl.getAttribute('href') : '') ||
      '';
    const m = href.match(/\/boardgame\/(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  }

  function isPhilibertAccessory(card) {
    const raw = card.getAttribute('data-datalayer-event');
    if (!raw) return false;
    try {
      return Object.entries(JSON.parse(raw)).some(
        ([key, value]) =>
          /^item_category\d*$/.test(key) &&
          /^(?:accessoires|accessories|box organizer|rangement jeux de société)$/i.test(value)
      );
    } catch {
      return false;
    }
  }

  function philibertExpansionTitle(rootDoc, title) {
    const parts = title.split(/\s+[-–—]\s+/);
    if (parts.length !== 2 || !parts[1]) return title;
    const tab = Array.from(rootDoc.querySelectorAll('#linked-products-tabs [aria-controls]')).find(
      (el) => /^est l['’]extension de$/i.test(el.textContent.trim())
    );
    if (!tab) return title;
    const panel = rootDoc.getElementById(tab.getAttribute('aria-controls'));
    const bases = panel?.querySelectorAll('.product-card__title');
    if (bases?.length !== 1) return title;
    const base = bases[0].textContent.trim();
    const [name, edition, extra] = base.split(/\s+[-–—]\s+/);
    if (
      name.toLowerCase() !== parts[0].toLowerCase() ||
      !/^(?:première|seconde|deuxième|\d+(?:e|ème|ère)) édition$/i.test(edition) ||
      extra !== undefined
    )
      return title;
    return base + ' - ' + parts[1] + ' : Extension';
  }

  function normalizeGtin14(raw) {
    if (raw == null) return null;
    const code = String(raw).trim();
    if (!/^(?:\d{8}|\d{12,14})$/.test(code) || /^0+$/.test(code)) return null;
    let sum = 0;
    for (let i = 0; i < code.length; i++) {
      const digit = Number(code[code.length - 1 - i]);
      sum += digit * (i % 2 ? 3 : 1);
    }
    return sum % 10 === 0 ? code.padStart(14, '0') : null;
  }

  function extractGtinFromUrl(url) {
    if (typeof url !== 'string' || !url) return null;
    try {
      const parsed = new URL(url);
      if (!/(?:^|\.)philibertnet\.com$/i.test(parsed.hostname)) return null;
      const m = parsed.pathname.match(/-(\d{8}|\d{12,14})\.html$/i);
      return m ? normalizeGtin14(m[1]) : null;
    } catch {
      return null;
    }
  }

  function collectJsonLdNodes(data) {
    if (Array.isArray(data)) return data.flatMap(collectJsonLdNodes);
    if (!data || typeof data !== 'object') return [];
    return [
      data,
      ...collectJsonLdNodes(data['@graph']),
      ...collectJsonLdNodes(data.mainEntity),
      ...collectJsonLdNodes(data.hasVariant),
    ];
  }

  function extractGtinFromDoc(rootDoc, url) {
    const found = new Set();
    if (rootDoc && typeof rootDoc.querySelectorAll === 'function') {
      const products = [];
      for (const el of rootDoc.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          const nodes = collectJsonLdNodes(JSON.parse(el.textContent));
          for (const item of nodes) {
            const types = Array.isArray(item?.['@type']) ? item['@type'] : [item?.['@type']];
            if (types.includes('Product')) products.push(item);
          }
        } catch {
          // skip malformed JSON-LD
        }
      }
      if (products.length === 1) {
        for (const field of ['gtin14', 'gtin13', 'gtin12', 'gtin8', 'gtin']) {
          const vals = Array.isArray(products[0][field])
            ? products[0][field]
            : products[0][field] != null
              ? [products[0][field]]
              : [];
          for (const v of vals) {
            const code = normalizeGtin14(v);
            if (code) found.add(code);
          }
        }
      }
      if (found.size === 0) {
        for (const el of rootDoc.querySelectorAll(
          '[itemprop="gtin14"], [itemprop="gtin13"], [itemprop="gtin12"], [itemprop="gtin8"], [itemprop="gtin"]'
        )) {
          const raw = el.getAttribute?.('content') || el.textContent;
          const code = normalizeGtin14(raw);
          if (code) found.add(code);
        }
      }
    }
    const urlCode = extractGtinFromUrl(url || rootDoc?.location?.href);
    if (urlCode) found.add(urlCode);
    return found.size === 1 ? [...found][0] : null;
  }

  function extractJsonLdTitle(rootDoc, selector = 'script[type="application/ld+json"]') {
    for (const el of rootDoc.querySelectorAll(selector)) {
      try {
        const data = JSON.parse(el.textContent);
        const nodes = Array.isArray(data)
          ? data
          : Array.isArray(data?.['@graph'])
            ? data['@graph']
            : [data];
        for (const item of nodes) {
          if ((item?.['@type'] === 'Product' || item?.['@type'] === 'Game') && item.name) {
            const name = String(item.name).trim();
            if (name) return name;
          }
        }
      } catch {
        // skip malformed JSON-LD blocks
      }
    }
    return null;
  }

  // The detail page also contains recommendations. Only inspect the main product.
  function philibertProduct(rootDoc, title) {
    if (!title || /^(?:access denied|403 forbidden)$/i.test(title)) return null;
    const accessory = Array.from(rootDoc.querySelectorAll('.breadcrumb a')).some((link) =>
      /^(?:accessoires?|accessories)\b/i.test(link.textContent.trim())
    );
    if (accessory || /\b(?:wooden resources|plateau zoo \d+ recto[ -]verso)\b/i.test(title)) {
      return null;
    }
    const product = { name: philibertExpansionTitle(rootDoc, title) };
    for (const el of rootDoc.querySelectorAll('.product-top-features__item-label')) {
      const match = el.textContent
        .trim()
        .match(/^(\d+)\s*(?:à|to|[-–])\s*(\d+)\s+(?:joueurs?|players?)$/i);
      if (match) {
        product.playerRange = { min: Number(match[1]), max: Number(match[2]) };
        break;
      }
    }
    return product;
  }

  function extractFromCards(rootDoc, profile, options = {}) {
    const cards = rootDoc.querySelectorAll(profile.card_selector);
    const filterCfg = compileFilterConfig(profile.filters, options);
    const seen = new Set();
    const results = [];

    for (const card of cards) {
      if (profile.domain === 'philibertnet.com' && isPhilibertAccessory(card)) continue;
      const nameEl = card.querySelector(profile.selector);
      let rawName = nameEl ? nameEl.textContent : null;
      if (
        (!rawName || !rawName.trim()) &&
        Array.isArray(profile.product_overlay?.title_fallbacks)
      ) {
        const jsonLdFallback = profile.product_overlay.title_fallbacks.find(
          (fb) => fb && typeof fb === 'object' && fb.type === 'json_ld'
        );
        if (jsonLdFallback) {
          rawName = extractJsonLdTitle(
            rootDoc,
            jsonLdFallback.selector || 'script[type="application/ld+json"]'
          );
        }
      }
      const name = acceptName(rawName, profile.name_cleanup, filterCfg, seen);
      if (!name) continue;

      const imgRoot = profile.image_in_previous_sibling ? card.previousElementSibling : card;
      const imgEl =
        profile.image_selector && imgRoot ? imgRoot.querySelector(profile.image_selector) : null;
      const image = getImageUrl(imgEl);

      const priceEl = profile.price_selector ? card.querySelector(profile.price_selector) : null;
      const priceText = priceEl ? priceEl.textContent.trim() : null;
      const price = cleanGameTitle(priceText, profile.price_cleanup);

      const salePriceEl = profile.sale_price_selector
        ? card.querySelector(profile.sale_price_selector)
        : null;
      const sale_price = salePriceEl ? salePriceEl.textContent.trim() : null;

      const bgg_id = extractBggId(card, rootDoc, profile.bgg_id_selector);
      let gtin = null;
      if (profile.product_overlay) {
        gtin = extractGtinFromDoc(rootDoc, rootDoc.location?.href);
      } else if (profile.domain === 'philibertnet.com') {
        const linkEl = card.querySelector('a[href]');
        const href = linkEl?.href || linkEl?.getAttribute?.('href') || '';
        if (href) {
          const fullUrl = /^https?:\/\//i.test(href)
            ? href
            : `https://www.philibertnet.com${href.startsWith('/') ? '' : '/'}${href}`;
          gtin = extractGtinFromUrl(fullUrl);
        }
      }

      const record = {
        name,
        image: image || null,
        price: price || null,
        sale_price: sale_price || null,
        bgg_id: bgg_id || null,
      };
      if (gtin) record.gtin = gtin;
      if (profile.domain === 'philibertnet.com' && profile.product_overlay) {
        const product = philibertProduct(rootDoc, name);
        if (!product) continue;
        Object.assign(record, product);
      }
      if (options.includeElements) {
        record.element = card;
        record.titleElement = nameEl;
        record.imageElement = imgEl || null;
      }
      results.push(record);
    }

    return results;
  }

  function extractFlatNames(rootDoc, profile, options = {}) {
    const elements = rootDoc.querySelectorAll(profile.selector);
    const filterCfg = compileFilterConfig(profile.filters, options);
    const seen = new Set();
    const results = [];

    for (const el of elements) {
      const name = acceptName(el.textContent, profile.name_cleanup, filterCfg, seen);
      if (!name) continue;

      const record = { name };
      if (options.includeElements) {
        record.element = el;
        record.titleElement = el;
      }
      results.push(record);
    }

    return results;
  }

  function extractShopItems(rootDoc, profile, options = {}) {
    if (!rootDoc || !profile) return [];

    try {
      if (profile.data_source === 'next_data') {
        return extractFromNextData(rootDoc, profile, options);
      }

      if (!profile.selector) {
        console.error('Pattern missing selector:', profile);
        return [];
      }

      if (profile.card_selector) {
        return extractFromCards(rootDoc, profile, options);
      }

      return extractFlatNames(rootDoc, profile, options);
    } catch (error) {
      console.error('Error extracting games:', error);
      return [];
    }
  }

  function extractPageNames(rootDoc, profile) {
    return extractShopItems(rootDoc, profile).map((item) => item.name);
  }

  function countShopItems(rootDoc, profile) {
    if (!rootDoc || !profile) return 0;

    try {
      if (profile.data_source === 'next_data') {
        const itemsPath = profile.next_data?.items_path;
        if (!itemsPath) return 0;
        const paths = Array.isArray(itemsPath) ? itemsPath : [itemsPath];
        const data = resolveNextDataState(rootDoc, paths, { silent: true });
        if (!data) return 0;
        let total = 0;
        for (const p of paths) {
          const items = walkPath(data, p);
          if (Array.isArray(items)) total += items.length;
        }
        return total;
      }

      if (profile.domain === 'philibertnet.com') {
        return extractShopItems(rootDoc, profile).length;
      }
      const selector = profile.card_selector || profile.selector;
      if (!selector) return 0;
      return rootDoc.querySelectorAll(selector).length;
    } catch (error) {
      console.error('Error counting shop items:', error);
      return 0;
    }
  }

  const ProfileExtractor = {
    normalizeGtin14,
    extractGtinFromUrl,
    extractGtinFromDoc,
    extractJsonLdTitle,
    philibertProduct,
    walkPath,
    findReactReduxState,
    cleanGameTitle,
    extractShopItems,
    extractPageNames,
    countShopItems,
  };

  global.ProfileExtractor = ProfileExtractor;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ProfileExtractor;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
