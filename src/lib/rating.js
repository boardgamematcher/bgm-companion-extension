// Shared BGG/BGM community-rating helpers — keep the popup, game overlay and
// catalog badges visually identical. The website shows the soft Bayesian
// display_rating on a 0–5 scale (BGM-1230/1231); these mirror that.

// Normalize a rating to the 0–5 display scale. The API returns 0–5 today;
// values > 5 are treated as legacy 0–10 and halved, so the widgets stay
// correct across the migration in either direction.
function normalizeBgg(rating) {
  return rating > 5 ? rating / 2 : rating;
}

// Pick the community-rating value to display from a game payload: the soft
// Bayesian ``display_rating`` (honest for low-N games, BGM-1231). Returns
// null when absent.
function pickDisplayRating(game) {
  if (!game) return null;
  const raw = game.display_rating || null;
  return raw == null ? null : normalizeBgg(Number(raw));
}

function _tierMsg(key, fallback) {
  try {
    const msg =
      typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function'
        ? chrome.i18n.getMessage(key)
        : '';
    if (msg) return msg;
  } catch (_) {
    // ignore
  }
  return fallback;
}

// Map a normalized (0–5) rating to a Steam-style sentiment label.
function ratingTier(rating) {
  if (rating >= 4.0) return _tierMsg('ratingTierOutstanding', 'Outstanding');
  if (rating >= 3.75) return _tierMsg('ratingTierExcellent', 'Excellent');
  if (rating >= 3.5) return _tierMsg('ratingTierVeryGood', 'Very good');
  if (rating >= 3.25) return _tierMsg('ratingTierGood', 'Good');
  if (rating >= 3.0) return _tierMsg('ratingTierSolid', 'Solid');
  if (rating >= 2.75) return _tierMsg('ratingTierMixed', 'Mixed');
  if (rating >= 2.5) return _tierMsg('ratingTierBelowAverage', 'Below average');
  return _tierMsg('ratingTierPoor', 'Poor');
}

// Percentage (0–100) of the 5-star bar to fill for a normalized 0–5 rating.
// e.g. 3.5 → 70, 4.0 → 80.
function ratingFillPercent(rating) {
  return Math.max(0, Math.min(100, Math.round(rating * 20)));
}

// Format a vote count for compact display alongside the rating.
// 12,345 → "12K", 1,234,000 → "1.2M", < 10,000 → "1,234" with locale grouping.
function formatVoteCount(n) {
  if (n == null) return '';
  const count = Number(n);
  if (!Number.isFinite(count) || count <= 0) return '';
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 10_000) return `${Math.round(count / 1000)}K`;
  return count.toLocaleString();
}

function isKeyboardStarClick(event) {
  return Boolean(event && event.detail === 0 && !event.clientX && !event.clientY && !event.offsetX);
}

function starValueFromPointer(btn, starIndex, event) {
  if (isKeyboardStarClick(event)) {
    return event.shiftKey ? starIndex - 0.5 : starIndex;
  }
  const offsetWidth = btn.offsetWidth;
  if (offsetWidth > 0 && typeof event.offsetX === 'number') {
    return event.offsetX < offsetWidth / 2 ? starIndex - 0.5 : starIndex;
  }
  const rect = typeof btn.getBoundingClientRect === 'function' ? btn.getBoundingClientRect() : null;
  if (rect && rect.width > 0) {
    const localX =
      typeof event.clientX === 'number' && event.clientX !== 0
        ? event.clientX - rect.left
        : event.offsetX;
    if (typeof localX === 'number') {
      return localX < rect.width / 2 ? starIndex - 0.5 : starIndex;
    }
  }
  return starIndex;
}

function stepStarKeyboardPreview(event, currentPreview, starIndex) {
  if (
    !event ||
    (event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowUp')
  ) {
    return null;
  }
  const base = currentPreview ?? starIndex;
  const delta = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -0.5 : 0.5;
  return Math.max(0.5, Math.min(5, base + delta));
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    normalizeBgg,
    pickDisplayRating,
    ratingTier,
    ratingFillPercent,
    formatVoteCount,
    isKeyboardStarClick,
    starValueFromPointer,
    stepStarKeyboardPreview,
  };
}
