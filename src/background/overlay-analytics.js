// Opt-in, 0-PII Companion overlay analytics (BGM-1913).
// Sends allowlisted events to the first-party BGM proxy (POST /stats/api/companion), which
// rebuilds the Umami payload server-side. Disabled unless the user enabled `analyticsOptIn`.
// Loaded in service-worker (importScripts) and Jest (CommonJS).

const ANALYTICS_OPT_IN_KEY = 'analyticsOptIn';
const ANALYTICS_EVENT_NAMES = new Set([
  'companion:overlay_view',
  'companion:overlay_collapse',
  'companion:overlay_expand',
  'companion:overlay_dismiss',
  'companion:cta_site_click',
]);
const ANALYTICS_STATES = new Set(['compact', 'expanded']);
const ANALYTICS_VARIANTS = new Set(['pill', 'card']);

function sanitizeAnalyticsEvent(raw) {
  if (!raw || !ANALYTICS_EVENT_NAMES.has(raw.name)) return null;
  const data = {};
  if (ANALYTICS_STATES.has(raw.data?.state)) data.state = raw.data.state;
  if (ANALYTICS_VARIANTS.has(raw.data?.variant)) data.variant = raw.data.variant;
  const retailer = raw.data?.retailer;
  if (typeof retailer === 'string' && /^[a-z0-9.-]{1,64}$/i.test(retailer)) {
    data.retailer = retailer.toLowerCase();
  }
  return { name: raw.name, data };
}

function createOverlayAnalytics({ storageLocal, getBaseUrl, fetchFn }) {
  async function track(raw) {
    const event = sanitizeAnalyticsEvent(raw);
    if (!event) return { sent: false, reason: 'invalid' };
    const stored = await storageLocal.get(ANALYTICS_OPT_IN_KEY);
    if (stored?.[ANALYTICS_OPT_IN_KEY] !== true) return { sent: false, reason: 'opted_out' };
    try {
      const base = await getBaseUrl();
      const res = await fetchFn(`${base}/stats/api/companion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
        credentials: 'omit',
        keepalive: true,
      });
      return { sent: !!res?.ok };
    } catch {
      return { sent: false, reason: 'network' };
    }
  }
  return { track };
}

globalThis.createOverlayAnalytics = createOverlayAnalytics;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ANALYTICS_OPT_IN_KEY, sanitizeAnalyticsEvent, createOverlayAnalytics };
}
