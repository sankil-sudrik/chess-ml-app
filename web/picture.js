/* The "read picture" window: picture -> board -> your corrections -> analysis. */
/* global findBoard, ChessPosition, ChessBackend, ChessApp */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
  const PIECES = 'KQRBNPkqrbnp';
  let image = null;   // ImageData of the whole picture
  let bitmap = null;
  let box = null;     // { x, y, size } of the board in a screenshot
  let corners = null; // the board in a photo: bottom left, bottom right, top right, top left
  let kind = 'flat';  // or 'photo'
  let board = null;   // 64 letters, a8 first
  let unsure = [];
  let tool = '.';
  let drag = null;
  let reading = 0;

  const file = (c) => 'vendor/pieces/' + (c === c.toUpperCase() ? 'w' : 'b') + c.toUpperCase() + '.png';
  const describe = (c) => (c === '.' ? 'empty' : (c === c.toUpperCase() ? 'white ' : 'black ') + NAMES[c.toLowerCase()]);
  function picture(c) {
    const img = document.createElement('img');
    img.src = file(c);
    img.alt = '';
    return img;
  }
  function message(text, isError) {
    $('picture-message').textContent = text;
    $('picture-message').classList.toggle('error', Boolean(isError));
  }

  /* Board coordinates 0..8 -> the picture, seen in perspective */
  function boardPoint([p0, p1, p2, p3]) {
    const a = { x: p1.x - p2.x, y: p1.y - p2.y }; const b = { x: p3.x - p2.x, y: p3.y - p2.y };
    const s = { x: p0.x - p1.x + p2.x - p3.x, y: p0.y - p1.y + p2.y - p3.y };
    const det = a.x * b.y - b.x * a.y;
    const g = (s.x * b.y - b.x * s.y) / det; const h = (a.x * s.y - s.x * a.y) / det;
    return (u, v) => {
      const m = u / 8; const n = v / 8; const w = g * m + h * n + 1;
      const f = (k) => ((p1[k] - p0[k] + g * p1[k]) * m + (p3[k] - p0[k] + h * p3[k]) * n + p0[k]) / w;
      return { x: f('x'), y: f('y') };
    };
  }
  function setKind(value) {
    kind = value;
    $('picture-kind').value = value;
    $('picture-dialog').classList.toggle('is-photo', value === 'photo');
  }
  function middleCorners() {
    const x = image.width; const y = image.height;
    return [{ x: x * 0.15, y: y * 0.8 }, { x: x * 0.85, y: y * 0.8 }, { x: x * 0.75, y: y * 0.25 }, { x: x * 0.25, y: y * 0.25 }];
  }

  function drawPicture() {
    const canvas = $('picture-canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const c = canvas.getContext('2d');
    c.drawImage(bitmap, 0, 0);
    const unit = Math.max(image.width, image.height) / 400;
    c.strokeStyle = '#C2410C';
    c.lineWidth = 2 * unit;
    const q = kind === 'photo' ? corners : [[0, 1], [1, 1], [1, 0], [0, 0]].map(([a, b]) => ({ x: box.x + a * box.size, y: box.y + b * box.size }));
    const at = boardPoint(q);
    for (let i = 0; i <= 8; i += 1) {
      c.lineWidth = unit * (i % 8 ? 0.7 : 2);
      c.beginPath();
      [[i, 0, i, 8], [0, i, 8, i]].forEach(([a, b, d, e]) => { const s = at(a, b); const t = at(d, e); c.moveTo(s.x, s.y); c.lineTo(t.x, t.y); });
      c.stroke();
    }
    c.fillStyle = '#C2410C';
    (kind === 'photo' ? q : [q[3], q[1]]).forEach(({ x, y }) => {
      c.beginPath(); c.arc(x, y, 7 * unit, 0, 7); c.fill();
    });
  }

  function drawBoard() {
    const host = $('picture-board');
    const flipped = $('picture-side').value === 'black';
    if (!host.children.length) {
      for (let i = 0; i < 64; i += 1) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = (Math.floor(i / 8) + i) % 2 ? 'dark' : '';
        host.appendChild(b);
      }
    }
    Array.from(host.children).forEach((b, i) => {
      const at = flipped ? 63 - i : i;
      b.dataset.at = String(at);
      b.replaceChildren();
      if (board[at] !== '.') b.appendChild(picture(board[at]));
      b.classList.toggle('unsure', unsure.includes(at));
      b.setAttribute('aria-label', ChessPosition.name(at) + ', ' + describe(board[at]) + (unsure.includes(at) ? ', please check' : ''));
    });
  }

  function drawCount() {
    const found = ChessPosition.count(board);
    const host = $('picture-count');
    host.replaceChildren();
    ['white', 'black'].forEach((side) => {
      const s = found[side];
      const p = document.createElement('p');
      p.append(side + ': ' + s.total + ' on the board, ' + s.deadTotal + ' dead ');
      Object.keys(s.dead).forEach((t) => {
        for (let i = 0; i < s.dead[t]; i += 1) p.appendChild(picture(side === 'white' ? t : t.toLowerCase()));
      });
      if (s.promoted) p.append(' (' + s.promoted + ' promoted)');
      host.appendChild(p);
    });
    found.problems.forEach((text) => {
      const p = document.createElement('p');
      p.className = 'problem';
      p.textContent = text;
      host.appendChild(p);
    });
    if (unsure.length) {
      const p = document.createElement('p');
      p.textContent = 'please check the ' + unsure.length + ' marked square' + (unsure.length === 1 ? '' : 's') + '.';
      host.appendChild(p);
    }
    const ok = !found.problems.length;
    $('picture-start').disabled = !ok;
    const last = $('picture-last');
    const keep = last.value;
    last.replaceChildren(new Option("i don't know", ''));
    if (ok) {
      ChessPosition.lastMoves(board, $('picture-turn').value).forEach((m) => {
        const piece = board[(8 - Number(m.to[1])) * 8 + m.to.charCodeAt(0) - 97];
        last.appendChild(new Option(NAMES[piece.toLowerCase()] + ' ' + m.from + ' to ' + m.to, m.from + m.to));
      });
      if (Array.from(last.options).some((o) => o.value === keep)) last.value = keep;
    }
  }
  function refresh() { drawBoard(); drawCount(); }

  async function readPieces() {
    const id = reading += 1;
    if (kind === 'photo') {
      const seen = await ChessBackend.readPhoto(image, corners);
      if (id !== reading) return;
      $('picture-side').value = 'white';
      board = seen.cells;
      unsure = seen.unsure;
      refresh();
      return;
    }
    const result = await ChessBackend.readBoard(image, box);
    if (id !== reading) return;
    if ($('picture-side').dataset.touched !== 'yes') $('picture-side').value = result.bottom;
    const turned = $('picture-side').value === 'black';
    board = turned ? result.cells.slice().reverse() : result.cells;
    unsure = result.unsure.map((i) => (turned ? 63 - i : i));
    refresh();
  }

  async function open(source) {
    try {
      message('looking for the board');
      bitmap = await createImageBitmap(source);
      const f = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * f);
      canvas.height = Math.round(bitmap.height * f);
      const c = canvas.getContext('2d', { willReadFrequently: true });
      c.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      image = c.getImageData(0, 0, canvas.width, canvas.height);
      bitmap = canvas;
      let found = findBoard(image);
      const side = Math.min(image.width, image.height);
      box = found || { x: (image.width - side) / 2, y: (image.height - side) / 2, size: side };
      $('picture-work').hidden = true;
      $('picture-side').dataset.touched = '';
      $('picture-last').replaceChildren();
      corners = null;
      setKind(found ? 'flat' : 'photo');
      if (found) {
        await readPieces();
        // A photo from straight above can look like a screenshot, but its pieces do not.
        if (unsure.length > 16) { setKind('photo'); found = null; }
      }
      if (kind === 'photo') {
        message('looking for the board. this can take a few seconds');
        const seen = await ChessBackend.findCorners(image);
        corners = seen ? seen.corners : middleCorners();
        found = seen && seen.board > 0.6; // less than this: these four points do not hold a chess board
        drawPicture();
        await readPieces();
      }
      drawPicture();
      $('picture-work').hidden = false;
      message(found ? 'board found. compare it with your picture.' : 'no board found by itself. drag the corners onto the board.', !found);
    } catch (err) {
      message('this picture could not be read: ' + err.message, true);
    }
  }

  function point(event) {
    const canvas = $('picture-canvas');
    const r = canvas.getBoundingClientRect();
    const f = Math.min(r.width / canvas.width, r.height / canvas.height); // object-fit: contain
    return { x: (event.clientX - r.x - (r.width - canvas.width * f) / 2) / f, y: (event.clientY - r.y - (r.height - canvas.height * f) / 2) / f };
  }

  function bind() {
    [...PIECES, '.'].forEach((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.piece = c;
      b.setAttribute('aria-label', c === '.' ? 'empty square' : describe(c));
      b.setAttribute('aria-pressed', String(c === tool));
      if (c === '.') b.textContent = '✕'; else b.appendChild(picture(c));
      $('picture-palette').appendChild(b);
    });
    $('picture-palette').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      tool = b.dataset.piece;
      $('picture-palette').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    });
    $('picture-board').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const at = Number(b.dataset.at);
      board[at] = tool;
      unsure = unsure.filter((i) => i !== at);
      refresh();
    });
    $('picture-btn').addEventListener('click', () => {
      const elo = ChessApp.elo();
      $('picture-white-elo').value = elo.white;
      $('picture-black-elo').value = elo.black;
      $('picture-dialog').showModal();
    });
    $('picture-close').addEventListener('click', () => $('picture-dialog').close());
    ['picture-file', 'picture-camera'].forEach((id) => $(id).addEventListener('change', (e) => { if (e.target.files[0]) open(e.target.files[0]); }));
    document.addEventListener('paste', (e) => {
      const item = Array.from(e.clipboardData ? e.clipboardData.files : []).find((f) => f.type.startsWith('image/'));
      if (!item) return;
      e.preventDefault();
      if (!$('picture-dialog').open) $('picture-btn').click();
      open(item);
    });
    $('picture-side').addEventListener('change', () => {
      $('picture-side').dataset.touched = 'yes';
      board.reverse();
      unsure = unsure.map((i) => 63 - i);
      refresh();
    });
    $('picture-turn').addEventListener('change', drawCount);
    $('picture-rotate').addEventListener('click', () => {
      const from = board.map((_, i) => (i % 8) * 8 + 7 - Math.floor(i / 8)); // a quarter turn
      unsure = unsure.map((i) => from.indexOf(i));
      board = from.map((i) => board[i]);
      refresh();
    });
    $('picture-kind').addEventListener('change', async () => {
      try {
        setKind($('picture-kind').value);
        if (kind === 'photo' && !corners) corners = ((await ChessBackend.findCorners(image)) || { corners: middleCorners() }).corners;
        drawPicture();
        await readPieces();
      } catch (err) { message(err.message, true); }
    });

    const canvas = $('picture-canvas');
    canvas.addEventListener('pointerdown', (e) => {
      const p = point(e);
      if (kind === 'photo') {
        const far = corners.map((q) => Math.hypot(p.x - q.x, p.y - q.y));
        drag = { corner: far.indexOf(Math.min(...far)) };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      const first = Math.hypot(p.x - box.x, p.y - box.y) < Math.hypot(p.x - box.x - box.size, p.y - box.y - box.size);
      drag = first ? { x: box.x + box.size, y: box.y + box.size, sign: -1 } : { x: box.x, y: box.y, sign: 1 };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const p = point(e);
      if (kind === 'photo') {
        const next = corners.slice();
        next[drag.corner] = { x: Math.max(0, Math.min(image.width, p.x)), y: Math.max(0, Math.min(image.height, p.y)) };
        // The four corners must stay a real, not folded, shape.
        const ok = next.every((q, i) => {
          const a = next[(i + 1) % 4]; const b = next[(i + 2) % 4];
          return (a.x - q.x) * (b.y - a.y) - (a.y - q.y) * (b.x - a.x) < -200;
        });
        if (ok) { corners = next; drawPicture(); }
        return;
      }
      const size = Math.max(40, ((p.x - drag.x) + (p.y - drag.y)) / 2 * drag.sign);
      box = drag.sign > 0 ? { x: drag.x, y: drag.y, size: size } : { x: drag.x - size, y: drag.y - size, size: size };
      drawPicture();
    });
    const done = () => { if (drag) { drag = null; readPieces().catch((err) => message(err.message, true)); } };
    canvas.addEventListener('pointerup', done);
    canvas.addEventListener('pointercancel', done);

    $('picture-start').addEventListener('click', async () => {
      try {
        const data = await ChessBackend.request('/api/position', { method: 'POST', body: JSON.stringify({
          board: board.join(''), turn: $('picture-turn').value, last_move: $('picture-last').value,
          white_elo: Number($('picture-white-elo').value), black_elo: Number($('picture-black-elo').value)
        }) });
        $('picture-dialog').close();
        ChessApp.show(data);
        window.scrollTo(0, 0);
      } catch (err) {
        message(err.message, true);
        $('picture-message').scrollIntoView({ block: 'nearest' });
      }
    });
  }
  bind();
})();
