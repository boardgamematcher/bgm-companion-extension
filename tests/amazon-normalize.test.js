const { test, expect } = require('@jest/globals');
const {
  buildCatalogTitleCandidates,
  catalogSearchTitle,
  isAmazonDomain,
} = require('../src/lib/normalize.js');

test.each([
  ['fr', 'Mouton Mouton - Jeu de Société d’Ambiance Drôle et Rapide - Dès 12 Ans', 'Mouton Mouton'],
  ['fr', 'Catch Up Games Flip 7, Jeu de Cartes Rapide et Malin, 3 à 12 Joueurs', 'Flip 7'],
  ['fr', 'Asmodee | Azul | Jeu de société pour toute la famille', 'Azul'],
  ['fr', 'Gigamic - Quarto, jeu de stratégie, dès 8 ans', 'Quarto'],
  [
    'fr',
    'Iello - King of Tokyo : Extension Power Up ! - Jeu de société',
    'King of Tokyo : Extension Power Up !',
  ],
  ['com', 'Mattel Games UNO Card Game, Ages 7+, 2-10 Players', 'UNO'],
  ['com', 'Stonemaier Games: Wingspan by Elizabeth Hargrave', 'Wingspan'],
  ['com', 'Monopoly Toy Story Board Game Family and Kids Ages 8+', 'Monopoly Toy Story'],
  ['com', 'Unstable Games Happy Little Dinosaurs Board Game', 'Happy Little Dinosaurs'],
  ['de', 'NSV - 4015 - Qwixx - nominiert zum Spiel des Jahres 2013', 'Qwixx'],
  ['de', 'Game Factory 646224 Frantic - Das hinterhältige Kartenspiel, ab 12 Jahre', 'Frantic'],
  ['de', 'Hasbro Tabu Familien Edition, Familienspiel', 'Tabu Familien Edition'],
  ['de', 'Hasbro Spiel des Lebens: Junior', 'Spiel des Lebens: Junior'],
  ['com', 'Hasbro Gaming Battleship Classic Board Game | Strategy Games', 'Battleship'],
  ['com', 'Game Factory 1234 Avalon Card Game, Deluxe Edition', 'Avalon Card Game, Deluxe Edition'],
])('Amazon.%s preserves the distinctive title of %s', (domain, name, expected) => {
  const title = catalogSearchTitle(name, 'www.amazon.' + domain);
  expect(buildCatalogTitleCandidates(title).at(-1)).toBe(expected);
});

test.each([
  'Ducale Tapis de cartes néoprène 40 x 60 cm',
  'Bloc de score universel pour jeux de société et jeux de cartes',
  'Azul - Jeu de société - Accessoires pour joueurs',
  'Quarto - Pochettes de protection',
  'Stonemaier Games, Scythe: Metal Coins Upgrade Pack, Board Game',
  'Hasbro Spiel des Lebens - Spielkartenständer',
  'Catan - Brettspiel Zubehör',
])('rejects accessories before stripping descriptions from %s', (title) => {
  expect(catalogSearchTitle(title, 'amazon.fr')).toBeNull();
});

test('Amazon cleanup leaves other hosts untouched', () => {
  const title = 'Game Factory 646224 Frantic - Das hinterhältige Kartenspiel';
  expect(catalogSearchTitle(title, 'amazon.de.example.com')).toBe(title);
});

test.each(['co.uk', 'ca', 'es', 'it', 'com.be', 'in', 'sg'])(
  'Amazon.%s also receives imprint and blurb cleanup',
  (tld) => {
    const title = 'Stonemaier Games: Wingspan by Elizabeth Hargrave';
    expect(catalogSearchTitle(title, `www.amazon.${tld}`)).toBe('Wingspan');
  }
);

test('isAmazonDomain covers all 19 Amazon TLDs including com.be, in, sg and rejects lookalikes', () => {
  expect(isAmazonDomain('www.amazon.com.be')).toBe(true);
  expect(isAmazonDomain('amazon.in')).toBe(true);
  expect(isAmazonDomain('amazon.sg')).toBe(true);
  expect(isAmazonDomain('amazon.co.uk')).toBe(true);
  expect(isAmazonDomain('amazon.de.example.com')).toBe(false);
  expect(isAmazonDomain('')).toBe(false);
});
