/* Runs the model away from the screen thread, so the board never freezes. */
/* global importScripts, readCheckpoint, ChessEngine, createBoardReader */
importScripts('checkpoint.js', 'engine.js', 'boardreader.js');

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const wasm = fetch('kernels.wasm').then(async (r) => WebAssembly.compile(await r.arrayBuffer()));
const models = new Map();

async function build(checkpoint, config) {
  return ChessEngine.createModel(readCheckpoint(checkpoint), config, await wasm);
}

let reader = null; // loaded the first time a picture is read

const actions = {
  async read({ image, box }) {
    if (!reader) {
      reader = fetch('board-reader.pt').then(async (r) => createBoardReader(readCheckpoint(await r.arrayBuffer()), await wasm));
      reader.catch(() => { reader = null; });
    }
    return (await reader).read(image, box);
  },
  async load({ model, checkpoint, config }) {
    models.set(model, await build(checkpoint, config));
    return true;
  },
  async unload({ model }) { return models.delete(model); },
  // Used before an uploaded model is saved: build it and try one prediction.
  async validate({ checkpoint, config }) {
    const trial = await build(checkpoint, config);
    trial.predict(new Array(8).fill(START), 1500, 1500, ['e2e4', 'd2d4', 'g1f3']);
    return true;
  },
  async predict({ model, fens, white, black, legal }) {
    if (!models.has(model)) throw new Error('the model is not loaded');
    return models.get(model).predict(fens, white, black, legal);
  }
};

let queue = Promise.resolve();
self.onmessage = function (event) {
  const { id, action, args } = event.data;
  queue = queue.then(() => actions[action](args)).then(
    (result) => self.postMessage({ id: id, result: result }),
    (error) => self.postMessage({ id: id, error: error.message || String(error) })
  );
};
