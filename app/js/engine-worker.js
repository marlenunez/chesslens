// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/**
 * Stockfish 19 (WASM) worker. One worker runs at most one active search:
 * main thread posts {type:'analyze', id, fen, multiPV, movetime}; a newer
 * analyze (or stop) cancels the active search first, then the latest pending
 * request starts. Worker streams back {type:'info', ...} and {type:'bestmove'}.
 */
import Stockfish from '../vendor/stockfish/sf_19_smallnet.js';

let sf = null;
let readyPromise = null;
let readyResolve = null;
let isReady = false;
let active = null;   // { id } search currently running in Stockfish
let pending = null;  // latest analyze request waiting to start
let running = false; // pump loop active
let gotBest = false;
let bestWaiters = [];

function onLine(line) {
  if (!line) return;
  const text = line.trim();
  if (!isReady && text === 'uciok') {
    isReady = true;
    readyResolve?.();
    readyResolve = null;
    return;
  }
  if (text.startsWith('info ') && text.includes(' pv ')) {
    if (!active) return;
    const tokens = text.split(/\s+/);
    const info = { id: active.id, depth: 0, seldepth: 0, multipv: 1, score: null, nodes: 0, nps: 0, time: 0, pv: [] };
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === 'depth') info.depth = +tokens[++i];
      else if (t === 'seldepth') info.seldepth = +tokens[++i];
      else if (t === 'multipv') info.multipv = +tokens[++i];
      else if (t === 'nodes') info.nodes = +tokens[++i];
      else if (t === 'nps') info.nps = +tokens[++i];
      else if (t === 'time') info.time = +tokens[++i];
      else if (t === 'score') {
        const kind = tokens[++i];
        const val = +tokens[++i];
        info.score = { type: kind === 'mate' ? 'mate' : 'cp', value: val };
        // bound markers ("lowerbound"/"upperbound") appear right after the value: still usable
        if (tokens[i + 1] === 'lowerbound' || tokens[i + 1] === 'upperbound') info.bound = tokens[++i];
      } else if (t === 'pv') {
        info.pv = tokens.slice(i + 1).filter((m) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m));
        break;
      }
    }
    if (info.score && info.pv.length) self.postMessage({ type: 'info', ...info });
    return;
  }
  if (text.startsWith('bestmove')) {
    const move = text.split(/\s+/)[1];
    if (active && !gotBest) {
      gotBest = true;
      const id = active.id;
      active = null;
      self.postMessage({ type: 'bestmove', id, move });
      const waiters = bestWaiters;
      bestWaiters = [];
      for (const w of waiters) w();
    }
  }
}

function ensureEngine() {
  if (isReady && sf) return Promise.resolve();
  if (!readyPromise) {
    readyPromise = (async () => {
      if (!sf) {
        sf = await Stockfish({
          listen: onLine,
          onError: (msg) => self.postMessage({ type: 'log', message: String(msg) }),
        });
      }
      // This build ships without an embedded network: without loading the NNUE
      // buffer Stockfish can only search but evaluates every position as ~0.00.
      const nnueName = sf.getRecommendedNnue?.() || 'nn-61e7af4bb97d.nnue';
      const nnueUrl = new URL(`../vendor/stockfish/${nnueName}`, import.meta.url).href;
      const resp = await fetch(nnueUrl);
      if (!resp.ok) throw new Error(`Could not load neural network (${resp.status})`);
      const nnue = new Uint8Array(await resp.arrayBuffer());
      sf.setNnueBuffer(nnue, 0);
      const ready = new Promise((r) => { readyResolve = r; });
      sf.uci('uci');
      await ready;
      sf.uci('setoption name Threads value 1');
      sf.uci('setoption name Hash value 32');
      sf.uci('setoption name MultiPV value 3');
    })().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

function startRequest(msg) {
  active = { id: msg.id };
  gotBest = false;
  sf.uci(`setoption name MultiPV value ${msg.multiPV ?? 3}`);
  sf.uci('ucinewgame');
  sf.uci('isready');
  sf.uci(`position fen ${msg.fen}`);
  sf.uci(`go movetime ${msg.movetime ?? 3000}`);
}

async function runLoop() {
  if (running) return;
  running = true;
  try {
    while (pending) {
      const bootMsg = pending;
      try { await ensureEngine(); } catch (err) {
        const errId = pending?.id ?? bootMsg.id;
        pending = null;
        self.postMessage({ type: 'error', id: errId, message: String(err?.message ?? err) });
        break;
      }
      if (!pending) break;
      if (active) {
        await new Promise((resolve) => {
          bestWaiters.push(resolve);
          sf.uci('stop');
        });
      }
      if (!pending) break;
      const msg = pending;
      pending = null;
      startRequest(msg);
    }
  } finally {
    running = false;
    if (pending) runLoop();
  }
}

self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'analyze') {
    pending = msg;
    runLoop();
  } else if (msg.type === 'stop') {
    pending = null;
    if (sf && active) sf.uci('stop');
  }
};

// Warm the WASM engine as soon as the worker is created (root workers post an
// analyze immediately; the opt-in live-eval worker can load NNUE while idle).
ensureEngine().catch(() => { /* retried with UI feedback on the first analyze */ });
