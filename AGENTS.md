# AGENTS.md — BoardGameMatcher Companion Extension

Repo-specific rules and Direction A guardrails for `bgm-companion-extension`.

## 1. Direction A Product & Visual Invariants

- **Ratings are strictly `0–5★` (half-star Letterboxd scale):** never display `/10` ratings anywhere in the popup, overlays, or mockups. Always normalize through `src/lib/rating.js` (`pickDisplayRating`, `normalizeBgg`) and use `src/popup/star-rating.js` (`createStarRatingWidget`).
- **Zero emojis in UI & locales:** never add Unicode emojis (e.g. `🔒`, `🛡️`, `⭐`) in HTML, JS, or `_locales/*/messages.json`. Use clean inline SVGs or crisp typographic symbols (`★`, `✓`, `↗`, `←`).
- **Zero Wishlist (`want to buy`) in v1.0:** **Ma playlist** = `wanttoplay` only. Do not surface Wishlist pills, tabs, or shop badges unless explicitly re-enabled via opt-in.
- **Strict domain separation:**
  - `Découvrir` = platform releases (7d) & personal recommendations.
  - `Playlist` = `wanttoplay` list + quick add.
  - `Joueurs` = social/player events only (`Activité`, `Affinités`, `Messages`). Filter platform-arrival / news notifications out of `Joueurs → Activité`.
  - `Importer` = fire-and-forget background play sync (`src/background/import-runner.js`), strictly separated from the user's BGM diary link. Active Tab 4 UI lives in `src/popup/import-panel.js` (`.ext-strips--legacy-hidden` in `src/popup/popup.html` is hidden legacy DOM).
- **Design tokens only:** never hardcode hex colors (`#...`), `:root`, or `.light` variable overrides outside `src/shared/bgm-tokens.css` (enforced by `npm run tokens:check`).
- **5-locale parity:** every i18n key and placeholder must stay 100% synced across `_locales/{en,fr,de,es,it}/messages.json` (enforced by `tests/i18n-locales.test.js`).

## 2. UI Delivery & Verification Guardrails

- **Always visually verify UI changes in real Chromium before opening a PR:** load the unpacked extension in headless Playwright Chromium, capture screenshots of all affected popup views / in-page overlays, and inspect them directly. When updating a shop profile (`site-profiles` or `RETAIL_INLINE_ANCHORS`), visually verify both a catalog grid and a product page (PDP).
- **Never keep obsolete legacy DOM visible to appease outdated tests:** when a UI redesign replaces an older screen, hide or remove the obsolete DOM cleanly and update or remove the outdated tests rather than stacking two UIs.
- **Chromium 121+ scrollbar rule:** do not set `scrollbar-width: thin` on elements styled with `::-webkit-scrollbar` (Chromium ignores `::-webkit-scrollbar` when `scrollbar-width` is set). Use `color-scheme: dark/light` + `::-webkit-scrollbar` for vertical containers, and `scrollbar-width: none` + `::-webkit-scrollbar { display: none; }` for horizontal filter strips (`.f-tabs`).
- **Manifest match sync:** whenever adding or changing content-script host patterns (e.g. flagship sites in `scripts/update-manifest-matches.js`), run `npm run manifest:update` and verify `npm run manifest:check`.
- **Authenticated scraper fixtures:** before changing a play-platform scraper (`bga`, `yucata`, `bgg`, `tabletopia`), verify against a real authenticated DOM/API fixture in `tests/fixtures/` rather than inferring markup from anonymous pages.

## 3. Packaging & Local Chrome Testing

- `npm run version:bump -- <X.Y.Z>` keeps `manifest.json`, `package.json`, `package-lock.json`, and `#settings-version` in `src/popup/popup.html` in sync (verified by `npm run stores:check`).
- `npm run package:chrome` validates CWS constraints, stages the fresh unpacked build in `dist/chrome/`, **and** builds `dist/bgm-companion-chrome-v<version>.zip` so local Chrome testing (`chrome://extensions` → `dist/chrome`) never drifts behind the `.zip`.
- Always run `npm run format && npm run lint && npm run manifest:check && npm test && npm run cws:check` before committing.

## 4. Vidéo produit (réflexe PR)

Pour chaque PR, se demander : « cette PR justifie-t-elle d'ajouter ou de regénérer une capsule (`make video CLIP=...`) ? » Oui si : nouveau parcours utilisateur clé, refonte visuelle d'un écran déjà filmé, ou nouvelle fonctionnalité Companion. Commandes et table écran ↔ `CLIP` : `web/scripts/video-factory/README.md` (dépôt `web`). Tournage strictement à la demande (local / workflow manuel), jamais dans la CI.
