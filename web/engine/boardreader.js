/* Names the piece on each of the 64 squares of a board picture.
 * The network is trained by tools/train-board-reader.py and runs on the same kernels. */
(function (root) {
  'use strict';

  const CLASSES = '.PNBRQKpnbrqk';
  const N = 32;

  /* Evidence that white is at the bottom of the picture, from where the pieces stand. */
  function whiteBelow(cells) {
    let white = 0;
    const pawns = { P: [], p: [] };
    cells.forEach((c, i) => {
      if (c === '.') return;
      const row = Math.floor(i / 8);
      const down = (row - 3.5) * (c === c.toUpperCase() ? 1 : -1); // above 0: on the bottom half for white
      if (c === 'P' || c === 'p') {
        pawns[c].push(i);
        white += down * 0.3 + (Math.abs(down) === 2.5 ? Math.sign(down) * 1.5 : 0); // still at home
      } else white += down * ({ k: 0.8, r: 0.3 }[c.toLowerCase()] || 0.15);
    });
    // Pawns of both colours on one file have nearly always not passed each other.
    pawns.P.forEach((a) => pawns.p.forEach((b) => { if (a % 8 === b % 8) white += a > b ? 2 : -2; }));
    return white;
  }
  const bottomSide = (cells) => (whiteBelow(cells) >= 0 ? 'white' : 'black');

  function createReader(tensors, wasm) {
    const kernels = new WebAssembly.Instance(wasm, {}).exports;
    const memory = kernels.memory;
    let heap = (kernels.__heap_base.value + 15) & ~15;
    const alloc = (n) => {
      const at = heap;
      heap = (heap + n * 4 + 15) & ~15;
      const missing = heap - memory.buffer.byteLength;
      if (missing > 0) memory.grow(Math.ceil(missing / 65536));
      return { at: at, n: n };
    };
    const view = (b) => new Float32Array(memory.buffer, b.at, b.n);
    const store = (data) => { const b = alloc(data.length); view(b).set(data); return b; };
    const get = (name) => {
      const t = tensors.get(name);
      if (!t) throw new Error('the board reader file is damaged: ' + name);
      return t;
    };
    // Batch normalisation is merged into the convolution before it.
    const block = (name) => {
      const conv = get(name + '.0.weight');
      const [out, inputs] = conv.shape;
      const w = conv.data.slice();
      const b = new Float32Array(out);
      const [g, beta, mean, variance] = ['weight', 'bias', 'running_mean', 'running_var'].map((k) => get(name + '.1.' + k).data);
      for (let o = 0; o < out; o += 1) {
        const f = g[o] / Math.sqrt(variance[o] + 1e-5);
        for (let i = o * inputs * 9; i < (o + 1) * inputs * 9; i += 1) w[i] *= f;
        b[o] = beta[o] - mean[o] * f;
      }
      return { w: store(w), b: store(b), out: out, inputs: inputs };
    };
    const layer = (name) => {
      const w = get(name + '.weight');
      return { w: store(w.data), b: store(get(name + '.bias').data), out: w.shape[0], inputs: w.shape[1] };
    };
    const blocks = ['a', 'b', 'c'].map(block);
    const squeeze = layer('squeeze');
    const hidden = layer('hidden');
    const out = layer('out');
    const width = Math.max(48, blocks[0].out);
    const x = alloc(width * 64);
    const y = alloc(width * 64);
    const pad = alloc(width * 100);
    const s = alloc(squeeze.out * 64);
    const h = alloc(hidden.out);
    const o = alloc(out.out);
    const relu = (b) => { const v = view(b); for (let i = 0; i < v.length; i += 1) if (v[i] < 0) v[i] = 0; };

    /* pixels: 3 x 32 x 32 values between -0.5 and 0.5 -> 13 chances */
    function classify(pixels) {
      const v = view(x);
      for (let c = 0; c < 3; c += 1) for (let r = 0; r < N; r += 1) for (let q = 0; q < N; q += 1) {
        v[(c * 16 + (r % 4) * 4 + (q % 4)) * 64 + (r >> 2) * 8 + (q >> 2)] = pixels[(c * N + r) * N + q];
      }
      let from = x;
      let to = y;
      blocks.forEach((b) => {
        kernels.conv3(from.at, b.w.at, b.b.at, to.at, pad.at, b.inputs, b.out, 1);
        [from, to] = [to, from];
      });
      kernels.conv1(from.at, squeeze.w.at, squeeze.b.at, s.at, squeeze.inputs, squeeze.out);
      relu(s);
      kernels.linear(hidden.w.at, hidden.b.at, s.at, h.at, hidden.out, hidden.inputs);
      relu(h);
      kernels.linear(out.w.at, out.b.at, h.at, o.at, out.out, out.inputs);
      const l = Array.from(view(o));
      const max = Math.max(...l);
      const e = l.map((k) => Math.exp(k - max));
      const sum = e.reduce((a, b) => a + b, 0);
      return e.map((k) => k / sum);
    }

    /* image: { width, height, data } RGBA. box: { x, y, size } of the board. */
    function read(image, box) {
      const cell = box.size / 8;
      const each = Math.max(2, Math.ceil(cell / N)); // samples per output pixel
      const pixels = new Float32Array(3 * N * N);
      const cells = [];
      const unsure = [];
      const sure = [];
      const clamp = (n, top) => Math.max(0, Math.min(top, n));
      for (let i = 0; i < 64; i += 1) {
        const left = box.x + (i % 8) * cell;
        const top = box.y + Math.floor(i / 8) * cell;
        pixels.fill(0);
        for (let r = 0; r < N * each; r += 1) {
          const py = clamp(top + (r + 0.5) * cell / (N * each) - 0.5, image.height - 1);
          const y0 = Math.floor(py); const y1 = Math.min(y0 + 1, image.height - 1); const fy = py - y0;
          for (let q = 0; q < N * each; q += 1) {
            const px = clamp(left + (q + 0.5) * cell / (N * each) - 0.5, image.width - 1);
            const x0 = Math.floor(px); const x1 = Math.min(x0 + 1, image.width - 1); const fx = px - x0;
            const at = Math.floor(r / each) * N + Math.floor(q / each);
            for (let c = 0; c < 3; c += 1) {
              const d = (yy, xx) => image.data[(yy * image.width + xx) * 4 + c];
              pixels[c * N * N + at] += (d(y0, x0) * (1 - fx) + d(y0, x1) * fx) * (1 - fy) + (d(y1, x0) * (1 - fx) + d(y1, x1) * fx) * fy;
            }
          }
        }
        for (let k = 0; k < pixels.length; k += 1) pixels[k] = pixels[k] / (each * each * 255) - 0.5;
        const chances = classify(pixels);
        const best = chances.indexOf(Math.max(...chances));
        cells.push(CLASSES[best]);
        sure.push(chances[best]);
        if (chances[best] < 0.9) unsure.push(i);
      }
      return { cells: cells, unsure: unsure, sure: sure, bottom: bottomSide(cells) };
    }
    return { read: read, classify: classify };
  }

  root.createBoardReader = createReader;
  root.bottomSide = bottomSide;
  root.whiteBelow = whiteBelow;
})(typeof self !== 'undefined' ? self : globalThis);
