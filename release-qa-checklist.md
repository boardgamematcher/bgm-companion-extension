# BGM Companion — Release QA v1.0.0

**Date:** ___________  
**Tester:** ___________  
**Score:** _____ / 920 XP

> Before you roll the dice: **CI must be green** (`npm test` + `npm run test:e2e`).  
> Each checkbox = 10 XP. Boss fights = 30 XP each. Full clear = 920 XP + achievement unlocked.

**Shop matching release gate (BGM-1416)**

- [ ] Verify the selected catalog ID for a representative sample of game listings, expansions, and accessories. Count each wrong game or accessory candidate as a false positive, and each eligible listing without the correct game as a miss.
- [ ] Reach at least 95% precision and 92% recall overall, and at least 93% precision and 85% recall in each launch shop. Include the actual Amazon extraction preview and verify live badge rendering on Game Nerdz, Spiele-Offensive, and signed-in Veepee before submitting to the store.

Use the [cross-shop QA tools](docs/catalog-links.md) to investigate misses and replay candidate matches before scoring.

Run `node scripts/qa-catalog-identity.mjs sample.json` after reviewing the expected identity of every sampled listing. The JSON array contains one row per listing. Each row has a `shop`, an `expected` catalog ID or slug, and the `actual` ID or slug returned by the feature. Set `expected` to `null` for a verified non-game and `actual` to `null` when the feature returns no match. Use the same identifier type in both fields. The command exits with status 1 when a threshold is missed or when a metric is undefined.

---

## LEVEL 1 · Boot Sequence `[___ / 80 XP]`

*The extension wakes up. Make sure it's alive.*

- [ ] Load unpacked in **Chrome** → popup opens, zero console errors
- [ ] Load unpacked in **Edge** → popup opens, zero console errors
- [ ] Extension icon is pinned in the toolbar and shows the BGM logo
- [ ] `manifest.json` version = **1.0.0** and matches `package.json`
- [ ] Zero `console.error` on popup open (check DevTools)
- [ ] Theme toggle (☽) switches dark ↔ light instantly
- [ ] Settings (⚙) opens the options page
- [ ] User avatar visible when logged in, hidden when logged out

**Level 1 complete → unlock: LEVEL 2** 🔓

---

## LEVEL 2 · Shop Scanner — Search Page `[___ / 150 XP]`

*This is the big new feature in this release. Test it first.*

URL: `https://ludiprix.fr/item/search/?tags=2`

- [ ] Shop name "Ludiprix" shown in the strip, Extract button enabled
- [ ] Clicking Extract → button shows `…` immediately (loading feedback)
- [ ] BGM results tab opens automatically — no review panel shown in between
- [ ] Results page shows **only the results table** — no extraction form, no header
- [ ] Breadcrumb ("Home / Game Extractor") is hidden on the results page
- [ ] Count of matched games is reasonable (10–20)
- [ ] Refreshing the results page does **not** show "No URL or text provided" error
- [ ] Closing the popup and reopening on the same page → Extract works again

> **BOSS FIGHT (30 XP)** — Extract on a search page while **logged out**  
> Expected: review panel appears as fallback (no auto-extract without auth)
- [ ] Boss defeated

**Level 2 complete → unlock: LEVEL 3** 🔓

---

## LEVEL 3 · Shop Scanner — Product Page `[___ / 120 XP]`

URL: `https://ludiprix.fr/item/show/55129/hamlet`

- [ ] Shop name shown, Extract enabled
- [ ] Clicking Extract → popup closes immediately, BGM page for **Hamlet: The Village Building Game** opens in a new tab (no review panel)
- [ ] The BGM page is the correct Hamlet game (bgg_id 276086), not a different one
- [ ] Success message reads **"1 game matched"** (not "1 game added to BGM")

> **BOSS FIGHT (30 XP)** — Test a product page **without** a BGG link (paste this into the browser console to simulate: open any non-BGG ludiprix page). Expected: review panel appears with the game name to confirm.

- [ ] Boss defeated

Try a second supported shop (your choice):

- [ ] Shop name detected correctly on a non-ludiprix shop page
- [ ] Extract → auto-extract or review panel depending on match confidence
- [ ] Games land correctly on BGM

**Level 3 complete → unlock: LEVEL 4** 🔓

---

## LEVEL 4 · Review Panel (Fallback Mode) `[___ / 80 XP]`

*The review panel still exists for ambiguous cases. Make sure it works.*

- [ ] All / New only / None toggles select/deselect correctly
- [ ] "Add to BGM" button disabled when 0 games checked, enabled otherwise
- [ ] Confirming 1 matched game → opens its BGM page directly in a new tab
- [ ] Confirming multiple games → opens BGM results page directly
- [ ] Back arrow (←) cancels and returns to extract tab with button re-enabled
- [ ] "Extract again" button on success card works

**Level 4 complete → unlock: LEVEL 5** 🔓

---

## LEVEL 5 · Play History Import `[___ / 130 XP]`

*Platforms that matter to real users.*

- [ ] **BGA** — while signed in, open another player's stats page. Import and verify the submitted table IDs belong to the signed-in player. Repeat the same import and confirm zero new plays. Review reported legacy tables separately.
- [ ] **BGG** — verify the intended username and import the same history twice. The second import adds zero plays. In a history with no legacy rows, confirm that distinct plays of the same game on the same day and XML quantities greater than one are retained.
- [ ] **Yucata** — verify the signed-in history and import it twice. The second import adds zero plays. In a history with no legacy rows, confirm that separate matches of the same game on the same day are retained.
- [ ] **Tabletopia** — panel appears → Import → status updates
- [ ] **Ludopedia** — panel appears → Import → status updates
- [ ] **Logged-out CTA** — "Sign in to BGM" shown on every platform page instead of import button; no import triggered

> **BONUS (30 XP)** — Compare imported source IDs with the original history. Record older BGG and Yucata rows without source IDs for review when they suppress a distinct same-day play.
- [ ] Bonus claimed

**Level 5 complete → unlock: LEVEL 6** 🔓

---

## LEVEL 6 · Games Tab `[___ / 100 XP]`

- [ ] **Logged out** — login card with feature bullets; Sign in + Create account visible
- [ ] **Logged in** — search input and collection chips visible
- [ ] Typing a game name → results appear
- [ ] Clicking a result → game detail card: cover, name, year, specs, BGM rating
- [ ] No personal rating → "Rate on BGM →" link shown
- [ ] "Your stats" block appears when play history exists
- [ ] Arrow nav (← →) between results works
- [ ] Collection chip click → activates chip and fires correct POST
- [ ] Already active chip → click deactivates and fires DELETE
- [ ] "View on BoardGameMatcher →" link present and correct

**Level 6 complete → unlock: LEVEL 7** 🔓

---

## LEVEL 7 · Dashboard + More `[___ / 80 XP]`

- [ ] **Dashboard logged out** — sign-in card with buttons
- [ ] **Dashboard logged in** — Messages, Matches, Notifications rows with correct counts
- [ ] Quick links (Home, Collections, Wishlist) open correct BGM pages
- [ ] More → "Import your plays" → switches to Extract tab & highlights Play history
- [ ] More → "Suggest a new shop" → BGM contact URL (`[Companion] Site Request`) in new tab
- [ ] More → "Send feedback" → BGM contact URL (`[Companion] Bug Report`) in new tab
- [ ] More → "Help & documentation" → GitHub README opens
- [ ] More → "Settings" → opens extension options page
- [ ] More → "Privacy" → `PRIVACY.md` opens
- [ ] Version in More tab = **1.0.0**

**Level 7 complete → unlock: LEVEL 8** 🔓

---

## LEVEL 8 · Wishlist Badges + Overlays `[___ / 90 XP]`

- [ ] **Amazon** — badge visible next to wishlisted game on search/listing page
- [ ] **Philibert / Ludiprix / Parkage product page** — BGM overlay renders with correct game info & collection pills
- [ ] **Philibert non-product page** — no overlay rendered
- [ ] **Veepee / Privalia catalog** — BGM badge / inline strip renders on board-game sales; zero badges on non-game sales
- [ ] **Veepee / Privalia product page** (`/product/<sale>/<item>`) — single `#bgm-ct-product-card` between price and add-to-cart, with collection pills and personal rating (no per-image bar)
- [ ] **BGA game panel** (`boardgamearena.com/gamepanel?game=<slug>`) — BGM overlay renders with correct game info
- [ ] **BGA non-gamepanel page** — no overlay shown on lobby or other BGA pages
- [ ] **Coolshop** — badge visible on board-games listing
- [ ] **Fnac** — badge visible on board-games search results
- [ ] No JavaScript errors on badge-injected pages

> **BONUS (20 XP)** — Add a game to wishlist, reload Amazon, confirm badge appears without page refresh
- [ ] Bonus claimed

**Level 8 complete → unlock: FINAL BOSS** 🔓

---

## FINAL BOSS · Pre-Release Checklist `[___ / 90 XP]`

*You're this close. Don't fumble it.*

- [ ] Extension zip < 10 MB (`npm run package:chrome` → `dist/bgm-companion-chrome-v1.0.0.zip`)
- [ ] `manifest.json` version = `package.json` version = **1.0.0**
- [ ] `npm run cws:check` and `npm run manifest:check` and `npm run docs:sites:check` pass
- [ ] `manifest.json` passes Chrome MV3 validator (`chrome://extensions` shows no warnings)
- [ ] All 7 declared `permissions` (`activeTab`, `alarms`, `contextMenus`, `cookies`, `notifications`, `storage`, `scripting`) and 96 `host_permissions` are actually used (check manifest vs code)
- [ ] `PRIVACY.md` accurately reflects all data sent to BGM, permissions, and hosts; no third-party sharing
- [ ] All 5 locales (`en`, `fr`, `de`, `es`, `it`) verified (`extName` ≤ 45 chars, `extDescription` ≤ 132 chars, key parity)
- [ ] Bulk-extract flow (paginated shop): progress bar advances, cancel stops crawl
- [ ] Context menu "Extract from this page" → opens BGM `/extract?url=…`

> **BOSS FIGHT (30 XP)** — Chrome Web Store checklist  
> - Name ≤ 45 chars (`BGM Companion`, 13 chars)  
> - Short description ≤ 132 chars (all 5 locales verified)  
> - Store descriptions prepared (`en`, `fr`, `de`, `es`, `it`)  
> - 5 screenshots (1280×800)  
> - Promo tile (440×280)  
> - Privacy policy URL set (`https://github.com/boardgamematcher/bgm-companion-extension/blob/main/PRIVACY.md`)  
> - Single purpose, Remote Code ("No"), and permission justifications written  
- [ ] Boss defeated — store listing ready

---

## TOTAL SCORE

| Level | Name | Max XP | Your XP |
|-------|------|--------|---------|
| 1 | Boot Sequence | 80 | |
| 2 | Search Page (new!) | 150 | |
| 3 | Product Page (new!) | 120 | |
| 4 | Review Panel | 80 | |
| 5 | Play History | 130 | |
| 6 | Games Tab | 100 | |
| 7 | Dashboard + More | 80 | |
| 8 | Badges + Overlays | 90 | |
| Final | Pre-Release | 90 | |
| **TOTAL** | | **920** | |

### Achievements

- [ ] **Speedrunner** — Complete levels 1–4 in under 20 minutes
- [ ] **No Bug Left Behind** — Found and reported at least 1 issue
- [ ] **Polyglot** — Verified French + German + Spanish in one session
- [ ] **Full Clear** — 920 / 920 XP — you may submit to the Chrome Store

---

## Notes / Issues Found

| # | Level | Description | Severity |
|---|-------|-------------|----------|
| 1 | | | |
| 2 | | | |
| 3 | | | |
