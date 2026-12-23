// Wishlist badge content script — BGM-895
// Injects an "✓ On your wishlist" badge next to board game titles on supported
// retailer pages for games the user has saved to their BGM wishlist.
(async function bgmWishlistBadge() {
  if (typeof chrome === 'undefined' || !chrome.runtime) return;

  // Direction A v1.0 hides Wishlist ("want to buy") across the extension unless explicitly re-enabled.
  try {
    const prefs = await chrome.storage?.local?.get?.([
      'bgmOverlaysEnabled',
      'bgmWishlistBadgeEnabled',
    ]);
    if (prefs?.bgmOverlaysEnabled === false || prefs?.bgmWishlistBadgeEnabled !== true) return;
  } catch (_e) {
    return;
  }

  let pattern;
  try {
    const res = await chrome.runtime.sendMessage({
      action: 'checkSiteSupport',
      domain: window.location.hostname,
      url: window.location.href,
    });
    if (!res || !res.supported || !res.pattern) return;
    pattern = res.pattern;
  } catch (_e) {
    return;
  }

  // Only proceed when a selector is present (next_data-only profiles have no DOM selector)
  if (!pattern.selector && pattern.data_source === 'next_data') return;

  let wishlist;
  try {
    const res = await chrome.runtime.sendMessage({ action: 'getWishlist' });
    wishlist = res && res.wishlist;
  } catch (_e) {
    return;
  }
  if (!wishlist || wishlist.length === 0) return;

  const badgeLabel = chrome.i18n.getMessage('wishlistBadgeLabel') || '✓ On your wishlist';
  const {
    cssFiles: wishlistCssFiles,
    themeController,
    ready,
  } = BgmBadge.prepare(['src/content/wishlist-badge.css']);
  await ready;

  // Pre-normalize wishlist titles once
  const normalized = wishlist.map((item) => ({
    slug: item.slug,
    norm: normalizeName(item.title),
  }));

  function scanAndBadge() {
    const items = ProfileExtractor.extractShopItems(document, pattern, {
      includeElements: true,
      deduplicate: false,
    });
    for (const { name, titleElement: el } of items) {
      // Skip if we already injected a badge for this element
      if (!el || el.dataset.bgmBadgeDone) continue;

      const pageNorm = normalizeName(name);
      const match = normalized.find((item) => pageNorm === item.norm);
      if (!match) continue;

      el.dataset.bgmBadgeDone = '1';

      const badge = BgmBadge.createInlineBadge({
        kind: 'wishlist',
        href: `https://boardgamematcher.com/game/${match.slug}`,
        label: badgeLabel,
        themeController,
        cssFiles: wishlistCssFiles,
      });

      el.insertAdjacentElement('afterend', badge);
    }
  }

  scanAndBadge();

  // Re-scan when the DOM changes (infinite scroll, SPA navigation)
  let timer;
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(scanAndBadge, 300);
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
