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

## Repeatable barcode harvest

Use a private working directory outside the repository. Supply a JSON array
of explicit public page URLs, for example

```json
[
  "https://www.philibertnet.com/fr/14505-jeux-experts?order_by=sales&order_way=desc&p=2",
  "https://www.knapix.com/2026/12/20/Baisses-de-prix-de-jeux-de-societe",
  "https://ludiprix.fr/item/show/161675/20-strong-tainted-grail"
]
```

```sh
node scripts/catalog-harvest.mjs "$RUN" urls.json 3 16 parkage.json prior-observations.json
node scripts/catalog-harvest.mjs "$RUN" urls.json 0 0 parkage.json prior-observations.json
```

The first limit is the number of new seed pages. The second counts individual
Ludiprix search and detail requests for unresolved coded products. Both are
required. Zero and zero replays the available cache offline. Optional trailing
files use the offline join formats above, including the Parkage wrapper.
Keep the same inputs and run directory to resume. Use only one writer at a
time. Start a fresh directory to refresh the sources. Only use results after
a successful exit. Failed requests stop collection and preserve the parsed
cache. Seed pages are fetched anonymously, without redirects or link traversal.

- summary.json counts seed requests and lists pending seed URLs. The Ludiprix
  request count is printed separately. An empty pending list only covers seeds.
- gtin.json groups non-excluded observations by checksum-valid GTIN-14.
  Review requires a cross-shop barcode match to an explicit BGG ID.
  Conflicts have no candidate. Every observation retains its shop and key.
- joined.json retains listing-level evidence, including missing codes, rejected
  items and disagreements. Feed it to catalog-check-bgm.mjs for the optional
  checks above. Only pass original observations into future harvests.
  Proposal counts measure available evidence, not accuracy or release readiness.
