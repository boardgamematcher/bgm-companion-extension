/**
 * @jest-environment jsdom
 */
const { describe, test, expect } = require('@jest/globals');
const { BGGScraper, scrapeBggPlays } = require('../src/content/bgg-scraper.js');

describe('BGGScraper', () => {
  test('parsePlaysXml counts <player> elements when numplayers is absent and expands quantity', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<plays username="julien" total="2" page="1">
  <play id="1" date="2026-12-01" quantity="2">
    <item name="Wingspan" objecttype="thing" objectid="266192" subtype="boardgame" />
    <players>
      <player username="julien" win="1" />
      <player username="alice" win="0" />
      <player username="bob" win="0" />
    </players>
  </play>
  <play id="2" date="2026-12-02" quantity="1">
    <item name="Some RPG" objecttype="thing" objectid="999999" subtype="rpgitem" />
  </play>
</plays>`;

    const scraper = BGGScraper();
    const { plays, total, rawCount } = scraper.parsePlaysXml(xml, 'julien');

    expect(total).toBe(2);
    expect(rawCount).toBe(2);
    expect(plays).toHaveLength(2);
    expect(plays[0]).toEqual({
      bggId: 266192,
      gameName: 'Wingspan',
      date: '2026-12-01',
      playerCount: 3,
      outcome: 'win',
      external_play_id: 'bgg:1',
    });
    expect(plays[1].external_play_id).toBe('bgg:1:1');
  });

  test('extractPlays paginates past page 1 even when skipped subtypes reduce plays.length below 100', async () => {
    const page1Items = Array.from({ length: 99 }, (_, i) => {
      return `<play id="${i + 1}" date="2026-12-01" quantity="1"><item name="Game ${i + 1}" objectid="${1000 + i}" subtype="boardgame" /></play>`;
    });
    page1Items.push(
      '<play id="100" date="2026-12-01" quantity="1"><item name="Accessory" objectid="5000" subtype="boardgameaccessory" /></play>'
    );

    const page1Xml = `<plays username="julien" total="101" page="1">${page1Items.join('')}</plays>`;
    const page2Xml = `<plays username="julien" total="101" page="2"><play id="101" date="2026-12-02" quantity="1"><item name="Cascadia" objectid="295947" subtype="boardgame" /></play></plays>`;

    const calls = [];
    const fakeFetch = async (url) => {
      calls.push(url);
      const body = url.includes('page=1') ? page1Xml : page2Xml;
      return { status: 200, ok: true, text: async () => body };
    };

    const scraper = BGGScraper(fakeFetch);
    const plays = await scraper.extractPlays('julien');

    expect(calls).toEqual([
      '/xmlapi2/plays?username=julien&page=1',
      '/xmlapi2/plays?username=julien&page=2',
    ]);
    expect(plays).toHaveLength(100);
    expect(plays[99].gameName).toBe('Cascadia');
  });

  test('extractPlays paginates past page 1 even when quantity > 1 makes allPlays.length >= total', async () => {
    const page1Items = Array.from({ length: 100 }, (_, i) => {
      return `<play id="${i + 1}" date="2026-12-01" quantity="2"><item name="Game ${i + 1}" objectid="${2000 + i}" subtype="boardgame" /></play>`;
    });
    const page1Xml = `<plays username="julien" total="101" page="1">${page1Items.join('')}</plays>`;
    const page2Xml = `<plays username="julien" total="101" page="2"><play id="101" date="2026-12-02" quantity="1"><item name="Ark Nova" objectid="342942" subtype="boardgame" /></play></plays>`;

    const calls = [];
    const fakeFetch = async (url) => {
      calls.push(url);
      const body = url.includes('page=1') ? page1Xml : page2Xml;
      return { status: 200, ok: true, text: async () => body };
    };

    const scraper = BGGScraper(fakeFetch);
    const plays = await scraper.extractPlays('julien');

    expect(calls).toHaveLength(2);
    expect(plays).toHaveLength(201);
    expect(plays[200].gameName).toBe('Ark Nova');
  });

  test('scrapeBggPlays returns sourceUsername from options.username or scraper.getUsername()', async () => {
    const fakeScraper = {
      getUsername: () => 'DomBggUser',
      extractPlays: async () => [
        {
          bggId: 266192,
          gameName: 'Wingspan',
          date: '2026-12-01',
          playerCount: 3,
          outcome: 'win',
          external_play_id: 'bgg:10',
        },
      ],
    };

    const fromOption = await scrapeBggPlays({
      scraper: fakeScraper,
      options: { username: '  CookieBggUser  ' },
    });
    expect(fromOption.sourceUsername).toBe('CookieBggUser');

    const fromDom = await scrapeBggPlays({ scraper: fakeScraper });
    expect(fromDom.sourceUsername).toBe('DomBggUser');
  });
});
