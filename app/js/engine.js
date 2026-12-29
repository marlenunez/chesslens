// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/** Main-thread handle for one Stockfish worker (one active search at a time). */
export class Engine {
  constructor() {
    this.worker = new Worker(new URL('./engine-worker.js', import.meta.url), { type: 'module' });
    this._handlers = new Map();
    this._lastError = null;
    this._log = null;
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'log') { this._log?.(m.message); return; }
      if (m.type === 'error') {
        const h = this._handlers.get(m.id);
        const err = new Error(m.message);
        if (h) {
          this._handlers.delete(m.id);
          h.error?.(err);
        } else {
          this._lastError?.(err);
        }
        return;
      }
      if (m.type !== 'info' && m.type !== 'bestmove') return;
      const h = this._handlers.get(m.id);
      if (!h) return;
      if (m.type === 'info') h.info?.(m);
      else {
        this._handlers.delete(m.id);
        h.best?.(m);
      }
    };
    this.worker.onerror = (e) => {
      const err = new Error(e.message || 'Engine worker failed to load');
      const handlers = [...this._handlers.values()];
      this._handlers.clear();
      if (handlers.length) for (const h of handlers) h.error?.(err);
      else this._lastError?.(err);
    };
  }

  analyze({ fen, id = 1, multiPV = 3, movetime = 3000, onInfo, onBest, onError }) {
    this._handlers.set(id, { info: onInfo, best: onBest, error: onError });
    this.worker.postMessage({ type: 'analyze', id, fen, multiPV, movetime });
  }

  stop() {
    try { this.worker.postMessage({ type: 'stop' }); } catch { /* ignore */ }
  }

  terminate() {
    try { this.worker.terminate(); } catch { /* ignore */ }
    this._handlers.clear();
  }
}
