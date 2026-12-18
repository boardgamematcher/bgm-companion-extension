const { describe, test, expect } = require('@jest/globals');
const {
  catalogSearchTitle,
  normalizeName,
  isConfidentTitleMatch,
  titleMatchScore,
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

describe('isConfidentTitleMatch', () => {
  test.each([
    ['Sherlock : Connectez les Indices', 'Sherlock: Case Connection'],
    ["L'Île des Chats - Explore & Draw", 'The Isle of Cats: Explore & Draw'],
    ["Kingdom Rush - Vez'Nan vs Moloch", "Kingdom Rush: Rift in Time – Vez'nan vs. Moloch"],
    ['Catan', 'CATAN'],
    ['Carcassonne', 'Carcassonne'],
    ['Dixit', 'Dixit: Odyssey'],
  ])('accepts %s ~ %s', (title, name) => {
    expect(isConfidentTitleMatch(title, name)).toBe(true);
  });

  test.each([
    ['Classeur Ultra Pro 9 cases', 'Chasseur de tête'],
    ['Sleeves Standard Dragon Shield', 'Tanto Cuore: Standard Art Sleeves – Claudine'],
    ['Puzzle 1000 pièces Paysage', '1 vs. 100: The Puzzle Game'],
  ])('rejects %s ~ %s', (title, name) => {
    expect(isConfidentTitleMatch(title, name)).toBe(false);
  });

  test('rejects empty input', () => {
    expect(isConfidentTitleMatch('', 'Catan')).toBe(false);
    expect(isConfidentTitleMatch('Catan', '')).toBe(false);
  });
});

describe('titleMatchScore', () => {
  test('counts the words shared with the top result', () => {
    expect(titleMatchScore("Kingdom Rush - Vez'Nan vs Moloch", 'Kingdom Rush: Rift in Time')).toBe(
      2
    );
  });

  test('a translated title is vouched for by the other results', () => {
    const related = [
      'Enquêtes Express: Panique à Dinopark',
      "Enquêtes Express: Dans l'ombre de Peter",
    ];
    expect(titleMatchScore('Enquêtes Express - dès 10 ans', 'Investigation Express', related)).toBe(
      2
    );
    expect(
      titleMatchScore('Olémains 2 Le retour du lapin', 'Bunny Hops', ['OléMains!: Mini-jeu'])
    ).toBe(1);
  });

  test('a publisher-led title scores below its stripped form', () => {
    const full = titleMatchScore(
      'Blackrock Games - Enquêtes Express - dès 10 ans',
      'Blackrock Castle'
    );
    const tail = titleMatchScore('Enquêtes Express - dès 10 ans', 'Investigation Express', [
      'Enquêtes Express: Panique à Dinopark',
    ]);
    expect(tail).toBeGreaterThan(full);
  });

  test('is 0 when nothing matches confidently', () => {
    expect(
      titleMatchScore('Classeur Ultra Pro 9 cases', 'Chasseur de tête', [
        'Chasseur de tête: Extension',
      ])
    ).toBe(0);
    expect(titleMatchScore('', 'Catan')).toBe(0);
  });

  test('matches translated retailer titles via game.matched_name while rejecting accessories', () => {
    expect(
      titleMatchScore('6 qui prend ! Anniversaire', {
        name: 'Take 5: 30th Anniversary Edition',
        matched_name: '6 Qui Prend: Édition Spéciale 30 ans',
      })
    ).toBe(2);
    expect(
      titleMatchScore('Olémains 2', {
        name: 'Bunny Hops',
        matched_name: 'OléMains!',
      })
    ).toBe(1);
    expect(
      titleMatchScore('Olémains 2 Le retour du lapin', {
        name: 'Bunny Hops',
        matched_name: 'OléMains!',
      })
    ).toBe(1);
    expect(
      titleMatchScore('Classeur Ultra Pro 9 cases', {
        name: 'Chasseur de tête',
        matched_name: 'Chasseur de tête',
      })
    ).toBe(0);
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
});
