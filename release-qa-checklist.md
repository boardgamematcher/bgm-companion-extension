# BGM Companion — Feuille de QA pré-release (légère)

**Version :** `1.0.0` · **Commande unique pré-release :** `npm run qa:release`

---

## 1. Déjà validé automatiquement (zéro clic manuel)

Exécuté par `npm run qa:release` (et en CI PR via `.github/workflows/test.yml` + quotidiennement via `.github/workflows/live-qa.yml`) :

| Domaine QA | Ce qui est vérifié automatiquement | Suite / Script |
| --- | --- | --- |
| **Boot MV3 & CWS compliance** | Service worker MV3, `0` erreur console, parité `manifest.json` / `package.json`, limites CWS (`extName`, `extDescription`, taille `.zip`, 5 locales) | `npm run cws:check`, `extension-load.spec.js`, `popup-i18n.spec.js` |
| **Design tokens & Shadow DOM** | Police Archivo, thèmes dark/light, isolation Shadow DOM des overlays & badges | `npm run lint`, `design-system-shadow-dom.spec.js` |
| **Popup Direction A (4 piliers + Settings/Account)** | Discover, Playlist, Players (Activity/Affinities/Messages), Import (CTA 1-clic BGA, guidage déconnecté), Settings, Account | `popup-direction-a.spec.js`, `popup-dashboard.spec.js`, `popup-games-tab*.spec.js`, `popup-more.spec.js` |
| **Détection boutiques & profils** | Parité SHA-256 `ProfileEngine` + `patterns/built-in.json`, tous les profils supportés + sites non supportés, patterns personnalisés CRUD | `npm run sync:check`, `popup-supported-sites.spec.js`, `options-*.spec.js` |
| **Shop Scanner → `/extract` (live)** | Extraction réelle sur Ludiprix recherche + fiche produit *Hamlet* (`dist/chrome/`) → ouverture réelle sur `boardgamematcher.com/extract` (refresh OK, `0` HTTP `403`) | `shop-scanner-live.spec.js` |
| **Import BGA 1-clic (live)** | `dist/chrome/` → 1er import `#import-bga-hero-btn` → parties visibles dans `/u/<test-user>?tab=diary` → 2e import immédiat (`0` nouvelle partie, `0` doublon, `0` HTTP `403`) | `bga-live-import.spec.js` |
| **Import BGG & Yucata (live)** | Double import avec même garde-fou (`0` doublon / `0` HTTP `403`) dès que la session BGG ou Yucata est ajoutée au profil persistant (`npm run test:e2e:live:auth -- --all`) | `bgg-yucata-live-import.spec.js` |
| **Tournois BGA & scrapers** | Scraper tournois `/group`, dédup, `X-Request-Token`, parsers BGA / BGG / Yucata / Tabletopia / Ludopedia | `bga-tournament-scraper.spec.js`, `npm test` (543+ tests Jest) |
| **Prompt post-partie BGA (`/table*`)** | Détection fin de partie, 7 garde-fous anti-spam (connecté, toggles, `user_rating == null`, opt-out, 7j, 1/jour), notation `0.5–5★` + opt-in journal + Taste Card | `bga-post-game-prompt.spec.js`, `post-game-prompt.test.js` |
| **Overlays & badges boutiques (mock + live)** | Amazon, Philibert, Ludiprix (catalogue + produit), Veepee (catalogue + produit), BGA `/gamepanel` + rapport HTML de captures live | `philibert-overlay.spec.js`, `bga-gamepanel-overlay.spec.js`, `veepee-*.spec.js`, `wishlist-badge.spec.js`, `ludiprix-pricedrops-badges.spec.js`, `npm run qa:overlays` |
| **Menus contextuels** | Les 5 entrées enregistrées et leurs actions (`/search`, `/extract`, recherche popup) | `context-menus.spec.js` |
| **Production WAF & API (quotidien)** | `/api/me` sans blocage Cloudflare, roundtrip CSRF, dédup batch BGA | `.github/workflows/live-qa.yml` (`npm run qa:live`) |

---

## 2. Contrôles humains restants (~2 minutes avant soumission)

- [ ] **Lancer le gate pré-release** : `npm run qa:release` → verdict **GO ✅**.
- [ ] **Coup d'œil rapide sur le rapport visuel overlays** généré dans `~/cloud/BoardGameMatcher/Documents/QA/YYYY-MM-DD-companion-overlays-smoke.html` (zéro régression z-index / mise en page).
- [ ] **Smoke Firefox** : `about:debugging#/runtime/this-firefox` → *Load Temporary Add-on* (`manifest.json`) → ouvrir le popup, `0` erreur console.
- [ ] **Package & fiche store** : `npm run package:chrome` → vérifier le `.zip` dans `dist/`, le changelog et les captures Chrome Web Store / AMO.

---

## 3. Commandes utiles

```bash
npm run qa:release                       # Gate complet pré-release (GO / NO-GO)
npm run test:e2e:live                    # Suite E2E live (BGA + BGG/Yucata + Shop Scanner)
npm run test:e2e:live:auth -- --all      # Initialiser/rafraîchir les sessions BGM + BGA + BGG + Yucata
npm run qa:overlays                      # Smoke visuel live + rapport HTML de captures
npm run package:chrome                   # Construire l'archive Chrome Web Store (.zip)
```
