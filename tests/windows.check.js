/* Uses the real chess-predictor.exe on Windows.
 * Start the exe with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 first. */
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const { chromium } = require('playwright');

(async () => {
  let browser = null;
  for (let i = 0; i < 60 && !browser; i += 1) {
    try { browser = await chromium.connectOverCDP('http://127.0.0.1:9222'); } catch (_err) { await new Promise((r) => setTimeout(r, 1000)); }
  }
  assert.ok(browser, 'the app window did not open');
  const page = browser.contexts()[0].pages()[0];
  page.setDefaultTimeout(20000);
  await page.waitForFunction(() => document.getElementById('active-model-label').textContent === 'active: EloSight');
  for (const m of ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6']) {
    await page.click('#board .square-' + m.slice(0, 2));
    await page.click('#board .square-' + m.slice(2));
    await page.waitForFunction((to) => document.querySelector('#board .last-move.square-' + to), m.slice(2));
  }
  await page.waitForSelector('.top-move-row');
  const moves = await page.locator('.top-move-row').allInnerTexts();
  console.log(moves.map((t) => t.replace(/\s+/g, ' ')).join(' | '));
  assert.equal(await page.locator('.top-move-row').first().getAttribute('data-san'), 'd3');
  await page.click('#save-game-btn');
  await page.waitForFunction(() => /saved to/.test(document.getElementById('save-note').textContent));
  const place = (await page.locator('#save-note').innerText()).replace('saved to ', '');
  console.log('saved to', place);
  assert.match(fs.readFileSync(place + '.pgn', 'utf8'), /1\. e4 e5 2\. Nf3 Nc6/);
  assert.equal(JSON.parse(fs.readFileSync(place + '.json', 'utf8')).moves.length, 8);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  console.log('windows app: ok');
  await browser.close();
})().catch((err) => { console.error(err); process.exit(1); });
