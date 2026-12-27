/* Reads a photo of a real chess board with two small networks:
 * one finds the four corners, the other names the piece on each square.
 * Both are trained by tools/train-photo-reader.py. */
(function (root) {
  'use strict';

  const CLASSES = '.PNBRQKpnbrqk';
  const W = 48; const H = 72; const S = 256;

  function createPhotoReader(readerFile, cornersFile, wasm) {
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
    const from = (file) => (name) => {
      const t = file.get(name);
      if (!t) throw new Error('the photo reader file is damaged: ' + name);
      return t;
    };

    // ------------------------------------------------------------ layers
    /* Batch normalisation is merged into the convolution before it. */
    function convolution(get, name, stride, relu) {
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
      return { w: store(w), b: store(b), out: out, inputs: inputs, stride: stride, relu: relu };
    }
    const block = (get, name) => ({ a: convolution(get, name + '.a', 1, 1), b: convolution(get, name + '.b', 1, 0) });
    const layer = (get, name) => { const w = get(name + '.weight'); return { w: store(w.data), b: store(get(name + '.bias').data), out: w.shape[0], inputs: w.shape[1] }; };

    // Scratch memory, large enough for the biggest map of each kind.
    const pad = alloc(Math.max(3 * 258 * 276, 72 * 130 * 148, 144 * 66 * 84, 256 * 34 * 52));
    const map = () => alloc(Math.max(72 * 128 * 128, 3 * S * S));
    const maps = [map(), map(), map()];
    /* x: { at, c, h, w } -> the same for the result, written to `to` */
    function conv(l, x, to) {
      kernels.conv3any(x.at, l.w.at, l.b.at, to.at, pad.at, l.inputs, l.out, x.h, x.w, l.stride, l.relu);
      return { at: to.at, c: l.out, h: Math.ceil(x.h / l.stride), w: Math.ceil(x.w / l.stride) };
    }
    function residual(l, x, t1, t2) {
      conv(l.a, x, t1);
      conv(l.b, { at: t1.at, h: x.h, w: x.w }, t2);
      const n = x.c * x.h * x.w;
      const p = new Float32Array(memory.buffer, x.at, n);
      const q = new Float32Array(memory.buffer, t2.at, n);
      for (let i = 0; i < n; i += 1) { const v = p[i] + q[i]; p[i] = v > 0 ? v : 0; }
      return x;
    }

    // ------------------------------------------------------------ corner network
    const cg = from(cornersFile);
    const down = [0, 1, 2, 3, 4].map((i) => ({ conv: convolution(cg, 'down.' + i + '.0', 2, 1), res: block(cg, 'down.' + i + '.1') }));
    const up = [0, 1, 2, 3].map((i) => convolution(cg, 'up.' + i, 1, 1));
    const last = (() => { const w = cg('out.weight'); return { w: store(w.data), b: store(cg('out.bias').data), out: 1, inputs: w.shape[1], stride: 1, relu: 0 }; })();
    const keep = down.map((d, i) => alloc(d.conv.out * (S >> (i + 1)) * (S >> (i + 1))));

    /* pixels: 3 x 256 x 256, normalised -> 128 x 128 map */
    function cornerMap(pixels) {
      view(maps[0]).set(pixels);
      let x = { at: maps[0].at, c: 3, h: S, w: S };
      const levels = down.map((d, i) => { x = residual(d.res, conv(d.conv, x, keep[i]), maps[1], maps[2]); return x; });
      up.forEach((u, i) => {
        const side = levels[3 - i];
        const joined = view(maps[0]);
        const v = new Float32Array(memory.buffer, x.at, x.c * x.h * x.w);
        for (let c = 0; c < x.c; c += 1) for (let r = 0; r < side.h; r += 1) for (let q = 0; q < side.w; q += 1) {
          joined[(c * side.h + r) * side.w + q] = v[(c * x.h + (r >> 1)) * x.w + (q >> 1)];
        }
        joined.set(new Float32Array(memory.buffer, side.at, side.c * side.h * side.w), x.c * side.h * side.w);
        x = conv(u, { at: maps[0].at, h: side.h, w: side.w }, maps[1 + (i % 2)]);
      });
      conv(last, x, maps[0]);
      return view(maps[0]).slice(0, S * S / 4);
    }

    /* The strongest peaks of the map as points in the 256 x 256 picture */
    function peaks(logits) {
      const n = S / 2;
      const p = logits.map((v) => 1 / (1 + Math.exp(-v)));
      const found = [];
      for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) {
        const v = p[y * n + x];
        if (v < 3e-3) continue;
        let top = true;
        for (let j = Math.max(0, y - 4); top && j <= Math.min(n - 1, y + 4); j += 1) for (let i = Math.max(0, x - 4); i <= Math.min(n - 1, x + 4); i += 1) if (p[j * n + i] > v) { top = false; break; }
        if (top) found.push([v, x, y]);
      }
      return found.sort((a, b) => b[0] - a[0]).slice(0, 9).map(([v, x, y]) => {
        let sum = 0; let sx = 0; let sy = 0;
        for (let j = Math.max(0, y - 2); j <= Math.min(n - 1, y + 2); j += 1) for (let i = Math.max(0, x - 2); i <= Math.min(n - 1, x + 2); i += 1) { const q = p[j * n + i]; sum += q; sx += q * i; sy += q * j; }
        return { x: sx / sum * 2 + 1, y: sy / sum * 2 + 1, p: v };
      });
    }

    /* How well a grey picture shows 8 x 8 alternating squares between four corners: 0..1 */
    function checker(grey, corners) {
      const at = projection(corners);
      const sample = (u, v) => {
        const p = at(u, v); const x0 = Math.floor(p.x); const y0 = Math.floor(p.y); const fx = p.x - x0; const fy = p.y - y0;
        const g = (x, y) => (x < 0 || y < 0 || x >= S || y >= S ? -1 : grey[y * S + x]);
        return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
      };
      const a = [];
      for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) a.push([[0.5, 0.5], [0.22, 0.22], [0.78, 0.22], [0.22, 0.78], [0.78, 0.78]].map(([u, v]) => sample(x + u, y + v)).sort((p, q) => p - q)[2]);
      const d = [];
      for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) {
        const s = (x + y) % 2 ? -1 : 1;
        if (x) d.push((a[y * 8 + x] - a[y * 8 + x - 1]) * s);
        if (y) d.push((a[y * 8 + x] - a[y * 8 + x - 8]) * s);
      }
      const sizes = d.map(Math.abs).sort((p, q) => p - q); const k = 0.7 * (d.length - 1); const l = Math.floor(k);
      const scale = sizes[l] + (sizes[l + 1] - sizes[l]) * (k - l) + 4;
      return Math.abs(d.reduce((sum, v) => sum + Math.max(-1, Math.min(1, v / scale)), 0) / d.length);
    }

    /* The four peaks that hold a chess board, in the order bottom left, bottom right, top right, top left */
    function chooseCorners(points, grey) {
      let best = null;
      const n = points.length;
      for (let a = 0; a < n; a += 1) for (let b = a + 1; b < n; b += 1) for (let c = b + 1; c < n; c += 1) for (let d = c + 1; d < n; d += 1) {
        const q = [a, b, c, d].map((i) => points[i]);
        const cx = q.reduce((s, p) => s + p.x, 0) / 4; const cy = q.reduce((s, p) => s + p.y, 0) / 4;
        q.sort((p, r) => Math.atan2(r.y - cy, r.x - cx) - Math.atan2(p.y - cy, p.x - cx));
        const convex = q.every((p, i) => { const r = q[(i + 1) % 4]; const s = q[(i + 2) % 4]; return (r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x) <= -60; });
        if (!convex) continue;
        const board = checker(grey, q);
        const score = board * 3 + q.reduce((s, p) => s + Math.log(p.p), 0) * 0.08;
        if (!best || score > best.score) best = { score: score, board: board, corners: q };
      }
      return best;
    }

    // ------------------------------------------------------------ piece network
    const rg = from(readerFile);
    const body = [];
    for (let i = 0; readerFile.has('body.' + i + '.0.weight') || readerFile.has('body.' + i + '.a.0.weight'); i += 1) {
      body.push(readerFile.has('body.' + i + '.a.0.weight') ? { res: block(rg, 'body.' + i) } : { conv: convolution(rg, 'body.' + i, 2, 1) });
    }
    const fc = layer(rg, 'fc');
    const D = fc.out;
    const HEADS = 6;
    const flatW = rg('flat.weight').data; const flatB = rg('flat.bias').data; const pos = rg('pos').data;
    const solo = layer(rg, 'solo'); const out = layer(rg, 'out');
    const layers = [];
    for (let i = 0; readerFile.has('mix.layers.' + i + '.linear1.weight'); i += 1) {
      const n = 'mix.layers.' + i + '.';
      const q = rg(n + 'self_attn.in_proj_weight');
      layers.push({
        qkv: { w: store(q.data), b: store(rg(n + 'self_attn.in_proj_bias').data), out: q.shape[0], inputs: q.shape[1] },
        proj: layer(rg, n + 'self_attn.out_proj'), one: layer(rg, n + 'linear1'), two: layer(rg, n + 'linear2'),
        n1: [rg(n + 'norm1.weight').data, rg(n + 'norm1.bias').data], n2: [rg(n + 'norm2.weight').data, rg(n + 'norm2.bias').data]
      });
    }
    const vin = alloc(Math.max(fc.inputs, D * 2)); const vout = alloc(D * 3);
    const run = (l, x) => { view(vin).set(x); kernels.linear(l.w.at, l.b.at, vin.at, vout.at, l.out, l.inputs); return view(vout).slice(0, l.out); };
    const normalise = (x, [g, b]) => {
      let mean = 0; for (let i = 0; i < D; i += 1) mean += x[i]; mean /= D;
      let v = 0; for (let i = 0; i < D; i += 1) v += (x[i] - mean) * (x[i] - mean);
      const f = 1 / Math.sqrt(v / D + 1e-5);
      return x.map((a, i) => (a - mean) * f * g[i] + b[i]);
    };
    const relu = (x) => { for (let i = 0; i < x.length; i += 1) if (x[i] < 0) x[i] = 0; return x; };

    /* squares: 64 arrays of 3 x 72 x 48, normalised -> 64 arrays of 13 chances */
    function classify(squares, flatness) {
      const alone = [];
      let tokens = squares.map((pixels, s) => {
        view(maps[0]).set(pixels);
        let x = { at: maps[0].at, c: 3, h: H, w: W };
        let next = 1;
        body.forEach((l) => {
          if (l.conv) { x = conv(l.conv, x, maps[next]); next = next === 1 ? 0 : 1; } else residual(l.res, x, maps[next], maps[2]);
        });
        const e = relu(run(fc, new Float32Array(memory.buffer, x.at, fc.inputs).slice()));
        alone.push(run(solo, e));
        return e.map((v, i) => v + pos[s * D + i] + flatW[i] * flatness + flatB[i]);
      });
      const h = D / HEADS;
      layers.forEach((l) => {
        const qkv = tokens.map((t) => run(l.qkv, normalise(t, l.n1)));
        tokens = tokens.map((t, i) => {
          const mixed = new Float32Array(D);
          for (let k = 0; k < HEADS; k += 1) {
            const score = new Float32Array(64);
            let max = -Infinity;
            for (let j = 0; j < 64; j += 1) {
              let sum = 0;
              for (let a = k * h; a < (k + 1) * h; a += 1) sum += qkv[i][a] * qkv[j][D + a];
              score[j] = sum / Math.sqrt(h);
              if (score[j] > max) max = score[j];
            }
            let total = 0;
            for (let j = 0; j < 64; j += 1) { score[j] = Math.exp(score[j] - max); total += score[j]; }
            for (let j = 0; j < 64; j += 1) { const f = score[j] / total; for (let a = k * h; a < (k + 1) * h; a += 1) mixed[a] += f * qkv[j][2 * D + a]; }
          }
          const p = run(l.proj, mixed);
          return t.map((v, a) => v + p[a]);
        });
        tokens = tokens.map((t) => { const p = run(l.two, relu(run(l.one, normalise(t, l.n2)))); return t.map((v, a) => v + p[a]); });
      });
      return tokens.map((t, s) => {
        const l = run(out, t).map((v, i) => v + alone[s][i]);
        const max = Math.max(...l);
        const e = Array.from(l, (v) => Math.exp(v - max));
        const sum = e.reduce((a, b) => a + b, 0);
        return e.map((v) => v / sum);
      });
    }

    // ------------------------------------------------------------ pictures
    /* Smaller copy as RGB floats; every new pixel is the average of the area it covers */
    function shrink(image, f) {
      const w = Math.max(1, Math.round(image.width * f)); const h = Math.max(1, Math.round(image.height * f));
      const parts = (n, m, step) => Array.from({ length: n }, (_, i) => {
        const a = i * step; const b = Math.min(m, (i + 1) * step); const list = [];
        for (let j = Math.floor(a); j < Math.ceil(b - 1e-6) && j < m; j += 1) list.push([j, Math.min(b, j + 1) - Math.max(a, j)]);
        const sum = list.reduce((s, q) => s + q[1], 0);
        return list.map(([j, v]) => [j, v / sum]);
      });
      const xs = parts(w, image.width, 1 / f); const ys = parts(h, image.height, 1 / f);
      const data = new Float32Array(w * h * 3);
      const line = new Float32Array(w * 3);
      ys.forEach((rows, y) => rows.forEach(([j, fy]) => {
        line.fill(0);
        for (let x = 0; x < w; x += 1) for (const [i, fx] of xs[x]) { const p = (j * image.width + i) * 4; line[x * 3] += image.data[p] * fx; line[x * 3 + 1] += image.data[p + 1] * fx; line[x * 3 + 2] += image.data[p + 2] * fx; }
        for (let k = 0; k < w * 3; k += 1) data[y * w * 3 + k] += line[k] * fy;
      }));
      return { width: w, height: h, data: data };
    }
    const normal = (v) => (v / 255 - 0.45) / 0.25;

    /* Where board coordinates 0..8 are in the picture. corners: a1, h1, h8, a8 */
    function projection(corners) {
      const [p0, p1, p2, p3] = corners.map((p) => [p.x, p.y]); // the unit square's (0,0) (1,0) (1,1) (0,1)
      const dx1 = p1[0] - p2[0]; const dy1 = p1[1] - p2[1]; const dx2 = p3[0] - p2[0]; const dy2 = p3[1] - p2[1];
      const sx = p0[0] - p1[0] + p2[0] - p3[0]; const sy = p0[1] - p1[1] + p2[1] - p3[1];
      const det = dx1 * dy2 - dx2 * dy1;
      const g = (sx * dy2 - dx2 * sy) / det; const h = (dx1 * sy - sx * dy1) / det;
      const m = [p1[0] - p0[0] + g * p1[0], p3[0] - p0[0] + h * p3[0], p0[0], p1[1] - p0[1] + g * p1[1], p3[1] - p0[1] + h * p3[1], p0[1], g, h, 1];
      return (u, v) => {
        const a = u / 8; const b = v / 8; const w = m[6] * a + m[7] * b + 1;
        const x = (m[0] * a + m[1] * b + m[2]) / w; const y = (m[3] * a + m[4] * b + m[5]) / w;
        return { x: x, y: y, j: [(m[0] - x * m[6]) / w / 8, (m[1] - x * m[7]) / w / 8, (m[3] - y * m[6]) / w / 8, (m[4] - y * m[7]) / w / 8] };
      };
    }

    function findCorners(image) {
      const f = S / Math.max(image.width, image.height);
      const s = shrink(image, f);
      const dx = Math.floor((S - s.width) / 2); const dy = Math.floor((S - s.height) / 2);
      const x = new Float32Array(3 * S * S).fill(normal(110));
      for (let r = 0; r < s.height; r += 1) for (let q = 0; q < s.width; q += 1) for (let c = 0; c < 3; c += 1) x[(c * S + r + dy) * S + q + dx] = normal(s.data[(r * s.width + q) * 3 + c]);
      const grey = new Float32Array(S * S);
      for (let i = 0; i < S * S; i += 1) grey[i] = ((x[i] * 0.299 + x[S * S + i] * 0.587 + x[2 * S * S + i] * 0.114) * 0.25 + 0.45) * 255;
      const found = chooseCorners(peaks(cornerMap(x)), grey);
      if (!found) return null;
      return { corners: found.corners.map((p) => ({ x: (p.x - dx) / f, y: (p.y - dy) / f })), board: found.board };
    }

    /* 64 upright cutouts with the space above each square, where the piece stands */
    function cutouts(image, corners) {
      const at = projection(corners);
      const list = Array.from({ length: 64 }, (_, i) => {
        const p = at(i % 8 + 0.5, 7.5 - Math.floor(i / 8));
        const [a, b, c, d] = p.j;
        const t = a * a + b * b + c * c + d * d; const det = Math.abs(a * d - b * c);
        const big = Math.sqrt((t + Math.sqrt(Math.max(0, t * t - 4 * det * det))) / 2);
        return { x: p.x, y: p.y, k: big, flat: det / big / big };
      });
      const sorted = list.map((p) => p.k).sort((a, b) => a - b);
      let f = Math.min(1, 45 / ((sorted[31] + sorted[32]) / 2));
      if (f >= 0.8) f = 1;
      const s = shrink(image, f);
      const limit = (v, m) => Math.max(0, Math.min(m, v));
      const squares = list.map((p) => {
        const a = W / (1.7 * p.k * f); const tx = W / 2 - a * p.x * f; const ty = H * (1 - 0.6 / 2.55) - a * p.y * f;
        const x = new Float32Array(3 * H * W);
        for (let r = 0; r < H; r += 1) for (let q = 0; q < W; q += 1) {
          const u = (q - tx) / a; const v = (r - ty) / a;
          const x0 = Math.floor(u); const y0 = Math.floor(v); const fx = u - x0; const fy = v - y0;
          const l = limit(x0, s.width - 1); const m = limit(x0 + 1, s.width - 1); const n = limit(y0, s.height - 1) * s.width; const o = limit(y0 + 1, s.height - 1) * s.width;
          for (let c = 0; c < 3; c += 1) {
            x[(c * H + r) * W + q] = normal((s.data[(n + l) * 3 + c] * (1 - fx) + s.data[(n + m) * 3 + c] * fx) * (1 - fy) + (s.data[(o + l) * 3 + c] * (1 - fx) + s.data[(o + m) * 3 + c] * fx) * fy);
          }
        }
        return x;
      });
      return { squares: squares, flat: list.reduce((q, p) => q + p.flat, 0) / 64 };
    }

    /* corners in the order bottom left, bottom right, top right, top left of the picture */
    function read(image, corners) {
      const c = cutouts(image, corners);
      const chances = classify(c.squares, c.flat);
      const light = c.squares.map((x) => { // brightness of the middle of the square
        let sum = 0;
        for (let k = 0; k < 3; k += 1) for (let r = 53; r < 58; r += 1) for (let q = 21; q < 27; q += 1) sum += x[(k * H + r) * W + q];
        return sum / 90;
      });
      return root.settleBoard(chances, light);
    }
    return { findCorners: findCorners, read: read, classify: classify, cornerMap: cornerMap, cutouts: cutouts };
  }

  /* The board after a quarter turn to the left */
  const quarter = (list) => list.map((_, i) => list[(i % 8) * 8 + 7 - Math.floor(i / 8)]);

  /* chances: 64 x 13 as seen in the photo, light: brightness of each square -> the board from white's side */
  function settleBoard(chances, light) {
    const best = chances.map((c) => c.indexOf(Math.max(...c)));
    // Each side has exactly one king.
    [6, 12].forEach((king) => {
      const order = chances.map((c, i) => i).sort((a, b) => chances[b][king] - chances[a][king]);
      order.forEach((i, n) => {
        if (n === 0) { if (chances[i][king] > 0.02) best[i] = king; } else if (best[i] === king) best[i] = chances[i].map((v, k) => (k === king ? -1 : v)).reduce((a, v, k, all) => (v > all[a] ? k : a), 0);
      });
    });
    let cells = best.map((k) => CLASSES[k]);
    let sure = chances.map((c, i) => c[best[i]]);
    let bright = light.slice();
    let choice = null;
    for (let turn = 0; turn < 4; turn += 1) {
      const sum = [0, 0]; const n = [0, 0];
      cells.forEach((c, i) => { if (c === '.') { const dark = (Math.floor(i / 8) + i) % 2; sum[dark] += bright[i]; n[dark] += 1; } });
      const colours = n[0] && n[1] ? Math.sign(sum[0] / n[0] - sum[1] / n[1]) : 0; // a1 is a dark square
      const score = root.whiteBelow(cells) + colours * 4;
      if (!choice || score > choice.score) choice = { score: score, turn: turn, cells: cells, sure: sure };
      cells = quarter(cells); sure = quarter(sure); bright = quarter(bright);
    }
    return { cells: choice.cells, sure: choice.sure, turn: choice.turn, unsure: choice.sure.map((v, i) => (v < 0.9 ? i : -1)).filter((i) => i >= 0) };
  }

  root.createPhotoReader = createPhotoReader;
  root.settleBoard = settleBoard;
  root.quarterTurn = quarter;
})(typeof self !== 'undefined' ? self : globalThis);
