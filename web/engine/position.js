/* Checks a board that was read from a picture and turns it into a position.
 * A board is 64 letters, a8 first: PNBRQK white, pnbrqk black, '.' empty. */
/* global Chess */
(function () {
  'use strict';

  const FULL = { P: 8, N: 2, B: 2, R: 2, Q: 1, K: 1 };
  const SIDES = ['white', 'black'];
  const name = (i) => 'abcdefgh'[i % 8] + (8 - Math.floor(i / 8));
  const index = (sq) => (8 - Number(sq[1])) * 8 + sq.charCodeAt(0) - 97;
  const isWhite = (c) => c !== '.' && c === c.toUpperCase();

  /* Pieces on the board, dead pieces and what cannot be right, per side. */
  function count(board) {
    const out = { problems: [] };
    SIDES.forEach((side) => {
      const on = { P: 0, N: 0, B: 0, R: 0, Q: 0, K: 0 };
      board.forEach((c) => { if (c !== '.' && isWhite(c) === (side === 'white')) on[c.toUpperCase()] += 1; });
      const total = Object.values(on).reduce((a, b) => a + b, 0);
      const dead = {};
      let promoted = 0;
      Object.keys(FULL).forEach((t) => {
        dead[t] = Math.max(0, FULL[t] - on[t]);
        if (t !== 'P' && t !== 'K') promoted += Math.max(0, on[t] - FULL[t]);
      });
      if (on.K !== 1) out.problems.push(side + ' has ' + on.K + ' kings, it must be 1');
      if (on.P > 8) out.problems.push(side + ' has ' + on.P + ' pawns, the most is 8');
      if (total > 16) out.problems.push(side + ' has ' + total + ' pieces, the most is 16');
      if (promoted > 8 - Math.min(8, on.P)) out.problems.push(side + ' has too many pieces for its ' + on.P + ' pawns');
      dead.P = Math.max(0, dead.P - promoted); // these pawns became other pieces, they did not die
      out[side] = { on: on, total: total, dead: dead, promoted: promoted, deadTotal: Object.values(dead).reduce((a, b) => a + b, 0) };
    });
    board.forEach((c, i) => {
      if (c.toUpperCase() === 'P' && (i < 8 || i >= 56)) out.problems.push('a pawn cannot stand on ' + name(i));
    });
    return out;
  }

  function toFen(board, turn, castling, ep) {
    const rows = [];
    for (let r = 0; r < 8; r += 1) rows.push(board.slice(r * 8, r * 8 + 8).join('').replace(/\.+/g, (e) => e.length));
    return rows.join('/') + ' ' + (turn === 'white' ? 'w' : 'b') + ' ' + (castling || '-') + ' ' + (ep || '-') + ' 0 1';
  }

  /* Castling is possible as far as the picture can tell: king and rook at home. */
  function castlingOf(board) {
    const at = (sq, c) => board[index(sq)] === c;
    return (at('e1', 'K') && at('h1', 'R') ? 'K' : '') + (at('e1', 'K') && at('a1', 'R') ? 'Q' : '') +
      (at('e8', 'k') && at('h8', 'r') ? 'k' : '') + (at('e8', 'k') && at('a8', 'r') ? 'q' : '');
  }

  function inCheck(board, side) {
    const chess = new Chess();
    return chess.load(toFen(board, side, '-', '-')) && chess.in_check();
  }

  /* Quick test of the direction only; blocked lines are found by chess.js. */
  function reaches(piece, from, to) {
    const x = Math.abs((from % 8) - (to % 8));
    const y = Math.abs(Math.floor(from / 8) - Math.floor(to / 8));
    switch (piece.toUpperCase()) {
      case 'N': return x * y === 2;
      case 'K': return x <= 1 && y <= 1;
      case 'P': return x <= 1 && y >= 1 && y <= 2;
      case 'B': return x === y;
      case 'R': return x === 0 || y === 0;
      default: return x === y || x === 0 || y === 0;
    }
  }

  /* All moves that could have led to this board: [{ from, to, captured, promoted }]. */
  function lastMoves(board, turn) {
    const mover = turn === 'white' ? 'black' : 'white';
    const own = (c) => c !== '.' && isWhite(c) === (mover === 'white');
    const dead = count(board)[turn].dead;
    const spare = ['.'].concat(Object.keys(dead).filter((t) => dead[t] > 0).map((t) => (turn === 'white' ? t : t.toLowerCase())));
    const moves = [];
    board.forEach((piece, to) => {
      if (!own(piece)) return;
      board.forEach((empty, from) => {
        if (empty !== '.' || from === to) return;
        if (!reaches(piece, from, to)) return;
        // No capture is tried first: it is the most common.
        const found = spare.find((captured) => {
          if (captured.toUpperCase() === 'P' && (to < 8 || to >= 56)) return false;
          if (piece.toUpperCase() === 'P' && (from < 8 || from >= 56)) return false;
          const before = board.slice();
          before[from] = piece;
          before[to] = captured;
          const chess = new Chess();
          return chess.load(toFen(before, mover, '-', '-')) && !inCheck(before, turn) &&
            chess.moves({ square: name(from), verbose: true }).some((m) => m.to === name(to) && !m.promotion);
        });
        if (found) moves.push({ from: name(from), to: name(to), captured: found });
      });
    });
    // Castling moves two pieces, so it is checked by itself.
    [['e', 'g', 'h', 'f'], ['e', 'c', 'a', 'd']].forEach(([kf, kt, rf, rt]) => {
      const rank = mover === 'white' ? '1' : '8';
      const [king, rook] = mover === 'white' ? ['K', 'R'] : ['k', 'r'];
      const at = (f) => board[index(f + rank)];
      if (at(kt) === king && at(rt) === rook && at(kf) === '.' && at(rf) === '.') {
        moves.push({ from: kf + rank, to: kt + rank, captured: '.', castle: [rf + rank, rt + rank] });
      }
    });
    return moves;
  }

  /* { board, turn, last_move: 'e2e4' or '' } -> { fen, previous, problems } */
  function build(input) {
    const board = Array.from(input.board || []);
    const turn = input.turn === 'black' ? 'black' : 'white';
    const other = turn === 'white' ? 'black' : 'white';
    if (board.length !== 64 || board.some((c) => !'.PNBRQKpnbrqk'.includes(c))) return { problems: ['the board is not complete'] };
    const problems = count(board).problems;
    if (problems.length) return { problems: problems };
    if (inCheck(board, other)) return { problems: [other + ' is in check, so it must be ' + other + "'s turn"] };
    let ep = '-';
    let previous = null;
    if (input.last_move) {
      const move = lastMoves(board, turn).find((m) => m.from + m.to === input.last_move);
      if (!move) return { problems: ['the last move ' + input.last_move + ' does not fit this board'] };
      const before = board.slice();
      const from = index(move.from);
      const to = index(move.to);
      before[from] = board[to];
      before[to] = move.captured;
      if (move.castle) { before[index(move.castle[0])] = before[index(move.castle[1])]; before[index(move.castle[1])] = '.'; }
      if (board[to].toUpperCase() === 'P' && Math.abs(from - to) === 16) ep = name((from + to) / 2);
      previous = toFen(before, other, castlingOf(before), '-');
    }
    const fen = toFen(board, turn, castlingOf(board), ep);
    if (!new Chess().load(fen)) return { problems: ['this board is not possible'] };
    return { fen: fen, previous: previous, problems: [] };
  }

  window.ChessPosition = { count: count, build: build, lastMoves: lastMoves, name: name };
})();
