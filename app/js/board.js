// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/** Board rendering helpers (DOM grid + SVG arrow overlay). */
const FILES = 'abcdefgh';
const WHITE = new Set(['K', 'Q', 'R', 'B', 'N', 'P']);

export function pieceSrc(ch) {
  const white = WHITE.has(ch);
  return `/assets/pieces/cburnett/${white ? 'w' : 'b'}${ch.toUpperCase()}.svg`;
}
export function squareName(r, c) { return FILES[c] + (8 - r); }
export function nameToRC(name) { return { r: 8 - Number(name[1]), c: FILES.indexOf(name[0]) }; }
export function coordToRC(square) { return nameToRC(square); }

/** Create a board controller bound to an element. */
export function createBoard(el, { interactive = false, onTap = null } = {}) {
  el.classList.add('board');
  if (interactive) {
    el.addEventListener('click', (e) => {
      const sq = e.target.closest('.sq');
      if (!sq || !el.contains(sq)) return;
      onTap?.(Number(sq.dataset.r), Number(sq.dataset.c));
    });
  }
  return {
    /**
     * @param {object} o
     * @param {string[][]} o.pieces 8x8 FEN chars / '' (row 0 = rank 8)
     * @param {'white'|'black'} [o.orientation]
     * @param {Set<number>|null} [o.uncertain] indices r*8+c
     * @param {{r:number,c:number}|null} [o.selected]
     * @param {{from:{r:number,c:number}, to:{r:number,c:number}}|null} [o.lastMove]
     */
    update({ pieces, orientation = 'white', uncertain = null, selected = null, lastMove = null }) {
      const flip = orientation === 'black';
      const html = [];
      for (let dr = 0; dr < 8; dr++) {
        for (let dc = 0; dc < 8; dc++) {
          const r = flip ? 7 - dr : dr;
          const c = flip ? 7 - dc : dc;
          const ch = pieces[r][c];
          const light = ((r + c) & 1) === 0;
          const cls = ['sq', light ? 'light' : 'dark'];
          const idx = r * 8 + c;
          if (uncertain && uncertain.has(idx)) cls.push('uncertain');
          if (selected && selected.r === r && selected.c === c) cls.push('selected');
          if (lastMove && ((lastMove.from.r === r && lastMove.from.c === c) || (lastMove.to.r === r && lastMove.to.c === c))) cls.push('last');
          const label = `${squareName(r, c)}${ch ? `, ${ch === ch.toUpperCase() ? 'white' : 'black'} ${pieceName(ch)}` : ', empty'}`;
          const inner = ch ? `<img class="piece" src="${pieceSrc(ch)}" alt="" draggable="false">` : '';
          if (interactive) html.push(`<button type="button" class="${cls.join(' ')}" data-r="${r}" data-c="${c}" aria-label="${label}">${inner}</button>`);
          else html.push(`<div class="${cls.join(' ')}" data-r="${r}" data-c="${c}" role="img" aria-label="${label}">${inner}</div>`);
        }
      }
      el.innerHTML = html.join('');
    },
  };
}

function pieceName(ch) {
  const map = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };
  return map[ch.toUpperCase()];
}

/** Convert board coords (row 0 = rank 8) to algebraic square name. */
export function rcToSquare(r, c) { return squareName(r, c); }

/** Map (r,c) board coords to display viewBox coords (col+0.5,row+0.5). */
function displayPoint(r, c, orientation) {
  const flip = orientation === 'black';
  const dc = flip ? 7 - c : c;
  const dr = flip ? 7 - r : r;
  return { x: dc + 0.5, y: dr + 0.5 };
}

/** SVG markup for an arrow from square A to square B (coords given in UCI like 'e2'). */
export function arrowMarkup(from, to, orientation = 'white', color = '#ffd166') {
  if (!from || !to) return '';
  const a = /^[a-h][1-8]$/.test(from) ? nameToRC(from) : from;
  const b = /^[a-h][1-8]$/.test(to) ? nameToRC(to) : to;
  if (!a || !b) return '';
  const p1 = displayPoint(a.r, a.c, orientation), p2 = displayPoint(b.r, b.c, orientation);
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const sx = p1.x + ux * 0.2, sy = p1.y + uy * 0.2;
  const tipX = p2.x - ux * 0.12, tipY = p2.y - uy * 0.12;
  const baseX = tipX - ux * 0.36, baseY = tipY - uy * 0.36;
  const hw = 0.215;
  const lineEndX = baseX + ux * 0.03, lineEndY = baseY + uy * 0.03;
  const line = `x1="${sx.toFixed(3)}" y1="${sy.toFixed(3)}" x2="${lineEndX.toFixed(3)}" y2="${lineEndY.toFixed(3)}"`;
  const points = `${tipX.toFixed(3)},${tipY.toFixed(3)} ${(baseX - uy * hw).toFixed(3)},${(baseY + ux * hw).toFixed(3)} ${(baseX + uy * hw).toFixed(3)},${(baseY - ux * hw).toFixed(3)}`;
  const outline = '#0c1118';
  return `<line ${line} stroke="${outline}" stroke-width="0.21" stroke-linecap="round" opacity="0.72"/>` +
    `<polygon points="${points}" fill="${outline}" stroke="${outline}" stroke-width="0.09" stroke-linejoin="round" opacity="0.72"/>` +
    `<line ${line} stroke="${color}" stroke-width="0.13" stroke-linecap="round" opacity="0.96"/>` +
    `<polygon points="${points}" fill="${color}" opacity="0.96"/>`;
}

/** 8x8 chars from chess.js board() output. */
export function charsFromChessBoard(board) {
  return board.map((row) => row.map((sq) => (sq ? (sq.color === 'w' ? sq.type.toUpperCase() : sq.type) : '')));
}

export function clonePieces(pieces) { return pieces.map((row) => row.slice()); }

export function emptyPieces() { return Array.from({ length: 8 }, () => new Array(8).fill('')); }
