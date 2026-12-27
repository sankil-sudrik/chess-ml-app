/* The app's local backend: game rules, saved game, models and predictions.
 * It answers the same requests the old Python server did, inside the page. */
/* global Chess */
(function () {
  'use strict';

  const WINDOW_LEN = 8;
  const MIN_ELO = 400;
  const MAX_ELO = 3000;
  const TOP_K = 10;
  const MAX_CACHE = 4096;
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const GAME_KEY = 'chess-predictor.game';
  const ACTIVE_KEY = 'chess-predictor.active-model';

  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  // ------------------------------------------------------------ storage
  function readStored(key) {
    try { return localStorage.getItem(key); } catch (_err) { return null; }
  }
  function writeStored(key, value) {
    try { localStorage.setItem(key, value); } catch (_err) { /* storage is full or off: keep playing */ }
  }

  // --------------------------------------------------------------- game
  function today() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function cleanName(value, fallback) {
    return Array.from(String(value === null || value === undefined ? '' : value).split(/\s+/).filter(Boolean).join(' '))
      .slice(0, 60).join('') || fallback;
  }
  function checkElo(value, label) {
    if (!Number.isInteger(value)) throw new ApiError(422, label + ' must be an integer');
    if (value < MIN_ELO || value > MAX_ELO) throw new ApiError(422, label + ' must be between ' + MIN_ELO + ' and ' + MAX_ELO);
    return value;
  }

  // What is known about one position: result, status text, check square.
  function describe(chess) {
    const fen = chess.fen();
    const white = chess.turn() === 'w';
    const check = chess.in_check();
    let result = '*';
    let line = check ? 'check' : '';
    let reason = '';
    if (chess.in_checkmate()) {
      result = white ? '0-1' : '1-0';
      line = white ? 'checkmate: black wins' : 'checkmate: white wins';
      reason = 'checkmate';
    } else {
      if (chess.in_stalemate()) reason = 'stalemate';
      else if (chess.insufficient_material()) reason = 'insufficient material';
      else if (chess.in_threefold_repetition()) reason = 'threefold repetition';
      else if (Number(fen.split(' ')[4]) >= 100) reason = 'fifty-move rule';
      if (reason) { result = '1/2-1/2'; line = 'draw: ' + reason; }
    }
    return { fen: fen, result: result, line: line, reason: reason, check: check, legal: null };
  }

  function legalMoves(position) {
    if (!position.legal) {
      position.legal = new Chess(position.fen).moves({ verbose: true })
        .map((m) => ({ uci: m.from + m.to + (m.promotion || ''), san: m.san }));
    }
    return position.legal;
  }

  function kingSquare(fen, color) {
    const king = color === 'white' ? 'K' : 'k';
    let sq = 0;
    for (const c of fen.split(' ')[0]) {
      if (c === '/') continue;
      if (c === king) return 'abcdefgh'[sq % 8] + (8 - Math.floor(sq / 8));
      sq += c >= '1' && c <= '8' ? Number(c) : 1;
    }
    return null;
  }

  const game = {
    names: { white: 'White', black: 'Black' },
    elo: { white: 1500, black: 1500 },
    date: today(),
    startFen: START_FEN,
    before: [], // positions assumed before the start; only for a board read from a picture
    chess: new Chess(),
    moves: [],
    positions: []
  };
  game.positions.push(describe(game.chess));

  function checkPly(ply) {
    if (!Number.isInteger(ply) || ply < 0 || ply > game.moves.length) {
      throw new ApiError(422, 'ply ' + ply + ' is out of range (0..' + game.moves.length + ')');
    }
    return ply;
  }
  function turnAt(ply) { return game.positions[ply].fen.split(' ')[1] === 'w' ? 'white' : 'black'; }
  function moveNumberAt(ply) { return Number(game.positions[ply].fen.split(' ')[5]); }

  function push(uci) {
    const color = game.chess.turn() === 'w' ? 'white' : 'black';
    const number = moveNumberAt(game.moves.length);
    const move = game.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    if (!move) throw new ApiError(422, 'illegal move: ' + uci);
    const record = {
      ply: game.moves.length + 1, move_number: number, color: color, san: move.san,
      uci: move.from + move.to + (move.promotion || ''), from: move.from, to: move.to, promotion: move.promotion || null
    };
    game.moves.push(record);
    game.positions.push(describe(game.chess));
    return record;
  }
  function pop() {
    game.chess.undo();
    game.positions.pop();
    return game.moves.pop();
  }
  function resetBoard(startFen, before) {
    game.startFen = startFen || START_FEN;
    game.before = before || [];
    game.chess = new Chess(game.startFen);
    game.moves = [];
    game.positions = [describe(game.chess)];
    game.date = today();
  }
  function saveCurrent() {
    writeStored(GAME_KEY, JSON.stringify({
      version: 1, start_fen: game.startFen, before: game.before, players: game.names, elo: game.elo, date: game.date,
      moves: game.moves.map((m) => ({ uci: m.uci, san: m.san }))
    }));
  }
  function restore() {
    const saved = readStored(GAME_KEY);
    if (!saved) return;
    try {
      const data = JSON.parse(saved);
      game.names = { white: cleanName(data.players.white, 'White'), black: cleanName(data.players.black, 'Black') };
      game.elo = { white: checkElo(data.elo.white, 'saved elo'), black: checkElo(data.elo.black, 'saved elo') };
      if (data.start_fen && data.start_fen !== START_FEN) resetBoard(data.start_fen, data.before);
      data.moves.forEach((m) => push(m.uci));
      game.date = data.date || game.date;
    } catch (_err) {
      resetBoard(); // a damaged save starts a new game
    }
  }
  function applySettings(body) {
    const elo = {};
    ['white', 'black'].forEach((color) => {
      const value = body[color + '_elo'];
      if (value !== undefined && value !== null) elo[color] = checkElo(value, color + '_elo');
    });
    Object.assign(game.elo, elo);
    if (body.white_name !== undefined) game.names.white = cleanName(body.white_name, 'White');
    if (body.black_name !== undefined) game.names.black = cleanName(body.black_name, 'Black');
  }

  function toPgn() {
    const result = game.positions[game.moves.length].result;
    const tag = (name, value) => '[' + name + ' "' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]';
    const head = [
      tag('Event', 'Local game'), tag('Site', 'chess predictor'), tag('Date', game.date.replace(/-/g, '.')), tag('Round', '-'),
      tag('White', game.names.white), tag('Black', game.names.black), tag('Result', result),
      tag('WhiteElo', game.elo.white), tag('BlackElo', game.elo.black)
    ];
    if (game.startFen !== START_FEN) head.push(tag('SetUp', '1'), tag('FEN', game.startFen));
    const words = [];
    game.moves.forEach((m, i) => {
      if (m.color === 'white') words.push(m.move_number + '.');
      else if (i === 0) words.push(m.move_number + '...');
      words.push(m.san);
    });
    words.push(result);
    const lines = [''];
    words.forEach((word) => {
      const last = lines.length - 1;
      if (lines[last] && lines[last].length + word.length + 1 > 80) lines.push(word);
      else lines[last] += (lines[last] ? ' ' : '') + word;
    });
    return head.join('\n') + '\n\n' + lines.join('\n') + '\n';
  }

  // ------------------------------------------------------------- models
  // Built-in models are files of the app; added ones are kept in IndexedDB.
  let db = null;
  function openDb() {
    if (!db) {
      db = new Promise((resolve, reject) => {
        const request = indexedDB.open('chess-predictor', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('models', { keyPath: 'model_id' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      db.catch(() => { db = null; });
    }
    return db;
  }
  async function store(mode, run) {
    const database = await openDb();
    return new Promise((resolve, reject) => {
      const tx = database.transaction('models', mode);
      const request = run(tx.objectStore('models'));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error || request.error);
    });
  }

  const models = new Map(); // model_id -> { manifest, metrics, builtin }
  let activeId = null;

  async function readJson(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error('missing file: ' + path);
    return response.json();
  }

  async function loadModelList() {
    const index = await readJson('models/index.json');
    const read = (name) => Promise.all(index.models.map((id) => readJson('models/' + id + '/' + name + '.json')));
    const [manifests, metrics] = await Promise.all([read('manifest'), read('metrics')]);
    index.models.forEach((id, i) => models.set(id, { manifest: manifests[i], metrics: metrics[i], builtin: true }));
    try {
      // Only the descriptions are kept in memory, not the weights.
      (await store('readonly', (s) => s.getAll())).forEach((m) => {
        models.set(m.model_id, { manifest: m.manifest, metrics: m.metrics, builtin: false });
      });
    } catch (_err) { /* no storage: only the built-in models are available */ }
    const saved = readStored(ACTIVE_KEY);
    activeId = models.has(saved) ? saved : index.default;
  }

  function number(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }

  function modelInfo(id) {
    const { manifest, metrics, builtin } = models.get(id);
    const m = metrics || {};
    const loss = number(m.val_combined_loss);
    const share = number(m.move_top1_accuracy);
    return {
      model_id: id, name: manifest.name, uploaded_at: manifest.uploaded_at, is_active: id === activeId, builtin: builtin,
      has_metrics: Boolean(metrics),
      metrics: metrics ? {
        validation_accuracy: number(m.accuracy),
        combined_loss: loss === null ? number(m.combined_loss) : loss,
        // Early runs stored a count per batch here, not a share; those values are above 1.
        move_accuracy: number(manifest.move_top1_accuracy) || (share !== null && share <= 1 ? share : null)
      } : null,
      checkpoint_sha256: manifest.checkpoint_sha256, checkpoint_sha256_short: (manifest.checkpoint_sha256 || '').slice(0, 8),
      files: manifest.files
    };
  }
  function listModels() {
    return Array.from(models.keys()).map(modelInfo).sort((a, b) => (a.builtin !== b.builtin ? (a.builtin ? 1 : -1)
      : a.builtin ? 0 : b.uploaded_at.localeCompare(a.uploaded_at)));
  }
  function requireModel(id) {
    if (!models.has(id)) throw new ApiError(404, 'model not found: ' + id);
  }
  async function modelFiles(id) {
    if (!models.get(id).builtin) {
      const saved = await store('readonly', (s) => s.get(id));
      if (!saved) throw new Error('the model files are missing');
      return { checkpoint: await saved.checkpoint.arrayBuffer(), config: saved.config };
    }
    const [checkpoint, config] = await Promise.all([
      fetch('models/' + id + '/checkpoint.pt').then((r) => r.arrayBuffer()), readJson('models/' + id + '/config.json')
    ]);
    return { checkpoint: checkpoint, config: config };
  }

  // -------------------------------------------------------- predictions
  let worker = null;
  let nextCall = 1;
  const calls = new Map();
  function ask(action, args) {
    if (!worker) {
      worker = new Worker('engine/worker.js');
      worker.onmessage = ({ data }) => {
        const call = calls.get(data.id);
        calls.delete(data.id);
        if (data.error !== undefined) call.reject(new Error(data.error));
        else call.resolve(data.result);
      };
      worker.onerror = (event) => {
        calls.forEach((call) => call.reject(new Error(event.message || 'the model could not start')));
        calls.clear();
        worker = null;
        loaded.clear();
      };
    }
    return new Promise((resolve, reject) => {
      const id = nextCall;
      nextCall += 1;
      calls.set(id, { resolve: resolve, reject: reject });
      worker.postMessage({ id: id, action: action, args: args });
    });
  }

  // Two models stay in memory, so switching between them is instant.
  const loaded = new Map(); // model_id -> promise
  function ensureLoaded(id) {
    if (!loaded.has(id)) {
      const old = Array.from(loaded.keys()).find((k) => k !== activeId);
      if (loaded.size >= 2 && old) unload(old);
      const loading = modelFiles(id).then((files) => ask('load', Object.assign({ model: id }, files)));
      loaded.set(id, loading);
      loading.catch(() => { if (loaded.get(id) === loading) loaded.delete(id); });
    }
    return loaded.get(id);
  }
  function unload(id) {
    if (loaded.delete(id)) ask('unload', { model: id });
  }

  const cache = new Map();  // key -> result
  const errors = new Map(); // key -> message
  let wanted = [];          // jobs for what is on screen, most useful first
  let running = false;

  // The first move with a prediction: at once for a picture, else after 8 moves.
  function firstPly() { return game.before.length ? 0 : WINDOW_LEN; }

  function job(ply) {
    const end = game.before.length + ply + 1;
    const fens = game.before.concat(game.positions.map((p) => p.fen)).slice(end - WINDOW_LEN, end);
    const boards = fens.map((f) => f.split(' ').slice(0, 4).join(' '));
    return {
      key: [activeId, game.elo.white, game.elo.black].concat(boards).join('|'),
      model: activeId, fens: fens, white: game.elo.white, black: game.elo.black, position: game.positions[ply]
    };
  }
  async function compute(j) {
    const known = cache.get(j.key);
    if (known) return known;
    await ensureLoaded(j.model);
    const legal = legalMoves(j.position);
    const raw = await ask('predict', { model: j.model, fens: j.fens, white: j.white, black: j.black, legal: legal.map((m) => m.uci) });
    const result = {
      outcome: raw.outcome,
      top_moves: legal.map((m, i) => ({ uci: m.uci, san: m.san, probability: raw.moves[i] }))
        .sort((a, b) => b.probability - a.probability).slice(0, TOP_K)
    };
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(j.key, result);
    return result;
  }
  async function runWanted() {
    if (running) return;
    running = true;
    while (wanted.length) {
      const j = wanted.shift();
      if (cache.has(j.key) || errors.has(j.key)) continue;
      try { await compute(j); } catch (err) {
        if (j.model === activeId) errors.set(j.key, 'prediction failed: ' + err.message);
      }
    }
    running = false;
  }

  // -------------------------------------------------------------- state
  function gameState(ply) {
    const position = game.positions[ply];
    const last = ply ? game.moves[ply - 1] : null;
    return {
      fen: position.fen, start_fen: game.startFen, from_picture: game.before.length > 0, turn: turnAt(ply), ply: ply, live_ply: game.moves.length,
      viewing_history: ply < game.moves.length, move_number: moveNumberAt(ply),
      last_move: last ? { uci: last.uci, san: last.san, from: last.from, to: last.to } : null,
      moves: game.moves.map((m) => Object.assign({}, m)), check: position.check,
      check_square: position.check ? kingSquare(position.fen, turnAt(ply)) : null,
      game_over: position.result !== '*', result: position.result, result_reason: position.reason,
      status_line: position.line, date: game.date
    };
  }

  function getState(requested) {
    const live = game.moves.length;
    const ply = requested === undefined || requested === null ? live : checkPly(requested);
    const model = activeId ? { model_id: activeId, name: models.get(activeId).manifest.name } : null;
    const prediction = {
      history: ply < firstPly() ? ply : WINDOW_LEN, required: WINDOW_LEN, model_id: model && model.model_id,
      model_name: model && model.name, outcome: null, top_moves: [], message: ''
    };
    const points = [];
    let pending = 0;
    let failed = false;

    if (!model) {
      prediction.status = 'no_model';
    } else if (ply < firstPly()) {
      prediction.status = 'collecting';
      prediction.message = 'collecting history ' + ply + '/' + WINDOW_LEN;
    } else {
      const jobs = [];
      for (let p = firstPly(); p <= ply; p += 1) jobs.push(job(p));
      const current = jobs[jobs.length - 1];
      const done = cache.get(current.key);
      if (done) Object.assign(prediction, { status: 'ready', outcome: done.outcome, top_moves: done.top_moves });
      else if (errors.has(current.key)) Object.assign(prediction, { status: 'error', message: errors.get(current.key) });
      else prediction.status = 'pending';
      const open = [];
      jobs.forEach((j, i) => {
        const p = firstPly() + i;
        if (cache.has(j.key)) points.push({ ply: p, move_number: Math.ceil(p / 2), outcome: cache.get(j.key).outcome });
        else if (errors.has(j.key)) failed = true;
        else open.push(j);
      });
      pending = open.length;
      wanted = open.reverse(); // the position on screen first, then back through the game
      runWanted();
    }

    const status = !model ? 'no_model' : ply < firstPly() ? 'collecting' : failed ? 'error' : pending ? 'pending' : 'ready';
    const color = turnAt(ply);
    const player = (c) => ({ name: game.names[c], elo: game.elo[c], type: 'human', is_human: true });
    return {
      game: gameState(ply), ply: ply, live_ply: live, viewing_history: ply < live,
      turn: {
        color: color, move_number: moveNumberAt(ply), player_name: game.names[color], player_type: 'human',
        is_game_over: game.positions[ply].result !== '*'
      },
      players: { white: player('white'), black: player('black') }, elo: Object.assign({}, game.elo),
      active_model: model, prediction: prediction,
      chart: { status: status, points: points, pending: pending, model_id: model && model.model_id }, window_len: WINDOW_LEN
    };
  }

  // -------------------------------------------------------------- files
  /* Saves a text file where the person can find it and returns its place. */
  async function saveFile(name, text) {
    if (window.__TAURI__) {
      return window.__TAURI__.core.invoke('save_text', { name: name, text: text })
        .catch((err) => { throw new Error('the file could not be saved: ' + ((err && err.message) || err)); });
    }
    if (window.AndroidFiles) {
      const place = window.AndroidFiles.save(name, text);
      if (!place) throw new Error('the file could not be saved');
      return place;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return 'Downloads/' + name;
  }
  function stamp() {
    const d = new Date();
    const two = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds());
  }

  async function saveGame() {
    if (!game.moves.length) throw new ApiError(409, 'cannot save a game with no moves');
    const at = stamp();
    const position = game.positions[game.moves.length];
    const pgn = toPgn();
    const model = activeId ? { model_id: activeId, name: models.get(activeId).manifest.name } : null;
    const data = {
      version: 1, timestamp: at, saved_at: new Date().toISOString(), date: game.date, players: Object.assign({}, game.names),
      elo: Object.assign({}, game.elo), start_fen: game.startFen, result: position.result, status_line: position.line,
      pgn_file: at + '.pgn', json_file: at + '.json', prediction_model: model
    };
    const jobs = game.moves.map((m) => (model && m.ply >= firstPly() ? job(m.ply) : null));
    const moves = game.moves.map((m) => Object.assign({}, m, { fen: game.positions[m.ply].fen }));
    for (let i = 0; i < moves.length; i += 1) {
      if (!model) moves[i].predictions = { status: 'no_model', model_id: null };
      else if (!jobs[i]) moves[i].predictions = { status: 'collecting', history: i + 1, required: WINDOW_LEN, model_id: model.model_id };
      else {
        try {
          const r = await compute(jobs[i]);
          moves[i].predictions = { status: 'ready', model_id: model.model_id, outcome: r.outcome, top_moves: r.top_moves.slice(0, 5) };
        } catch (err) {
          moves[i].predictions = { status: 'error', model_id: model.model_id, message: err.message };
        }
      }
    }
    data.moves = moves;
    const place = await saveFile(at + '.pgn', pgn);
    await saveFile(at + '.json', JSON.stringify(data, null, 2) + '\n');
    return { timestamp: at, pgn_path: place };
  }

  // ----------------------------------------------------------- requests
  const routes = {
    'GET /api/state': (_body, query) => getState(query.has('ply') ? Number(query.get('ply')) : null),
    'POST /api/move': (body) => {
      const at = body.at_ply === undefined || body.at_ply === null ? game.moves.length : checkPly(body.at_ply);
      const uci = String(body.uci || '').trim().toLowerCase();
      if (!uci) throw new ApiError(422, 'illegal move: empty move');
      if (!legalMoves(game.positions[at]).some((m) => m.uci === uci)) throw new ApiError(422, 'illegal move: ' + uci);
      while (game.moves.length > at) pop();
      const played = push(uci);
      saveCurrent();
      return Object.assign(getState(), { played: [Object.assign({}, played)] });
    },
    'POST /api/undo': () => {
      if (!game.moves.length) throw new ApiError(409, 'nothing to undo');
      const undone = pop();
      saveCurrent();
      return Object.assign(getState(), { undone: undone });
    },
    'POST /api/new': (body) => { applySettings(body); resetBoard(); saveCurrent(); return getState(); },
    'POST /api/position': (body) => {
      const found = window.ChessPosition.build(body);
      if (found.problems.length) throw new ApiError(422, found.problems[0]);
      applySettings(body);
      // The model reads 8 boards. A picture shows one, or two when the last move is known.
      resetBoard(found.fen, new Array(WINDOW_LEN - 1).fill(found.previous || found.fen));
      saveCurrent();
      return getState();
    },
    'POST /api/settings': (body) => {
      if (body.ply !== undefined && body.ply !== null) checkPly(body.ply);
      applySettings(body);
      saveCurrent();
      return getState(body.ply);
    },
    'POST /api/save': saveGame,
    'POST /api/pgn': async () => ({ path: await saveFile('chess-game-' + stamp() + '.pgn', toPgn()) }),
    'GET /api/models': () => ({ models: listModels(), active_model_id: activeId })
  };

  async function modelRoute(method, id, action, ply) {
    requireModel(id);
    if (method === 'POST' && action === 'activate') {
      try {
        await ensureLoaded(id);
      } catch (err) {
        throw new ApiError(422, 'validation failed: ' + err.message);
      }
      activeId = id;
      errors.clear();
      writeStored(ACTIVE_KEY, id);
      return { model: modelInfo(id), active_model_id: activeId, state: getState(ply) };
    }
    if (method === 'DELETE' && !action) {
      if (models.get(id).builtin) throw new ApiError(409, 'built-in models cannot be deleted');
      if (id === activeId) throw new ApiError(409, 'cannot delete the active model; switch to another model first');
      await store('readwrite', (s) => s.delete(id));
      models.delete(id);
      unload(id);
      return { deleted: id, active_model_id: activeId, state: getState() };
    }
    throw new ApiError(404, 'not found');
  }

  let ready = null;
  function start() {
    if (!ready) {
      ready = loadModelList().then(restore);
      ready.catch(() => { ready = null; });
    }
    return ready;
  }

  /* path + { method, body } -> answer. Throws an error with .status. */
  async function request(path, options) {
    const method = (options && options.method) || 'GET';
    const url = new URL(path, 'http://app');
    const body = options && options.body ? JSON.parse(options.body) : {};
    await start();
    const route = routes[method + ' ' + url.pathname];
    if (route) return route(body, url.searchParams);
    const match = /^\/api\/models\/([^/]+)(?:\/([a-z]+))?$/.exec(url.pathname);
    if (match) return modelRoute(method, decodeURIComponent(match[1]), match[2], body.ply);
    throw new ApiError(404, 'not found');
  }

  /* Saves settings at once; used when the app is being closed. */
  function saveSettingsNow(patch) {
    applySettings(patch);
    saveCurrent();
  }

  async function sha256(buffer) {
    if (!window.crypto || !crypto.subtle) return '';
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
    return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /* files: { checkpoint, config, metrics? } as File objects. progress(0..100). */
  async function addModel(name, files, progress) {
    await start();
    const parse = async (file, label) => {
      let value;
      try { value = JSON.parse(await file.text()); } catch (_err) { throw new ApiError(422, 'validation failed: ' + label + ' is not valid JSON'); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(422, 'validation failed: ' + label + ' must contain a JSON object');
      return value;
    };
    const config = await parse(files.config, 'config.json');
    const metrics = files.metrics ? await parse(files.metrics, 'metrics.json') : null;
    progress(20);
    const checkpoint = await files.checkpoint.arrayBuffer();
    progress(50);
    try {
      await ask('validate', { checkpoint: checkpoint, config: config });
    } catch (err) {
      throw new ApiError(422, 'validation failed: ' + err.message);
    }
    progress(80);
    const sha = await sha256(checkpoint);
    const clean = cleanName(name, 'model');
    const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 36).replace(/^-+|-+$/g, '') || 'model';
    const base = slug + '-' + stamp() + (sha ? '-' + sha.slice(0, 8) : '');
    let id = base;
    for (let n = 2; models.has(id); n += 1) id = base + '-' + n;
    const manifest = {
      model_id: id, name: clean, uploaded_at: new Date().toISOString(), checkpoint_sha256: sha,
      files: Object.keys(files).filter((k) => files[k]).map((k) => ({ field: k, original_name: files[k].name, bytes: files[k].size }))
    };
    try {
      await store('readwrite', (s) => s.put({ model_id: id, manifest: manifest, metrics: metrics, config: config, checkpoint: new Blob([checkpoint]) }));
    } catch (err) {
      throw new ApiError(507, 'the model could not be stored: ' + ((err && err.message) || 'not enough space'));
    }
    models.set(id, { manifest: manifest, metrics: metrics, builtin: false });
    return modelInfo(id);
  }

  window.ChessBackend = { request: request, addModel: addModel, readBoard: (image, box) => ask('read', { image: image, box: box }),
    findCorners: (image) => ask('corners', { image: image }), readPhoto: (image, corners) => ask('photo', { image: image, corners: corners }), saveSettingsNow: saveSettingsNow };
})();
