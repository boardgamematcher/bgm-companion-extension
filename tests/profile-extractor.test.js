const { describe, test, expect, beforeEach } = require('@jest/globals');
const ProfileEngine = require('../src/lib/profile-engine.js');
const ProfileExtractor = require('../src/lib/profile-extractor.js');
const BUILT_IN_PROFILES = require('../patterns/built-in.json').profiles;

function buildDoc(html = '') {
  const doc = document.implementation.createHTMLDocument('Test');
  doc.body.innerHTML = html;
  return doc;
}

function setNextData(doc, payload) {
  const script = doc.createElement('script');
  script.id = '__NEXT_DATA__';
  script.type = 'application/json';
  script.textContent = typeof payload === 'string' ? payload : JSON.stringify(payload);
  doc.body.appendChild(script);
  return script;
}

const VEEPEE_CLEANUP = {
  strip_prefix_pattern:
    '^.+?\\s+-\\s+(?:Jeu(?:\\s+de\\s+(?:soci[eé]t[eé]|strat[eé]gie|carte(?:s)?|r[oô]le(?:s)?))?\\s+)?',
  strip_suffix_pattern:
    '(\\s*[-–]\\s*(?:\\d+\\s*(?:pi[eè]ces?|pcs?|pezzi|piezas?|Teile|stuks|pieces?)|d[eè]s?\\s+\\d+\\s*ans?|(?:de\\s+)?\\d+(?:\\s*[àa–-]\\s*(?:plus\\s+de\\s+)?\\d+)?\\s*joueurs?))+\\s*$',
};

describe('ProfileEngine public interface (matchProfile, deriveManifestDomains, extractPage)', () => {
  test('matchProfile matches URLs first, honors requireFeature, and supports domains[] fallback', () => {
    const amazonIn = ProfileEngine.matchProfile(
      BUILT_IN_PROFILES,
      'https://www.amazon.in/dp/B077MZ2MPW'
    );
    expect(amazonIn?.name).toBe('Amazon Product Page');

    const zatuOverlay = ProfileEngine.matchProfile(
      BUILT_IN_PROFILES,
      'https://zatu.com/en-fr/products/pandemic-2013',
      { requireFeature: 'product_overlay' }
    );
    expect(zatuOverlay?.name).toBe('Zatu Games Product Page');

    expect(
      ProfileEngine.matchProfile(BUILT_IN_PROFILES, 'https://www.amazon.sg/unmatched-path')
    ).toBeNull();
    expect(
      ProfileEngine.matchProfile(BUILT_IN_PROFILES, 'https://www.amazon.sg/unmatched-path', {
        allowDomainFallback: true,
      })?.domain
    ).toBe('amazon.com');
  });

  test('deriveManifestDomains computes multi-TLD domains and wildcard host permissions', () => {
    const derived = ProfileEngine.deriveManifestDomains(BUILT_IN_PROFILES);
    expect(derived.domains).toContain('amazon.in');
    expect(derived.domains).toContain('amazon.sg');
    expect(derived.domains).toContain('privalia.com');
    expect(derived.domains).toContain('zatu.com');
    expect(derived.wildcardDomains).toContain('privalia.com');
    expect(derived.wildcardDomains).toContain('veepee.fr');
    expect(derived.hostPermissions).toContain('*://*.privalia.com/*');
    expect(derived.hostPermissions).not.toContain('*://*.philibertnet.com/*');
  });

  test('extractPage strips suffix before prefix on real cleanup configs and returns stats', () => {
    const doc = buildDoc(`
      <div class="card"><h3>Publisher - Ark Nova - de 2 à 4 joueurs</h3></div>
      <div class="card"><h3>Ark Nova - de 2 à 4 joueurs</h3></div>
      <div class="card"><h3>Hasbro - Jeu de société Monopoly - 2 à 6 joueurs - dès 8 ans</h3></div>
    `);
    const res = ProfileEngine.extractPage(doc, 'https://www.veepee.fr/fr/catalog/1', {
      name: 'Veepee Card',
      domain: 'veepee.fr',
      card_selector: '.card',
      selector: 'h3',
      name_cleanup: VEEPEE_CLEANUP,
    });
    expect(res.stats.strategy).toBe('cards');
    expect(res.stats.cards).toBe(3);
    expect(res.count).toBe(2);
    expect(res.items.map((i) => i.name)).toEqual(['Ark Nova', 'Monopoly']);
    expect(res.items[0].titleVariants).toContain('Ark Nova');
  });
});

describe('ProfileExtractor.extractShopItems — __NEXT_DATA__ & Redux fallback', () => {
  const multiPathProfile = {
    data_source: 'next_data',
    next_data: {
      items_path: [
        'props.initialState.CatalogItems.result.items',
        'props.initialState.OutOfStockItems.result.items',
      ],
      fields: {
        name: 'name',
        price: 'pricing.price.value',
        sale_price: 'pricing.retailPrice.value',
        currency: 'pricing.currency.symbol',
        image: 'medias[0].url',
      },
      name_cleanup: VEEPEE_CLEANUP,
    },
    filters: {
      exclude: ['^Excluded Game$'],
      deduplicate: true,
    },
  };

  test('extracts and deduplicates across multi-path __NEXT_DATA__ with suffix-before-prefix cleanup', () => {
    const doc = buildDoc();
    setNextData(doc, {
      props: {
        initialState: {
          CatalogItems: {
            result: {
              items: [
                {
                  name: 'Publisher - Ark Nova - de 2 à 4 joueurs',
                  pricing: {
                    price: { value: 49.9 },
                    retailPrice: { value: 74.9 },
                    currency: { symbol: '€' },
                  },
                  medias: [{ url: 'https://cdn.example/ark.jpg' }],
                },
                {
                  name: 'Excluded Game',
                  pricing: { price: { value: 10 }, currency: { symbol: '€' } },
                },
              ],
            },
          },
          OutOfStockItems: {
            result: {
              items: [
                { name: 'Ark Nova - de 2 à 4 joueurs' },
                {
                  name: 'Gigamic - Line-it - 2 à 5 joueurs - dès 8 ans',
                  pricing: { price: { value: 12.99 }, currency: { symbol: '€' } },
                  medias: [{ url: 'https://cdn.example/line-it.jpg' }],
                },
              ],
            },
          },
        },
      },
    });

    const items = ProfileExtractor.extractShopItems(doc, multiPathProfile);
    expect(items).toMatchObject([
      {
        name: 'Ark Nova',
        image: 'https://cdn.example/ark.jpg',
        price: '49.9 €',
        sale_price: '74.9 €',
      },
      {
        name: 'Line-it',
        image: 'https://cdn.example/line-it.jpg',
        price: '12.99 €',
        sale_price: null,
      },
    ]);

    const withRaw = ProfileExtractor.extractShopItems(doc, multiPathProfile, {
      includeRawName: true,
    });
    expect(withRaw[0].rawName).toBe('Ark Nova');

    const parkageDoc = buildDoc('<div class="card"><h3>PKGamePack Skyrift - En stock</h3></div>');
    const parkageItems = ProfileEngine.extractPage(
      parkageDoc,
      'https://www.parkage.com/fr/jeux',
      { domain: 'parkage.com', card_selector: '.card', selector: 'h3' },
      { includeRawName: true }
    ).items;
    expect(parkageItems[0]).toMatchObject({
      name: 'Skyrift',
      rawName: 'PKGamePack Skyrift - En stock',
    });
  });

  test('falls back to live React Redux store when __NEXT_DATA__ lacks items', () => {
    const doc = buildDoc('<div id="__next"></div>');
    setNextData(doc, { props: { initialState: {} } });
    const nextRoot = doc.getElementById('__next');
    const reduxState = {
      CatalogItems: {
        result: {
          items: [{ name: 'Asmodee - Brass Birmingham - 2 à 4 joueurs' }],
        },
      },
    };
    nextRoot.__reactFiber$test = {
      memoizedProps: { value: { store: { getState: () => reduxState } } },
      return: null,
    };

    const items = ProfileExtractor.extractShopItems(doc, multiPathProfile);
    expect(items).toMatchObject([
      {
        name: 'Brass Birmingham',
        image: null,
        price: null,
        sale_price: null,
      },
    ]);
  });

  test('prefers __NEXT_DATA__ over Redux when __NEXT_DATA__ already contains items', () => {
    const doc = buildDoc('<div id="__next"></div>');
    setNextData(doc, {
      props: { initialState: { CatalogItems: { result: { items: [{ name: 'Wingspan' }] } } } },
    });
    const nextRoot = doc.getElementById('__next');
    nextRoot.__reactFiber$test = {
      memoizedProps: {
        store: {
          getState: () => ({ CatalogItems: { result: { items: [{ name: 'Azul' }] } } }),
        },
      },
      return: null,
    };

    const items = ProfileExtractor.extractShopItems(doc, multiPathProfile);
    expect(items.map((i) => i.name)).toEqual(['Wingspan']);
  });
});

describe('ProfileExtractor.extractShopItems — CSS card & special selectors', () => {
  test('extracts CSS cards with prices, cleanup, exclude filters, lazy images, and elements', () => {
    const doc = buildDoc(`
      <div class="card">
        <h3 class="title">Sponsored: Ignore Me</h3>
        <img src="https://img.test/ad.jpg" />
        <span class="price">9,99 €</span>
      </div>
      <div class="card">
        <h3 class="title">Catan (DE)</h3>
        <img src="" data-src="https://img.test/catan.jpg" />
        <span class="price">29,90 € inkl. MwSt.</span>
        <span class="old-price">34,90 €</span>
      </div>
      <div class="card">
        <h3 class="title">Azul</h3>
        <img srcset="https://img.test/azul-1x.jpg 1x, https://img.test/azul-2x.jpg 2x" />
        <span class="price">32,00 €</span>
      </div>
      <div class="card">
        <h3 class="title">Catan (FR)</h3>
        <img data-lazy-src="https://img.test/catan-fr.jpg" />
        <span class="price">30,00 €</span>
      </div>
    `);

    const profile = {
      card_selector: '.card',
      selector: '.title',
      image_selector: 'img',
      price_selector: '.price',
      sale_price_selector: '.old-price',
      name_cleanup: { strip_suffix_pattern: '\\s*\\([A-Z]{2,3}\\)\\s*$' },
      price_cleanup: { strip_suffix_pattern: '\\s+inkl\\..+$' },
      filters: { exclude: ['^Sponsored'], deduplicate: true },
    };

    expect(ProfileExtractor.extractShopItems(doc, profile)).toMatchObject([
      {
        name: 'Catan',
        image: 'https://img.test/catan.jpg',
        price: '29,90 €',
        sale_price: '34,90 €',
        bgg_id: null,
      },
      {
        name: 'Azul',
        image: 'https://img.test/azul-1x.jpg',
        price: '32,00 €',
        sale_price: null,
        bgg_id: null,
      },
    ]);

    const allWithElements = ProfileExtractor.extractShopItems(doc, profile, {
      deduplicate: false,
      includeElements: true,
    });
    expect(allWithElements).toHaveLength(3);
    expect(allWithElements[2].name).toBe('Catan');
    expect(allWithElements[2].image).toBe('https://img.test/catan-fr.jpg');
    expect(allWithElements[2].element.className).toBe('card');
    expect(allWithElements[2].titleElement.className).toBe('title');
    expect(allWithElements[2].imageElement.tagName).toBe('IMG');
  });

  test('supports image_in_previous_sibling (Ludiprix cover in preceding table cell)', () => {
    const doc = buildDoc(`
      <table>
        <tr class="row">
          <td class="searchcell itemimg"><img src="https://img.test/stress-botics.jpg" /></td>
          <td class="searchinfocontainer">
            <div class="name"><a href="/item/1">Stress Botics</a></div>
            <div class="price">24,50 €</div>
          </td>
        </tr>
        <tr class="row-no-prev">
          <td class="searchinfocontainer">
            <div class="name"><a href="/item/2">Orphan Card</a></div>
          </td>
        </tr>
      </table>
    `);

    const profile = {
      card_selector: '.searchinfocontainer',
      selector: '.name a',
      image_selector: 'img',
      image_in_previous_sibling: true,
      price_selector: '.price',
    };

    const items = ProfileExtractor.extractShopItems(doc, profile, { includeElements: true });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      name: 'Stress Botics',
      image: 'https://img.test/stress-botics.jpg',
      price: '24,50 €',
    });
    expect(items[0].imageElement).not.toBeNull();
    expect(items[1]).toMatchObject({
      name: 'Orphan Card',
      image: null,
      price: null,
    });
    expect(items[1].imageElement).toBeNull();
  });

  test('extracts bgg_id_selector from inside card and document fallback outside card', () => {
    const inCardDoc = buildDoc(`
      <div id="main">
        <div class="productname"><h1>Terraforming Mars</h1></div>
        <a href="https://boardgamegeek.com/boardgame/167791/terraforming-mars">BGG</a>
      </div>
    `);
    const profile = {
      card_selector: '#main',
      selector: '.productname h1',
      bgg_id_selector: "a[href*='boardgamegeek.com/boardgame/']",
    };
    expect(ProfileExtractor.extractShopItems(inCardDoc, profile)[0].bgg_id).toBe(167791);

    const outsideCardDoc = buildDoc(`
      <div id="main">
        <div class="productname"><h1>Hamlet</h1></div>
      </div>
      <ul class="actions">
        <li><a href="http://www.boardgamegeek.com/boardgame/276086/show">BGG</a></li>
      </ul>
    `);
    expect(ProfileExtractor.extractShopItems(outsideCardDoc, profile)[0].bgg_id).toBe(276086);
  });

  test('extracts flat CSS selector items with cleanup and filters', () => {
    const doc = buildDoc(`
      <span class="g">Ad: Ignore</span>
      <span class="g">Publisher - Cascadia - 1 à 4 joueurs</span>
      <span class="g">Cascadia - 1 à 4 joueurs</span>
      <span class="g">   </span>
    `);

    const items = ProfileExtractor.extractShopItems(doc, {
      selector: '.g',
      name_cleanup: VEEPEE_CLEANUP,
      filters: { exclude: ['^Ad:'], deduplicate: true },
    });
    expect(items).toMatchObject([{ name: 'Cascadia' }]);
  });

  test('returns empty array on null inputs or invalid CSS selector', () => {
    const doc = buildDoc('<div></div>');
    expect(ProfileExtractor.extractShopItems(null, { selector: 'div' })).toEqual([]);
    expect(ProfileExtractor.extractShopItems(doc, null)).toEqual([]);
    expect(ProfileExtractor.extractShopItems(doc, { name: 'broken' })).toEqual([]);
    expect(ProfileExtractor.extractShopItems(doc, { selector: '[invalid[[' })).toEqual([]);
  });
});

describe('ProfileExtractor.extractPageNames & countShopItems', () => {
  test('extractPageNames returns cleaned titles across CSS and next_data (with Redux fallback)', () => {
    const cssDoc = buildDoc(`
      <div class="card"><h3>Publisher - Dune Imperium - de 1 à 4 joueurs</h3></div>
      <div class="card"><h3>Root - de 2 à 4 joueurs</h3></div>
      <div class="card"><h3>   </h3></div>
    `);
    expect(
      ProfileExtractor.extractPageNames(cssDoc, {
        card_selector: '.card',
        selector: 'h3',
        name_cleanup: VEEPEE_CLEANUP,
      })
    ).toEqual(['Dune Imperium', 'Root']);

    const nextDoc = buildDoc('<div id="__next"></div>');
    setNextData(nextDoc, { props: { initialState: {} } });
    nextDoc.getElementById('__next').__reactFiber$p = {
      memoizedProps: {
        store: {
          getState: () => ({
            CatalogItems: { result: { items: [{ name: 'Heat - 1 à 6 joueurs' }] } },
          }),
        },
      },
      return: null,
    };
    expect(
      ProfileExtractor.extractPageNames(nextDoc, {
        data_source: 'next_data',
        next_data: {
          items_path: 'props.initialState.CatalogItems.result.items',
          fields: { name: 'name' },
          name_cleanup: VEEPEE_CLEANUP,
        },
      })
    ).toEqual(['Heat']);
  });

  test('countShopItems counts CSS cards, flat selectors, multi-path next_data, and Redux fallback', () => {
    const cssDoc = buildDoc('<div class="card"></div><div class="card"></div><p>A</p>');
    expect(
      ProfileExtractor.countShopItems(cssDoc, { card_selector: '.card', selector: 'h3' })
    ).toBe(2);
    expect(ProfileExtractor.countShopItems(cssDoc, { selector: 'p' })).toBe(1);

    const nextDoc = buildDoc();
    setNextData(nextDoc, {
      props: {
        initialState: {
          CatalogItems: { result: { items: [{ name: 'A' }, { name: 'B' }] } },
          OutOfStockItems: { result: { items: [{ name: 'C' }] } },
        },
      },
    });
    const nextProfile = {
      data_source: 'next_data',
      next_data: {
        items_path: [
          'props.initialState.CatalogItems.result.items',
          'props.initialState.OutOfStockItems.result.items',
        ],
      },
    };
    expect(ProfileExtractor.countShopItems(nextDoc, nextProfile)).toBe(3);

    const spaDoc = buildDoc('<div id="__next"></div>');
    spaDoc.getElementById('__next').__reactFiber$c = {
      memoizedProps: {
        store: {
          getState: () => ({
            CatalogItems: {
              result: { items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }] },
            },
          }),
        },
      },
      return: null,
    };
    expect(ProfileExtractor.countShopItems(spaDoc, nextProfile)).toBe(4);
    expect(ProfileExtractor.countShopItems(null, nextProfile)).toBe(0);
    expect(ProfileExtractor.countShopItems(cssDoc, { selector: '[invalid[[' })).toBe(0);
  });
});

describe('content-script message integration', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    delete globalThis.__bgmContentScriptReady;
    delete globalThis.ProfileExtractor;
  });

  test('responds to extractGames, countGames, extractPageNames, and getCurrentDomain', () => {
    let listener;
    global.chrome = {
      runtime: {
        onMessage: {
          addListener: (fn) => {
            listener = fn;
          },
        },
      },
    };

    try {
      jest.isolateModules(() => {
        require('../src/content/content-script.js');
      });

      document.body.innerHTML = `
        <div class="card"><h3>Publisher - Splendor - de 2 à 4 joueurs</h3></div>
        <div class="card"><h3>7 Wonders - de 2 à 7 joueurs</h3></div>
      `;
      const profile = {
        card_selector: '.card',
        selector: 'h3',
        name_cleanup: VEEPEE_CLEANUP,
      };

      const responses = [];
      listener({ action: 'countGames', pattern: profile }, {}, (r) => responses.push(r));
      listener({ action: 'extractPageNames', pattern: profile }, {}, (r) => responses.push(r));
      listener({ action: 'extractGames', pattern: profile }, {}, (r) => responses.push(r));
      listener({ action: 'getCurrentDomain' }, {}, (r) => responses.push(r));

      expect(responses[0]).toEqual({ success: true, count: 2 });
      expect(responses[1]).toEqual({ success: true, names: ['Splendor', '7 Wonders'] });
      expect(responses[2]).toMatchObject({
        success: true,
        count: 2,
        games: [
          { name: 'Splendor', image: null, price: null, sale_price: null, bgg_id: null },
          { name: '7 Wonders', image: null, price: null, sale_price: null, bgg_id: null },
        ],
      });
      expect(responses[3]).toEqual({ domain: window.location.hostname });
    } finally {
      delete global.chrome;
      delete globalThis.__bgmContentScriptReady;
    }
  });
});

test('Philibert rejects accessory categories before deduplicating identical titles', () => {
  const profile = {
    domain: 'philibertnet.com',
    card_selector: '.product-card',
    selector: 'h2',
    price_selector: 'p',
  };
  const doc = buildDoc(`
    <div class="product-card" data-datalayer-event='{"item_category":"Accessoires"}'><h2>Root</h2><p>5</p></div>
    <div class="product-card" data-datalayer-event='{"item_category":"Jeux de société"}'><h2>Root</h2><p>40</p></div>
    <div class="product-card" data-datalayer-event='{"item_category3":"Box Organizer"}'><h2>Azul</h2></div>
    <div class="product-card" data-datalayer-event='broken'><h2>Trio</h2></div>
    <div class="product-card"><h2>Flip 7</h2></div>
  `);
  const items = ProfileExtractor.extractShopItems(doc, profile);
  expect(items.map((item) => item.name)).toEqual(['Root', 'Trio', 'Flip 7']);
  expect(items[0].price).toBe('40');
  expect(ProfileExtractor.countShopItems(doc, profile)).toBe(3);
});

describe('Philibert product pages', () => {
  const profile = require('../patterns/built-in.json').profiles.find(
    (p) => p.name === 'Philibert Product Page'
  );
  test('reads the main product without counting suggested games', () => {
    const doc = buildDoc(`<h1 class="product-title">Trio</h1>
      <span class="product-top-features__item-label">3 à 6 joueurs</span>
      <div id="cover"><img src="cover.jpg"></div><div class="product-prices"><p class="price">12 €</p></div>
      <div class="product-card"><h2 class="product-card__title">Heat</h2></div>`);
    doc.body.id = 'product';
    expect(ProfileExtractor.extractShopItems(doc, profile)).toMatchObject([
      { name: 'Trio', price: '12 €', playerRange: { min: 3, max: 6 } },
    ]);
    expect(ProfileExtractor.countShopItems(doc, profile)).toBe(1);
  });

  test('extracts 2026 Philibert cover image (skipping language flag), price, and old sale price', () => {
    const doc = buildDoc(`
      <nav class="breadcrumb"><a href="/fr/">Accueil</a><a href="/fr/50-jeux-de-societe">Jeux de société</a></nav>
      <h1 class="text-specific-large product-title" id="product-title">Cozy Stickerville</h1>
      <span class="product-top-features__item-label">1 à 6 joueurs</span>
      <div class="product-image__main" id="cover">
        <div class="product-image__labels">
          <div class="product-image__label-language"><img src="/build/assets/fr-DKb8xZRO.svg" alt=""></div>
        </div>
        <div class="swiper" id="swiper-product-main">
          <div class="swiper-wrapper">
            <div class="swiper-slide">
              <div class="product-image__item">
                <img alt="Cozy Stickerville" src="https://cdn1.philibertnet.com/819613-thickbox_default/cozy-stickerville-841333136345.jpg">
              </div>
            </div>
          </div>
        </div>
      </div>
      <div id="price-container" class="product-prices pt-2">
        <div class="product-prices__inner">
          <p class="price"><span class="position-relative">32,35€</span></p>
          <p class="price-old">35,95€</p>
        </div>
      </div>
      <div class="product-card"><h2 class="product-card__title">Heat</h2></div>
    `);
    doc.body.id = 'product';
    expect(ProfileExtractor.extractShopItems(doc, profile)).toMatchObject([
      {
        name: 'Cozy Stickerville',
        image:
          'https://cdn1.philibertnet.com/819613-thickbox_default/cozy-stickerville-841333136345.jpg',
        price: '32,35€',
        sale_price: '35,95€',
        playerRange: { min: 1, max: 6 },
      },
    ]);
  });

  test('parses English player counts and falls back to Product JSON-LD when heading is absent', () => {
    const doc = buildDoc(`
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Le Dilemme de la Reine"}</script>
      <span class="product-top-features__item-label">3 to 6 players</span>
      <div id="price-container" class="product-prices"><p class="price">149,95€</p></div>
    `);
    doc.body.id = 'product';
    expect(ProfileExtractor.extractShopItems(doc, profile)).toMatchObject([
      { name: 'Le Dilemme de la Reine', price: '149,95€', playerRange: { min: 3, max: 6 } },
    ]);
    expect(ProfileExtractor.countShopItems(doc, profile)).toBe(1);
  });
  test.each([
    ['Accessoires', 'Heat'],
    ['Accessoires Altered', 'Playmat'],
    ['Jeux de société', 'Ark Nova - Plateau Zoo 2 Recto-Verso'],
    ['Jeux de société', 'Flamecraft: Wooden Resources'],
  ])('skips %s / %s before extraction', (category, title) => {
    const doc = buildDoc(
      `<nav class="breadcrumb"><a>${category}</a></nav><h1 class="product-title">${title}</h1>`
    );
    doc.body.id = 'product';
    expect(ProfileExtractor.countShopItems(doc, profile)).toBe(0);
    expect(ProfileExtractor.extractShopItems(doc, profile)).toEqual([]);
  });
});

test.each([
  ["Est l'extension de", ['Base - Seconde Édition'], 'Base - Seconde Édition - Jungle : Extension'],
  ['Gamme', ['Base - Seconde Édition'], 'Base - Jungle'],
  ['Est l’extension de', ['Autre - Seconde Édition'], 'Base - Jungle'],
  ['Est l’extension de', ['Base - Seconde Édition', 'Base - Première Édition'], 'Base - Jungle'],
  ['Est l’extension de', ['Base - Seconde Édition - Promo'], 'Base - Jungle'],
])('Philibert uses only explicit unambiguous edition links in %s', (label, bases, expected) => {
  const doc =
    buildDoc(`<div id="linked-products-tabs"><button aria-controls="base">${label}</button>
    <div id="base">${bases.map((name) => '<a class="product-card__title">' + name + '</a>').join('')}</div></div>`);
  expect(ProfileExtractor.philibertProduct(doc, 'Base - Jungle').name).toBe(expected);
});

describe('GTIN-14 normalization and extraction', () => {
  test('validates GS1 check digits and zero-pads to 14 digits', () => {
    expect(ProfileExtractor.normalizeGtin14('3770023051064')).toBe('03770023051064');
    expect(ProfileExtractor.normalizeGtin14('841333140229')).toBe('00841333140229');
    expect(ProfileExtractor.normalizeGtin14('03770023051064')).toBe('03770023051064');
    expect(ProfileExtractor.normalizeGtin14('3770023051065')).toBeNull();
    expect(ProfileExtractor.normalizeGtin14('0000000000000')).toBeNull();
    expect(ProfileExtractor.normalizeGtin14('ABC123')).toBeNull();
  });

  test('extracts GTIN from JSON-LD, Microdata, and Philibert URLs', () => {
    const jsonLdDoc = buildDoc(
      `<script type="application/ld+json">{"@graph":[{"@type":"Product","name":"Ark Nova","gtin13":"3770023051064"}]}</script>`
    );
    expect(ProfileExtractor.extractGtinFromDoc(jsonLdDoc)).toBe('03770023051064');

    const microDoc = buildDoc(`<meta itemprop="gtin13" content="3770023051064" />`);
    expect(ProfileExtractor.extractGtinFromDoc(microDoc)).toBe('03770023051064');

    const emptyDoc = buildDoc('<h1>Ark Nova</h1>');
    expect(
      ProfileExtractor.extractGtinFromDoc(
        emptyDoc,
        'https://www.philibertnet.com/fr/super-meeple/105162-ark-nova-3770023051064.html'
      )
    ).toBe('03770023051064');

    // Multi-GTIN (BGM-1705): JSON-LD primary GTIN comes first, URL GTIN follows in gtins[]
    expect(
      ProfileExtractor.extractGtinFromDoc(
        jsonLdDoc,
        'https://www.philibertnet.com/fr/other/1-other-0841333140229.html'
      )
    ).toBe('03770023051064');
    expect(
      ProfileExtractor.extractGtinsFromDoc(
        jsonLdDoc,
        'https://www.philibertnet.com/fr/other/1-other-0841333140229.html'
      )
    ).toEqual(['03770023051064', '00841333140229']);
  });
});


describe('Designer and player range extraction (BGM-1514)', () => {
  test('extracts designer and player range from JSON-LD Product metadata', () => {
    const doc = buildDoc(`
      <script type="application/ld+json">
      {
        "@type": "Product",
        "name": "Ark Nova",
        "author": {"@type": "Person", "name": "Mathias Wigge"},
        "numberOfPlayers": {"@type": "QuantitativeValue", "minValue": 1, "maxValue": 4}
      }
      </script>
    `);
    expect(ProfileExtractor.extractDesignerFromDoc(doc)).toBe('Mathias Wigge');
    expect(ProfileExtractor.extractPlayerRangeFromDoc(doc)).toEqual({ min: 1, max: 4 });
  });

  test('extracts designer and player range from spec tables and Microdata without confusing brand', () => {
    const doc = buildDoc(`
      <script type="application/ld+json">
      {"@type": "Product", "name": "7 Wonders Architects", "brand": {"@type": "Brand", "name": "Repos Production"}}
      </script>
      <table>
        <tr><th>Auteur(s)</th><td>Antoine Bauza</td></tr>
        <tr><th>Nombre de joueurs</th><td>2 à 7 joueurs</td></tr>
      </table>
    `);
    expect(ProfileExtractor.extractDesignerFromDoc(doc)).toBe('Antoine Bauza');
    expect(ProfileExtractor.extractPlayerRangeFromDoc(doc)).toEqual({ min: 2, max: 7 });

    const microDoc = buildDoc(`<meta itemprop="creator" content="Uwe Rosenberg" />`);
    expect(ProfileExtractor.extractDesignerFromDoc(microDoc)).toBe('Uwe Rosenberg');

    // Review author microdata must not be treated as game designer
    const reviewDoc = buildDoc(`
      <div itemprop="review" itemtype="https://schema.org/Review">
        <span itemprop="author">Random Customer</span>
      </div>
    `);
    expect(ProfileExtractor.extractDesignerFromDoc(reviewDoc)).toBeNull();

    // Brand-only JSON-LD must not be treated as designer
    const brandOnly = buildDoc(
      `<script type="application/ld+json">{"@type": "Product", "name": "Azul", "brand": {"@type": "Brand", "name": "Next Move"}}</script>`
    );
    expect(ProfileExtractor.extractDesignerFromDoc(brandOnly)).toBeNull();
  });

  test('extractBggIdFromDoc resolves JSON-LD sameAs only for a single Product node', () => {
    const { extractBggIdFromDoc } = require('../src/content/game-overlay.js');
    const singleDoc = buildDoc(`
      <script type="application/ld+json">
      {"@type": "Product", "name": "Ark Nova", "sameAs": ["https://boardgamegeek.com/boardgame/342942/ark-nova"]}
      </script>
    `);
    expect(extractBggIdFromDoc(singleDoc, {})).toBe(342942);

    const multiDoc = buildDoc(`
      <script type="application/ld+json">
      [
        {"@type": "Product", "name": "Main", "sameAs": "https://boardgamegeek.com/boardgame/1"},
        {"@type": "Product", "name": "Related", "sameAs": "https://boardgamegeek.com/boardgame/2"}
      ]
      </script>
    `);
    expect(extractBggIdFromDoc(multiDoc, {})).toBeNull();
  });
});
