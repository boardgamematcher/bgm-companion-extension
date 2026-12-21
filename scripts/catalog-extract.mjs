import { JSDOM } from 'jsdom';

function parse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function entities(data) {
  if (Array.isArray(data)) return data.flatMap(entities);
  if (!data || typeof data !== 'object') return [];
  return [
    data,
    ...entities(data['@graph']),
    ...entities(data.mainEntity),
    ...entities(data.hasVariant),
  ];
}

function bggId(href) {
  if (!URL.canParse(href)) return null;
  const url = new URL(href);
  if (!/^https?:$/.test(url.protocol) || !/^(?:www\.)?boardgamegeek\.com$/.test(url.hostname))
    return null;
  return url.pathname.match(/^\/boardgame\/([1-9]\d*)(?:\/|$)/)?.[1];
}

function detail(doc, key, shop) {
  const type = shop === 'BGM' ? 'Game' : 'Product';
  const products = [...doc.querySelectorAll('script[type="application/ld+json"]')]
    .flatMap((el) => entities(parse(el.textContent)))
    .filter((item) => [item['@type']].flat().includes(type));
  if (products.length !== 1) return [];
  const [product] = products;
  const title = product.name || doc.querySelector('h1')?.textContent.trim();
  if (typeof title !== 'string' || !title.trim()) return [];
  const links = [product.sameAs]
    .flat()
    .filter((href) => typeof href === 'string' && /^https?:\/\//i.test(href) && URL.canParse(href));
  // Ludiprix puts the product's BGG action outside #main, separate from recommendations.
  const actions =
    shop === 'Ludiprix' ? [...doc.querySelectorAll('.actions a[href]')].map((a) => a.href) : [];
  const bgg = [...new Set([...links, ...actions].map(bggId).filter(Boolean))];
  const codes = ['gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14']
    .flatMap((field) => product[field] ?? [])
    .map(String);
  const fields = [...doc.querySelectorAll('.product-features__item')];
  const field = (label) =>
    fields
      .find((el) => el.querySelector('.product-features__name')?.textContent.trim() === label)
      ?.querySelector('.product-features__values, .product-features__value')
      ?.textContent.trim()
      .replace(/\s+/g, ' ');
  const brand =
    product.brand?.name ||
    (typeof product.brand === 'string' && product.brand) ||
    field('Editeur') ||
    '';
  const author = field('Création') || '';
  const category = [...doc.querySelectorAll('.breadcrumb a')]
    .map((el) => el.textContent.trim())
    .join(' / ');
  return [{ shop, key, title, codes, bgg, brand, author, category, links }];
}

// Only parse supplied captures. Do not fetch resources or resolve affiliate redirects.
export function extractListings(url, html) {
  const { hostname, pathname, href } = new URL(url);
  const domain = hostname.replace(/^www\./, '');
  const dom = new JSDOM(html, { url });
  const doc = dom.window.document;
  try {
    if (domain === 'boardgamematcher.com' && /^\/(?:game|fr\/jeu)\//.test(pathname))
      return detail(doc, href, 'BGM');
    if (domain === 'ludiprix.fr' && pathname.startsWith('/item/show/'))
      return detail(doc, href, 'Ludiprix');
    if (domain === 'knapix.com') {
      return [...doc.querySelectorAll('a[href^="/r/"] h3')]
        .map((el) => {
          const card = el.closest('a');
          const src = card.querySelector('img')?.src;
          const image = URL.canParse(src) ? new URL(src) : null;
          const code =
            image &&
            /^https?:$/.test(image.protocol) &&
            /(^|\.)philibertnet\.com$/.test(image.hostname)
              ? image.pathname.match(/-(\d{8}|\d{12,14})\.(?:jpg|jpeg|webp|png)$/i)?.[1]
              : null;
          return {
            shop: 'Knapix',
            key: new URL(card.getAttribute('href'), href).href,
            title: el.textContent.trim(),
            merchant:
              card
                .querySelector('.boutique-jeu')
                ?.textContent.trim()
                .replace(/^Chez\s+/i, '') || '',
            codes: code ? [code] : [],
            bgg: [],
            links: [],
          };
        })
        .filter((row) => row.title);
    }
    if (domain !== 'philibertnet.com') return [];
    if (pathname.endsWith('.html') || doc.body.id === 'product')
      return detail(doc, href, 'Philibert');
    return [...doc.querySelectorAll('.product-card a.product-card__title[href]')].flatMap((a) => {
      const title = a.textContent.trim();
      if (!title || !URL.canParse(a.href)) return [];
      const target = new URL(a.href);
      if (!/^https?:$/.test(target.protocol) || target.hostname.replace(/^www\./, '') !== domain)
        return [];
      const data = parse(a.closest('.product-card').dataset.datalayerEvent);
      const code = target.pathname.match(/-(\d{8}|\d{12,14})\.html$/)?.[1];
      return [
        {
          shop: 'Philibert',
          key: target.href,
          title,
          codes: code ? [code] : [],
          bgg: [],
          links: [],
          brand: data?.item_brand || '',
          category: data?.item_category || '',
        },
      ];
    });
  } finally {
    dom.window.close();
  }
}
