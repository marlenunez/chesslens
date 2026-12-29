// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/** Chess-domain helpers: FEN building, eval formatting, PV replay via chess.js. */
import { Chess } from '../vendor/chessjs/chess.js';

const PIECE_NAMES = {
  K: 'White king', Q: 'White queen', R: 'White rook', B: 'White bishop', N: 'White knight', P: 'White pawn',
  k: 'Black king', q: 'Black queen', r: 'Black rook', b: 'Black bishop', n: 'Black knight', p: 'Black pawn',
};
export function pieceLongName(ch) { return ch ? PIECE_NAMES[ch] || ch : 'empty'; }

/** Castling rights that are actually plausible for a placement (kings/rooks on home squares). */
export function castlingRights(pieces) {
  let r = '';
  if (pieces[7]?.[4] === 'K') {
    if (pieces[7][7] === 'R') r += 'K';
    if (pieces[7][0] === 'R') r += 'Q';
  }
  if (pieces[0]?.[4] === 'k') {
    if (pieces[0][7] === 'r') r += 'k';
    if (pieces[0][0] === 'r') r += 'q';
  }
  return r || '-';
}

export function buildFen(placement, side, rights) {
  return `${placement} ${side === 'black' ? 'b' : 'w'} ${rights || '-'} - 0 1`;
}

/**
 * Rough orientation check: positive when the pieces look like White is at the
 * bottom (canonical view), negative when the board is drawn from Black's side.
 * Kings and pawns carry most of the weight; sparse endgames may score ~0.
 */
export function orientationScore(pieces) {
  let s = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = pieces[r][c];
      if (!p) continue;
      const white = p === p.toUpperCase();
      const type = p.toLowerCase();
      const w = type === 'k' ? 2.2 : type === 'p' ? 1.2 : type === 'q' || type === 'r' || type === 'b' || type === 'n' ? 0.3 : 0;
      if (white) {
        if (r >= 6) s += w; else if (r <= 1) s -= w;
        else if (type === 'p') { if (r === 5) s += 0.5; else if (r === 2) s -= 0.5; }
      } else {
        if (r <= 1) s += w; else if (r >= 6) s -= w;
        else if (type === 'p') { if (r === 2) s += 0.5; else if (r === 5) s -= 0.5; }
      }
    }
  }
  return s;
}

export function rotatePieces(pieces) {
  return pieces.map((row, r) => row.map((_, c) => pieces[7 - r][7 - c]));
}

/** Count kings; returns review issues that block analysis. */
export function positionIssues(pieces) {
  let wk = 0, bk = 0;
  for (const row of pieces) for (const ch of row) { if (ch === 'K') wk++; else if (ch === 'k') bk++; }
  const issues = [];
  if (wk === 0) issues.push('White king is missing');
  else if (wk > 1) issues.push('There is more than one white king');
  if (bk === 0) issues.push('Black king is missing');
  else if (bk > 1) issues.push('There is more than one black king');
  return issues;
}

/**
 * When the side to move has no legal move, tell checkmate from stalemate
 * (the engine only reports "bestmove (none)" for both). Returns null when the
 * position is not terminal or cannot be parsed by chess.js.
 */
export function noMovesOutcome(placement, side, rights) {
  let chess = null;
  try { chess = new Chess(buildFen(placement, side, rights)); } catch {
    try { chess = new Chess(buildFen(placement, side, '-')); } catch { return null; }
  }
  try {
    if (chess.isCheckmate()) return { checkmate: true, winner: side === 'white' ? 'black' : 'white' };
    if (chess.isStalemate()) return { checkmate: false, winner: null };
  } catch { /* ignore */ }
  return null;
}

/** Local checkmate/stalemate detection for any displayed FEN (no engine call needed). */
export function fenOutcome(fen) {
  let chess = null;
  try { chess = new Chess(fen); } catch { return null; }
  const side = (fen.split(' ')[1] || 'w') === 'b' ? 'black' : 'white';
  try {
    if (chess.isCheckmate()) return { checkmate: true, winner: side === 'white' ? 'black' : 'white' };
    if (chess.isStalemate()) return { checkmate: false, winner: null };
  } catch { /* ignore */ }
  return null;
}

/** Convert Stockfish's side-to-move score into a White-POV score. */
export function toWhiteScore(score, side) {
  if (!score) return null;
  const sign = side === 'black' ? -1 : 1;
  return { type: score.type, value: score.value * sign };
}

/**
 * +0.31 / −1.42 for centipawn scores (U+2212 minus for a cleaner look).
 * Mates use the common analysis notation from White's point of view:
 *   #3   White mates in 3
 *   #-3  Black mates in 3
 * (Stockfish itself only reports `score mate N`, relative to the side to move;
 * the "#N" / "#-N" rendering is this UI's formatting.)
 */
export function formatEval(w) {
  if (!w) return '…';
  if (w.type === 'mate') {
    const n = w.value;
    return n ? `#${n}` : '#'; // negative moves to mate render as #-3
  }
  const rounded = Math.round(w.value) / 100;
  if (rounded === 0) return '0.00';
  const s = Math.abs(rounded).toFixed(2);
  return `${rounded > 0 ? '+' : '\u2212'}${s}`;
}

export function evalSign(w) {
  if (!w) return 'eq';
  if (w.type === 'mate') return w.value > 0 ? 'pos' : w.value < 0 ? 'neg' : 'eq';
  if (w.value > 20) return 'pos';
  if (w.value < -20) return 'neg';
  return 'eq';
}

export function evalLabel(w) {
  if (!w) return 'Thinking';
  if (w.type === 'mate') {
    if (!w.value) return 'Checkmate';
    return w.value > 0 ? `White mates in ${w.value}` : `Black mates in ${-w.value}`;
  }
  const cp = w.value;
  const abs = Math.abs(cp);
  if (abs <= 25) return 'Dead even';
  const who = cp > 0 ? 'White' : 'Black';
  if (abs <= 70) return `${who} is slightly better`;
  if (abs <= 180) return `${who} is clearly better`;
  return `${who} is winning`;
}

/** White's share of the bar (0 = all black, 1 = all white). */
export function winFraction(w) {
  if (!w) return 0.5;
  let f;
  if (w.type === 'mate') f = w.value > 0 ? 1 : w.value < 0 ? 0 : 0.5;
  else f = 1 / (1 + Math.exp(-0.00368208 * w.value));
  return Math.max(0.03, Math.min(0.97, f));
}

export function boardToPieces(board) {
  return board.map((row) => row.map((sq) => (sq ? (sq.color === 'w' ? sq.type.toUpperCase() : sq.type) : '')));
}

function makeTokens(moves) {
  return moves.map((m, i) => {
    let prefix = '';
    if (m.color === 'w') prefix = `${m.num}.`;
    else if (i === 0) prefix = `${m.num}\u2026`;
    return { prefix, san: m.san, color: m.color, num: m.num };
  });
}

/**
 * Replay a UCI principal variation from a FEN using chess.js. If the exact FEN
 * is rejected (e.g. the side not to move is in check), retry without castling
 * rights. Returns the per-ply board positions, SAN moves and display tokens.
 */
export function replayLine(fen, pv, fallbackFen = null) {
  let chess = null;
  try { chess = new Chess(fen); } catch {
    try { chess = new Chess(fallbackFen || `${fen.split(' ').slice(0, 3).join(' ')} - - 0 1`); } catch { chess = null; }
  }
  if (!chess) return { ok: false, positions: [], moves: [], tokens: [], fens: [] };
  const parts = fen.split(' ');
  let num = parseInt(parts[5] || '1', 10) || 1;
  const positions = [boardToPieces(chess.board())];
  const fens = [chess.fen()];
  const moves = [];
  for (const uci of pv) {
    let mv = null;
    try {
      mv = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) || undefined });
    } catch { mv = null; }
    if (!mv) break;
    moves.push({ uci, san: mv.san, color: mv.color, from: mv.from, to: mv.to, num });
    if (mv.color === 'b') num++;
    positions.push(boardToPieces(chess.board()));
    fens.push(chess.fen());
  }
  return { ok: true, positions, moves, tokens: makeTokens(moves), fens };
}

export function tokensToText(tokens) {
  return tokens.map((t) => `${t.prefix ? `${t.prefix} ` : ''}${t.san}`).join(' ');
}

export function uciToText(pv) {
  return pv.map((u, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${u}` : u)).join(' ');
}

export function formatNodes(n) {
  if (!n) return '0';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}
