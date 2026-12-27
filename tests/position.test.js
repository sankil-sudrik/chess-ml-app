/* Reading a board: the network, the piece counts and the last move. */
'use strict';
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const web = path.join(__dirname, '..', 'web');
globalThis.window = globalThis;
globalThis.Chess = require(path.join(web, 'vendor/chess.js')).Chess;
['checkpoint', 'boardreader', 'position'].forEach((f) => require(path.join(web, 'engine', f + '.js')));
const position = globalThis.ChessPosition;
const cells = (fen) => fen.split(' ')[0].replace(/\//g, '').replace(/\d/g, (d) => '.'.repeat(Number(d)));
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

test('the board reader matches PyTorch', () => {
  const b = fs.readFileSync(path.join(web, 'engine/board-reader.pt'));
  const reader = globalThis.createBoardReader(globalThis.readCheckpoint(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)),
    new WebAssembly.Module(fs.readFileSync(path.join(web, 'engine/kernels.wasm'))));
  for (const row of JSON.parse(fs.readFileSync(path.join(__dirname, 'board-reader.json')))) {
    reader.classify(row.pixels).forEach((v, i) => assert.ok(Math.abs(v - row.chances[i]) < 1e-3, v + ' ' + row.chances[i]));
  }
});

test('dead pieces and promoted pieces are counted', () => {
  const c = position.count([...cells('rnbqkbnr/ppp1pppp/8/8/8/8/PPPP1PPP/RNBQKBNR')]);
  assert.deepEqual([c.white.total, c.white.dead.P, c.black.dead.P, c.problems.length], [15, 1, 1, 0]);
  const q = position.count([...cells('4k3/8/8/8/8/8/PPPP4/QQ2K3')]);
  assert.deepEqual([q.white.promoted, q.white.dead.P, q.white.dead.R], [1, 3, 2]);
});

test('impossible boards are refused', () => {
  const problem = (fen, turn) => position.build({ board: cells(fen), turn: turn || 'white' }).problems[0] || '';
  assert.match(problem('8/8/8/8/8/8/8/K7'), /black has 0 kings/);
  assert.match(problem('4k3/8/8/8/8/8/8/P3K3'), /pawn cannot stand on a1/);
  assert.match(problem('rnbqkbnr/pppppppp/8/8/8/Q7/PPPPPPPP/RNBQKBNR'), /17 pieces/);
  assert.match(problem('4k3/4R3/8/8/8/8/8/4K3', 'white'), /black is in check/);
  assert.equal(problem(START), '');
});

test('the last move gives the board before it', () => {
  const after = position.build({ board: cells('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR'), turn: 'white', last_move: 'e7e5' });
  assert.equal(after.fen, 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 1');
  assert.match(after.previous, /^rnbqkbnr\/pppppppp\/8\/8\/4P3\/8\/PPPP1PPP\/RNBQKBNR b KQkq/);
  const castled = position.build({ board: cells('4k3/8/8/8/8/8/8/5RK1'), turn: 'black', last_move: 'e1g1' });
  assert.match(castled.previous, /4K2R w K/);
  assert.match(position.build({ board: cells(START), turn: 'white', last_move: 'e2e4' }).problems[0], /does not fit/);
});
