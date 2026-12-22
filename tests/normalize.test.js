const { describe, test, expect } = require('@jest/globals');
const {
  buildCatalogTitleCandidates,
  catalogSearchTitle,
  normalizeName,
} = require('../src/lib/normalize.js');

describe('normalizeName', () => {
  test('lowercases and strips punctuation', () => {
    expect(normalizeName('Catan')).toBe('catan');
    expect(normalizeName('Catan: Cities & Knights')).toBe('catan cities knights');
  });

  test('collapses whitespace', () => {
    expect(normalizeName('  Azul  ')).toBe('azul');
    expect(normalizeName('Brass  Birmingham')).toBe('brass birmingham');
  });

  test('strips typographic apostrophes and backticks', () => {
    expect(normalizeName("L'Île Interdite")).toBe('l le interdite');
    expect(normalizeName('L’Île Interdite')).toBe('l le interdite');
  });

  test('returns empty string for blank input', () => {
    expect(normalizeName('')).toBe('');
    expect(normalizeName('   ')).toBe('');
  });

  test('returns empty string for non-string input', () => {
    expect(normalizeName(null)).toBe('');
    expect(normalizeName(undefined)).toBe('');
    expect(normalizeName(42)).toBe('');
  });

  test('wishlist title matches page title after minor punctuation differences', () => {
    // Wishlist: "Catan" vs page: "Catan." (trailing dot)
    expect(normalizeName('Catan')).toBe(normalizeName('Catan.'));
    // Colon vs no colon
    expect(normalizeName('Ticket to Ride Europe')).toBe(normalizeName('Ticket to Ride: Europe'));
  });
});

describe('catalogSearchTitle', () => {
  test.each([
    'UAPR/JJK-AP05 Action Point',
    'Mindbug - Sleeves',
    'Disney Lorcana : Protège-Cartes Scar',
    'Insert 3-en-1 compatible avec Mindbug',
    'Harmonies - Boîte de Rangement',
    'Disney Lorcana : Booster Chapitre 3',
    'Puzzle Disney - Vaiana - 1000 Pièces',
    'Livre Escape Game : Le Manoir Maudit',
  ])('excludes %s before the search or publisher fallback', (title) => {
    expect(catalogSearchTitle(title, 'www.parkage.com')).toBeNull();
  });

  test.each([
    ['PKGamePack Skyrift (Jeux  + Sleeves)', 'Skyrift'],
    ['PKGamePack Ironwood (Jeu de base + Steel & Spirit) - En stock', 'Ironwood'],
    [
      'PKGamePack Tricky Time Crisis (Jeu + Call of Heroes + Sleeves) [Précommande]',
      'Tricky Time Crisis',
    ],
    [
      'PKGamePack Unmatched Adventured - Tortues Ninja (Jeu + Extension)',
      'Unmatched Adventured - Tortues Ninja',
    ],
    ['Exit Puzzle - Le Phare Solitaire', 'Exit Puzzle - Le Phare Solitaire'],
    ['20 Strong: Tainted Grail Deck', '20 Strong: Tainted Grail Deck'],
  ])('uses %s as retailer input and searches for %s', (title, query) => {
    expect(catalogSearchTitle(title, 'www.parkage.com')).toBe(query);
  });

  test('only applies bundle and stock cleanup on Parkage', () => {
    expect(catalogSearchTitle('PKGamePack Skyrift - En stock', 'ludiprix.fr')).toBe(
      'PKGamePack Skyrift - En stock'
    );
  });

  test.each([
    ['Koszulki na karty Rebel 63x88mm', 'www.rebel.pl'],
    ['Wypraska do gry Terraformacja Marsa', 'www.rebel.pl'],
    ['Pudełko na karty Ultra Pro', 'www.planszomania.pl'],
    ['Mata do gry neoprenowa 90x90', 'www.planszomania.pl'],
    ['Bustine protettive 63.5x88', 'www.dungeondice.it'],
    ['Inserto compatibile per Wingspan', 'www.dungeondice.it'],
    ['Tappetino da gioco neoprene', 'www.dungeondice.it'],
    ['Portamazzo 100+ carte', 'www.dungeondice.it'],
    ['Coffret Dresseur Pokémon Écarlate', 'www.play-in.com'],
    ['Elite Trainer Box - Surging Sparks', 'www.chaoscards.co.uk'],
    ['Deck de structure Yu-Gi-Oh', 'www.play-in.com'],
    ['Magic: Single Card - Lightning Bolt', 'www.chaoscards.co.uk'],
  ])('excludes PL/IT/TCG accessory %s on %s', (title, hostname) => {
    expect(catalogSearchTitle(title, hostname)).toBeNull();
  });

  test.each([
    ['Talisman: Magia i Miecz (5. edycja)', 'www.rebel.pl'],
    ['Canvas', 'www.dungeondice.it'],
    ['Skyjo - Extension', 'www.play-in.com'],
    ['Magic: The Gathering – Commander Deck: Revival Trance – Final Fantasy', 'www.chaoscards.co.uk'],
  ])('keeps real game %s on %s', (title, hostname) => {
    expect(catalogSearchTitle(title, hostname)).toBe(title);
  });
});

describe('buildCatalogTitleCandidates', () => {
  test.each([
    ['Mattel Games Phase 10 Kartenspiel ab 7 Jahren, 2-6 Spieler', 'Phase 10'],
    ['Kosmos Flip 7 Voll Fies Kartenspiel mit noch mehr Risiko', 'Flip 7 Voll Fies'],
    ['Mattel Games Blokus Strategiespiel für Kinder und Familien', 'Blokus'],
    ['Snort Funny – Preisgekröntes Spiel für Groß und Klein', 'Snort Funny'],
    [
      "Great Western Trail : Seconde Edition - Nommé à l'As d'Or Expert 2018",
      'Great Western Trail : Seconde Edition',
    ],
  ])('cleans %s to %s', (title, query) => {
    expect(buildCatalogTitleCandidates(title).at(-1)).toBe(query);
  });

  test('retains the game in eco packaging and excludes products made of sleeves', () => {
    expect(catalogSearchTitle('Dobble Classic (Eco-Sleeve)', 'amazon.de')).toBe('Dobble Classic');
    expect(catalogSearchTitle('Dobble - Sleeves', 'amazon.de')).toBeNull();
  });
});
