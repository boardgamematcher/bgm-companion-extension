// Unified Shadow DOM badge & detail surface for shop pages (BGM-1560 / BGM-1509).
// Isolates compact, inline, and detail surfaces inside open Shadow DOM roots
// with dark theme by default (#1b2028 + #f5a623) and zero !important overrides.
(function (global) {
  if (global.BgmBadge) {
    if (typeof module !== 'undefined' && module.exports) {
      module.exports = global.BgmBadge;
    }
    return;
  }

  const TOKENS_CSS_FILE = 'src/shared/bgm-tokens.css';
  const BASE_CSS_FILE = 'src/content/bgm-badge.css';
  const VALID_CORNERS = new Set(['top-right', 'top-left', 'bottom-right', 'bottom-left']);

  const cssTextCache = new Map();
  const cssInFlight = new Map();
  const sheetCache = new Map();

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/"/g, '&quot;');
  }

  function buildShadowTokensCss(tokensCss) {
    const css = String(tokensCss || '').replace(/:root\b/g, ':host');
    // Expose theme-invariant brand tokens derived from :host (dark) so solid BGM
    // logo badges, Prototype B rating capsules (#14181c), and stars keep high
    // contrast on light shops instead of shifting to light-mode tokens.
    const hostBlock = css.match(/:host\s*\{([^}]*)\}/);
    if (!hostBlock) return css;
    const amberMatch = hostBlock[1].match(/--bgm-amber\s*:\s*([^;]+);/);
    const onBtnMatch = hostBlock[1].match(/--bgm-amber-on-btn\s*:\s*([^;]+);/);
    const bgBaseMatch = hostBlock[1].match(/--bgm-bg-base\s*:\s*([^;]+);/);
    const extras = [];
    if (amberMatch && onBtnMatch) {
      extras.push(`--bgm-brand-amber: ${amberMatch[1].trim()};`);
      extras.push(`--bgm-brand-on-amber: ${onBtnMatch[1].trim()};`);
    }
    if (bgBaseMatch) {
      extras.push(`--bgm-brand-bg: ${bgBaseMatch[1].trim()};`);
    }
    if (extras.length === 0) return css;
    return css.replace(/:host\s*\{([^}]*)\}/, `:host {$1\n  ${extras.join('\n  ')}\n}`);
  }

  function supportsAdoptedStyleSheets() {
    return (
      typeof CSSStyleSheet !== 'undefined' &&
      typeof CSSStyleSheet.prototype?.replaceSync === 'function' &&
      typeof ShadowRoot !== 'undefined' &&
      'adoptedStyleSheets' in ShadowRoot.prototype
    );
  }

  function getBundledShadowCss() {
    if (global.__BGM_SHADOW_CSS__ && typeof global.__BGM_SHADOW_CSS__ === 'object') {
      return global.__BGM_SHADOW_CSS__;
    }
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      try {
        const loaded = module.require('./bgm-shadow-styles.js');
        if (loaded && typeof loaded === 'object') return loaded;
      } catch {
        // Ignore if bundled styles module is unavailable
      }
    }
    return null;
  }

  function seedBundledStyles(files = []) {
    const bundled = getBundledShadowCss();
    if (!bundled) return;
    for (const file of files) {
      if (cssTextCache.has(file)) continue;
      if (typeof bundled[file] === 'string') {
        const text = file === TOKENS_CSS_FILE ? buildShadowTokensCss(bundled[file]) : bundled[file];
        cssTextCache.set(file, text);
      }
    }
  }

  async function fetchCssFilesFromExtension(files, deps = {}) {
    const out = {};
    const sendMessage =
      deps.sendMessage ??
      (typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function'
        ? (p) => chrome.runtime.sendMessage(p)
        : null);

    if (sendMessage) {
      try {
        const res = await sendMessage({ action: 'getShadowCss', files });
        if (res?.css && typeof res.css === 'object') {
          for (const file of files) {
            if (typeof res.css[file] === 'string') {
              out[file] = res.css[file];
            }
          }
        }
      } catch {
        // Fall back to direct extension URL fetch if available
      }
    }

    const remaining = files.filter((file) => typeof out[file] !== 'string');
    if (remaining.length === 0) return out;

    const fetchImpl = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    const getURL =
      deps.getURL ??
      (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function'
        ? (p) => chrome.runtime.getURL(p)
        : null);

    if (!fetchImpl || !getURL) return out;

    await Promise.all(
      remaining.map(async (file) => {
        try {
          const resp = await fetchImpl(getURL(file));
          if (resp?.ok) out[file] = await resp.text();
        } catch {
          // Ignore unavailable stylesheet in isolated test environments
        }
      })
    );
    return out;
  }

  async function ensureStyles(files = [], deps = {}) {
    const requested = files.filter(Boolean);
    seedBundledStyles(requested);
    const missing = requested.filter((f) => !cssTextCache.has(f));

    if (missing.length > 0) {
      const batchKey = missing.join('|');
      let pending = cssInFlight.get(batchKey);
      if (!pending) {
        pending = fetchCssFilesFromExtension(missing, deps)
          .then((loaded) => {
            for (const file of missing) {
              if (typeof loaded[file] === 'string') {
                const text =
                  file === TOKENS_CSS_FILE ? buildShadowTokensCss(loaded[file]) : loaded[file];
                cssTextCache.set(file, text);
              }
            }
          })
          .finally(() => {
            cssInFlight.delete(batchKey);
          });
        cssInFlight.set(batchKey, pending);
      }
      await pending;
    }

    return requested.map((f) => cssTextCache.get(f)).filter(Boolean);
  }

  function toStyleSheet(key, text) {
    if (sheetCache.has(key)) return sheetCache.get(key);
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    sheetCache.set(key, sheet);
    return sheet;
  }

  function applyStylesToShadow(shadowRoot, { cssFiles = [], cssTexts = [] } = {}) {
    seedBundledStyles(cssFiles);
    const texts = [];
    for (const file of cssFiles) {
      const cached = cssTextCache.get(file);
      if (cached) texts.push({ key: file, text: cached });
    }
    cssTexts.forEach((text, i) => {
      if (text) texts.push({ key: `inline:${i}:${text.length}`, text });
    });

    if (texts.length === 0) return;

    if (supportsAdoptedStyleSheets()) {
      shadowRoot.adoptedStyleSheets = texts.map(({ key, text }) => toStyleSheet(key, text));
      return;
    }

    for (const { key, text } of texts) {
      if (shadowRoot.querySelector(`style[data-bgm-sheet="${escapeAttr(key)}"]`)) continue;
      const style = shadowRoot.ownerDocument.createElement('style');
      style.dataset.bgmSheet = key;
      style.textContent = text;
      shadowRoot.appendChild(style);
    }
  }

  function getMatchMedia(deps = {}) {
    if (typeof deps.matchMedia === 'function') return deps.matchMedia;
    if (typeof global.matchMedia === 'function') return global.matchMedia.bind(global);
    return null;
  }

  function parseRgbColor(str) {
    const m = String(str || '').match(
      /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i
    );
    if (!m) return null;
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] === undefined ? 1 : Number(m[4]),
    };
  }

  function detectPageBackgroundTheme(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof getComputedStyle !== 'function') return 'light';
    const candidates = [doc.body, doc.documentElement].filter(Boolean);
    for (const el of candidates) {
      try {
        const parsed = parseRgbColor(getComputedStyle(el).backgroundColor);
        if (parsed && parsed.a > 0.05) {
          const lum = (0.299 * parsed.r + 0.587 * parsed.g + 0.114 * parsed.b) / 255;
          return lum >= 0.5 ? 'light' : 'dark';
        }
      } catch {
        // Ignore computed style errors in synthetic environments
      }
    }
    return 'light';
  }

  function normalizeShopThemePref(val) {
    if (val === 'dark' || val === 'follow-system' || val === 'auto') return val;
    return 'auto';
  }

  async function resolveShopTheme(deps = {}) {
    const storageLocal =
      deps.storageLocal ?? (typeof chrome !== 'undefined' ? chrome.storage?.local : null);
    let shopTheme = 'auto';
    try {
      const res = (await storageLocal?.get?.('shopTheme')) || {};
      shopTheme = normalizeShopThemePref(res.shopTheme);
    } catch {
      // Default to auto on storage read failure
    }
    if (shopTheme === 'dark') return 'dark';
    if (shopTheme === 'follow-system') {
      const mm = getMatchMedia(deps);
      return mm?.('(prefers-color-scheme: light)')?.matches ? 'light' : 'dark';
    }
    return detectPageBackgroundTheme(deps.doc);
  }

  function createThemeController(deps = {}) {
    const storageLocal =
      deps.storageLocal ?? (typeof chrome !== 'undefined' ? chrome.storage?.local : null);
    const storageChanged =
      deps.storageChanged ?? (typeof chrome !== 'undefined' ? chrome.storage?.onChanged : null);
    const mm = getMatchMedia(deps);
    const mql = mm ? mm('(prefers-color-scheme: light)') : null;

    let preference = 'auto';
    let currentTheme = detectPageBackgroundTheme(deps.doc);
    const roots = new Set();

    function computeTheme() {
      if (preference === 'dark') return 'dark';
      if (preference === 'follow-system') return mql?.matches ? 'light' : 'dark';
      return detectPageBackgroundTheme(deps.doc);
    }

    function syncAll() {
      currentTheme = computeTheme();
      const isLight = currentTheme === 'light';
      for (const root of roots) {
        const host = root.getRootNode?.()?.host;
        if (!root.isConnected && host && !host.isConnected) {
          roots.delete(root);
          continue;
        }
        root.classList.toggle('light', isLight);
      }
    }

    const ready = (async () => {
      try {
        const res = (await storageLocal?.get?.('shopTheme')) || {};
        preference = normalizeShopThemePref(res.shopTheme);
      } catch {
        preference = 'auto';
      }
      syncAll();
    })();

    storageChanged?.addListener?.((changes, area) => {
      if (area !== 'local' || !changes.shopTheme) return;
      preference = normalizeShopThemePref(changes.shopTheme.newValue);
      syncAll();
    });

    mql?.addEventListener?.('change', syncAll);

    return {
      ready,
      getTheme: () => currentTheme,
      register(rootEl) {
        if (!rootEl) return;
        roots.add(rootEl);
        rootEl.classList.toggle('light', currentTheme === 'light');
      },
    };
  }

  let defaultThemeController = null;
  function getDefaultThemeController() {
    if (!defaultThemeController) {
      defaultThemeController = createThemeController();
    }
    return defaultThemeController;
  }

  function mountShadow(
    host,
    {
      cssFiles = [TOKENS_CSS_FILE, BASE_CSS_FILE],
      cssTexts = [],
      theme = null,
      themeController = null,
      innerHtml = '',
      deps = {},
    } = {}
  ) {
    const shadowRoot = host.shadowRoot || host.attachShadow({ mode: 'open' });
    // Prevent host-page `div:empty { display: none }` rules (e.g. Shopify themes on Zatu)
    // from collapsing Shadow DOM hosts that have no light-DOM children. Without a <slot>
    // in the shadow root, this hidden sentinel is never rendered or exposed to a11y.
    if (!host.firstChild) {
      const sentinel = host.ownerDocument.createElement('span');
      sentinel.hidden = true;
      sentinel.setAttribute('aria-hidden', 'true');
      host.appendChild(sentinel);
    }
    const root = host.ownerDocument.createElement('div');
    root.className = 'bgm-shadow-root';
    if (innerHtml) root.innerHTML = innerHtml;

    if (theme === 'light') {
      root.classList.add('light');
    } else if (theme !== 'dark') {
      const ctrl = themeController || getDefaultThemeController();
      ctrl.register(root);
    }

    shadowRoot.innerHTML = '';
    applyStylesToShadow(shadowRoot, { cssFiles, cssTexts });
    shadowRoot.appendChild(root);

    const missing = cssFiles.filter((f) => !cssTextCache.has(f));
    if (missing.length > 0 && cssTexts.length === 0) {
      void ensureStyles(cssFiles, deps).then(() => {
        applyStylesToShadow(shadowRoot, { cssFiles, cssTexts });
      });
    }

    return { shadowRoot, root };
  }

  function prepare(extraCssFiles = [], deps = {}) {
    const cssFiles = [TOKENS_CSS_FILE, BASE_CSS_FILE, ...extraCssFiles];
    const themeController = deps.themeController || getDefaultThemeController();
    const ready = Promise.all([ensureStyles(cssFiles, deps), themeController.ready]);
    return { cssFiles, themeController, ready };
  }

  function buildWishlistInlineHtml({ href, label }) {
    return `<a class="bgm-wishlist-badge bgm-badge bgm-badge--inline" href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer"><span class="bgm-wishlist-mark">BGM</span>${escapeHtml(label)}</a>`;
  }

  function buildCatalogInlineHtml({
    game,
    seeMoreLabel,
    switchToBadgeLabel = 'Switch back to compact badge (details on hover)',
  }) {
    const pick = getPickDisplayRating();
    const rating = pick(game);
    const ratingHtml =
      rating != null
        ? `<span class="bgm-cat-inline-rating">★ ${rating.toFixed(1)}<small>/5</small></span>`
        : `<span class="bgm-cat-inline-rating bgm-cat-inline-none">BGM</span>`;
    const gameUrl = resolveGameUrl(game?.slug || '');
    const safeSwitchLabel = escapeAttr(switchToBadgeLabel);
    const badgeIconSvg =
      '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
      '<rect x="2" y="2" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.5" />' +
      '<rect x="7.5" y="3.75" width="4.75" height="3" rx="1" fill="currentColor" />' +
      '</svg>';
    return (
      `<div class="bgm-cat-inline bgm-badge bgm-badge--inline">${ratingHtml}` +
      `<span class="bgm-cat-inline-actions">` +
      `<a class="bgm-cat-inline-link" href="${escapeAttr(gameUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(seeMoreLabel)} →</a>` +
      `<button type="button" class="bgm-cat-inline-mode-btn" title="${safeSwitchLabel}" aria-label="${safeSwitchLabel}">${badgeIconSvg}</button>` +
      `</span></div>`
    );
  }

  function getPickDisplayRating() {
    if (typeof global.pickDisplayRating === 'function') return global.pickDisplayRating;
    if (typeof pickDisplayRating === 'function') return pickDisplayRating;
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('../lib/rating.js').pickDisplayRating;
    }
    return () => null;
  }

  function resolveGameUrl(slug) {
    if (global.BgmClient && typeof global.BgmClient.gameUrl === 'function') {
      return global.BgmClient.gameUrl(slug);
    }
    if (typeof BgmClient !== 'undefined' && typeof BgmClient.gameUrl === 'function') {
      return BgmClient.gameUrl(slug);
    }
    if (typeof module !== 'undefined' && typeof module.require === 'function') {
      return module.require('../lib/bgm-client.js').BgmClient.gameUrl(slug);
    }
    return `https://boardgamematcher.com/game/${encodeURIComponent(slug)}`;
  }

  function bindOpenTab(root, sendMessage) {
    if (global.BgmGameCard && typeof global.BgmGameCard.bindOpenTabLinks === 'function') {
      global.BgmGameCard.bindOpenTabLinks(root, sendMessage);
      return;
    }
    if (typeof BgmGameCard !== 'undefined' && typeof BgmGameCard.bindOpenTabLinks === 'function') {
      BgmGameCard.bindOpenTabLinks(root, sendMessage);
    }
  }

  function buildCompactBadgeHtml({ game = null, gameName = '' } = {}) {
    const displayName = gameName || game?.name || '';
    const pick = getPickDisplayRating();
    const rawRating = game ? pick(game) : null;
    const hasRating = typeof rawRating === 'number' && Number.isFinite(rawRating) && rawRating > 0;
    const scoreText = hasRating ? rawRating.toFixed(1) : '';
    const ariaLabel = hasRating
      ? `BoardGameMatcher: ${displayName} — ★ ${scoreText}/5`
      : `BoardGameMatcher: ${displayName}`;
    const btnClass = hasRating
      ? 'bgm-cat-badge bgm-badge bgm-badge--compact'
      : 'bgm-cat-badge bgm-badge bgm-badge--compact bgm-cat-badge--compact-only';
    const scoreHtml = hasRating ? `<span class="bgm-cat-badge-score">★ ${scoreText}</span>` : '';
    return `<button type="button" class="${btnClass}" aria-label="${escapeAttr(ariaLabel)}" aria-haspopup="dialog" aria-expanded="false"><span class="bgm-cat-badge-logo">BGM</span>${scoreHtml}</button>`;
  }

  function createCompactBadge({
    game = null,
    gameName,
    badgeCorner = 'top-right',
    theme = null,
    themeController = null,
    cssFiles = [TOKENS_CSS_FILE, BASE_CSS_FILE],
    cssTexts = [],
    onMouseEnter,
    onMouseLeave,
    onFocus,
    onBlur,
    onClick,
    onKeyDown,
  } = {}) {
    const corner = VALID_CORNERS.has(badgeCorner) ? badgeCorner : 'top-right';
    const host = document.createElement('span');
    host.className = 'bgm-badge-host bgm-badge-host--compact';
    host.dataset.bgmCorner = corner;

    const { root } = mountShadow(host, {
      cssFiles,
      cssTexts,
      theme,
      themeController,
      innerHtml: buildCompactBadgeHtml({ game, gameName }),
    });

    const btn = root.querySelector('.bgm-cat-badge');
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof onClick === 'function') onClick(host, btn, e);
    });
    if (typeof onMouseEnter === 'function') {
      btn.addEventListener('mouseenter', (e) => onMouseEnter(host, btn, e));
    }
    if (typeof onMouseLeave === 'function') {
      btn.addEventListener('mouseleave', (e) => onMouseLeave(host, btn, e));
    }
    if (typeof onFocus === 'function') {
      btn.addEventListener('focus', (e) => onFocus(host, btn, e));
    }
    if (typeof onBlur === 'function') {
      btn.addEventListener('blur', (e) => onBlur(host, btn, e));
    }
    if (typeof onKeyDown === 'function') {
      btn.addEventListener('keydown', (e) => onKeyDown(host, btn, e));
    }

    return host;
  }

  function createInlineBadge({
    kind = 'catalog',
    game = null,
    href = '',
    label = '',
    seeMoreLabel = 'See more on BGM',
    switchToBadgeLabel = 'Switch back to compact badge (details on hover)',
    onSwitchToBadge = null,
    theme = null,
    themeController = null,
    cssFiles = [TOKENS_CSS_FILE, BASE_CSS_FILE],
    cssTexts = [],
    sendMessage,
  } = {}) {
    const isWishlist = kind === 'wishlist';
    const host = document.createElement(isWishlist ? 'span' : 'div');
    host.className = isWishlist
      ? 'bgm-badge-host bgm-badge-host--wishlist'
      : 'bgm-badge-host bgm-badge-host--inline';

    const innerHtml = isWishlist
      ? buildWishlistInlineHtml({ href, label })
      : buildCatalogInlineHtml({ game, seeMoreLabel, switchToBadgeLabel });

    const { root } = mountShadow(host, {
      cssFiles,
      cssTexts,
      theme,
      themeController,
      innerHtml,
    });

    if (!isWishlist) {
      bindOpenTab(root, sendMessage);
      const modeBtn = root.querySelector('.bgm-cat-inline-mode-btn');
      if (modeBtn && typeof onSwitchToBadge === 'function') {
        modeBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onSwitchToBadge(host, modeBtn, e);
        });
      }
    }
    return host;
  }

  function createDetailSurface({
    id = '',
    hostClass = '',
    innerHtml = '',
    theme = null,
    themeController = null,
    cssFiles = [TOKENS_CSS_FILE, BASE_CSS_FILE],
    cssTexts = [],
  } = {}) {
    const host = document.createElement('div');
    if (id) host.id = id;
    if (hostClass) host.className = hostClass;

    mountShadow(host, {
      cssFiles,
      cssTexts,
      theme,
      themeController,
      innerHtml,
    });

    return host;
  }

  const BgmBadge = {
    TOKENS_CSS_FILE,
    BASE_CSS_FILE,
    buildShadowTokensCss,
    ensureStyles,
    prepare,
    resolveShopTheme,
    createThemeController,
    mountShadow,
    createCompactBadge,
    createInlineBadge,
    createDetailSurface,
  };

  global.BgmBadge = BgmBadge;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = BgmBadge;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
