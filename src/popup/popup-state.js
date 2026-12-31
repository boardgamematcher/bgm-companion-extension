// Explicit Popup State Store, Site-Context Classifier & Chrome Helpers (BGM-1487).
// Loaded via <script src="popup-state.js"> in popup.html and CommonJS require() in Jest.
(function (root) {
  const SITE_CONTEXTS = [
    'neutral',
    'shop',
    'bga',
    'yucata',
    'bgg',
    'bgg-game',
    'tabletopia',
    'ludopedia',
  ];
  const PLAY_SITE_CONTEXTS = new Set(['bga', 'yucata', 'bgg', 'tabletopia', 'ludopedia']);
  const DEFAULT_COLLECTION_TYPES = ['wishlist'];

  function normalizeSelectedTypes(types, fallback = DEFAULT_COLLECTION_TYPES) {
    if (!Array.isArray(types)) return [...fallback];
    const clean = [];
    for (const item of types) {
      if (typeof item === 'string' && item && !clean.includes(item)) {
        clean.push(item);
      }
    }
    return clean.length > 0 ? clean : [...fallback];
  }

  function createPopupState(initial = {}) {
    let current = {
      user: initial.user ?? null,
      siteContext: initial.siteContext ?? 'neutral',
      domain: initial.domain ?? null,
      activeTab: initial.activeTab ?? initial.tab ?? null,
      matchedPattern: initial.matchedPattern ?? initial.pattern ?? null,
      bggGameName: initial.bggGameName ?? null,
      bggGameAutoSelect: Boolean(initial.bggGameAutoSelect),
      selectedCollectionTypes: normalizeSelectedTypes(
        initial.selectedCollectionTypes,
        DEFAULT_COLLECTION_TYPES
      ),
    };

    const listeners = new Set();

    function snapshot() {
      return {
        ...current,
        selectedCollectionTypes: [...current.selectedCollectionTypes],
      };
    }

    function notify(prevState) {
      const nextState = snapshot();
      for (const listener of [...listeners]) {
        listener(nextState, prevState);
      }
      return nextState;
    }

    function getUser() {
      return current.user;
    }

    function setUser(user) {
      const prev = snapshot();
      current = {
        ...current,
        user: user || null,
      };
      return notify(prev);
    }

    function setSiteContext(patch = {}) {
      if (!patch || typeof patch !== 'object') return snapshot();
      const prev = snapshot();
      const next = { ...current };

      if ('context' in patch || 'siteContext' in patch) {
        next.siteContext = ('context' in patch ? patch.context : patch.siteContext) || 'neutral';
      }
      if ('domain' in patch) {
        next.domain = patch.domain ?? null;
      }
      if ('tab' in patch || 'activeTab' in patch) {
        next.activeTab = ('tab' in patch ? patch.tab : patch.activeTab) ?? null;
      }
      if ('pattern' in patch || 'matchedPattern' in patch) {
        next.matchedPattern = ('pattern' in patch ? patch.pattern : patch.matchedPattern) ?? null;
      }
      if ('bggGameName' in patch) {
        next.bggGameName = patch.bggGameName ?? null;
      }
      if ('bggGameAutoSelect' in patch) {
        next.bggGameAutoSelect = Boolean(patch.bggGameAutoSelect);
      }

      current = next;
      return notify(prev);
    }

    function getSelectedTypes() {
      return [...current.selectedCollectionTypes];
    }

    function setSelectedTypes(types) {
      if (!Array.isArray(types) || types.length === 0) {
        return getSelectedTypes();
      }
      const normalized = normalizeSelectedTypes(types, []);
      if (normalized.length === 0) {
        return getSelectedTypes();
      }
      const prev = snapshot();
      current = {
        ...current,
        selectedCollectionTypes: normalized,
      };
      notify(prev);
      return getSelectedTypes();
    }

    function subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }

    return {
      getState: snapshot,
      getUser,
      setUser,
      setSiteContext,
      getSelectedTypes,
      setSelectedTypes,
      subscribe,
    };
  }

  function matchesHost(hostname, domain) {
    const h = hostname.toLowerCase();
    const d = domain.toLowerCase();
    return h === d || h.endsWith(`.${d}`);
  }

  function classifyTabUrl(urlString) {
    if (!urlString || typeof urlString !== 'string') return null;
    let url;
    try {
      url = new URL(urlString);
    } catch (_e) {
      return null;
    }
    const domain = url.hostname.toLowerCase();
    if (!domain) return null;

    if (matchesHost(domain, 'boardgamearena.com')) {
      return { context: 'bga', domain };
    }
    if (matchesHost(domain, 'yucata.de')) {
      return { context: 'yucata', domain };
    }
    if (matchesHost(domain, 'boardgamegeek.com')) {
      const gameMatch = url.pathname.match(/^\/boardgame\/\d+\/([^/]+)/);
      if (gameMatch) {
        return {
          context: 'bgg-game',
          domain,
          bggGameName: gameMatch[1].replace(/-/g, ' '),
          bggGameAutoSelect: true,
        };
      }
      return { context: 'bgg', domain };
    }
    if (matchesHost(domain, 'tabletopia.com')) {
      return { context: 'tabletopia', domain };
    }
    if (matchesHost(domain, 'ludopedia.com.br')) {
      return { context: 'ludopedia', domain };
    }
    return { context: null, domain };
  }

  function translateMessage(chromeApi, key, substitutions, fallback = '') {
    if (chromeApi?.i18n && typeof chromeApi.i18n.getMessage === 'function' && key) {
      const msg = chromeApi.i18n.getMessage(key, substitutions);
      if (msg) return msg;
    }
    return fallback;
  }

  function storageGet(storageArea, keys) {
    if (!storageArea || typeof storageArea.get !== 'function') {
      return Promise.resolve({});
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (data) => {
        if (settled) return;
        settled = true;
        resolve(data && typeof data === 'object' ? data : {});
      };
      try {
        const maybePromise = storageArea.get(keys, done);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(done, () => done({}));
        }
      } catch (_e) {
        done({});
      }
    });
  }

  function storageSet(storageArea, values) {
    if (!storageArea || typeof storageArea.set !== 'function') {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        const maybePromise = storageArea.set(values, done);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(done, done);
        } else if (storageArea.set.length < 2) {
          done();
        }
      } catch (_e) {
        done();
      }
    });
  }

  function queryActiveTab(tabsApi) {
    if (!tabsApi || typeof tabsApi.query !== 'function') {
      return Promise.resolve([]);
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (tabs) => {
        if (settled) return;
        settled = true;
        resolve(Array.isArray(tabs) ? tabs : []);
      };
      try {
        const maybePromise = tabsApi.query({ active: true, currentWindow: true }, done);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(done, () => done([]));
        }
      } catch (_e) {
        done([]);
      }
    });
  }

  function sendRuntimeMessage(runtimeApi, message) {
    if (!runtimeApi || typeof runtimeApi.sendMessage !== 'function') {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      let settled = false;
      let fallbackTimer = null;
      const done = (res) => {
        if (settled) return;
        settled = true;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (runtimeApi.lastError) {
          resolve(null);
        } else {
          resolve(res ?? null);
        }
      };
      try {
        const maybePromise = runtimeApi.sendMessage(message, done);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (val) => {
              if (settled) return;
              // Playwright E2E stubs wrap chrome.runtime.sendMessage and return Promise.resolve({})
              // while forwarding the real callback to Chrome; only short-circuit on non-empty payloads.
              if (val && typeof val === 'object' && Object.keys(val).length > 0) {
                done(val);
              } else {
                fallbackTimer = setTimeout(() => done(val), 200);
                fallbackTimer.unref?.();
              }
            },
            () => done(null)
          );
        }
      } catch (_e) {
        done(null);
      }
    });
  }

  async function detectSiteContext({
    state,
    tabsApi = typeof chrome !== 'undefined' ? chrome.tabs : null,
    scriptingApi = typeof chrome !== 'undefined' ? chrome.scripting : null,
    runtimeApi = typeof chrome !== 'undefined' ? chrome.runtime : null,
  } = {}) {
    try {
      const [tab] = await queryActiveTab(tabsApi);
      if (!tab || !tab.url) {
        state.setSiteContext({
          context: 'neutral',
          domain: null,
          tab: tab || null,
          pattern: null,
          bggGameName: null,
          bggGameAutoSelect: false,
        });
        return state.getState();
      }

      const classified = classifyTabUrl(tab.url);
      if (!classified) {
        state.setSiteContext({
          context: 'neutral',
          domain: null,
          tab,
          pattern: null,
          bggGameName: null,
          bggGameAutoSelect: false,
        });
        return state.getState();
      }

      if (classified.context === 'bgg-game') {
        let gameName = classified.bggGameName;
        if (scriptingApi && typeof scriptingApi.executeScript === 'function') {
          try {
            const results = await scriptingApi.executeScript({
              target: { tabId: tab.id },
              func: () => document.title,
            });
            const rawTitle = results?.[0]?.result || '';
            const cleaned = rawTitle.replace(/\s*\|.*$/, '').trim();
            if (cleaned) gameName = cleaned;
          } catch (_e) {
            // Fall back to URL slug title
          }
        }
        state.setSiteContext({
          context: 'bgg-game',
          domain: classified.domain,
          tab,
          pattern: null,
          bggGameName: gameName,
          bggGameAutoSelect: true,
        });
        return state.getState();
      }

      if (classified.context) {
        state.setSiteContext({
          context: classified.context,
          domain: classified.domain,
          tab,
          pattern: null,
          bggGameName: null,
          bggGameAutoSelect: false,
        });
        return state.getState();
      }

      const response = await sendRuntimeMessage(runtimeApi, {
        action: 'checkSiteSupport',
        domain: classified.domain,
        url: tab.url,
      });

      if (response && response.supported) {
        state.setSiteContext({
          context: 'shop',
          domain: classified.domain,
          tab,
          pattern: response.pattern,
          bggGameName: null,
          bggGameAutoSelect: false,
        });
      } else {
        state.setSiteContext({
          context: 'neutral',
          domain: classified.domain,
          tab,
          pattern: null,
          bggGameName: null,
          bggGameAutoSelect: false,
        });
      }
      return state.getState();
    } catch (error) {
      console.error('Error checking site support:', error);
      state.setSiteContext({
        context: 'neutral',
        pattern: null,
        bggGameName: null,
        bggGameAutoSelect: false,
      });
      return state.getState();
    }
  }

  function resolveInitialPopupTab(snapshot = {}) {
    if (snapshot?.siteContext === 'bga' || snapshot?.siteContext === 'yucata') {
      return 'extract';
    }
    return snapshot?.user ? 'discover' : 'dashboard';
  }

  function getFocusableElements(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return [];
    const selector =
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const win = container.ownerDocument?.defaultView || root;
    return [...container.querySelectorAll(selector)].filter((el) => {
      if (el.getAttribute('aria-hidden') === 'true') return false;
      if (typeof win?.getComputedStyle === 'function') {
        const style = win.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
      }
      return true;
    });
  }

  function trapFocusTab(container, event, doc = container?.ownerDocument) {
    if (!event || event.key !== 'Tab' || !container) return false;
    const focusables = getFocusableElements(container);
    if (!focusables.length) return false;
    const active = doc?.activeElement || null;
    const idx = focusables.indexOf(active);
    if (event.shiftKey && (idx <= 0 || idx === -1)) {
      event.preventDefault();
      focusables[focusables.length - 1].focus();
      return true;
    }
    if (!event.shiftKey && (idx === focusables.length - 1 || idx === -1)) {
      event.preventDefault();
      focusables[0].focus();
      return true;
    }
    return false;
  }

  function handleTablistKeydown(tabs, idx, event, onSelectIdx) {
    if (!Array.isArray(tabs) || tabs.length === 0 || !event) return false;
    let nextIdx = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIdx = (idx + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIdx = (idx - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = tabs.length - 1;
    }
    if (nextIdx === null) return false;
    event.preventDefault();
    onSelectIdx(nextIdx, tabs[nextIdx]);
    return true;
  }

  const BgmPopupHelpers = {
    translateMessage,
    storageGet,
    storageSet,
    queryActiveTab,
    sendRuntimeMessage,
    getFocusableElements,
    trapFocusTab,
    handleTablistKeydown,
  };

  root.SITE_CONTEXTS = SITE_CONTEXTS;
  root.PLAY_SITE_CONTEXTS = PLAY_SITE_CONTEXTS;
  root.createPopupState = createPopupState;
  root.classifyTabUrl = classifyTabUrl;
  root.detectSiteContext = detectSiteContext;
  root.resolveInitialPopupTab = resolveInitialPopupTab;
  root.BgmPopupHelpers = BgmPopupHelpers;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      SITE_CONTEXTS,
      PLAY_SITE_CONTEXTS,
      DEFAULT_COLLECTION_TYPES,
      createPopupState,
      classifyTabUrl,
      detectSiteContext,
      resolveInitialPopupTab,
      BgmPopupHelpers,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
