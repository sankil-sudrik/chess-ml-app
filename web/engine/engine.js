/* Runs SequenceOutcomeModel (GRU over 8 boards + optional spatial branch).
 * Same maths as src/models/sequence_outcome.py in chess-ml-prediction, without
 * PyTorch. Convolutions and matrix products run in kernels.wasm. */
(function (root) {
  'use strict';

  const WINDOW_LEN = 8;
  const NUM_MOVES = 4192;
  const PIECES = 'PNBRQKpnbrqk';
  const PROMOTIONS = 'qnbr';
  const BN_EPS = 1e-5;

  function fail(message) { throw new Error(message); }

  /* 'e7e8q' -> action id, same numbering as encode_move() in Python. */
  function encodeMove(uci) {
    const from = (uci.charCodeAt(1) - 49) * 8 + uci.charCodeAt(0) - 97;
    const to = (uci.charCodeAt(3) - 49) * 8 + uci.charCodeAt(2) - 97;
    if (uci.length === 4) return from * 64 + to;
    const step = (to & 7) - (from & 7);
    const direction = step === 0 ? 0 : step === -1 ? 1 : 2;
    return 4096 + PROMOTIONS.indexOf(uci[4]) * 24 + (from & 7) * 3 + direction;
  }

  /* FEN -> 18 planes of 8x8, row 0 = rank 8. Writes into `out`. */
  function encodeBoard(fen, out) {
    const part = fen.split(' ');
    out.fill(0);
    let sq = 0;
    for (const c of part[0]) {
      if (c === '/') continue;
      if (c >= '1' && c <= '8') { sq += Number(c); continue; }
      out[PIECES.indexOf(c) * 64 + sq] = 1;
      sq += 1;
    }
    const plane = (n, on) => { if (on) out.fill(1, n * 64, n * 64 + 64); };
    plane(12, part[1] === 'w');
    plane(13, part[2].includes('K'));
    plane(14, part[2].includes('Q'));
    plane(15, part[2].includes('k'));
    plane(16, part[2].includes('q'));
    if (part[3] !== '-') out[17 * 64 + (8 - Number(part[3][1])) * 8 + part[3].charCodeAt(0) - 97] = 1;
  }

  function softmax(values) {
    let max = -Infinity;
    for (const v of values) if (v > max) max = v;
    const e = Array.from(values, (v) => Math.exp(v - max));
    const sum = e.reduce((a, b) => a + b, 0);
    return e.map((v) => v / sum);
  }

  // Model settings that matter here. Training-only keys in config.json are ignored.
  function readConfig(config) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) fail('config.json must contain a JSON object');
    if (config.model !== undefined && config.model !== 'SequenceOutcomeModel') {
      fail('config model must be SequenceOutcomeModel, got ' + config.model);
    }
    if (config.window_len !== undefined && config.window_len !== WINDOW_LEN) fail('config window_len must be 8');
    if (config.num_move_actions !== undefined && config.num_move_actions !== NUM_MOVES) fail('config num_move_actions must be 4192');
    const pick = (key, fallback) => {
      const v = config[key] === undefined ? fallback : config[key];
      if (typeof v !== 'number' || !(v > 0)) fail('config key ' + key + ' must be a positive number');
      return v;
    };
    return {
      embed: pick('embed_dim', 64),
      hidden: pick('gru_hidden', 128),
      mlp: pick('mlp_hidden', 64),
      ratingScale: pick('rating_scale', 1000),
      spatial: config.spatial_branch === true,
      channels: pick('spatial_channels', 32),
      blocks: config.spatial_blocks === 0 ? 0 : pick('spatial_blocks', 3)
    };
  }

  /* tensors: result of readCheckpoint(); wasm: compiled WebAssembly.Module */
  function createModel(tensors, config, wasm) {
    const cfg = readConfig(config);
    const kernels = new WebAssembly.Instance(wasm, {}).exports;
    const memory = kernels.memory;
    let heap = (kernels.__heap_base.value + 15) & ~15;
    const unused = new Set(tensors.keys());

    // All buffers live in WebAssembly memory. Reserve first, then create views.
    function alloc(count) {
      const at = heap;
      heap = (heap + count * 4 + 15) & ~15;
      const missing = heap - memory.buffer.byteLength;
      if (missing > 0) memory.grow(Math.ceil(missing / 65536));
      return { at: at, n: count };
    }
    const view = (buf) => new Float32Array(memory.buffer, buf.at, buf.n);

    function tensor(name, shape) {
      const t = tensors.get(name);
      if (!t) fail('state dict does not match the model: missing ' + name);
      if (t.shape.length !== shape.length || shape.some((n, i) => n !== t.shape[i])) {
        fail('state dict does not match the model: ' + name + ' is [' + t.shape + '], expected [' + shape + ']');
      }
      for (const v of t.data) if (!Number.isFinite(v)) fail('checkpoint has a non-finite value in ' + name);
      unused.delete(name);
      return t.data;
    }
    function store(data) { const buf = alloc(data.length); view(buf).set(data); return buf; }
    function layer(name, shape) {
      return { w: store(tensor(name + '.weight', shape)), b: store(tensor(name + '.bias', [shape[0]])) };
    }
    // Batch normalisation is merged into the convolution before it.
    function convNorm(conv, norm, out, inputs) {
      const w = tensor(conv + '.weight', [out, inputs, 3, 3]).slice();
      const gamma = tensor(norm + '.weight', [out]);
      const beta = tensor(norm + '.bias', [out]);
      const mean = tensor(norm + '.running_mean', [out]);
      const variance = tensor(norm + '.running_var', [out]);
      const b = new Float32Array(out);
      const per = inputs * 9;
      for (let o = 0; o < out; o += 1) {
        const g = gamma[o] / Math.sqrt(variance[o] + BN_EPS);
        for (let i = o * per; i < (o + 1) * per; i += 1) w[i] *= g;
        b[o] = beta[o] - mean[o] * g;
      }
      return { w: store(w), b: store(b), out: out, inputs: inputs };
    }

    const H = cfg.hidden;
    const G = cfg.embed + 2;
    const stem = convNorm('stem.0', 'stem.1', cfg.embed, 18);
    const gruX = { w: store(tensor('gru.weight_ih_l0', [3 * H, G])), b: store(tensor('gru.bias_ih_l0', [3 * H])) };
    const gruH = { w: store(tensor('gru.weight_hh_l0', [3 * H, H])), b: store(tensor('gru.bias_hh_l0', [3 * H])) };
    const head0 = layer('head.0', [cfg.mlp, H + 2]);
    const head3 = layer('head.3', [3, cfg.mlp]);
    const move0 = layer('move_head.0', [cfg.mlp, H + 2]);
    const move3 = layer('move_head.3', [NUM_MOVES, cfg.mlp]);

    let sp = null;
    if (cfg.spatial) {
      const C = cfg.channels;
      const dim = tensors.get('spatial.move_from.weight');
      const D = dim ? dim.shape[0] : 64;
      const conv1 = (name, out) => {
        const w = store(tensor(name + '.weight', [out, C, 1, 1]));
        return { w: w, b: store(tensor(name + '.bias', [out])), out: out };
      };
      sp = { C: C, D: D, input: convNorm('spatial.input.0', 'spatial.input.1', C, 39), blocks: [] };
      for (let i = 0; i < cfg.blocks; i += 1) {
        const at = 'spatial.blocks.' + i + '.';
        sp.blocks.push([convNorm(at + 'conv1', at + 'bn1', C, C), convNorm(at + 'conv2', at + 'bn2', C, C)]);
      }
      sp.outcome0 = conv1('spatial.outcome.0', 8);
      sp.outcome3 = layer('spatial.outcome.3', [128, 512]);
      sp.outcome6 = layer('spatial.outcome.6', [3, 128]);
      sp.from = conv1('spatial.move_from', D);
      sp.to = conv1('spatial.move_to', D);
      sp.promotion = conv1('spatial.promotion', 12);
      sp.planes = alloc(39 * 64);
      sp.x = alloc(C * 64);
      sp.y = alloc(C * 64);
      sp.z = alloc(C * 64);
      sp.squares = alloc(8 * 64);
      sp.h = alloc(128);
      sp.o = alloc(3);
      sp.q = alloc(D * 64);
      sp.k = alloc(D * 64);
      sp.p = alloc(12 * 64);
    }
    unused.delete('stem.1.num_batches_tracked');
    if (unused.size) fail('state dict does not match the model: unexpected ' + Array.from(unused).slice(0, 3).join(', '));

    const pad = alloc(100 * Math.max(39, cfg.channels, cfg.embed));
    const planes = alloc(18 * 64);
    const maps = alloc(cfg.embed * 64);
    const input = alloc(G);
    const hidden = alloc(H);
    const gx = alloc(3 * H);
    const gh = alloc(3 * H);
    const features = alloc(H + 2);
    const mlp = alloc(cfg.mlp);
    const outcome = alloc(3);
    const moves = alloc(NUM_MOVES);

    const conv3 = (l, from, to, relu) => kernels.conv3(from.at, l.w.at, l.b.at, to.at, pad.at, l.inputs, l.out, relu);
    const conv1 = (l, from, to) => kernels.conv1(from.at, l.w.at, l.b.at, to.at, sp.C, l.out);
    const linear = (l, from, to) => kernels.linear(l.w.at, l.b.at, from.at, to.at, to.n, from.n);
    const relu = (buf) => { const v = view(buf); for (let i = 0; i < v.length; i += 1) if (v[i] < 0) v[i] = 0; };

    // One board is part of up to 8 windows, so its embedding is kept.
    const embeddings = new Map();
    function embed(fen) {
      const known = embeddings.get(fen);
      if (known) return known;
      encodeBoard(fen, view(planes));
      conv3(stem, planes, maps, 1);
      const m = view(maps);
      const e = new Float32Array(cfg.embed);
      for (let c = 0; c < cfg.embed; c += 1) {
        let sum = 0;
        for (let s = c * 64; s < c * 64 + 64; s += 1) sum += m[s];
        e[c] = sum / 64;
      }
      if (embeddings.size > 1024) embeddings.clear();
      embeddings.set(fen, e);
      return e;
    }

    const sigmoid = (v) => 1 / (1 + Math.exp(-v));

    function runSpatial(fens, white, black, actions) {
      const x = view(sp.planes);
      encodeBoard(fens[WINDOW_LEN - 1], x.subarray(0, 18 * 64));
      encodeBoard(fens[WINDOW_LEN - 2], x.subarray(18 * 64, 36 * 64));
      const whiteToMove = fens[WINDOW_LEN - 1].split(' ')[1] === 'w';
      const mover = whiteToMove ? white : black;
      const other = whiteToMove ? black : white;
      x.fill((mover - 1500) / 500, 36 * 64, 37 * 64);
      x.fill((other - 1500) / 500, 37 * 64, 38 * 64);
      x.fill((mover - other) / 400, 38 * 64, 39 * 64);
      conv3(sp.input, sp.planes, sp.x, 1);
      for (const [a, b] of sp.blocks) {
        conv3(a, sp.x, sp.y, 1);
        conv3(b, sp.y, sp.z, 0);
        kernels.add_relu(sp.x.at, sp.z.at, sp.x.n);
      }
      conv1(sp.outcome0, sp.x, sp.squares); relu(sp.squares);
      linear(sp.outcome3, sp.squares, sp.h); relu(sp.h);
      linear(sp.outcome6, sp.h, sp.o);
      conv1(sp.from, sp.x, sp.q);
      conv1(sp.to, sp.x, sp.k);
      conv1(sp.promotion, sp.x, sp.p);
      const q = view(sp.q);
      const k = view(sp.k);
      const promo = view(sp.p);
      const scale = sp.D ** -0.5;
      // square 0 is a1 but plane row 0 is rank 8, hence ^ 56
      return {
        outcome: view(sp.o),
        moves: actions.map((id) => {
          if (id >= 4096) {
            const n = id - 4096;
            const channel = Math.floor(n / 24) * 3 + (n % 3);
            return promo[channel * 64 + (whiteToMove ? 8 : 48) + Math.floor((n % 24) / 3)];
          }
          const from = (id >> 6) ^ 56;
          const to = (id & 63) ^ 56;
          let sum = 0;
          for (let d = 0; d < sp.D; d += 1) sum += q[d * 64 + from] * k[d * 64 + to];
          return sum * scale;
        })
      };
    }

    /* fens: the last 8 positions, oldest first. actions: ids of the legal moves.
     * Returns raw scores (logits): outcome [black win, draw, white win] and one per action. */
    function logits(fens, white, black, actions) {
      if (fens.length !== WINDOW_LEN) fail('need 8 positions');
      const w = white / cfg.ratingScale;
      const b = black / cfg.ratingScale;
      view(hidden).fill(0);
      for (const fen of fens) {
        const e = embed(fen);
        const x = view(input);
        x.set(e); x[cfg.embed] = w; x[cfg.embed + 1] = b;
        linear(gruX, input, gx);
        linear(gruH, hidden, gh);
        const a = view(gx);
        const c = view(gh);
        const h = view(hidden);
        for (let i = 0; i < H; i += 1) {
          const reset = sigmoid(a[i] + c[i]);
          const update = sigmoid(a[H + i] + c[H + i]);
          const fresh = Math.tanh(a[2 * H + i] + reset * c[2 * H + i]);
          h[i] = (1 - update) * fresh + update * h[i];
        }
      }
      const f = view(features);
      f.set(view(hidden)); f[H] = w; f[H + 1] = b;
      linear(head0, features, mlp); relu(mlp); linear(head3, mlp, outcome);
      linear(move0, features, mlp); relu(mlp); linear(move3, mlp, moves);
      const result = { outcome: Array.from(view(outcome)), moves: actions.map((id) => view(moves)[id]) };
      if (sp) {
        const extra = runSpatial(fens, white, black, actions);
        result.outcome = result.outcome.map((v, i) => v + extra.outcome[i]);
        result.moves = result.moves.map((v, i) => v + extra.moves[i]);
      }
      if (![...result.outcome, ...result.moves].every(Number.isFinite)) fail('model returned non-finite values');
      return result;
    }

    /* legal: legal moves in UCI form. Move chances are shared between legal moves only. */
    function predict(fens, white, black, legal) {
      const raw = logits(fens, white, black, legal.map(encodeMove));
      const [blackWin, draw, whiteWin] = softmax(raw.outcome);
      return {
        outcome: { white_win: whiteWin, draw: draw, black_win: blackWin },
        moves: legal.length ? softmax(raw.moves) : []
      };
    }

    return { predict: predict, logits: logits };
  }

  root.ChessEngine = { createModel: createModel, encodeMove: encodeMove, encodeBoard: encodeBoard, WINDOW_LEN: WINDOW_LEN };
})(typeof self !== 'undefined' ? self : globalThis);
