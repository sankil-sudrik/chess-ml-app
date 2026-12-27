/* Finds a chess board in a screenshot: a square with 8 x 8 cells in two colours.
 * No machine learning, only edges at equal distances and a checker test. */
(function (root) {
  'use strict';

  function shrink(image) {
    // By the short side, so that a board in a long page keeps its size.
    const f = Math.max(1, Math.min(image.width, image.height) / 400, Math.max(image.width, image.height) / 1600);
    const w = Math.floor(image.width / f);
    const h = Math.floor(image.height / f);
    const rgb = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y += 1) {
      const y0 = Math.floor(y * f); const y1 = Math.max(y0 + 1, Math.floor((y + 1) * f));
      for (let x = 0; x < w; x += 1) {
        const x0 = Math.floor(x * f); const x1 = Math.max(x0 + 1, Math.floor((x + 1) * f));
        let a = 0; let b = 0; let c = 0;
        for (let j = y0; j < y1; j += 1) for (let i = x0; i < x1; i += 1) {
          const p = (j * image.width + i) * 4;
          a += image.data[p]; b += image.data[p + 1]; c += image.data[p + 2];
        }
        const n = (y1 - y0) * (x1 - x0); const q = (y * w + x) * 3;
        rgb[q] = a / n; rgb[q + 1] = b / n; rgb[q + 2] = c / n;
      }
    }
    return { w: w, h: h, f: f, rgb: rgb };
  }

  /* How much the corners of the 64 cells look like two alternating colours (0..1). */
  function checker(img, x0, y0, cell) {
    const groups = [[], []];
    for (let r = 0; r < 8; r += 1) for (let c = 0; c < 8; c += 1) {
      const points = [];
      for (const [u, v] of [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]]) {
        const x = Math.round(x0 + (c + u) * cell); const y = Math.round(y0 + (r + v) * cell);
        if (x < 0 || y < 0 || x >= img.w || y >= img.h) return 0;
        const q = (y * img.w + x) * 3;
        points.push([img.rgb[q], img.rgb[q + 1], img.rgb[q + 2]]);
      }
      groups[(r + c) % 2].push([0, 1, 2].map((k) => { const v = points.map((p) => p[k]).sort((a, b) => a - b); return (v[1] + v[2]) / 2; }));
    }
    const middle = groups.map((g) => [0, 1, 2].map((k) => g.map((p) => p[k]).sort((a, b) => a - b)[16]));
    const far = (p, q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]);
    const gap = far(middle[0], middle[1]);
    if (gap < 24) return 0;
    let good = 0;
    groups.forEach((g, i) => g.forEach((p) => { if (far(p, middle[i]) < gap * 0.35) good += 1; }));
    return good / 64;
  }

  function findBoard(image) {
    const img = shrink(image);
    const { w, h, rgb } = img;
    const vertical = new Float32Array(w + 1);
    const horizontal = new Float32Array(h + 1);
    const step = (p, q) => Math.min(60, Math.abs(rgb[p] - rgb[q]) + Math.abs(rgb[p + 1] - rgb[q + 1]) + Math.abs(rgb[p + 2] - rgb[q + 2]));
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const p = (y * w + x) * 3;
      if (x) vertical[x] += step(p, p - 3);
      if (y) horizontal[y] += step(p, p - w * 3);
    }
    // Lines of one direction: 7 inner lines at equal distances.
    const smooth = (line) => line.map((v, i) => v + 0.6 * ((line[i - 1] || 0) + (line[i + 1] || 0)));
    const lines = [smooth(vertical), smooth(horizontal)];
    const best = [];
    const least = Math.max(10, Math.min(w, h) / 32);
    for (let cell = least; cell * 8 <= Math.min(w, h) + 1; cell += 0.25) {
      const tops = lines.map((line) => {
        const found = [];
        for (let o = 0; o + cell * 8 <= line.length; o += 1) {
          let low = Infinity; let sum = 0;
          for (let k = 1; k < 8; k += 1) { const v = line[Math.round(o + k * cell)]; sum += v; if (v < low) low = v; }
          found.push([low * 3 + sum / 7, o]);
        }
        return found.sort((a, b) => b[0] - a[0]).slice(0, 4);
      });
      for (const a of tops[0]) for (const b of tops[1]) best.push([(a[0] + b[0]) / Math.sqrt(cell), a[1], b[1], cell]);
    }
    best.sort((a, b) => b[0] - a[0]);
    let result = null;
    for (const [, x, y, cell] of best.slice(0, 1500)) {
      const score = checker(img, x, y, cell);
      if (score > 0.6 && (!result || score * cell > result.score * result.cell * 1.02 || (score > result.score + 0.1 && cell > result.cell * 0.9))) {
        result = { score: score, x: x, y: y, cell: cell };
      }
    }
    if (!result) return null;
    // A board covered at one side can be found one row or column off.
    for (let more = true; more;) {
      more = false;
      for (const [c, d] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const x = result.x + c * result.cell; const y = result.y + d * result.cell;
        const score = checker(img, x, y, result.cell);
        if (score > result.score) { result = { score: score, x: x, y: y, cell: result.cell }; more = true; }
      }
    }
    // Fine position on the strongest edges.
    let top = -1; let fine = result;
    for (let c = result.cell - 0.5; c <= result.cell + 0.5; c += 0.05) for (let dx = -2; dx <= 2; dx += 0.5) for (let dy = -2; dy <= 2; dy += 0.5) {
      const x = result.x + dx; const y = result.y + dy;
      let sum = 0;
      for (let k = 1; k < 8; k += 1) sum += (vertical[Math.round(x + k * c)] || 0) + (horizontal[Math.round(y + k * c)] || 0);
      if (sum > top) { top = sum; fine = { x: x, y: y, cell: c }; }
    }
    return { x: fine.x * img.f, y: fine.y * img.f, size: fine.cell * 8 * img.f, score: result.score };
  }

  root.findBoard = findBoard;
})(typeof self !== 'undefined' ? self : globalThis);
