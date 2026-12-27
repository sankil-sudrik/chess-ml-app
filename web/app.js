/* global jQuery, Chessboard, Chess */
(function () {
  'use strict';

  const WINDOW_LEN = 8;
  const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
  const PIECE_LETTERS = { q: 'Q', r: 'R', b: 'B', n: 'N' };
  const OUTCOMES = [
    { key: 'white_win', label: 'white win' },
    { key: 'draw', label: 'draw' },
    { key: 'black_win', label: 'black win' }
  ];
  const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const params = new URLSearchParams(window.location.search);
  const uiMode = params.get('ui') === 'classic' ? 'classic' : 'storybook';

  const app = {
    ready: false,
    connecting: false,
    connectedOnce: false,
    reconnectTimer: null,
    introDone: false,
    state: null,
    viewPly: null,
    epoch: 0,
    stateInFlight: false,
    stateDirty: false,
    pollTimer: null,
    board: null,
    localChess: null,
    renderedFen: null,
    orientation: 'white',
    selected: null,
    pressSelected: null,
    legalTargets: [],
    focusSquare: 'e2',
    boardKeyboardActive: false,
    recentDragAt: 0,
    busyMove: false,
    busySave: false,
    busyUpload: false,
    busyModelAction: false,
    settingsPayload: {},
    settingsTimer: null,
    models: [],
    deleteTarget: null,
    confirmResolver: null,
    promotionResolver: null,
    lastMovesSignature: null,
    lastMovesBuilt: false,
    lastChartSignature: null,
    lastTopMovesSignature: null,
    lastOutcomeSignature: null,
    lastSaveNote: '',
    fxToken: 0,
    fxTimers: [],
    fxAnimations: [],
    pendingFocusAfterMove: null
  };

  const $ = (id) => document.getElementById(id);

  // --------------------------------------------------------------- utilities
  function motionEnabled() {
    return uiMode === 'storybook' && !reducedMotionQuery.matches &&
      typeof Element.prototype.animate === 'function';
  }

  function anim(el, keyframes, options) {
    if (!el || !motionEnabled()) return null;
    try {
      const animation = el.animate(keyframes, options);
      if (options && options.id) app.fxAnimations.push(animation);
      return animation;
    } catch (_err) {
      return null;
    }
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function formatDateTime(iso) {
    if (!iso) return 'unknown time';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    try {
      return date.toLocaleString(undefined, {
        year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit'
      });
    } catch (_err) {
      return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
    }
  }

  function formatPct(value, digits) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '0.0%';
    return (number * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  }

  function announce(text) {
    const live = $('aria-live');
    live.textContent = '';
    window.setTimeout(() => { live.textContent = text; }, 20);
  }

  function apiFetch(path, options) {
    return window.ChessBackend.request(path, options);
  }

  // ------------------------------------------------------------------ toasts
  function showToast(message, type) {
    const host = $('toasts');
    while (host.children.length >= 4) host.firstElementChild.remove();
    const toast = make('div', 'toast' + (type === 'error' ? ' error' : ''), message);
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    host.appendChild(toast);
    anim(toast, [
      { opacity: 0, transform: 'translateX(90px) rotate(3deg) scale(0.92)' },
      { opacity: 1, transform: 'translateX(-5px) rotate(-1deg) scale(1.02)', offset: 0.65 },
      { opacity: 1, transform: 'translateX(0) rotate(0deg) scale(1)' }
    ], { duration: 380, easing: 'cubic-bezier(.2,.9,.25,1.15)' });
    window.setTimeout(() => {
      const out = anim(toast, [
        { opacity: 1, transform: 'translateX(0) scale(1)' },
        { opacity: 0, transform: 'translateX(80px) rotate(3deg) scale(0.94)' }
      ], { duration: 240, easing: 'ease-in' });
      if (out) {
        out.finished.then(() => toast.remove()).catch(() => toast.remove());
      } else {
        toast.remove();
      }
    }, 5000);
  }

  // --------------------------------------------------------- connecting note
  function showConnectNote(message, isError) {
    const note = $('connect-note');
    note.textContent = message;
    note.classList.toggle('error', Boolean(isError));
    note.hidden = false;
  }

  function hideConnectNote() {
    $('connect-note').hidden = true;
  }

  function scheduleReconnect() {
    if (app.reconnectTimer) return;
    app.reconnectTimer = window.setTimeout(() => {
      app.reconnectTimer = null;
      connectLoop();
    }, 2200);
  }

  async function connectLoop() {
    if (app.connecting) return;
    app.connecting = true;
    try {
      const data = await apiFetch('/api/state');
      app.connecting = false;
      app.connectedOnce = true;
      app.ready = true;
      if (app.reconnectTimer) { window.clearTimeout(app.reconnectTimer); app.reconnectTimer = null; }
      app.epoch += 1;
      app.viewPly = data.ply;
      app.state = data;
      app.ready = true;
      hideConnectNote();
      renderAll({ initial: !app.introDone });
      if (!app.introDone) {
        app.introDone = true;
        runIntroAnimation();
      }
    } catch (err) {
      app.connecting = false;
      app.ready = false;
      showConnectNote(err.message, true);
      scheduleReconnect();
    }
  }

  function handleSyncError(err) {
    if (err && err.status === 0) {
      app.ready = false;
      window.clearTimeout(app.pollTimer);
      showConnectNote(err.message, true);
      scheduleReconnect();
      return;
    }
    showToast(err && err.message ? err.message : 'request failed', 'error');
    if (err && err.status === 422 && app.state) {
      // Example: the history cursor is older than the server's game.
      app.viewPly = app.state.live_ply;
      syncState({ history: true });
    }
  }

  // ------------------------------------------------------------ state syncing
  async function syncState(opts) {
    const options = opts || {};
    if (!app.connectedOnce || !app.ready) return;
    if (app.stateInFlight) { app.stateDirty = true; return; }
    const requestedPly = app.viewPly;
    const epochAtStart = app.epoch;
    app.stateInFlight = true;
    try {
      const url = requestedPly === null ? '/api/state' : '/api/state?ply=' + encodeURIComponent(requestedPly);
      const data = await apiFetch(url);
      if (epochAtStart !== app.epoch) return;
      if (requestedPly !== null && app.viewPly !== requestedPly) { app.stateDirty = true; return; }
      if (app.viewPly !== null && data.ply !== app.viewPly) { app.stateDirty = true; return; }
      app.state = data;
      app.viewPly = data.ply;
      hideConnectNote();
      renderAll(options);
    } catch (err) {
      handleSyncError(err);
    } finally {
      app.stateInFlight = false;
      if (app.stateDirty) {
        app.stateDirty = false;
        syncState({ history: true });
      }
    }
  }

  function commitState(data, opts) {
    const options = opts || {};
    app.epoch += 1;
    if (app.reconnectTimer) { window.clearTimeout(app.reconnectTimer); app.reconnectTimer = null; }
    app.connectedOnce = true;
    app.ready = true;
    app.state = data;
    app.viewPly = data.ply;
    hideConnectNote();
    renderAll(options);
  }

  // ------------------------------------------------------------------ rendering
  function schedulePollIfNeeded() {
    window.clearTimeout(app.pollTimer);
    app.pollTimer = null;
    if (!app.state || !app.ready || !app.connectedOnce) return;
    const predictionPending = app.state.prediction && app.state.prediction.status === 'pending';
    const chartPending = Boolean(app.state.chart && app.state.chart.pending > 0);
    if (!predictionPending && !chartPending) return;
    app.pollTimer = window.setTimeout(function () {
      if (!app.ready) return;
      if (app.stateInFlight) { app.stateDirty = true; return; }
      syncState({ poll: true });
    }, predictionPending ? 180 : 300);
  }

  function renderAll(opts) {
    const options = opts || {};
    if (!app.state) return;
    renderTopbar();
    renderBoard(options);
    renderOutcome();
    renderTopMoves(options);
    renderChart(options);
    renderMoves(options);
    renderControls();
    schedulePollIfNeeded();
    if (options.afterMove) runPostMoveUi(options.afterMove);
  }

  function renderTopbar() {
    const state = app.state;
    const whiteNameInput = $('white-name');
    const blackNameInput = $('black-name');
    const whiteName = state.players.white.name;
    const blackName = state.players.black.name;
    if (document.activeElement !== whiteNameInput) {
      whiteNameInput.value = whiteName === 'White' ? '' : whiteName;
    }
    if (document.activeElement !== blackNameInput) {
      blackNameInput.value = blackName === 'Black' ? '' : blackName;
    }

    [['white', 'white-elo', 'white-elo-out'], ['black', 'black-elo', 'black-elo-out']].forEach(([color, sliderId, outId]) => {
      const slider = $(sliderId);
      const output = $(outId);
      if (document.activeElement !== slider) slider.value = String(state.elo[color]);
      output.textContent = slider.value;
      slider.setAttribute('aria-valuetext', slider.value);
    });

    const turnCard = $('turn-card');
    $('turn-color').textContent = state.turn.color + ' to move';
    $('turn-move').textContent = 'move ' + state.turn.move_number;
    turnCard.classList.toggle('is-black', state.turn.color === 'black');
    turnCard.dataset.playerType = state.turn.player_type;

    const activeLabel = state.active_model ? 'active: ' + state.active_model.name : 'no model';
    $('active-model-label').textContent = activeLabel;
    $('models-btn').title = activeLabel;
    $('outcome-model-name').textContent = state.active_model ? state.active_model.name : 'no model';
  }

  function collectingNode(n) {
    const wrap = make('div', 'collecting');
    wrap.appendChild(make('p', 'collecting-text', 'collecting history ' + n + '/' + WINDOW_LEN));
    const boxes = make('div', 'history-boxes');
    boxes.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < WINDOW_LEN; i += 1) {
      boxes.appendChild(make('span', 'history-box' + (i < n ? ' filled' : '')));
    }
    wrap.appendChild(boxes);
    return wrap;
  }

  function sketchLines() {
    const wrap = make('div', 'sketch-lines');
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-label', 'computing prediction');
    for (let i = 0; i < 3; i += 1) wrap.appendChild(make('span', 'sketch-line'));
    return wrap;
  }

  function renderOutcome() {
    const state = app.state;
    const body = $('outcome-body');
    const prediction = state.prediction;
    let signature;
    if (!state.active_model) {
      signature = 'no-model';
    } else if (prediction.status === 'collecting' || prediction.history < WINDOW_LEN) {
      signature = 'collecting:' + prediction.history;
    } else if (prediction.status === 'ready' && prediction.outcome) {
      signature = 'ready:' + prediction.model_id + ':' + OUTCOMES.map((o) => Number(prediction.outcome[o.key]).toFixed(7)).join(':');
    } else if (prediction.status === 'error') {
      signature = 'error:' + (prediction.message || '');
    } else {
      signature = 'pending:' + prediction.model_id;
    }
    if (signature === app.lastOutcomeSignature) return;
    app.lastOutcomeSignature = signature;
    body.replaceChildren();

    if (!state.active_model) {
      body.appendChild(make('p', 'state-message', 'upload a model in models to see predictions'));
      return;
    }
    if (prediction.status === 'collecting' || prediction.history < WINDOW_LEN) {
      body.appendChild(collectingNode(prediction.history));
      return;
    }
    if (prediction.status === 'error') {
      const message = make('p', 'state-message', prediction.message || 'prediction failed');
      message.style.color = 'var(--rust)';
      body.appendChild(message);
      return;
    }
    if (prediction.status !== 'ready' || !prediction.outcome) {
      body.appendChild(sketchLines());
      return;
    }

    OUTCOMES.forEach((outcome) => {
      const value = Number(prediction.outcome[outcome.key]);
      const pct = formatPct(value, 1);
      const row = make('div', 'prob-row');
      row.dataset.outcome = outcome.key;
      row.setAttribute('role', 'img');
      row.setAttribute('aria-label', outcome.label + ' ' + pct);

      const label = make('span', 'prob-label', outcome.label);
      const track = make('div', 'prob-track');
      const fill = make('div', 'prob-fill ' + outcome.key.replace('_', '-'));
      fill.style.width = Math.max(0, Math.min(100, value * 100)).toFixed(3) + '%';
      track.appendChild(fill);
      const number = make('span', 'prob-value', pct);
      row.append(label, track, number);
      body.appendChild(row);
    });
  }

  function legalVerboseMoves() {
    if (!app.localChess) return [];
    try {
      return app.localChess.moves({ verbose: true });
    } catch (_err) {
      return [];
    }
  }

  function renderTopMoves(opts) {
    const state = app.state;
    const body = $('top-moves-body');
    const prediction = state.prediction;
    const options = opts || {};
    const legal = legalVerboseMoves();
    const legalByUci = new Map();
    legal.forEach((move) => {
      const uci = move.from + move.to + (move.promotion || '');
      legalByUci.set(uci, move);
    });

    const rows = (prediction.top_moves || []).filter((item) => legalByUci.has(item.uci)).slice(0, 10);
    let signature;
    if (!state.active_model) signature = 'no-model';
    else if (prediction.status === 'collecting' || prediction.history < WINDOW_LEN) signature = 'collecting:' + prediction.history;
    else if (prediction.status === 'error') signature = 'error:' + (prediction.message || '');
    else if (prediction.status === 'ready') signature = 'ready:' + state.game.ply + ':' + prediction.model_id + ':' + rows.map((r) => r.uci + ':' + Number(r.probability).toFixed(7)).join('|');
    else signature = 'pending:' + prediction.model_id + ':' + state.game.ply;

    const freshReady = !signature.startsWith('pending') && signature !== app.lastTopMovesSignature;
    if (signature !== app.lastTopMovesSignature) {
      app.lastTopMovesSignature = signature;
      body.replaceChildren();
      if (!state.active_model) {
        body.appendChild(make('p', 'state-message', 'upload a model in models to see predictions'));
        return;
      }
      if (prediction.status === 'collecting' || prediction.history < WINDOW_LEN) {
        body.appendChild(collectingNode(prediction.history));
        return;
      }
      if (prediction.status === 'error') {
        const message = make('p', 'state-message', prediction.message || 'prediction failed');
        message.style.color = 'var(--rust)';
        body.appendChild(message);
        return;
      }
      if (prediction.status !== 'ready') {
        body.appendChild(sketchLines());
        return;
      }
      if (!rows.length) {
        const text = state.game.game_over ? 'no legal moves: the game is over.' : 'no legal moves to rank.';
        body.appendChild(make('p', 'state-message compact', text));
        return;
      }
      rows.forEach((item, index) => {
        const move = legalByUci.get(item.uci);
        const pct = formatPct(item.probability, 1);
        const button = make('button', 'top-move-row');
        button.type = 'button';
        button.dataset.uci = item.uci;
        button.dataset.san = item.san;
        button.dataset.target = move ? move.to : item.uci.slice(2, 4);
        button.setAttribute('aria-label', 'play ' + item.san + ', ' + pct + ' probability');
        button.appendChild(make('span', 'move-rank', String(index + 1)));
        button.appendChild(make('span', 'move-san', item.san));
        const bar = make('span', 'top-move-bar');
        bar.setAttribute('aria-hidden', 'true');
        const fill = make('span', 'top-move-fill');
        fill.style.display = 'block';
        fill.style.width = Math.max(0, Math.min(100, Number(item.probability) * 100)).toFixed(3) + '%';
        bar.appendChild(fill);
        button.appendChild(bar);
        button.appendChild(make('span', 'top-move-pct', pct));
        body.appendChild(button);
        if (freshReady && motionEnabled()) {
          anim(button, [
            { opacity: 0, transform: 'translateX(26px) rotate(1.5deg)' },
            { opacity: 1, transform: 'translateX(-2px) rotate(-0.4deg)', offset: 0.7 },
            { opacity: 1, transform: 'translateX(0) rotate(0deg)' }
          ], { duration: 360, delay: 30 * index, easing: 'cubic-bezier(.2,.9,.25,1.1)' });
        }
      });
    } else if (freshReady && rows.length && motionEnabled()) {
      // Rows were rebuilt above only on a signature change; same signature means
      // the nodes are already in place, so there is nothing to animate.
    }
  }

  // ------------------------------------------------------------------- chart
  function chartSvgEl(tag, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach((key) => node.setAttribute(key, String(attrs[key])));
    return node;
  }

  function renderChart(opts) {
    const state = app.state;
    const body = $('chart-body');
    const chart = state.chart;
    const ply = state.game.ply;
    const points = chart.points || [];
    const status = chart.status;
    const signature = [
      state.active_model ? state.active_model.model_id : 'none',
      ply, status, chart.pending,
      points.map((p) => p.ply + ':' + OUTCOMES.map((o) => Number(p.outcome[o.key]).toFixed(6)).join(',')).join('|')
    ].join('::');
    if (signature === app.lastChartSignature) return;
    const previousSignatureWasReady = app.lastChartSignature !== null;
    app.lastChartSignature = signature;
    body.replaceChildren();

    if (status === 'collecting') {
      body.appendChild(make('p', 'state-message', 'chart starts after 8 moves'));
      return;
    }
    if (!state.active_model || status === 'no_model') {
      body.appendChild(make('p', 'state-message', 'upload a model in models to see predictions'));
      return;
    }
    if (status === 'error' && !points.length) {
      const message = make('p', 'state-message', state.prediction.message || 'could not compute chances');
      message.style.color = 'var(--rust)';
      body.appendChild(message);
      return;
    }
    if (!points.length) {
      body.appendChild(sketchLines());
      return;
    }

    const W = 500;
    const H = 238;
    const margin = { l: 43, r: 17, t: 15, b: 39 };
    const plotW = W - margin.l - margin.r;
    const plotH = H - margin.t - margin.b;
    const shift = state.game.from_picture ? 1 : 0; // a picture has a point before the first move
    const currentMove = Math.max(1, Math.ceil(ply / 2) + shift);
    const xMax = Math.max(currentMove, 4);
    const xForPly = (p) => margin.l + ((p / 2 + shift - 1) / (xMax - 1)) * plotW;
    const yForValue = (v) => margin.t + (1 - v) * plotH;

    const svg = chartSvgEl('svg', {
      class: 'chart-svg', viewBox: '0 0 ' + W + ' ' + H,
      role: 'group', 'aria-label': 'chances over the game. line chart from move 1 to move ' + currentMove + '.'
    });
    svg.appendChild(chartSvgEl('title', {})).textContent = 'chances over the game';

    // Y grid lines: 25, 50, 75 percent (plus the 0 and 100 bounds).
    [0, 25, 50, 75, 100].forEach((tick) => {
      const y = yForValue(tick / 100);
      if (tick > 0 && tick < 100) {
        svg.appendChild(chartSvgEl('line', {
          class: 'chart-grid-line', x1: margin.l, x2: W - margin.r, y1: y, y2: y
        }));
      }
      const label = chartSvgEl('text', {
        class: 'chart-tick-label', x: margin.l - 7, y: y + 4, 'text-anchor': 'end'
      });
      label.textContent = tick + '%';
      svg.appendChild(label);
    });

    // X ticks: move numbers 1 to current.
    svg.appendChild(chartSvgEl('line', {
      class: 'chart-axis-line', x1: margin.l, x2: W - margin.r, y1: margin.t + plotH, y2: margin.t + plotH
    }));
    svg.appendChild(chartSvgEl('line', {
      class: 'chart-axis-line', x1: margin.l, x2: margin.l, y1: margin.t, y2: margin.t + plotH
    }));
    const tickMoves = [];
    if (currentMove <= 9) {
      for (let m = 1; m <= currentMove; m += 1) tickMoves.push(m);
    } else {
      const step = Math.ceil(currentMove / 8);
      for (let m = 1; m <= currentMove; m += step) tickMoves.push(m);
      if (tickMoves[tickMoves.length - 1] !== currentMove) tickMoves.push(currentMove);
    }
    tickMoves.forEach((m) => {
      const x = margin.l + ((m - 1) / (xMax - 1)) * plotW;
      const tick = chartSvgEl('text', {
        class: 'chart-tick-label', x: x, y: margin.t + plotH + 17, 'text-anchor': 'middle'
      });
      tick.textContent = String(m);
      svg.appendChild(tick);
    });
    const xTitle = chartSvgEl('text', {
      class: 'chart-axis-title', x: W - margin.r, y: H - 6, 'text-anchor': 'end'
    });
    xTitle.textContent = 'move';
    svg.appendChild(xTitle);

    // Lines: white win solid ink, draw dashed rust, black win dotted pencil.
    const linesGroup = chartSvgEl('g', { class: 'chart-lines' });
    OUTCOMES.forEach((outcome) => {
      if (points.length < 2) return;
      const d = points.map((p, index) => {
        const x = xForPly(p.ply).toFixed(2);
        const y = yForValue(Number(p.outcome[outcome.key])).toFixed(2);
        return (index === 0 ? 'M' : 'L') + x + ' ' + y;
      }).join(' ');
      linesGroup.appendChild(chartSvgEl('path', { class: 'chart-line ' + outcome.key.replace('_', '-'), d: d }));
    });
    svg.appendChild(linesGroup);

    // Markers at every move for every outcome.
    const dotsGroup = chartSvgEl('g', { class: 'chart-dots' });
    points.forEach((p, index) => {
      OUTCOMES.forEach((outcome) => {
        const x = xForPly(p.ply);
        const y = yForValue(Number(p.outcome[outcome.key]));
        const dot = chartSvgEl('circle', {
          class: 'chart-dot ' + outcome.key.replace('_', '-'),
          cx: x.toFixed(2), cy: y.toFixed(2), r: 3.5
        });
        dot.dataset.ply = String(p.ply);
        dotsGroup.appendChild(dot);
        if (motionEnabled()) {
          anim(dot, [
            { opacity: 0, transform: 'scale(0.2)' },
            { opacity: 1, transform: 'scale(1.35)', offset: 0.7 },
            { opacity: 1, transform: 'scale(1)' }
          ], {
            duration: 300, delay: 40 + index * 26, easing: 'cubic-bezier(.2,.9,.25,1.2)',
            id: 'chart-dot', composite: 'replace'
          });
        }
      });
    });
    svg.appendChild(dotsGroup);

    // One generous clickable band per move, so a point is easy to hit and reach by keyboard.
    const colW = Math.max(4, Math.min(34, plotW / Math.max(points.length + 1, 1)));
    points.forEach((p) => {
      const x = xForPly(p.ply);
      const hit = chartSvgEl('rect', {
        class: 'chart-hit',
        x: Math.max(margin.l, x - colW / 2).toFixed(2),
        y: margin.t, width: colW.toFixed(2), height: plotH,
        tabindex: 0, role: 'button',
        'aria-label': 'jump to move ' + Math.ceil(p.ply / 2) + ', after ply ' + p.ply
      });
      hit.dataset.ply = String(p.ply);
      svg.appendChild(hit);
    });

    if (motionEnabled() && linesGroup.childNodes.length && previousSignatureWasReady) {
      anim(linesGroup, [
        { opacity: 0, transform: 'translateX(-18px) scaleX(0.985)' },
        { opacity: 1, transform: 'translateX(3px) scaleX(1.002)', offset: 0.75 },
        { opacity: 1, transform: 'translateX(0) scaleX(1)' }
      ], { duration: 460, easing: 'cubic-bezier(.2,.85,.3,1)', id: 'chart-lines' });
    }
    body.appendChild(svg);

    const legend = make('div', 'chart-legend');
    legend.setAttribute('aria-label', 'chart legend');
    OUTCOMES.forEach((outcome) => {
      const item = make('span', 'legend-item ' + outcome.key.replace('_', '-'));
      const swatch = make('span', 'legend-swatch ' + outcome.key.replace('_', '-'));
      swatch.setAttribute('aria-hidden', 'true');
      item.append(swatch, document.createTextNode(outcome.label));
      legend.appendChild(item);
    });
    body.appendChild(legend);

    if (chart.pending > 0) {
      body.appendChild(make('p', 'card-foot', 'still computing ' + chart.pending + ' earlier move' + (chart.pending === 1 ? '' : 's') + '…'));
    } else if (status === 'error') {
      const message = make('p', 'card-foot', state.prediction.message || 'some chart points could not be computed');
      message.style.color = 'var(--rust)';
      body.appendChild(message);
    }
  }

  // ------------------------------------------------------------------- moves
  function renderMoves() {
    const state = app.state;
    const body = $('moves-body');
    const moves = state.game.moves;
    const movesSignature = moves.map((m) => m.uci + ':' + m.san).join('|');
    const resultLine = $('game-result');
    resultLine.textContent = 'result: ' + state.game.result;

    if (movesSignature !== app.lastMovesSignature) {
      app.lastMovesSignature = movesSignature;
      body.replaceChildren();
      if (!moves.length) {
        body.appendChild(make('p', 'moves-empty', 'no moves yet. make a move on the board.'));
      } else {
        const blackFirst = moves[0].color === 'black';
        const list = blackFirst ? [null].concat(moves) : moves;
        const first = moves[0].move_number;
        for (let i = 0; i < list.length; i += 2) {
          const white = list[i];
          const black = list[i + 1];
          const row = make('div', 'move-row');
          row.appendChild(make('span', 'move-number', String(i / 2 + first) + '.'));
          if (white) {
            const whiteButton = make('button', 'move-item', white.san);
            whiteButton.type = 'button';
            whiteButton.dataset.ply = String(white.ply);
            whiteButton.setAttribute('aria-label', 'jump to white move ' + white.san + ', move ' + (i / 2 + first));
            row.appendChild(whiteButton);
          } else {
            row.appendChild(make('span', 'move-item-placeholder', '…'));
          }
          if (black) {
            const blackButton = make('button', 'move-item', black.san);
            blackButton.type = 'button';
            blackButton.dataset.ply = String(black.ply);
            blackButton.setAttribute('aria-label', 'jump to black move ' + black.san + ', move ' + (i / 2 + first));
            row.appendChild(blackButton);
          } else {
            row.appendChild(make('span', 'move-item-placeholder'));
          }
          body.appendChild(row);
        }
      }
      app.lastMovesBuilt = true;
    }

    const current = [];
    body.querySelectorAll('.move-item').forEach((button) => {
      const isCurrent = Number(button.dataset.ply) === app.viewPly;
      button.classList.toggle('current', isCurrent);
      if (isCurrent) {
        button.setAttribute('aria-current', 'true');
        current.push(button);
      } else {
        button.removeAttribute('aria-current');
      }
    });
    if (current.length === 1) {
      const cRect = current[0].getBoundingClientRect();
      const bRect = body.getBoundingClientRect();
      if (bRect.height > 0 && (cRect.top < bRect.top || cRect.bottom > bRect.bottom)) {
        body.scrollTop += cRect.top - bRect.top - bRect.height / 2 + cRect.height / 2;
      }
    }
  }

  // ---------------------------------------------------------------- controls
  function renderControls() {
    const state = app.state;
    const busy = app.busyMove;
    const noMoves = state.live_ply === 0;
    ['undo-btn', 'undo-btn-controls'].forEach((id) => { $(id).disabled = busy || noMoves; });
    ['save-game-btn'].forEach((id) => { $(id).disabled = busy || noMoves || app.busySave; });
    $('new-game-btn').disabled = busy;
    $('flip-btn').disabled = false;
    $('flip-btn-controls').disabled = false;
    $('export-pgn-btn').disabled = false;
    $('save-note').textContent = app.lastSaveNote;
  }

  // ------------------------------------------------------------------- board
  function initBoard() {
    const boardEl = $('board');
    const stage = $('board-stage');
    const stageWidth = Math.round(stage.getBoundingClientRect().width || 630);
    boardEl.style.width = Math.max(240, Math.min(626, stageWidth - 4)) + 'px';
    if (window.Chessboard) {
      app.board = window.Chessboard('board', {
        position: 'start',
        orientation: app.orientation,
        showNotation: true,
        draggable: true,
        appearSpeed: 0,
        snapbackSpeed: 0,
        snapSpeed: 0,
        pieceTheme: function (piece) { return 'vendor/pieces/' + piece + '.png'; },
        onDragStart: onDragStart,
        onDrop: onDrop,
        onSnapEnd: function () {}
      });
    }
    app.localChess = new window.Chess();
    app.renderedFen = null;
    decorateBoard();

    if (window.ResizeObserver) {
      let lastWidth = Math.round(stage.getBoundingClientRect().width || 0);
      let scheduled = false;
      const resizeBoardToStage = function () {
        const width = Math.round(stage.getBoundingClientRect().width || 0);
        if (!width || !app.board) return;
        const target = Math.max(240, Math.min(626, width - 4));
        if (boardEl.style.width !== target + 'px') {
          boardEl.style.width = target + 'px';
          app.board.resize();
        }
        decorateBoard();
        if (app.boardKeyboardActive) focusBoardSquare(app.focusSquare, false);
      };
      const observer = new ResizeObserver(function (entries) {
        const width = Math.round(entries[0].contentRect.width);
        if (!width || Math.abs(width - lastWidth) < 2) return;
        lastWidth = width;
        if (scheduled) return;
        scheduled = true;
        window.requestAnimationFrame(function () {
          scheduled = false;
          resizeBoardToStage();
        });
      });
      observer.observe(stage);
    }
  }

  function squareNameFromElement(el) {
    if (!el) return null;
    for (let i = 0; i < el.classList.length; i += 1) {
      const match = /^square-([a-h][1-8])$/.exec(el.classList[i]);
      if (match) return match[1];
    }
    return null;
  }

  function pieceDescription(square) {
    if (!app.localChess) return 'empty square';
    let piece = null;
    try { piece = app.localChess.get(square); } catch (_err) { piece = null; }
    if (!piece) return 'empty square';
    return (piece.color === 'w' ? 'white ' : 'black ') + PIECE_NAMES[piece.type];
  }

  function decorateBoard() {
    if (!app.board) return;
    const boardEl = $('board');
    const inner = boardEl.querySelector('.board-b72b1');
    if (inner) {
      inner.setAttribute('role', 'group');
      inner.setAttribute('aria-label', 'chess board');
    }
    const state = app.state;
    const squares = boardEl.querySelectorAll('.square-55d63');
    const inCheckSquare = state && state.game.check_square ? state.game.check_square : null;
    const lastMove = state && state.game.last_move ? state.game.last_move : null;
    const targetMap = new Map();
    if (app.selected) {
      app.legalTargets.forEach((move) => {
        const existing = targetMap.get(move.to) || { capture: false };
        if (move.flags && (move.flags.indexOf('c') !== -1 || move.flags.indexOf('e') !== -1)) existing.capture = true;
        targetMap.set(move.to, existing);
      });
    }

    squares.forEach((square) => {
      const name = squareNameFromElement(square);
      if (!name) return;
      square.setAttribute('role', 'button');
      square.setAttribute('tabindex', name === app.focusSquare ? '0' : '-1');
      const isSelected = app.selected === name;
      const target = targetMap.get(name);
      const isLast = Boolean(lastMove && (lastMove.from === name || lastMove.to === name));
      const isCheck = inCheckSquare === name;
      square.classList.toggle('selected-square', isSelected);
      square.classList.toggle('legal-target', Boolean(target));
      square.classList.toggle('legal-capture', Boolean(target && target.capture));
      square.classList.toggle('last-move', isLast);
      square.classList.toggle('in-check', isCheck);
      if (isSelected) square.setAttribute('aria-pressed', 'true');
      else square.removeAttribute('aria-pressed');
      const notes = [];
      if (isSelected) notes.push('selected');
      if (target) notes.push(target.capture ? 'legal capture' : 'legal move');
      if (isLast) notes.push('last move');
      if (isCheck) notes.push('in check');
      square.setAttribute('aria-label', name + ', ' + pieceDescription(name) + (notes.length ? ', ' + notes.join(', ') : ''));
      square.querySelectorAll('.notation-322f9').forEach((notation) => {
        notation.setAttribute('aria-hidden', 'true');
      });
    });

    if (app.boardKeyboardActive && !boardEl.contains(document.activeElement)) {
      focusBoardSquare(app.focusSquare, false);
    }
  }

  function focusBoardSquare(square, updateState) {
    const boardEl = $('board');
    if (updateState !== false) app.focusSquare = square;
    const target = boardEl.querySelector('.square-' + square);
    if (!target) return;
    boardEl.querySelectorAll('.square-55d63').forEach((item) => {
      item.setAttribute('tabindex', item === target ? '0' : '-1');
    });
    try { target.focus({ preventScroll: true }); } catch (_err) { target.focus(); }
  }

  function deselectSquare() {
    app.selected = null;
    app.legalTargets = [];
    decorateBoard();
  }

  function isHumanTurn() {
    return Boolean(app.state && app.state.turn && app.state.turn.player_type === 'human' && !app.state.turn.is_game_over);
  }

  function isOwnPieceAt(square) {
    if (!app.localChess) return false;
    let piece = null;
    try { piece = app.localChess.get(square); } catch (_err) { piece = null; }
    if (!piece) return false;
    return piece.color === app.localChess.turn();
  }

  function selectSquare(square) {
    if (!app.localChess) return;
    app.focusSquare = square;
    app.selected = square;
    try {
      app.legalTargets = app.localChess.moves({ square: square, verbose: true });
    } catch (_err) {
      app.legalTargets = [];
    }
    decorateBoard();
  }

  function onDragStart(source, piece) {
    if (!app.ready || !app.state || app.busyMove || !isHumanTurn()) return false;
    if (app.state.turn.color === 'white' && piece.charAt(0) !== 'w') return false;
    if (app.state.turn.color === 'black' && piece.charAt(0) !== 'b') return false;
    if (!isOwnPieceAt(source)) return false;
    app.pressSelected = app.selected === source ? null : source;
    selectSquare(source);
    return true;
  }

  function onDrop(source, target) {
    if (source === target) return 'snapback';
    app.recentDragAt = Date.now();
    if (!app.ready || !app.state || app.busyMove || !isHumanTurn()) {
      deselectSquare();
      return 'snapback';
    }
    const matches = app.legalTargets.filter((move) => move.from === source && move.to === target);
    if (!matches.length) {
      deselectSquare();
      return 'snapback';
    }
    app.focusSquare = target;
    if (matches.length > 1) {
      const color = app.localChess.turn() === 'w' ? 'w' : 'b';
      deselectSquare();
      openPromotionDialog(color).then((code) => {
        if (code) requestPlay(source + target + code, target);
      });
      return 'snapback';
    }
    const move = matches[0];
    deselectSquare();
    requestPlay(move.from + move.to + (move.promotion || ''), target);
    return 'snapback';
  }

  function handleSquareActivate(square) {
    if (!app.ready || !app.state) return;
    if (!isHumanTurn()) return;
    if (app.selected) {
      if (square === app.selected) {
        deselectSquare();
        return;
      }
      const matches = app.legalTargets.filter((move) => move.from === app.selected && move.to === square);
      if (matches.length) {
        app.focusSquare = square;
        if (matches.length > 1) {
          const color = app.localChess.turn() === 'w' ? 'w' : 'b';
          const from = app.selected;
          deselectSquare();
          openPromotionDialog(color).then((code) => {
            if (code) requestPlay(from + square + code, square);
          });
          return;
        }
        const move = matches[0];
        const uci = move.from + move.to + (move.promotion || '');
        deselectSquare();
        requestPlay(uci, square);
        return;
      }
      if (isOwnPieceAt(square)) {
        selectSquare(square);
        return;
      }
      deselectSquare();
      return;
    }
    if (isOwnPieceAt(square)) selectSquare(square);
  }

  function onBoardClick(event) {
    if (Date.now() - app.recentDragAt < 320) return;
    const squareEl = event.target.closest ? event.target.closest('.square-55d63') : null;
    const square = squareNameFromElement(squareEl);
    if (!square) return;
    app.focusSquare = square;
    // A screen reader press sends mouse down and a click to the same square. The
    // mouse down has just selected it, so this click must not deselect it again.
    const justSelected = app.pressSelected === square && app.selected === square;
    app.pressSelected = null;
    if (!justSelected) handleSquareActivate(square);
  }

  function onBoardKeydown(event) {
    const squareEl = event.target.closest ? event.target.closest('.square-55d63') : null;
    const current = squareNameFromElement(squareEl) || app.focusSquare;
    if (!current) return;
    const key = event.key;
    if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
      event.preventDefault();
      event.stopPropagation();
      app.boardKeyboardActive = true;
      app.focusSquare = current;
      handleSquareActivate(current);
      return;
    }
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return;
    event.preventDefault();
    event.stopPropagation();
    app.boardKeyboardActive = true;
    let file = current.charCodeAt(0) - 97;
    let rank = Number(current.charAt(1)) - 1;
    const backward = app.orientation === 'black';
    if (key === 'ArrowLeft') file += backward ? 1 : -1;
    else if (key === 'ArrowRight') file += backward ? -1 : 1;
    else if (key === 'ArrowUp') rank += backward ? -1 : 1;
    else if (key === 'ArrowDown') rank += backward ? 1 : -1;
    file = Math.max(0, Math.min(7, file));
    rank = Math.max(0, Math.min(7, rank));
    const next = String.fromCharCode(97 + file) + String(rank + 1);
    focusBoardSquare(next, true);
  }

  function flipBoard() {
    app.orientation = app.orientation === 'white' ? 'black' : 'white';
    if (app.board) {
      app.board.orientation(app.orientation);
      decorateBoard();
      if (app.boardKeyboardActive) focusBoardSquare(app.focusSquare, false);
    }
    const stage = $('board-stage');
    anim(stage, [
      { transform: 'rotateY(0deg) scale(1)' },
      { transform: 'rotateY(7deg) scale(0.985)', offset: 0.5 },
      { transform: 'rotateY(0deg) scale(1)' }
    ], { duration: 380, easing: 'cubic-bezier(.2,.8,.25,1)' });
  }

  function renderBoard(opts) {
    const options = opts || {};
    const state = app.state;
    if (!app.board) return;
    const fen = state.game.fen;
    let changed = false;
    if (fen !== app.renderedFen) {
      changed = true;
      cancelFx();
      try {
        app.localChess = new window.Chess(fen);
      } catch (_err) {
        app.localChess = new window.Chess();
      }
      if (options.focusAfterMove) app.focusSquare = options.focusAfterMove;
      app.board.position(fen, false);
      app.renderedFen = fen;
    }

    $('status-line').textContent = state.game.status_line || '';
    const status = state.game.status_line || '';
    $('status-line').style.color = status ? 'var(--rust)' : 'var(--ink)';

    decorateBoard();

    if (changed) {
      if (app.boardKeyboardActive) focusBoardSquare(app.focusSquare, false);
      const statusChanged = Boolean(
        options.afterMove && options.afterMove.statusAfter &&
        options.afterMove.statusAfter !== options.afterMove.previousStatus
      );
      if (options.fxQueue && options.fxQueue.length && motionEnabled()) {
        playFxQueue(options.fxQueue, statusChanged);
      } else if (options.afterUndo || options.initial || options.afterNew) {
        playBoardPulse();
      }
    }
  }

  // ------------------------------------------------------------- move action
  async function requestPlay(uci, targetSquare) {
    if (!app.ready || !app.state || app.busyMove) return;
    if (!app.localChess) return;
    const legal = legalVerboseMoves().some((move) => (move.from + move.to + (move.promotion || '')) === uci);
    if (!legal) {
      showToast('illegal move: ' + uci, 'error');
      deselectSquare();
      return;
    }
    const live = app.state.live_ply;
    const viewingHistory = app.viewPly < live && app.viewPly !== null;
    let atPly = null;
    if (viewingHistory) {
      const later = live - app.viewPly;
      const confirmed = await askConfirm(
        'discard later moves?',
        'playing now removes ' + later + ' move' + (later === 1 ? '' : 's') + ' after this position. discard them?',
        'discard later moves'
      );
      if (!confirmed) return;
      atPly = app.viewPly;
    }

    const oldFen = app.state.game.fen;
    app.busyMove = true;
    app.selected = null;
    app.legalTargets = [];
    renderControls();
    const body = { uci: uci };
    if (atPly !== null) body.at_ply = atPly;
    try {
      const data = await apiFetch('/api/move', { method: 'POST', body: JSON.stringify(body) });
      const played = Array.isArray(data.played) ? data.played : [];
      const fxQueue = buildFxQueue(oldFen, played);
      const statusBefore = app.state.game.status_line || '';
      const statusAfter = data.game.status_line || '';
      delete data.played;
      const focusTarget = played.length ? played[played.length - 1].to : targetSquare;
      app.busyMove = false;
      commitState(data, {
        focusAfterMove: focusTarget,
        fxQueue: fxQueue,
        afterMove: { played: played, previousStatus: statusBefore, statusAfter: statusAfter, finalPly: data.live_ply, viewingHistory: viewingHistory }
      });
      if (played.length) {
        const moveText = played.map((m) => m.color + ' played ' + m.san).join('. ');
        const tail = statusAfter ? '. ' + statusAfter : '';
        announce(moveText + tail);
        if (viewingHistory) showToast('later moves discarded', 'info');
      }
    } catch (err) {
      app.busyMove = false;
      deselectSquare();
      renderControls();
      showToast(err.message, 'error');
    }
  }

  function buildFxQueue(oldFen, played) {
    if (!played.length) return [];
    let replay;
    try { replay = new window.Chess(oldFen); } catch (_err) { return []; }
    const queue = [];
    played.forEach((record) => {
      let move = null;
      try {
        move = replay.move({ from: record.from, to: record.to, promotion: record.promotion || 'q' });
      } catch (_err) {
        move = null;
      }
      if (!move) return;
      const piece = replay.get(record.to);
      const flags = move.flags || '';
      queue.push({
        from: record.from,
        to: record.to,
        san: record.san,
        piece: piece ? (piece.color + PIECE_LETTERS[piece.type]) : null,
        capture: Boolean(move.captured) || flags.indexOf('e') !== -1,
        uci: record.uci,
        color: record.color
      });
    });
    return queue;
  }

  function runPostMoveUi(info) {
    if (!info || !info.played || !info.played.length) return;
    if (motionEnabled()) showMoveCallout(info.played[info.played.length - 1].san);
  }

  // ------------------------------------------------------------- board FX
  function cancelFx() {
    app.fxToken += 1;
    app.fxTimers.forEach((timer) => window.clearTimeout(timer));
    app.fxTimers = [];
    app.fxAnimations.forEach((animation) => {
      try { animation.cancel(); } catch (_err) { /* already finished */ }
    });
    app.fxAnimations = [];
    const layer = $('board-fx');
    if (layer) layer.replaceChildren();
    const callout = $('move-callout');
    if (callout) callout.style.opacity = '0';
  }

  function squareRect(square, stageRect) {
    const el = $('board').querySelector('.square-' + square);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { left: rect.left - stageRect.left, top: rect.top - stageRect.top, width: rect.width, height: rect.height };
  }

  function playBoardPulse() {
    const boardEl = $('board').querySelector('.board-b72b1');
    anim(boardEl, [
      { transform: 'scale(1) rotate(0deg)' },
      { transform: 'scale(1.012) rotate(-0.4deg)', offset: 0.5 },
      { transform: 'scale(1) rotate(0deg)' }
    ], { duration: 260, easing: 'cubic-bezier(.2,.8,.25,1)' });
  }

  function playFxQueue(queue, statusChanged) {
    const items = queue.filter((item) => item.piece);
    if (!items.length) return;
    const token = app.fxToken + 1;
    cancelFx();
    app.fxToken = token;
    const boardEl = $('board');
    const stage = $('board-stage');
    const layer = $('board-fx');

    items.forEach((item, index) => {
      const timer = window.setTimeout(() => {
        if (app.fxToken !== token) return;
        runSingleFx(item, index === items.length - 1, statusChanged);
      }, index * 210);
      app.fxTimers.push(timer);
    });
  }

  function runSingleFx(item, isLast, statusChanged) {
    const boardEl = $('board');
    const stage = $('board-stage');
    const layer = $('board-fx');
    if (!boardEl || !stage || !layer) return;
    const stageRect = stage.getBoundingClientRect();
    const fromRect = squareRect(item.from, stageRect);
    const toRect = squareRect(item.to, stageRect);
    if (!fromRect || !toRect) return;

    const toEl = boardEl.querySelector('.square-' + item.to);
    const targetImg = toEl ? toEl.querySelector('img') : null;
    if (targetImg) {
      const flyer = make('div', 'fx-piece');
      flyer.style.left = fromRect.left + 'px';
      flyer.style.top = fromRect.top + 'px';
      flyer.style.width = fromRect.width + 'px';
      flyer.style.height = fromRect.height + 'px';
      const clone = targetImg.cloneNode(true);
      clone.style.width = '100%';
      clone.style.height = '100%';
      clone.style.display = 'block';
      clone.alt = '';
      flyer.appendChild(clone);
      layer.appendChild(flyer);
      targetImg.style.opacity = '0';
      const dx = toRect.left - fromRect.left;
      const dy = toRect.top - fromRect.top;
      const lift = item.capture ? -fromRect.height * 0.38 : -fromRect.height * 0.16;
      const spin = dx >= 0 ? 5 : -5;
      const flight = anim(flyer, [
        { transform: 'translate(0px, 0px) scale(1) rotate(0deg)' },
        { transform: 'translate(' + (dx * 0.5).toFixed(1) + 'px, ' + (dy * 0.5 + lift).toFixed(1) + 'px) scale(1.13) rotate(' + spin + 'deg)', offset: 0.5 },
        { transform: 'translate(' + dx.toFixed(1) + 'px, ' + dy.toFixed(1) + 'px) scale(1) rotate(0deg)' }
      ], { duration: item.capture ? 470 : 390, easing: 'cubic-bezier(.22,.8,.25,1.12)', id: 'fx-flight' });
      const clean = function () {
        flyer.remove();
        if (targetImg && targetImg.isConnected) targetImg.style.opacity = '';
      };
      if (flight) flight.finished.then(clean).catch(clean);
      else clean();
    }

    // Landing ring.
    const ringSize = Math.max(22, toRect.width * 0.8);
    const ring = make('div', 'fx-ring');
    ring.style.left = (toRect.left + (toRect.width - ringSize) / 2) + 'px';
    ring.style.top = (toRect.top + (toRect.height - ringSize) / 2) + 'px';
    ring.style.width = ringSize + 'px';
    ring.style.height = ringSize + 'px';
    layer.appendChild(ring);
    const ringAnim = anim(ring, [
      { opacity: 0.9, transform: 'scale(0.35) rotate(0deg)' },
      { opacity: 0.55, transform: 'scale(1.05) rotate(8deg)', offset: 0.65 },
      { opacity: 0, transform: 'scale(1.28) rotate(14deg)' }
    ], { duration: 470, easing: 'cubic-bezier(.2,.8,.25,1)', id: 'fx-ring' });
    if (ringAnim) ringAnim.finished.then(() => ring.remove()).catch(() => ring.remove());
    else ring.remove();

    if (item.capture) {
      const cx = toRect.left + toRect.width / 2;
      const cy = toRect.top + toRect.height / 2;
      const count = 8;
      for (let i = 0; i < count; i += 1) {
        const dot = make('span', 'fx-dot');
        dot.style.left = (cx - 4) + 'px';
        dot.style.top = (cy - 4) + 'px';
        dot.style.background = i % 2 === 0 ? 'var(--ink)' : 'var(--rust)';
        layer.appendChild(dot);
        const angle = (Math.PI * 2 * i) / count + 0.35;
        const distance = Math.max(26, toRect.width * (0.34 + (i % 3) * 0.1));
        const burst = anim(dot, [
          { opacity: 1, transform: 'translate(0px, 0px) scale(1.2) rotate(0deg)' },
          { opacity: 0.9, transform: 'translate(' + (Math.cos(angle) * distance).toFixed(1) + 'px, ' + (Math.sin(angle) * distance).toFixed(1) + 'px) scale(0.9) rotate(120deg)', offset: 0.65 },
          { opacity: 0, transform: 'translate(' + (Math.cos(angle) * distance * 1.28).toFixed(1) + 'px, ' + (Math.sin(angle) * distance * 1.28 + 10).toFixed(1) + 'px) scale(0.15) rotate(200deg)' }
        ], { duration: 520, easing: 'cubic-bezier(.15,.75,.3,1)', id: 'fx-burst' });
        if (burst) burst.finished.then(() => dot.remove()).catch(() => dot.remove());
        else dot.remove();
      }
    }

    const boardInner = boardEl.querySelector('.board-b72b1');
    anim(boardInner, [
      { transform: 'scale(1) rotate(0deg)' },
      { transform: 'scale(1.016) rotate(-0.35deg)', offset: 0.45 },
      { transform: 'scale(1) rotate(0deg)' }
    ], { duration: 260, easing: 'cubic-bezier(.2,.8,.25,1)', id: 'fx-push' });

    if (isLast && statusChanged) {
      const status = app.state ? app.state.game.status_line : '';
      const checkSquare = app.state ? app.state.game.check_square : null;
      if (status && (status === 'check' || status.indexOf('checkmate') === 0)) {
        if (checkSquare) {
          const kingRect = squareRect(checkSquare, stageRect);
          if (kingRect) {
            const pulseSize = Math.max(24, kingRect.width * 0.86);
            const pulse = make('div', 'fx-ring');
            pulse.style.left = (kingRect.left + (kingRect.width - pulseSize) / 2) + 'px';
            pulse.style.top = (kingRect.top + (kingRect.height - pulseSize) / 2) + 'px';
            pulse.style.width = pulseSize + 'px';
            pulse.style.height = pulseSize + 'px';
            pulse.style.borderWidth = '4px';
            layer.appendChild(pulse);
            const pulseAnim = anim(pulse, [
              { opacity: 0.95, transform: 'scale(0.7) rotate(0deg)' },
              { opacity: 0.6, transform: 'scale(1.32) rotate(-10deg)', offset: 0.6 },
              { opacity: 0, transform: 'scale(1.7) rotate(-18deg)' }
            ], { duration: 620, easing: 'ease-out', id: 'fx-check' });
            if (pulseAnim) pulseAnim.finished.then(() => pulse.remove()).catch(() => pulse.remove());
            else pulse.remove();
          }
        }
        const wrap = document.querySelector('.board-wrap');
        const mate = status.indexOf('checkmate') === 0;
        anim(wrap, mate ? [
          { transform: 'translateX(0) rotate(0deg)' },
          { transform: 'translateX(-7px) rotate(-0.6deg)', offset: 0.15 },
          { transform: 'translateX(6px) rotate(0.5deg)', offset: 0.32 },
          { transform: 'translateX(-5px) rotate(-0.4deg)', offset: 0.5 },
          { transform: 'translateX(4px) rotate(0.3deg)', offset: 0.68 },
          { transform: 'translateX(-2px) rotate(-0.15deg)', offset: 0.84 },
          { transform: 'translateX(0) rotate(0deg)' }
        ] : [
          { transform: 'translateX(0)' },
          { transform: 'translateX(-4px)', offset: 0.3 },
          { transform: 'translateX(4px)', offset: 0.6 },
          { transform: 'translateX(0)' }
        ], { duration: mate ? 520 : 280, easing: 'ease-out', id: 'fx-shake' });
      }
    }
  }

  function showMoveCallout(san) {
    const callout = $('move-callout');
    if (!callout || !motionEnabled()) return;
    callout.textContent = san;
    callout.style.opacity = '1';
    const animation = anim(callout, [
      { opacity: 0, transform: 'translate(-50%, -50%) scale(1.7) rotate(-6deg)' },
      { opacity: 1, transform: 'translate(-50%, -50%) scale(1) rotate(-1.5deg)', offset: 0.28 },
      { opacity: 1, transform: 'translate(-50%, -58%) scale(1.03) rotate(0.5deg)', offset: 0.72 },
      { opacity: 0, transform: 'translate(-50%, -78%) scale(0.92) rotate(2deg)' }
    ], { duration: 980, easing: 'cubic-bezier(.2,.85,.25,1)', id: 'callout' });
    if (animation) {
      animation.finished.then(() => { callout.style.opacity = '0'; }).catch(() => { callout.style.opacity = '0'; });
    } else {
      callout.style.opacity = '0';
    }
  }

  function runIntroAnimation() {
    if (!motionEnabled()) return;
    const brand = document.querySelector('.brand-block');
    anim(brand, [
      { opacity: 0, transform: 'translateY(-16px) rotate(-2deg)' },
      { opacity: 1, transform: 'translateY(2px) rotate(0.4deg)', offset: 0.75 },
      { opacity: 1, transform: 'translateY(0) rotate(0deg)' }
    ], { duration: 560, easing: 'cubic-bezier(.2,.9,.25,1.12)' });
    const wrap = document.querySelector('.board-wrap');
    anim(wrap, [
      { opacity: 0, transform: 'translateY(28px) scale(0.955) rotate(-1.4deg)' },
      { opacity: 1, transform: 'translateY(-3px) scale(1.008) rotate(0.3deg)', offset: 0.72 },
      { opacity: 1, transform: 'translateY(0) scale(1) rotate(0deg)' }
    ], { duration: 760, delay: 80, easing: 'cubic-bezier(.2,.9,.25,1.08)' });
    document.querySelectorAll('.right-col .card, .player-control, .top-actions').forEach((el, index) => {
      anim(el, [
        { opacity: 0, transform: 'translateY(24px) rotate(' + (index % 2 === 0 ? '1.6deg' : '-1.6deg') + ') scale(0.965)' },
        { opacity: 1, transform: 'translateY(-2px) rotate(' + (index % 2 === 0 ? '-0.35deg' : '0.35deg') + ') scale(1.006)', offset: 0.72 },
        { opacity: 1, transform: 'translateY(0) rotate(0deg) scale(1)' }
      ], { duration: 560, delay: 120 + index * 55, easing: 'cubic-bezier(.2,.9,.25,1.1)' });
    });
  }

  // ------------------------------------------------------------- navigation
  function goToPly(ply) {
    if (!app.state) return;
    const live = app.state.live_ply;
    const target = Math.max(0, Math.min(live, Number(ply)));
    if (!Number.isFinite(target) || target === app.viewPly) return;
    cancelFx();
    app.selected = null;
    app.legalTargets = [];
    app.viewPly = target;
    syncState({ history: true });
  }

  // ------------------------------------------------------------- new / save
  function updateEloControl(color, value, scope) {
    const prefix = scope === 'top' ? '' : 'new-';
    const slider = $(prefix + color + '-elo');
    const output = $(prefix + color + '-elo-out');
    slider.value = String(value);
    slider.setAttribute('aria-valuetext', String(value));
    output.textContent = String(value);
  }

  function openNewGameDialog() {
    if (!app.state) return;
    const dialog = $('new-game-dialog');
    if (dialog.open) return;
    $('new-white-name').value = app.state.players.white.name;
    $('new-black-name').value = app.state.players.black.name;
    updateEloControl('white', app.state.elo.white, 'new');
    updateEloControl('black', app.state.elo.black, 'new');
    dialog.showModal();
  }

  async function startNewGame() {
    const dialog = $('new-game-dialog');
    const startButton = $('new-game-start');
    if (startButton.disabled) return;
    const payload = {
      white_name: $('new-white-name').value,
      black_name: $('new-black-name').value,
      white_elo: Number($('new-white-elo').value),
      black_elo: Number($('new-black-elo').value)
    };
    startButton.disabled = true;
    try {
      const data = await apiFetch('/api/new', { method: 'POST', body: JSON.stringify(payload) });
      dialog.close();
      app.lastSaveNote = '';
      app.selected = null;
      app.legalTargets = [];
      app.lastMovesSignature = null;
      app.lastChartSignature = null;
      app.lastTopMovesSignature = null;
      app.lastOutcomeSignature = null;
      commitState(data, { afterNew: true });
      announce('new game. white to move.');
      runNewGameAnimation();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      startButton.disabled = false;
    }
  }

  function runNewGameAnimation() {
    if (!motionEnabled()) return;
    document.querySelectorAll('.right-col .card').forEach((card, index) => {
      anim(card, [
        { opacity: 0, transform: 'translateY(16px) scale(0.97) rotate(' + (index % 2 === 0 ? '-1.4deg' : '1.4deg') + ')' },
        { opacity: 1, transform: 'translateY(-2px) scale(1.006) rotate(' + (index % 2 === 0 ? '0.3deg' : '-0.3deg') + ')', offset: 0.72 },
        { opacity: 1, transform: 'translateY(0) scale(1) rotate(0deg)' }
      ], { duration: 440, delay: index * 50, easing: 'cubic-bezier(.2,.9,.25,1.1)' });
    });
  }

  async function undoMove() {
    if (!app.ready || !app.state || app.busyMove) return;
    if (app.state.live_ply === 0) {
      showToast('nothing to undo', 'error');
      return;
    }
    app.busyMove = true;
    renderControls();
    try {
      const data = await apiFetch('/api/undo', { method: 'POST', body: '{}' });
      const undone = data.undone;
      delete data.undone;
      app.busyMove = false;
      app.selected = null;
      app.legalTargets = [];
      app.lastSaveNote = '';
      commitState(data, { afterUndo: true });
      announce(undone ? 'undid ' + undone.san : 'undo');
    } catch (err) {
      app.busyMove = false;
      renderControls();
      showToast(err.message, 'error');
    }
  }

  async function saveGame() {
    if (!app.ready || !app.state || app.busySave || app.busyMove) return;
    if (app.state.live_ply === 0) {
      showToast('cannot save a game with no moves', 'error');
      return;
    }
    app.busySave = true;
    renderControls();
    try {
      const data = await apiFetch('/api/save', { method: 'POST', body: '{}' });
      const note = 'saved to ' + data.pgn_path.replace(/\.pgn$/, '');
      app.lastSaveNote = note;
      $('save-note').textContent = note;
      showToast(note, 'info');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      app.busySave = false;
      renderControls();
    }
  }

  async function exportPgn() {
    try {
      const data = await apiFetch('/api/pgn', { method: 'POST', body: '{}' });
      showToast('PGN exported to ' + data.path, 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // --------------------------------------------------------------- settings
  function queueSettings(patch) {
    Object.assign(app.settingsPayload, patch);
    if (app.settingsTimer) window.clearTimeout(app.settingsTimer);
    app.settingsTimer = window.setTimeout(flushSettings, 280);
  }

  async function flushSettings() {
    app.settingsTimer = null;
    const payload = app.settingsPayload;
    app.settingsPayload = {};
    if (!Object.keys(payload).length || !app.ready) return;
    const requestedPly = app.viewPly;
    const body = Object.assign({}, payload);
    if (requestedPly !== null) body.ply = requestedPly;
    try {
      const data = await apiFetch('/api/settings', { method: 'POST', body: JSON.stringify(body) });
      app.epoch += 1;
      if (app.viewPly === data.ply) {
        app.state = data;
        app.viewPly = data.ply;
        renderAll();
      } else {
        syncState({ history: true });
      }
    } catch (err) {
      showToast(err.message, 'error');
      syncState({ history: true });
    }
  }

  // ------------------------------------------------------------------ models
  async function loadModels() {
    try {
      const data = await apiFetch('/api/models');
      app.models = Array.isArray(data.models) ? data.models : [];
      renderModelsList();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function openModelsDrawer() {
    const drawer = $('models-drawer');
    if (!drawer.open) drawer.showModal();
    loadModels();
  }

  function closeModelsDrawer() {
    const drawer = $('models-drawer');
    if (drawer.open) drawer.close();
  }

  function modelMetricsText(model) {
    const metrics = model.metrics;
    if (!metrics || (metrics.validation_accuracy === null || metrics.validation_accuracy === undefined) &&
      (metrics.combined_loss === null || metrics.combined_loss === undefined)) {
      return 'no metrics';
    }
    const parts = [];
    if (metrics.validation_accuracy !== null && metrics.validation_accuracy !== undefined) {
      parts.push('result right ' + (Number(metrics.validation_accuracy) * 100).toFixed(2) + '%');
    }
    if (metrics.move_accuracy) parts.push('next move right ' + (Number(metrics.move_accuracy) * 100).toFixed(2) + '%');
    if (metrics.combined_loss !== null && metrics.combined_loss !== undefined) {
      parts.push('combined loss ' + Number(metrics.combined_loss).toFixed(3));
    }
    return parts.join(' · ');
  }

  function renderModelsList() {
    const list = $('models-list');
    list.replaceChildren();
    if (!app.models.length) {
      list.appendChild(make('p', 'models-empty', 'no models yet. upload one to start.'));
      return;
    }
    app.models.forEach((model) => {
      const card = make('article', 'model-card' + (model.is_active ? ' is-active' : ''));
      card.dataset.modelId = model.model_id;
      const top = make('div', 'model-card-top');
      top.appendChild(make('h3', 'model-name', model.name));
      if (model.is_active) top.appendChild(make('span', 'active-badge', 'active'));
      card.appendChild(top);
      const meta = make('div', 'model-meta', model.builtin ? 'built in' : 'added ' + formatDateTime(model.uploaded_at));
      if (model.uploaded_at) meta.title = model.uploaded_at;
      card.appendChild(meta);
      card.appendChild(make('div', 'model-metrics', modelMetricsText(model)));
      card.appendChild(make('div', 'model-sha', 'checkpoint sha256: ' + (model.checkpoint_sha256_short || '')));
      if (!model.is_active) {
        const actions = make('div', 'model-actions');
        const useButton = make('button', 'button', 'use this model');
        useButton.type = 'button';
        useButton.dataset.action = 'activate';
        useButton.dataset.modelId = model.model_id;
        const deleteButton = make('button', 'button danger-button', 'delete');
        deleteButton.type = 'button';
        deleteButton.dataset.action = 'delete';
        deleteButton.dataset.modelId = model.model_id;
        actions.append(useButton);
        if (!model.builtin) actions.append(deleteButton);
        card.appendChild(actions);
      }
      list.appendChild(card);
    });
  }

  async function activateModel(modelId) {
    if (app.busyModelAction) return;
    app.busyModelAction = true;
    try {
      const data = await apiFetch('/api/models/' + encodeURIComponent(modelId) + '/activate', { method: 'POST', body: '{}' });
      const state = data.state;
      delete data.state;
      app.lastOutcomeSignature = null;
      app.lastTopMovesSignature = null;
      app.lastChartSignature = null;
      commitState(state, {});
      showToast('model activated: ' + data.model.name, 'info');
      await loadModels();
    } catch (err) {
      showToast(err.message, 'error');
      await loadModels();
    } finally {
      app.busyModelAction = false;
    }
  }

  function openDeleteDialog(model) {
    app.deleteTarget = model;
    $('delete-text').textContent = 'delete "' + model.name + '"? this cannot be undone.';
    const dialog = $('delete-dialog');
    if (!dialog.open) dialog.showModal();
    $('delete-cancel').focus();
  }

  async function confirmDeleteModel() {
    if (!app.deleteTarget || app.busyModelAction) return;
    const target = app.deleteTarget;
    const button = $('delete-confirm');
    button.disabled = true;
    app.busyModelAction = true;
    try {
      const data = await apiFetch('/api/models/' + encodeURIComponent(target.model_id), { method: 'DELETE' });
      $('delete-dialog').close();
      app.deleteTarget = null;
      showToast('model deleted: ' + target.name, 'info');
      app.lastOutcomeSignature = null;
      app.lastTopMovesSignature = null;
      app.lastChartSignature = null;
      await loadModels();
      if (data.state && app.ready) syncState({ history: true });
    } catch (err) {
      showToast(err.message, 'error');
      $('delete-dialog').close();
      app.deleteTarget = null;
      await loadModels();
    } finally {
      button.disabled = false;
      app.busyModelAction = false;
    }
  }

  function setUploadProgress(percent, visible) {
    const wrap = $('upload-progress');
    wrap.hidden = !visible;
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    $('upload-bar-fill').style.width = clamped + '%';
    $('upload-bar').setAttribute('aria-valuenow', String(clamped));
    $('upload-percent').textContent = clamped + '%';
  }

  function showUploadResult(message, isError, metricsText) {
    const box = $('upload-result');
    box.hidden = false;
    box.classList.toggle('error', Boolean(isError));
    box.replaceChildren();
    box.appendChild(document.createTextNode(message));
    if (metricsText) box.appendChild(make('span', 'result-metrics', metricsText));
  }

  function resetUploadForm(keepProgress) {
    $('upload-form').reset();
    if (!keepProgress) setUploadProgress(0, false);
  }

  function handleUploadSubmit(event) {
    event.preventDefault();
    if (app.busyUpload) return;
    const name = $('model-name').value.trim();
    const checkpointInput = $('model-checkpoint');
    const configInput = $('model-config');
    const metricsInput = $('model-metrics');
    const checkpoint = checkpointInput.files && checkpointInput.files[0];
    const config = configInput.files && configInput.files[0];
    const metrics = metricsInput.files && metricsInput.files[0];
    if (!name) {
      setUploadProgress(0, false);
      showUploadResult('model name is required', true);
      $('model-name').focus();
      return;
    }
    if (name.length > 60) {
      setUploadProgress(0, false);
      showUploadResult('model name must be 60 characters or fewer', true);
      $('model-name').focus();
      return;
    }
    if (!checkpoint) {
      setUploadProgress(0, false);
      showUploadResult('checkpoint.pt is required', true);
      checkpointInput.focus();
      return;
    }
    if (!config) {
      setUploadProgress(0, false);
      showUploadResult('config.json is required', true);
      configInput.focus();
      return;
    }
    const total = checkpoint.size + config.size + (metrics ? metrics.size : 0);
    if (total > MAX_UPLOAD_BYTES || checkpoint.size > MAX_UPLOAD_BYTES || config.size > MAX_UPLOAD_BYTES || (metrics && metrics.size > MAX_UPLOAD_BYTES)) {
      setUploadProgress(0, false);
      showUploadResult('upload is too large: the limit is 1 GB (1024 MB)', true);
      return;
    }

    app.busyUpload = true;
    $('upload-btn').disabled = true;
    $('upload-result').hidden = true;
    setUploadProgress(0, true);
    window.ChessBackend.addModel(name, { checkpoint: checkpoint, config: config, metrics: metrics }, function (percent) {
      setUploadProgress(percent, true);
    }).then(function (model) {
      setUploadProgress(100, true);
      showUploadResult('model added: ' + model.name, false, 'metrics: ' + modelMetricsText(model));
      resetUploadForm(true);
      loadModels();
    }).catch(function (err) {
      setUploadProgress(0, false);
      showUploadResult(err.message, true);
    }).finally(function () {
      app.busyUpload = false;
      $('upload-btn').disabled = false;
    });
  }

  // ------------------------------------------------------------- confirm UI
  function askConfirm(title, text, confirmLabel) {
    const dialog = $('confirm-dialog');
    if (dialog.open) return Promise.resolve(false);
    $('confirm-heading').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-ok').textContent = confirmLabel;
    return new Promise((resolve) => {
      app.confirmResolver = resolve;
      dialog.showModal();
      $('confirm-cancel').focus();
    });
  }

  function resolveConfirm(value) {
    const dialog = $('confirm-dialog');
    const resolver = app.confirmResolver;
    app.confirmResolver = null;
    if (dialog.open) dialog.close();
    if (resolver) resolver(Boolean(value));
  }

  function openPromotionDialog(color) {
    const dialog = $('promotion-dialog');
    if (dialog.open) return Promise.resolve(null);
    dialog.dataset.color = color || 'w';
    dialog.querySelectorAll('.promo-button img').forEach((img) => {
      const code = img.closest('.promo-button').dataset.promo;
      img.src = 'vendor/pieces/' + (color || 'w') + PIECE_LETTERS[code] + '.png';
      img.alt = '';
    });
    return new Promise((resolve) => {
      app.promotionResolver = resolve;
      dialog.showModal();
      const first = dialog.querySelector('.promo-button');
      if (first) first.focus();
    });
  }

  function resolvePromotion(code) {
    const dialog = $('promotion-dialog');
    const resolver = app.promotionResolver;
    app.promotionResolver = null;
    if (dialog.open) dialog.close();
    if (resolver) resolver(code || null);
  }

  function openHelpDialog() {
    const dialog = $('help-dialog');
    if (!dialog.open) dialog.showModal();
  }

  // ------------------------------------------------------------- event wiring
  function bindEvents() {
    const boardEl = $('board');
    boardEl.addEventListener('click', onBoardClick);
    boardEl.addEventListener('keydown', onBoardKeydown);
    boardEl.addEventListener('focusin', function (event) {
      const square = squareNameFromElement(event.target.closest ? event.target.closest('.square-55d63') : null);
      if (square) {
        app.boardKeyboardActive = true;
        app.focusSquare = square;
        app.decorateScheduled = false;
        boardEl.querySelectorAll('.square-55d63').forEach((item) => {
          item.setAttribute('tabindex', item === event.target.closest('.square-55d63') ? '0' : '-1');
        });
      }
    });
    boardEl.addEventListener('focusout', function (event) {
      if (!boardEl.contains(event.relatedTarget)) app.boardKeyboardActive = false;
    });

    // Top bar inputs.
    [['white-name', 'white_name'], ['black-name', 'black_name']].forEach(([id, field]) => {
      $(id).addEventListener('change', function (event) {
        queueSettings({ [field]: event.target.value });
      });
    });
    [['white-elo', 'white_elo'], ['black-elo', 'black_elo']].forEach(([id, field]) => {
      const slider = $(id);
      const output = $(id + '-out');
      slider.addEventListener('input', function () {
        output.textContent = slider.value;
        slider.setAttribute('aria-valuetext', slider.value);
        queueSettings({ [field]: Number(slider.value) });
      });
      slider.addEventListener('change', function () {
        slider.setAttribute('aria-valuetext', slider.value);
      });
    });

    // New game dialog sliders.
    [['new-white-elo', 'new-white-elo-out'], ['new-black-elo', 'new-black-elo-out']].forEach(([id, outId]) => {
      const slider = $(id);
      const output = $(outId);
      slider.addEventListener('input', function () {
        output.textContent = slider.value;
        slider.setAttribute('aria-valuetext', slider.value);
      });
    });

    $('flip-btn').addEventListener('click', flipBoard);
    $('flip-btn-controls').addEventListener('click', flipBoard);
    $('undo-btn').addEventListener('click', undoMove);
    $('undo-btn-controls').addEventListener('click', undoMove);
    $('new-game-btn').addEventListener('click', openNewGameDialog);
    $('save-game-btn').addEventListener('click', saveGame);
    $('export-pgn-btn').addEventListener('click', exportPgn);
    $('new-game-cancel').addEventListener('click', function () { $('new-game-dialog').close(); });
    $('new-game-start').addEventListener('click', startNewGame);

    $('models-btn').addEventListener('click', openModelsDrawer);
    $('close-models-btn').addEventListener('click', closeModelsDrawer);
    $('models-drawer').addEventListener('click', function (event) {
      if (event.target === $('models-drawer')) closeModelsDrawer();
    });
    $('upload-form').addEventListener('submit', handleUploadSubmit);

    $('models-list').addEventListener('click', function (event) {
      const button = event.target.closest ? event.target.closest('button[data-action]') : null;
      if (!button) return;
      const modelId = button.dataset.modelId;
      const model = app.models.find((item) => item.model_id === modelId);
      if (!model) return;
      if (button.dataset.action === 'activate') activateModel(modelId);
      else if (button.dataset.action === 'delete') openDeleteDialog(model);
    });

    $('delete-cancel').addEventListener('click', function () {
      app.deleteTarget = null;
      $('delete-dialog').close();
    });
    $('delete-confirm').addEventListener('click', confirmDeleteModel);
    $('delete-dialog').addEventListener('close', function () { app.deleteTarget = null; });

    $('help-btn').addEventListener('click', openHelpDialog);
    $('help-close').addEventListener('click', function () { $('help-dialog').close(); });

    $('confirm-cancel').addEventListener('click', function () { resolveConfirm(false); });
    $('confirm-ok').addEventListener('click', function () { resolveConfirm(true); });
    $('confirm-dialog').addEventListener('cancel', function (event) {
      event.preventDefault();
      resolveConfirm(false);
    });
    $('confirm-dialog').addEventListener('close', function () {
      if (app.confirmResolver) resolveConfirm(false);
    });

    $('promotion-dialog').querySelectorAll('.promo-button').forEach((button) => {
      button.addEventListener('click', function () { resolvePromotion(button.dataset.promo); });
    });
    $('promotion-cancel').addEventListener('click', function () { resolvePromotion(null); });
    $('promotion-dialog').addEventListener('cancel', function (event) {
      event.preventDefault();
      resolvePromotion(null);
    });
    $('promotion-dialog').addEventListener('close', function () {
      if (app.promotionResolver) resolvePromotion(null);
    });

    // Dynamic lists.
    $('top-moves-body').addEventListener('click', function (event) {
      const row = event.target.closest ? event.target.closest('.top-move-row') : null;
      if (!row || app.busyMove || !app.ready) return;
      const uci = row.dataset.uci;
      if (!legalVerboseMoves().some((move) => (move.from + move.to + (move.promotion || '')) === uci)) return;
      requestPlay(uci, row.dataset.target);
    });

    $('moves-body').addEventListener('click', function (event) {
      const button = event.target.closest ? event.target.closest('.move-item') : null;
      if (!button) return;
      goToPly(Number(button.dataset.ply));
    });

    $('chart-body').addEventListener('click', function (event) {
      const hit = event.target.closest ? event.target.closest('.chart-hit') : null;
      if (hit) goToPly(Number(hit.dataset.ply));
    });
    $('chart-body').addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
      const hit = event.target.closest ? event.target.closest('.chart-hit') : null;
      if (!hit) return;
      event.preventDefault();
      event.stopPropagation();
      goToPly(Number(hit.dataset.ply));
    });

    // Global keyboard shortcuts.
    document.addEventListener('keydown', function (event) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('dialog[open]')) return;
      const target = event.target;
      if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const key = event.key;
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        if (target && target.closest && target.closest('#board')) return;
        if (!app.state) return;
        event.preventDefault();
        goToPly(app.viewPly + (key === 'ArrowRight' ? 1 : -1));
        return;
      }
      if (key === '?') {
        event.preventDefault();
        openHelpDialog();
        return;
      }
      const lower = key.length === 1 ? key.toLowerCase() : key;
      if (lower === 'u') { event.preventDefault(); undoMove(); }
      else if (lower === 'n') { event.preventDefault(); openNewGameDialog(); }
      else if (lower === 'f') { event.preventDefault(); flipBoard(); }
      else if (lower === 's') { event.preventDefault(); saveGame(); }
    });

    // Native dialog close events clean up their state.
    $('new-game-dialog').addEventListener('close', function () { $('new-game-start').disabled = false; });
    $('models-drawer').addEventListener('close', function () {
      if (app.busyUpload) {
        // The upload continues in the background so a finished upload is not lost.
      }
    });

    reducedMotionQuery.addEventListener('change', function () {
      if (reducedMotionQuery.matches) cancelFx();
    });

    // Phones may close the app without warning, so save as soon as it is hidden.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') saveSettingsNow();
    });
    window.addEventListener('pagehide', saveSettingsNow);
  }

  function saveSettingsNow() {
    if (!app.settingsTimer || !app.ready) return;
    try { window.ChessBackend.saveSettingsNow(app.settingsPayload); } catch (_err) { /* the timer reports it */ }
  }

  function configureMode() {
    document.body.classList.toggle('storybook-ui', uiMode === 'storybook');
    document.body.classList.toggle('classic-ui', uiMode === 'classic');
    const modeLink = $('mode-link');
    if (uiMode === 'classic') {
      $('mode-label').textContent = 'classic ui';
      modeLink.textContent = 'open animated ui';
      modeLink.href = '?ui=storybook';
      modeLink.setAttribute('aria-label', 'open the animated storybook ui');
    } else {
      $('mode-label').textContent = 'storybook mode';
      modeLink.textContent = 'open classic ui';
      modeLink.href = '?ui=classic';
      modeLink.setAttribute('aria-label', 'open the classic static ui');
    }
  }

  // Used by picture.js to show the position it has read.
  window.ChessApp = {
    show: function (data) {
      app.lastSaveNote = '';
      app.selected = null;
      app.legalTargets = [];
      app.lastMovesSignature = app.lastChartSignature = app.lastTopMovesSignature = app.lastOutcomeSignature = null;
      commitState(data, { afterNew: true });
    },
    elo: function () { return app.state ? app.state.elo : { white: 1500, black: 1500 }; },
    toast: showToast
  };

  function init() {
    configureMode();
    bindEvents();
    initBoard();
    connectLoop();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
