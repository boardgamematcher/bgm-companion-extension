# Privacy Policy — BoardGameMatcher Companion

_Last updated: 2026-12-16_

The BoardGameMatcher Companion browser extension ("the extension") is a companion for [boardgamematcher.com](https://boardgamematcher.com) ("BGM"). This document describes what data the extension reads, what it transmits, what it stores locally, and why each browser permission is requested.

## TL;DR

The extension transmits user data to **`boardgamematcher.com` only** (plus read-only refreshes of the public site-profile definitions from GitHub). It does not sell or share data with any third party, and it includes no analytics, tracking, or advertising SDKs.

## Data the extension reads

Content scripts run only on explicitly declared supported board game shops and play platforms listed in `manifest.json` — never on unrelated websites.

| Site | What the extension reads | When |
| --- | --- | --- |
| Supported board game shops (62 retail domains) | Product titles, prices, links, and image URLs from the page DOM (or `__NEXT_DATA__` for Next.js shops) | On supported catalog/product pages to display BGM badges/overlays, and when you click **Extract** in the popup |
| Board Game Arena (`boardgamearena.com`, `en.boardgamearena.com`) | Your play history (table IDs, games, dates, player counts, outcomes), public tournament metadata on group pages, and the `TournoiEnLigneidt` session token cookie required as `X-Request-Token` by BGA's API | Play history only when you click **Import BGA Plays**; tournament sync on BGA `/group*` pages; game info on `/gamepanel*` |
| BoardGameGeek (`boardgamegeek.com`) | Your logged plays from BGG | Only when you click **Import BGG Plays** |
| Yucata.de (`www.yucata.de`) | Your play history from the Game History page | Only when you click **Import Yucata Plays** |
| Tabletopia (`tabletopia.com`) | Your play history from Tabletopia | Only when you click **Import Tabletopia Plays** |
| Ludopedia (`ludopedia.com.br`) | Your logged plays from Ludopedia | Only when you click **Import Ludopedia Plays** |
| `boardgamematcher.com` | Your existing BGM session cookie (sent automatically by the browser with `credentials: "include"`) and session CSRF token (`/api/csrf`) | On popup open, background notification polling (if enabled), and user-initiated actions |

The extension does **not** read data from any other website.

## Data the extension transmits

All user-data transmissions go strictly to `https://boardgamematcher.com` (and `https://images.boardgamematcher.com` to fetch game cover images for in-page cards):

| Endpoint | Payload / Data | Purpose |
| --- | --- | --- |
| `POST /api/extract/preview`, `POST /api/extract/extension` | `{ source, url, games[] }` (extracted shop titles/prices/images) | Match shop products against the BGM catalog and open extraction results |
| `POST /api/plays/batch` | `{ plays[], digital_platform_slug }` (game ID/name, table ID, date, player count, outcome) | Import plays into your BGM play journal (deduplicated by table ID) |
| `POST /api/tournaments` | Public BGA tournament metadata (name, game, dates, URL) | Sync public BGA group tournaments to BGM |
| `GET / POST / DELETE /api/collections/{game_id}[/{type}]`, `GET /api/collections/me`, `GET /api/me/wishlist` | Game ID and collection status (e.g. owned, wishlist, want to play) | Display wishlist badges and manage your BGM collections from the popup or in-page card |
| `PUT /api/ratings/{game_id}`, `GET /api/ratings/{game_id}/summary` | Numeric rating | Save or display your rating for a game |
| `PATCH /api/me/preferences` | Selected UI language | Sync your extension display language with your BGM profile |
| `GET /api/me`, `GET /api/csrf`, `GET /api/games/search`, `GET /api/games/{slug}/my-stats`, `GET /api/plays/summary` | Search query / none | Show login state, game search, and personal play stats |
| `GET /api/news/latest`, `GET /api/messages/unread-summary`, `GET /api/friends/pending-summary`, `GET /api/matches/new`, `GET /api/sessions/invites/pending`, `GET /api/notifications/count` | None | Power optional browser notifications and dashboard counters (each toggleable in Settings) |

In addition, the service worker performs a read-only `GET` request (no cookies, no user data) to `https://raw.githubusercontent.com/boardgamematcher/site-profiles/main/profiles.json` every 15 minutes (using ETag revalidation) to keep supported shop selectors up to date.

The session cookie used for BGM requests is the one you already have for `boardgamematcher.com`. The extension does not store, copy, or transmit your cookies to any third party.

## Data stored locally

Stored in your browser's `chrome.storage.local` and `chrome.storage.session`, never transmitted to third parties:

- Cached shop profiles and ETag metadata (from `boardgamematcher/site-profiles`)
- Custom site extraction patterns you create (when Developer Mode is enabled)
- UI preferences (theme, display language, catalog badge mode, notification toggles)
- Notification deduplication IDs (last seen news/message/friend-request/match/invite IDs) and cached wishlist / BGA tournament IDs
- Last extraction summary (domain, count, timestamp) and temporary session caches (pending context-menu search, overlay dismissal flags)

## What the extension does **not** do

- No third-party analytics, telemetry, or advertising
- No selling or transferring user data to third parties
- No reading of pages outside the supported shops and play platforms declared in `manifest.json`
- No access to your browsing history, bookmarks, downloads, local files, or unrelated cookies

## Permissions explained

| Manifest permission | Why it is needed |
| --- | --- |
| `activeTab` | Read the current tab's URL and page content when you click the extension icon or context menu |
| `alarms` | Schedule lightweight background polling for optional BGM notifications (messages, friend requests, matches, news) and profile cache refresh |
| `contextMenus` | Add right-click shortcuts ("Extract Board Games from this page/link/selection", "Search on BoardGameMatcher") |
| `cookies` | Read BGA's `TournoiEnLigneidt` session cookie on `boardgamearena.com` so the extension can echo it as the `X-Request-Token` header required by BGA's own API |
| `notifications` | Display optional browser notifications for new BGM messages, friend requests, player matches, and announcements (all configurable in Settings) |
| `storage` | Persist local preferences, cached site profiles, custom patterns, and notification state |
| `scripting` | Inject extraction scripts on user action and inject Base64 cover CSS into in-page BGM cards so covers render cleanly despite strict shop CSP headers |
| `host_permissions` (`boardgamematcher.com`, `images.boardgamematcher.com`, `boardgamearena.com`, `tabletopia.com`, `ludopedia.com.br`, and supported board game shops) | Allow the service worker and content scripts to call BGM APIs with your session, fetch game covers, import plays from supported platforms, and render in-page BGM cards on supported board game shops |

## Contact

Questions, concerns, or data deletion requests:

- Open an issue at [github.com/boardgamematcher/bgm-companion-extension/issues](https://github.com/boardgamematcher/bgm-companion-extension/issues)
- Or contact us at [boardgamematcher.com/contact](https://boardgamematcher.com/contact)

## Changes

Material changes to this policy will be reflected by an updated "Last updated" date and called out in the extension's release notes.
