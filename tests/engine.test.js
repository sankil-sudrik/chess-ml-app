/* The engine must give the same answers as PyTorch (tests/reference.json). */
'use strict';
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const web = path.join(__dirname, '..', 'web');
require(path.join(web, 'engine/checkpoint.js'));
require(path.join(web, 'engine/engine.js'));

const wasm = new WebAssembly.Module(fs.readFileSync(path.join(web, 'engine/kernels.wasm')));
const reference = JSON.parse(fs.readFileSync(path.join(__dirname, 'reference.json')));
const read = (id, name) => fs.readFileSync(path.join(web, 'models', id, name));
const buffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
const load = (id) => globalThis.ChessEngine.createModel(
  globalThis.readCheckpoint(buffer(read(id, 'checkpoint.pt'))), JSON.parse(read(id, 'config.json')), wasm);

for (const id of JSON.parse(fs.readFileSync(path.join(web, 'models/index.json'))).models) {
  test(id + ' matches PyTorch', () => {
    const model = load(id);
    let worst = 0;
    const start = performance.now();
    for (const row of reference) {
      const got = model.logits(row.fens, row.white, row.black, row.legal.map(globalThis.ChessEngine.encodeMove));
      const want = row.logits[id];
      got.outcome.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - want.outcome[i])); });
      got.moves.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - want.moves[i])); });
    }
    console.log(id, 'largest difference', worst.toExponential(1), '-', ((performance.now() - start) / reference.length).toFixed(1), 'ms per prediction');
    assert.ok(worst < 1e-3, 'largest difference ' + worst);
  });
}

test('damaged or foreign files are refused', () => {
  const good = buffer(read('first-gru', 'checkpoint.pt'));
  assert.throws(() => globalThis.readCheckpoint(new ArrayBuffer(10)), /checkpoint/);
  assert.throws(() => globalThis.readCheckpoint(good.slice(0, good.byteLength / 2)), /checkpoint/);
  const tensors = globalThis.readCheckpoint(good);
  assert.throws(() => globalThis.ChessEngine.createModel(tensors, { spatial_branch: true }, wasm), /missing spatial/);
  assert.throws(() => globalThis.ChessEngine.createModel(tensors, { gru_hidden: 64 }, wasm), /does not match/);
  const big = globalThis.readCheckpoint(buffer(read('elosight', 'checkpoint.pt')));
  assert.throws(() => globalThis.ChessEngine.createModel(big, {}, wasm), /unexpected spatial/);
});
