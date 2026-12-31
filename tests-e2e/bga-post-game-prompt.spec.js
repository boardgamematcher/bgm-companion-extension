import { test, expect } from './fixtures/extension.js';
import { mockJson, mockResolve } from './helpers/routes.js';

const FINISHED_TABLE_HTML = `<!doctype html>
<html>
  <head><title>Ark Nova • Board Game Arena</title></head>
  <body>
    <a id="game_name" href="/gamepanel?game=arknova">Ark Nova</a>
    <div id="game_result">
      <div class="board-score-entry">1er - <a href="player?id=111" class="playername">Julien</a> - 114</div>
      <div class="board-score-entry">2e - <a href="player?id=222" class="playername">Alice</a> - 98</div>
    </div>
  </body>
</html>`;

const ACTIVE_TABLE_HTML = `<!doctype html>
<html>
  <head><title>Ark Nova • Board Game Arena</title></head>
  <body>
    <a id="game_name" href="/gamepanel?game=arknova">Ark Nova</a>
    <div id="table_status" class="in_progress">Game in progress</div>
  </body>
</html>`;

async function serveHtml(context, urlPattern, html) {
  await context.route(urlPattern, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
  );
}

test('finished BGA table renders post-game prompt, submits rating + play on click, and enforces 1/day cap', async ({
  context,
}) => {
  await serveHtml(context, 'https://boardgamearena.com/table?table=54829103', FINISHED_TABLE_HTML);
  await serveHtml(context, 'https://boardgamearena.com/table?table=54829199', FINISHED_TABLE_HTML);

  await mockJson(context, 'https://boardgamematcher.com/api/me', {
    username: 'julien',
    ratings_count: 4,
  });
  await mockJson(context, 'https://boardgamematcher.com/api/csrf', {
    csrftoken: 'test-csrf-token',
  });
  await mockResolve(context, {
    id: 42,
    bgg_id: 342942,
    name: 'Ark Nova',
    slug: 'ark-nova',
    display_rating: 8.5,
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/42', {
    collection_types: [],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/games/ark-nova/my-stats', {
    my_rating: null,
  });

  const ratingRequests = [];
  const playRequests = [];
  await context.route('https://boardgamematcher.com/api/ratings/42', async (route) => {
    ratingRequests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ score: 5, id: 'r1' }),
    });
  });
  await context.route('https://boardgamematcher.com/api/plays/bga/batch', async (route) => {
    playRequests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ imported: 1, play_sessions: [{ id: 'p1' }] }),
    });
  });

  const page = await context.newPage();
  await page.goto('https://boardgamearena.com/table?table=54829103');

  const prompt = page.locator('#bgm-post-game-prompt');
  await expect(prompt).toBeVisible({ timeout: 8000 });
  await expect(prompt.locator('.bgm-pg-title')).toHaveText('Ark Nova');
  await expect(prompt.locator('.bgm-pg-catchphrase')).toContainText('Ark Nova');

  // Zero silent writes before user interaction
  expect(ratingRequests).toHaveLength(0);
  expect(playRequests).toHaveLength(0);

  // Click 5th star
  await prompt.locator('.bgm-pg-star-btn[data-value="5"]').click();
  await expect(prompt.locator('.bgm-pg-done-title')).toBeVisible({ timeout: 5000 });
  await expect(prompt.locator('.bgm-pg-taste-link')).toHaveAttribute(
    'href',
    /https:\/\/boardgamematcher\.com\/u\/julien\?share=taste-card/
  );

  expect(ratingRequests).toHaveLength(1);
  expect(playRequests).toHaveLength(1);
  expect(playRequests[0].plays[0].bga_table_id).toBe(54829103);

  // Global 1/day anti-spam cap: second finished table on the same day must not show prompt
  const page2 = await context.newPage();
  await page2.goto('https://boardgamearena.com/table?table=54829199');
  await page2.waitForLoadState('domcontentloaded');
  await page2.waitForTimeout(600);
  await expect(page2.locator('#bgm-post-game-prompt')).toHaveCount(0);
});

test('does not show post-game prompt when game is already rated or table is still in progress', async ({
  context,
}) => {
  await serveHtml(context, 'https://boardgamearena.com/table?table=11111', ACTIVE_TABLE_HTML);
  await serveHtml(context, 'https://boardgamearena.com/table?table=22222', FINISHED_TABLE_HTML);

  await mockJson(context, 'https://boardgamematcher.com/api/me', {
    username: 'julien',
    ratings_count: 5,
  });
  await mockResolve(context, {
    id: 42,
    bgg_id: 342942,
    name: 'Ark Nova',
    slug: 'ark-nova',
    display_rating: 8.5,
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/42', {
    collection_types: [],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/games/ark-nova/my-stats', {
    my_rating: 4.5,
  });

  // In-progress table -> never shown
  const activePage = await context.newPage();
  await activePage.goto('https://boardgamearena.com/table?table=11111');
  await activePage.waitForLoadState('domcontentloaded');
  await activePage.waitForTimeout(600);
  await expect(activePage.locator('#bgm-post-game-prompt')).toHaveCount(0);

  // Finished table for already-rated game -> never shown
  const ratedPage = await context.newPage();
  await ratedPage.goto('https://boardgamearena.com/table?table=22222');
  await ratedPage.waitForLoadState('domcontentloaded');
  await ratedPage.waitForTimeout(600);
  await expect(ratedPage.locator('#bgm-post-game-prompt')).toHaveCount(0);
});

test('real BGA /table DOM: hidden #game_result_panel stays silent until unhidden, resolves via bga-mapping slug (BGM-1902)', async ({
  context,
}) => {
  const realBgaTableHtml = `<!doctype html>
<html>
  <head>
    <meta property="og:title" content="Solstis: PlayerAlpha victory!" />
    <title>Solstis: PlayerAlpha victory! • Board Game Arena</title>
  </head>
  <body>
    <h2><a id="table_name" class="bga-link" href="/gamepanel?game=solstis">Solstis</a></h2>
    <div id="game_end_links" class="bgabuttonbar" style="display: none;">
      <a href="#" id="open_table_final_situation">See final game situation</a>
    </div>
    <div id="game_result_panel" style="display:none" class="pagesection">
      <h3 class="pagesection__title">Game result</h3>
      <div class="pagesection__content">
        <div id="game_result_content"></div>
      </div>
    </div>
  </body>
</html>`;

  await serveHtml(
    context,
    'https://boardgamearena.com/table?table=965213460&nr=true',
    realBgaTableHtml
  );
  await mockJson(context, 'https://boardgamematcher.com/api/me', {
    username: 'julien',
    ratings_count: 4,
  });

  const resolvedPayloads = [];
  await mockResolve(context, (item) => {
    resolvedPayloads.push(item);
    return {
      id: 411,
      bgg_id: 411255,
      name: 'Solstis',
      slug: 'solstis',
      display_rating: 4.1,
    };
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/411', {
    collection_types: [],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/games/solstis/my-stats', {
    my_rating: null,
  });

  const page = await context.newPage();
  await page.goto('https://boardgamearena.com/table?table=965213460&nr=true');
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(500);

  // Hidden #game_result_panel must NOT trigger prompt
  await expect(page.locator('#bgm-post-game-prompt')).toHaveCount(0);

  // Simulate BGA finishing the game dynamically
  await page.evaluate(() => {
    document.getElementById('game_result_content').innerHTML =
      '<div class="rank_row"><a class="playername" href="/player?id=1001">PlayerAlpha</a></div>';
    document.getElementById('game_result_panel').style.display = 'block';
  });

  const prompt = page.locator('#bgm-post-game-prompt');
  await expect(prompt).toBeVisible({ timeout: 8000 });
  await expect(prompt.locator('.bgm-pg-title')).toHaveText('Solstis');
  expect(resolvedPayloads[0]?.bgg_id).toBe(411255);
});
