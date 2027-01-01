const { describe, test, expect } = require('@jest/globals');
const {
  sanitizeAnalyticsEvent,
  createOverlayAnalytics,
} = require('../src/background/overlay-analytics.js');

function setup(stored) {
  const fetchFn = jest.fn(async () => ({ ok: true }));
  const api = createOverlayAnalytics({
    storageLocal: { get: async () => stored },
    getBaseUrl: async () => 'https://boardgamematcher.com',
    fetchFn,
  });
  return { api, fetchFn };
}

describe('BGM-1913 overlay analytics (opt-in, 0-PII)', () => {
  test('sanitize keeps only allowlisted names and properties', () => {
    expect(sanitizeAnalyticsEvent({ name: 'nope' })).toBeNull();
    expect(
      sanitizeAnalyticsEvent({
        name: 'companion:cta_site_click',
        data: {
          state: 'compact',
          variant: 'pill',
          retailer: 'Philibertnet.com',
          url: 'https://x/y',
          email: 'a@b.c',
        },
      })
    ).toEqual({
      name: 'companion:cta_site_click',
      data: { state: 'compact', variant: 'pill', retailer: 'philibertnet.com' },
    });
    expect(
      sanitizeAnalyticsEvent({ name: 'companion:overlay_view', data: { retailer: 'a/b?c=1' } }).data
    ).toEqual({});
  });

  test('sends nothing unless analyticsOptIn is true', async () => {
    for (const stored of [{}, { analyticsOptIn: false }]) {
      const { api, fetchFn } = setup(stored);
      expect(await api.track({ name: 'companion:overlay_view' })).toEqual({
        sent: false,
        reason: 'opted_out',
      });
      expect(fetchFn).not.toHaveBeenCalled();
    }
  });

  test('posts sanitized event to the first-party proxy without credentials when opted in', async () => {
    const { api, fetchFn } = setup({ analyticsOptIn: true });
    expect(
      await api.track({ name: 'companion:overlay_expand', data: { state: 'expanded', foo: 'bar' } })
    ).toEqual({ sent: true });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://boardgamematcher.com/stats/api/companion');
    expect(init.credentials).toBe('omit');
    expect(JSON.parse(init.body)).toEqual({
      name: 'companion:overlay_expand',
      data: { state: 'expanded' },
    });
  });
});
