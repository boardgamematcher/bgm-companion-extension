# Privacy Policy — BoardGameMatcher Companion

_Last updated: 2026-12-28_

The BoardGameMatcher Companion browser extension ("the extension") is a companion for [boardgamematcher.com](https://boardgamematcher.com) ("BGM"). This document describes what data the extension reads, what it transmits, what it stores locally, and why each browser permission is requested.

## TL;DR

The extension transmits user data to **`boardgamematcher.com` only**. It does not sell or share data with any third party, and it includes no analytics, tracking, or advertising SDKs.

## Data the extension reads

Content scripts run only on explicitly declared supported board game shops and play platforms listed in `manifest.json` — never on unrelated websites.

| Site | What the extension reads | When |
| --- | --- | --- |
| Supported board game shops (71 retail domains) | Product titles, prices, links, image URLs, and product metadata (player counts, designer/author, EAN/GTIN/ISBN barcodes, JSON-LD, category breadcrumbs) from the page DOM (or `__NEXT_DATA__` / Redux state for Next.js shops such as Veepee and Privalia) | On supported catalog/product pages to display BGM wishlist badges, catalog ratings, or product cards/overlays, and when you click **Extract** in the popup |
| Board Game Arena (`boardgamearena.com`, `en.boardgamearena.com`) | Your play history (table IDs, games, dates, player counts, outcomes), public tournament metadata on `/group*` pages, game info on `/gamepanel*`, end-of-game title/table ID on `/table*` (only when finished), on-demand table game name & revealed `bga.li/t/*` invite link on `/table*` pages when you open the popup, and the `TournoiEnLigneidt` session token cookie required as `X-Request-Token` by BGA's tournament API | Play history only when you click **Import BGA Plays** (or explicitly confirm logging a finished table in the post-game prompt); tournament sync on BGA `/group*` pages; game info on `/gamepanel*`; optional post-game rating prompt on finished `/table*` pages; `/table*` invite link read on demand only when opening the popup |
| BoardGameGeek (`boardgamegeek.com`, `www.boardgamegeek.com`) | Your logged plays from BGG, and the page title on `/boardgame/*` detail pages (to pre-fill popup quick search) | Plays only when you click **Import BGG Plays**; `/boardgame/*` title when you open the popup |
| Yucata.de (`www.yucata.de`) | Your play history from the Game History page | Only when you click **Import Yucata Plays** |
| Tabletopia (`tabletopia.com`) | Your finished matches from Tabletopia's API | Only when you click **Import Tabletopia Plays** |
| Ludopedia (`ludopedia.com.br`, `www.ludopedia.com.br`) | Your logged plays from Ludopedia's API | Only when you click **Import Ludopedia Plays** |
| `boardgamematcher.com` | Your existing BGM session cookie (sent automatically by the browser with `credentials: "include"`) and session CSRF token (`/api/csrf`) | On popup open, background notification polling (if enabled), in-page overlay/badge resolution, and user-initiated actions |

The extension does **not** read data from any other website.

## Data the extension transmits

All user-data transmissions go strictly to `https://boardgamematcher.com` (and the service worker fetches game cover images from `https://images.boardgamematcher.com` / BGM game image URLs to inject Base64 cover CSS into in-page cards):

| Endpoint | Payload / Data | Purpose |
| --- | --- | --- |
| `POST /api/companion/resolve` (sent with `credentials: "omit"`, zero cookies) | `{ shop_domain, page_type, items[] }` (product titles, BGG IDs, EAN/GTIN barcodes, shop product IDs/ASINs, SKUs, publisher, designer, player count, expansion flag; max 60 items per batch; never full page URLs or account identifiers) | Match shop catalog cards and product pages against the BGM catalog in a single batch |
| `POST /api/extract/preview`, `POST /api/extract/extension` | `{ source, url, games[] }` (extracted shop titles/prices/images) | Match shop products against the BGM catalog and open extraction results from the popup |
| `POST /api/gtins/observations` (sent with `credentials: "omit"`, zero cookies) | `{ gtin14, boardgame_id / bgg_id, confidence_signal, shop_domain }` (and strict match title/designer/player range when no BGG link is present; never page URLs or account identifiers; can be disabled in Settings) | Anonymously enrich BGM's shared barcode index when ≥ 2 independent sources agree |
| `POST /api/store-links/observations` (sent with `credentials: "omit"`, zero cookies) | `{ shop_domain, external_id, boardgame_id / bgg_id, gtin14?, sku?, confidence_signal }` (and strict match title/designer, publisher/player range, or high-confidence exact title in confirmed board game category when no BGG/GTIN/SKU anchor is present; never full page URLs or account identifiers; shares the same opt-out toggle in Settings) | Anonymously link canonical shop product IDs (e.g. Amazon ASINs) to BGM catalog entries |
| `POST /api/companion/match-reports` (sent with `credentials: "omit"`, zero cookies) | `{ shop_domain, matched_boardgame_id, external_id?, gtin14?, reason, suggested_title? }` (never full page URLs or account identifiers) | Sent only when you click "Wrong game?" on a shop card to flag and quarantine incorrect matches |
| `POST /api/companion/misses` (sent with `credentials: "omit"`, zero cookies) | `{ shop_domain, external_id, cleaned_title, is_expansion, is_boardgame_category }` (never full page URLs or account identifiers) | Sent only when you click "Missing game?" on a confirmed board game product page with no BGM match |
| `POST /api/plays/bga/batch`, `POST /api/plays/batch` | `{ plays[], digital_platform_slug }` (game ID/name, `bga_table_id` or `external_play_id`, date, player count, outcome) | Import plays into your BGM play journal (deduplicated by table/play ID) |
| `POST /api/tournaments` | Public BGA tournament metadata (name, game, dates, URL) | Sync public BGA group tournaments to BGM |
| `GET / POST / DELETE /api/collections/{game_id}[/{type}]`, `GET /api/collections/me`, `GET /api/me/wishlist` | Game ID and collection status (e.g. owned, played, wishlist, want to play, want to learn, can teach) | Display wishlist badges and manage your BGM collections from the popup or in-page card |
| `POST / DELETE /api/ratings/{game_id}`, `GET /api/games/{slug}/my-stats` | Numeric rating (1–5) | Save or display your personal rating and play stats for a game |
| `POST /api/me/preferences` | Selected UI language | Sync your extension display language with your BGM profile |
| `GET /api/me`, `GET /api/csrf`, `GET /api/games/search`, `GET /api/plays/summary` | Search query / none | Show login state, game search, and personal play summary |
| `GET /api/news/latest`, `GET /api/messages/unread-summary`, `GET /api/friends/pending-summary`, `GET /api/matches/new`, `GET /api/play-invitations`, `GET /api/notifications/count` | None | Power optional browser notifications and dashboard counters (each toggleable in Settings) |
| `POST /api/play-invitations`, `POST /api/play-invitations/{id}/table-link` | Recipient ID, game ID, play pace, optional message/platform alias, or validated BGA table link | Send 1-to-1 play invitations from the Social tab and attach BGA table invite links from the popup |

In addition, the service worker performs a read-only `GET` request (no cookies, no user data) to `https://boardgamematcher.com/api/companion/profiles.json` (15-minute cache TTL with ETag revalidation, or on manual refresh in Settings) to keep supported shop selectors up to date.

The session cookie used for BGM requests is the one you already have for `boardgamematcher.com`. The extension does not store, copy, or transmit your cookies to any third party.

## Data stored locally

Stored in your browser's `chrome.storage.local` and `chrome.storage.session`, never transmitted to third parties:

- Cached shop profiles and ETag metadata (from `boardgamematcher.com/api/companion/profiles.json`)
- Custom site extraction patterns you create (when Developer Mode is enabled)
- UI preferences (theme, display language override, catalog badge/inline display mode, developer mode, notification toggles, selected collection chips, anonymous barcode-enrichment opt-out, post-game BGA prompt toggle and local anti-spam cooldown/opt-out state)
- Local deduplication caches (`gtinObservedCache`, `storeLinkObservedCache`, 30-day TTL) for recently observed `(barcode / store product ID, game, shop domain)` tuples so duplicate observations are not re-sent
- Notification deduplication IDs (last seen news/message/friend-request/match/play-invitation IDs) and unread message count/senders summary
- Cached wishlist, synced BGA tournament IDs, and weekly-cached BGA game-list map
- Last extraction summary (domain, count, timestamp) and temporary session caches (pending context-menu search, options scroll target, pending notification click URLs, 24h overlay game-lookup cache, overlay dismissal flags)

## What the extension does **not** do

- No third-party analytics, telemetry, or advertising
- No selling or transferring user data to third parties
- No reading of pages outside the supported shops and play platforms declared in `manifest.json`
- No access to your browsing history, bookmarks, downloads, local files, or unrelated cookies

## Permissions explained

| Manifest permission | Why it is needed |
| --- | --- |
| `activeTab` | Read the current tab's URL and page metadata when you click the extension icon or trigger a context-menu action |
| `alarms` | Schedule lightweight background polling for optional BGM notifications (messages, friend requests, matches, news) |
| `contextMenus` | Add right-click shortcuts ("Extract Board Games from this page/link/URL", "Search on BoardGameMatcher", "Find in BGM extension") |
| `cookies` | Read BGA's `TournoiEnLigneidt` session cookie on `boardgamearena.com` so the service worker can echo it as the `X-Request-Token` header required by BGA's own tournament API |
| `notifications` | Display optional browser notifications for new BGM messages, friend requests, player matches, and announcements (all configurable in Settings) |
| `storage` | Persist local preferences, cached site profiles, custom patterns, and notification/sync state in `chrome.storage.local` and `chrome.storage.session` |
| `scripting` | Inject extraction/pagination scripts and fallback play-import scrapers on user action (`executeScript`), read game titles on BGG `/boardgame/*` pages, and inject Base64 cover CSS (`insertCSS`) into in-page BGM cards so covers render cleanly despite strict shop CSP headers |
| `host_permissions` (106 patterns) | Allow the service worker and content scripts to call BGM APIs and fetch cover images (`boardgamematcher.com`, `images.boardgamematcher.com`), read play/tournament APIs on supported play platforms (`boardgamearena.com`, `en.boardgamearena.com`, `tabletopia.com`, `ludopedia.com.br`, `www.ludopedia.com.br`), and inject CSP-safe Base64 cover CSS via `chrome.scripting.insertCSS` on the 52 retail domains with catalog badges or product overlays (19 Amazon TLDs `amazon.{at,be,ca,co.jp,co.uk,com,com.au,com.be,com.br,com.mx,de,es,fr,in,it,nl,pl,se,sg}`, `board-game.co.uk`, `boardgamebliss.com`, `chaoscards.co.uk`, `dungeondice.it`, `espritjeu.com`, `gamenerdz.com`, `gamersdream.shop`, `knapix.com`, `kutami.de`, `le-passe-temps.com`, `lepion.com`, `ludifolie.com`, `ludiprix.fr`, `ludisphere.fr`, `ludum.fr`, `miniaturemarket.com`, `parkage.com`, `philibertnet.com`, `planszomania.pl`, `play-in.com`, `*.privalia.com`, `rebel.pl`, `spiele-offensive.de`, `spieletaxi.de`, `*.veepee.{at,be,de,es,fr,it,lu,nl}`, and `zatu.com`) |

## Contact

Questions, concerns, or data deletion requests:

- Open an issue at [github.com/boardgamematcher/bgm-companion-extension/issues](https://github.com/boardgamematcher/bgm-companion-extension/issues)
- Or contact us at [boardgamematcher.com/contact](https://boardgamematcher.com/contact)

## Changes

Material changes to this policy will be reflected by an updated "Last updated" date and called out in the extension's release notes.
