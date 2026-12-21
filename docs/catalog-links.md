# Cross-shop catalog QA (BGM-1416)

Run these Node 20+ tools after `npm ci`. They only produce review data. They do not update a catalog, change a user's account or ship a barcode index. Keep public, anonymous captures outside git and keep each run's inputs and caches together.

## Offline join

```sh
node scripts/qa-catalog-links.mjs listings.json pages.json > initial.json
```

Each input is a JSON array. Use any combination of the following rows.

- A normalized observation such as `{"shop":"Parkage","key":888253,"title":"Root","codes":["3760146645165"],"bgg":[]}`. Preserve leading zeros as strings. Optional fields include category, author, brand, links (explicit product sameAs URLs) and gtin14. The legacy export also accepts pipe-delimited codes and BGG IDs.
- A capture such as `{"url":"https://www.philibertnet.com/fr/promotions","file":"pages/promotions.html"}`. Paths are relative to the manifest. Use trusted local manifests. Supported pages include Philibert catalogs and products, Knapix listings, Ludiprix products and BGM game details. Multiple structured products on one detail page are skipped. Knapix redirects stay opaque.
- A Parkage response wrapped as `{"shop":"Parkage","data":{"list":[...]}}`.

Repeated shop keys merge evidence. A valid checksum only validates the number. The tool proposes a **review** when a different shop has an explicit BGG ID for the same GTIN or an exact linked product. Only direct observations can supply IDs. Check the original sources, product type, edition and language before accepting anything. Inspect conflicts and excluded products separately. A title alone never joins two listings.

## Optional targeted enrichment

```sh
node scripts/catalog-ludiprix.mjs misses.json ludiprix-cache.json 32 > ludiprix.json
node scripts/qa-catalog-links.mjs listings.json pages.json ludiprix.json > joined.json
node scripts/catalog-check-bgm.mjs joined.json bgm-cache.json 15 > checked.json
```

Use a JSON array of public product titles (objects with a title field) for unresolved games only. The first command can also consume initial.json, skipping resolved, excluded and uncoded rows. Each title triggers at most a search and one product request. A title selects the first exact normalized hit or the first result for inspection. A product with a different code cannot qualify by title.

The first limit counts new HTTP requests. The last counts uncached proposals (up to 50) in one public BGM preview plus at most one detail page per proposal. Use **0** for both limits to stay offline. Both commands reuse parsed caches and stop on HTTP errors. Reuse the same inputs and caches to resume, and start fresh cache files for a deliberate refresh. Do not mix the two caches. The BGM check compares the proposed ID to the public game's BGG sameAs link. Agreement verifies the catalog ID only.

## Offline resolver comparison

```sh
node scripts/qa-catalog-replay.mjs sample.json checked.json searches.json > comparison.json
```

Sample rows contain url, title, optional range (min and max) and filtered (the original page filter decision). Supply the title passed to catalog normalization. Store searches as an object keyed by exact API request path including the encoded query, with each response containing games. Missing responses fail the comparison. The script reuses the actual resolver, including its by-ID lookup, only for previously missed, eligible listings with matching URL, title and BGG checks. It reports before and after slugs. Keep independently reviewed labels separate. Use the [release checklist](../release-qa-checklist.md) to score both outputs on a fresh sample. Never treat missing labels as verified negatives.
