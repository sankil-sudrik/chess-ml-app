/* Uses the whole app in a browser, once as a desktop window and once as a phone.
 * Run: node tests/app.check.js   (needs playwright) */
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

const web = path.join(__dirname, '..', 'web');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const name = decodeURIComponent(req.url.split('?')[0]);
  fs.readFile(path.join(web, name === '/' ? 'index.html' : name), (err, data) => {
    res.writeHead(err ? 404 : 200, { 'content-type': types[path.extname(name)] || (name === '/' ? 'text/html' : 'application/octet-stream') });
    res.end(data);
  });
});

async function check(browser, url, label, options) {
  const context = await browser.newContext({ ...options, acceptDownloads: true });
  const page = await context.newPage();
  try {
    await use(context, page, url, options);
    console.log(label + ': ok');
  } catch (err) {
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'failed-' + label + '.png') });
    throw new Error(label + ': ' + err.stack);
  } finally {
    await context.close();
  }
}

async function use(context, page, url, options) {
  page.setDefaultTimeout(8000);
  const problems = [];
  const outside = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('request', (r) => { if (!r.url().startsWith(url) && !/^(data|blob):/.test(r.url())) outside.push(r.url()); });
  await page.goto(url);

  const touch = Boolean(options.hasTouch);
  const press = (selector) => (touch ? page.tap(selector) : page.click(selector));
  const square = (s) => '#board .square-' + s;
  const move = async (uci) => {
    await press(square(uci.slice(0, 2)));
    await press(square(uci.slice(2, 4)));
    if (uci[4]) await press('[data-promo="' + uci[4] + '"]');
    await page.waitForFunction((u) => [...document.querySelectorAll('#board .last-move')].some((e) => e.classList.contains('square-' + u)), uci.slice(2, 4));
  };
  const text = (selector) => page.locator(selector).innerText();
  const top = () => page.locator('.top-move-row').first().getAttribute('data-san');

  await page.waitForFunction(() => document.getElementById('active-model-label').textContent === 'active: EloSight');
  for (const m of ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5']) await move(m);
  assert.match(await text('#outcome-body'), /collecting history 5\/8/);
  for (const m of ['a7a6', 'b5a4']) await move(m);
  // the page must stay where it is when the predictions appear
  await press(square('g8'));
  const y = Math.round((await page.locator(square('f6')).boundingBox()).y - 10);
  await page.evaluate((to) => window.scrollTo(0, to), y);
  await page.waitForTimeout(200);
  const f6 = await page.locator(square('f6')).boundingBox();
  const point = [f6.x + f6.width / 2, f6.y + f6.height / 2];
  await (touch ? page.touchscreen.tap(...point) : page.mouse.click(...point)); // press() would scroll the page itself
  await page.waitForSelector('.top-move-row');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => Math.round(window.scrollY)), y, 'the page jumped');
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.equal(await page.locator('.top-move-row').count(), 10);
  assert.equal(await top(), 'd3');

  // dragging a piece
  const from = await page.locator(square('e1')).boundingBox();
  const to = await page.locator(square('g1')).boundingBox();
  if (touch) {
    const cdp = await context.newCDPSession(page);
    // Like a finger: the board is drawn first, the piece moves in steps and stops before release.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const at = (k) => [{ x: from.x + from.width / 2 + (to.x - from.x) * k, y: from.y + from.height / 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
    for (let i = 1; i <= 6; i += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / 6) });
      await page.waitForTimeout(30);
    }
    await page.waitForTimeout(150);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(600);
  } else {
    await page.mouse.move(from.x + 20, from.y + 20); await page.mouse.down();
    await page.mouse.move(to.x + 10, to.y + 20, { steps: 5 }); await page.mouse.up();
  }
  await page.waitForFunction(() => document.querySelectorAll('.move-item').length === 9);
  assert.equal(await text('.move-item.current'), 'O-O');

  // playing a suggested move, undo, looking back
  await page.waitForSelector('.top-move-row');
  await press('.top-move-row');
  await page.waitForFunction(() => document.querySelectorAll('.move-item').length === 10);
  await press('#undo-btn');
  await page.waitForFunction(() => document.querySelectorAll('.move-item').length === 9);
  await press('.move-item[data-ply="8"]');
  await page.waitForFunction(() => document.querySelector('.top-move-row') && document.querySelector('.top-move-row').dataset.san === 'd3');

  // switching to the first model changes the prediction; it cannot be deleted
  await press('#models-btn');
  await page.waitForSelector('.model-card');
  assert.deepEqual(await page.locator('.model-name').allInnerTexts(), ['EloSight', 'First model (GRU)']);
  assert.equal(await page.locator('[data-action="delete"]').count(), 0);
  await press('[data-action="activate"][data-model-id="first-gru"]');
  await page.waitForFunction(() => document.getElementById('active-model-label').textContent === 'active: First model (GRU)');

  // adding a model from files, a wrong one first
  const file = (id, name) => path.join(web, 'models', id, name);
  await page.fill('#model-name', 'my upload');
  await page.setInputFiles('#model-checkpoint', file('elosight', 'checkpoint.pt'));
  await page.setInputFiles('#model-config', file('first-gru', 'config.json'));
  await press('#upload-btn');
  await page.waitForFunction(() => /does not match/.test(document.getElementById('upload-result').textContent));
  await page.setInputFiles('#model-config', file('elosight', 'config.json'));
  await page.setInputFiles('#model-metrics', file('elosight', 'metrics.json'));
  await press('#upload-btn');
  await page.waitForFunction(() => /model added: my upload/.test(document.getElementById('upload-result').textContent));
  await page.locator('.model-card', { hasText: 'my upload' }).locator('[data-action="activate"]').click();
  await page.waitForFunction(() => document.getElementById('active-model-label').textContent === 'active: my upload');
  await press('#close-models-btn');

  // everything is still there after closing the app
  await page.locator('#white-elo').evaluate((e) => { e.value = '2100'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.reload();
  await page.waitForFunction(() => document.getElementById('active-model-label').textContent === 'active: my upload');
  assert.equal(await page.locator('.move-item').count(), 9);
  assert.equal(await text('#white-elo-out'), '2100');
  await page.waitForSelector('.top-move-row');

  // save and export
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await press('#save-game-btn');
  await page.waitForFunction(() => /saved to/.test(document.getElementById('save-note').textContent));
  await press('#export-pgn-btn');
  for (let i = 0; i < 50 && downloads.length < 3; i += 1) await page.waitForTimeout(100);
  const saved = {};
  for (const d of downloads) saved[path.extname(d.suggestedFilename())] = fs.readFileSync(await d.path(), 'utf8');
  assert.match(saved['.pgn'], /\[WhiteElo "2100"\]\n\[BlackElo "1500"\]\n\n1\. e4 e5 2\. Nf3 Nc6 3\. Bb5 a6 4\. Ba4 Nf6 5\. O-O \*/);
  const json = JSON.parse(saved['.json']);
  assert.equal(json.moves.length, 9);
  assert.equal(json.moves[8].predictions.status, 'ready');

  // delete the added model
  await press('#models-btn');
  await page.locator('[data-action="activate"][data-model-id="elosight"]').click();
  await page.waitForFunction(() => document.getElementById('active-model-label').textContent === 'active: EloSight');
  await page.locator('.model-card', { hasText: 'my upload' }).locator('[data-action="delete"]').click();
  await press('#delete-confirm');
  await page.waitForFunction(() => document.querySelectorAll('.model-card').length === 2);
  await press('#close-models-btn');

  // new game, promotion, checkmate
  await press('#new-game-btn');
  await press('#new-game-start');
  await page.waitForFunction(() => document.querySelectorAll('.move-item').length === 0);
  for (const m of ['a2a4', 'b7b5', 'a4b5', 'a7a6', 'b5a6', 'c8b7', 'a6b7', 'd8c8', 'b7a8n']) await move(m);
  assert.equal(await text('.move-item.current'), 'bxa8=N');
  await press('#new-game-btn');
  await press('#new-game-start');
  await page.waitForFunction(() => document.querySelectorAll('.move-item').length === 0);
  for (const m of ['f2f3', 'e7e5', 'g2g4', 'd8h4']) await move(m);
  assert.equal(await text('#status-line'), 'checkmate: black wins');
  assert.equal(await text('#game-result'), 'result: 0-1');

  // a screen reader sends these three events to the square itself
  await press('#new-game-btn');
  await press('#new-game-start');
  await page.waitForFunction(() => document.querySelectorAll('.move-item').length === 0);
  for (const s of ['e2', 'e4', 'd7', 'd5', 'e4', 'd5']) {
    await page.locator(square(s)).evaluate((e) => {
      const b = e.getBoundingClientRect();
      const at = { bubbles: true, view: window, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 };
      for (const type of ['mousedown', 'mouseup', 'click']) e.dispatchEvent(new MouseEvent(type, at));
    });
    await page.waitForTimeout(100);
  }
  assert.deepEqual(await page.locator('.move-item').allInnerTexts(), ['e4', 'd5', 'exd5']);

  // reading a screenshot of this app: Black has just played Nf6
  await press('#new-game-btn');
  await press('#new-game-start');
  await page.waitForFunction(() => document.querySelectorAll('.move-item').length === 0);
  for (const m of ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'c6d4', 'f3e5', 'd4c2', 'd1c2', 'g8f6']) await move(m);
  await page.waitForTimeout(2500); // the piece and its label must have settled
  const shot = await page.screenshot({ fullPage: true });
  await press('#new-game-btn');
  await press('#new-game-start');
  await press('#picture-btn');
  await page.setInputFiles('#picture-file', { name: 'shot.png', mimeType: 'image/png', buffer: shot });
  await page.waitForFunction(() => /board found/.test(document.getElementById('picture-message').textContent));
  const count = await text('#picture-count');
  assert.match(count, /white: 15 on the board, 1 dead/);
  assert.match(count, /black: 14 on the board, 2 dead/);
  await page.selectOption('#picture-last', 'g8f6');
  await press('.picture-palette [data-piece="."]'); // taking the king away must stop the analysis, putting it back allows it
  await press('.picture-board [data-at="60"]');
  assert.match(await text('#picture-count'), /white has 0 kings/);
  assert.equal(await page.locator('#picture-start').isDisabled(), true);
  await press('.picture-palette [data-piece="K"]');
  await press('.picture-board [data-at="60"]');
  await page.selectOption('#picture-last', 'g8f6');
  await press('#picture-start');
  await page.waitForSelector('.top-move-row');
  assert.equal(await page.evaluate(async () => (await window.ChessBackend.request('/api/state')).game.fen.split(' ').slice(0, 3).join(' ')),
    'r1bqkb1r/pppp1ppp/5n2/4N3/2B1P3/8/PPQP1PPP/RNB1K2R w KQkq');
  await press('.top-move-row');
  await page.waitForFunction(() => document.querySelectorAll('.move-item').length === 1);

  // a photo of a real board, seen from black's side, with dead pieces next to it
  await press('#picture-btn');
  await page.setInputFiles('#picture-file', path.join(__dirname, 'board-photo.jpg'));
  await page.waitForFunction(() => /board found/.test(document.getElementById('picture-message').textContent), null, { timeout: 40000 });
  assert.equal(await page.inputValue('#picture-kind'), 'photo');
  const seen = () => page.evaluate(() => Array.from(document.querySelectorAll('#picture-board button')).map((b) => b.getAttribute('aria-label')).filter((t) => !t.includes('empty')).map((t) => t.replace(', please check', '')).sort().join('; '));
  const photo = await seen();
  assert.equal(photo.split('; ').length, 22);
  ['g1, white king', 'f1, white rook', 'd2, white queen', 'b2, white bishop', 'h3, white knight', 'b7, white rook', 'g8, black king', 'a4, black queen', 'd5, black knight', 'a8, black rook', 'g5, black pawn'].forEach((p) => assert.ok(photo.includes(p), p + ' in ' + photo));
  for (let i = 0; i < 4; i += 1) await press('#picture-rotate');
  assert.equal(await seen(), photo);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'photo-' + options.viewport.width + '.png') });
  await press('#picture-start');
  await page.waitForSelector('.top-move-row');
  assert.equal(await page.evaluate(async () => (await window.ChessBackend.request('/api/state')).game.fen.split(' ')[0]),
    'r4rk1/pR3pb1/n3p2p/3n2p1/q2P4/5P1N/1BPQ3P/5RK1');

  await page.goto(url + '?ui=classic');
  await page.waitForFunction(() => document.getElementById('active-model-label').textContent === 'active: EloSight');
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(wide <= 0, 'the page is ' + wide + ' px too wide');
  assert.deepEqual(problems, []);
  assert.deepEqual(outside, [], 'the app must not use the internet');
}

server.listen(0, async () => {
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch();
  try {
    await Promise.all([
      check(browser, url, 'desktop', { viewport: { width: 1280, height: 900 } }),
      check(browser, url, 'phone', { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true }),
      check(browser, url, 'small phone', { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })
    ]);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  }
  await browser.close();
  server.close();
});
