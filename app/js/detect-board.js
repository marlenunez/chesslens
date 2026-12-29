// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/**
 * Board detector — locates an axis-aligned 8x8 chess board in an image using a
 * checkerboard colour-alternation score. Pure JS, no DOM dependencies.
 *
 * Idea: a chess board is two interleaved sets of 32 same-coloured squares.
 * For a candidate (x0, y0, cellSize) we sample the four corners of every square
 * (pieces sit in the middle, corners show the square colour) and measure how
 * cleanly the samples split into two colour classes by parity. The true grid
 * maximises between-class contrast / within-class noise.
 *
 * Search: coarse multi-scale scan (fine enough that the true grid is always
 * hit within tolerance) -> local coordinate-descent refinement of top hits.
 */

const INSET = 0.18; // corner sample position inside each square
const COARSE_CELLS = [0, 3, 6]; // 3x3 cells sampled during the coarse scan

function boxDownscale(rgba, W, H, w, h) {
  // area-averaged RGB planes (Float32)
  const r = new Float32Array(w * h), g = new Float32Array(w * h), b = new Float32Array(w * h);
  const sx = W / w, sy = H / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(H, Math.ceil((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(W, Math.ceil((x + 1) * sx)));
      let sr = 0, sg = 0, sb = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        let idx = (yy * W + x0) * 4;
        for (let xx = x0; xx < x1; xx++, idx += 4) {
          sr += rgba[idx]; sg += rgba[idx + 1]; sb += rgba[idx + 2]; n++;
        }
      }
      const o = y * w + x;
      r[o] = sr / n; g[o] = sg / n; b[o] = sb / n;
    }
  }
  return { r, g, b, w, h };
}

/**
 * @param {Uint8ClampedArray|Uint8Array} rgba full-resolution RGBA pixels
 * @param {number} width
 * @param {number} height
 * @returns {{x:number,y:number,size:number,score:number,confidence:number,found:boolean}}
 */
export function detectBoard(rgba, width, height, opts = {}) {
  const workMax = opts.workSize ?? 400;
  const scale = Math.min(1, workMax / Math.max(width, height));
  const w = Math.max(32, Math.round(width * scale));
  const h = Math.max(32, Math.round(height * scale));
  const { r, g, b } = boxDownscale(rgba, width, height, w, h);

  const colorR = new Float32Array(64), colorG = new Float32Array(64), colorB = new Float32Array(64);

  // Evaluate a candidate grid. When `coarse` is true only 9 cells and one
  // sample per corner are used (much cheaper, used for the global scan).
  function evaluate(x0, y0, s, coarse) {
    const inset = s * INSET;
    const count = coarse ? 3 : 8;
    let s0r = 0, s0g = 0, s0b = 0, s1r = 0, s1g = 0, s1b = 0, c0 = 0, c1 = 0;
    for (let a = 0; a < count; a++) {
      const ci = coarse ? COARSE_CELLS[a] : a;
      const px = x0 + ci * s;
      for (let d = 0; d < count; d++) {
        const cj = coarse ? COARSE_CELLS[d] : d;
        const py = y0 + cj * s;
        let ax, ay, v, cr = 0, cg = 0, cb = 0;
        // four corners: top-left, top-right, bottom-left, bottom-right
        ax = (px + inset) | 0; ay = (py + inset) | 0; if (ax < 0) ax = 0; else if (ax >= w) ax = w - 1; if (ay < 0) ay = 0; else if (ay >= h) ay = h - 1;
        v = ay * w + ax; cr += r[v]; cg += g[v]; cb += b[v];
        ax = (px + s - inset) | 0; ay = (py + inset) | 0; if (ax < 0) ax = 0; else if (ax >= w) ax = w - 1; if (ay < 0) ay = 0; else if (ay >= h) ay = h - 1;
        v = ay * w + ax; cr += r[v]; cg += g[v]; cb += b[v];
        ax = (px + inset) | 0; ay = (py + s - inset) | 0; if (ax < 0) ax = 0; else if (ax >= w) ax = w - 1; if (ay < 0) ay = 0; else if (ay >= h) ay = h - 1;
        v = ay * w + ax; cr += r[v]; cg += g[v]; cb += b[v];
        ax = (px + s - inset) | 0; ay = (py + s - inset) | 0; if (ax < 0) ax = 0; else if (ax >= w) ax = w - 1; if (ay < 0) ay = 0; else if (ay >= h) ay = h - 1;
        v = ay * w + ax; cr += r[v]; cg += g[v]; cb += b[v];
        cr *= 0.25; cg *= 0.25; cb *= 0.25;
        const k = (ci << 3) | cj;
        colorR[k] = cr; colorG[k] = cg; colorB[k] = cb;
        if (((ci + cj) & 1) === 0) { s0r += cr; s0g += cg; s0b += cb; c0++; }
        else { s1r += cr; s1g += cg; s1b += cb; c1++; }
      }
    }
    const m0r = s0r / c0, m0g = s0g / c0, m0b = s0b / c0;
    const m1r = s1r / c1, m1g = s1g / c1, m1b = s1b / c1;
    const contrast = Math.sqrt((m0r - m1r) ** 2 + (m0g - m1g) ** 2 + (m0b - m1b) ** 2);
    if (contrast < 8) return 0;
    // within-class mean absolute deviation (robust to highlights/arrows/pieces)
    let d0 = 0, d1 = 0;
    for (let a = 0; a < count; a++) {
      const ci = coarse ? COARSE_CELLS[a] : a;
      for (let d = 0; d < count; d++) {
        const cj = coarse ? COARSE_CELLS[d] : d;
        const k = (ci << 3) | cj;
        if (((ci + cj) & 1) === 0) d0 += Math.abs(colorR[k] - m0r) + Math.abs(colorG[k] - m0g) + Math.abs(colorB[k] - m0b);
        else d1 += Math.abs(colorR[k] - m1r) + Math.abs(colorG[k] - m1g) + Math.abs(colorB[k] - m1b);
      }
    }
    const noise = (d0 / c0 + d1 / c1) / 6;
    return contrast / (noise + 5);
  }

  // ---------- coarse multi-scale scan ----------
  // For every scale we keep a few well-separated position peaks. The 9-cell
  // score is only a cheap pre-filter and suffers from aliasing, so every
  // surviving candidate is re-scored with the full 64-cell evaluation before
  // any expensive local refinement.
  const minDim = Math.min(w, h);
  const sMin = Math.max(8, minDim / 26);
  const sMax = minDim / 8;
  const ratio = 1.008;
  const perScale = 5;
  const seeds = [];
  for (let s = sMin; s <= sMax * 1.0001; s *= ratio) {
    const span = 8 * s;
    const step = s * 0.25;
    const maxX = w - span, maxY = h - span;
    if (maxX < -0.5 || maxY < -0.5) continue;
    const peaks = []; // per-scale position peaks (coarse score)
    let minPeak = Infinity;
    for (let y0 = 0; y0 <= maxY + 0.01; y0 += step) {
      for (let x0 = 0; x0 <= maxX + 0.01; x0 += step) {
        const sc = evaluate(x0, y0, s, true);
        if (sc <= 0 || (peaks.length >= perScale && sc <= minPeak)) continue;
        let merged = false;
        for (let i = 0; i < peaks.length; i++) {
          const c = peaks[i];
          if (Math.abs(c.x0 - x0) < 0.45 * s && Math.abs(c.y0 - y0) < 0.45 * s) {
            if (sc > c.score) { c.x0 = x0; c.y0 = y0; c.score = sc; }
            merged = true;
            break;
          }
        }
        if (!merged) {
          peaks.push({ x0, y0, score: sc });
          if (peaks.length > perScale) {
            let wi = 0;
            for (let i = 1; i < peaks.length; i++) if (peaks[i].score < peaks[wi].score) wi = i;
            peaks.splice(wi, 1);
          }
        }
        if (peaks.length >= perScale) minPeak = Math.min(...peaks.map((c) => c.score));
      }
    }
    for (const p of peaks) seeds.push({ x0: p.x0, y0: p.y0, s, coarse: p.score });
  }

  // ---------- full-score re-ranking of coarse seeds ----------
  for (const c of seeds) c.score = evaluate(c.x0, c.y0, c.s, false);
  seeds.sort((a, b2) => b2.score - a.score);
  const top = [];
  for (const c of seeds) {
    const cx = c.x0 + 4 * c.s, cy = c.y0 + 4 * c.s;
    let isDup = false;
    for (const k of top) {
      const kx = k.x0 + 4 * k.s, ky = k.y0 + 4 * k.s;
      if (Math.hypot(cx - kx, cy - ky) < 0.4 * c.s && Math.abs(c.s - k.s) < 0.05 * c.s) { isDup = true; break; }
    }
    if (!isDup) top.push(c);
    if (top.length >= 10) break;
  }
  if (opts.debug) console.log('top full-score seeds:', top.map((c) => `(${c.x0.toFixed(1)},${c.y0.toFixed(1)},s=${c.s.toFixed(2)}) full=${c.score.toFixed(2)} coarse=${c.coarse.toFixed(2)}`).join('\n  '));

  // ---------- local refinement of top candidates ----------
  let best = null;
  for (const seed of top) {
    let { x0, y0, s } = seed;
    let cur = seed.score;
    let dx = s * 0.06, dy = s * 0.06, ds = s * 0.006;
    for (let iter = 0; iter < 300 && (dx > 0.03 || ds > s * 0.0003); iter++) {
      let improved = false;
      let v = evaluate(x0 + dx, y0, s, false);
      if (v > cur + 1e-6) { x0 += dx; cur = v; improved = true; } else {
        v = evaluate(x0 - dx, y0, s, false);
        if (v > cur + 1e-6) { x0 -= dx; cur = v; improved = true; }
      }
      v = evaluate(x0, y0 + dy, s, false);
      if (v > cur + 1e-6) { y0 += dy; cur = v; improved = true; } else {
        v = evaluate(x0, y0 - dy, s, false);
        if (v > cur + 1e-6) { y0 -= dy; cur = v; improved = true; }
      }
      v = evaluate(x0, y0, s + ds, false);
      if (v > cur + 1e-6) { s += ds; cur = v; improved = true; } else {
        v = evaluate(x0, y0, s - ds, false);
        if (v > cur + 1e-6) { s -= ds; cur = v; improved = true; }
      }
      if (!improved) { dx *= 0.5; dy *= 0.5; ds *= 0.5; }
    }
    if (opts.debug) console.log(`refined (${x0.toFixed(1)},${y0.toFixed(1)},s=${s.toFixed(2)}) -> ${cur.toFixed(2)} (from ${seed.score.toFixed(2)})`);
    if (!best || cur > best.score) best = { x0, y0, s, score: cur };
  }

  if (!best) return { x: 0, y: 0, size: Math.min(width, height), score: 0, confidence: 0, found: false };

  // map back to original image coordinates
  const inv = 1 / scale;
  let x = best.x0 * inv, y = best.y0 * inv, size = 8 * best.s * inv;
  // Polish the box on the full-resolution pixels by snapping to square colour
  // boundaries (the colour-alternation score alone has a plateau that can drift
  // a couple of percent outwards).
  const snapped = snapBox(rgba, width, height, x, y, size);
  if (snapped && snapped.edgeScore > 0) { x = snapped.x; y = snapped.y; size = snapped.size; }
  // Heuristic confidence: true boards usually score well above 8, noise rarely above 5
  const confidence = Math.max(0, Math.min(1, (best.score - 4.0) / 6.0));
  return { x, y, size, score: best.score, confidence, found: confidence > 0.25 };
}

// ---------------------------------------------------------------------------
// Full-resolution boundary snapping
// ---------------------------------------------------------------------------
function makeSampler(rgba, W, H) {
  const maxX = W - 1.001, maxY = H - 1.001;
  return function sample(x, y, out) {
    // pixel centers at (i+0.5, j+0.5)
    let u = x - 0.5, v = y - 0.5;
    if (u < 0) u = 0; else if (u > maxX) u = maxX;
    if (v < 0) v = 0; else if (v > maxY) v = maxY;
    const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0;
    const i00 = (y0 * W + x0) * 4, i10 = i00 + 4, i01 = i00 + W * 4, i11 = i01 + 4;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    out[0] = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
    out[1] = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
    out[2] = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;
  };
}

function snapBox(rgba, W, H, x, y, size) {
  const s0 = size / 8;
  const sample = makeSampler(rgba, W, H);
  const cL = [0, 0, 0], cR = [0, 0, 0];
  const e = 1.0; // half sample distance around a boundary, in pixels

  // 1D edge profile along x (vertical square boundaries) over the board's y-range
  function edgeProfile(axis, a0, a1, bStart, bEnd) {
    // axis 'x': a = x position, b = y range; axis 'y': a = y position, b = x range
    const span = a1 - a0;
    const step = 0.5;
    const n = Math.ceil(span / step) + 1;
    const vals = new Float32Array(n);
    const bStep = Math.max(1, (bEnd - bStart) / 90);
    let rows = 0;
    for (let b = bStart + 2; b <= bEnd - 2; b += bStep) rows++;
    for (let i = 0; i < n; i++) {
      const a = a0 + i * step;
      let sum = 0, cnt = 0;
      for (let b = bStart + 2; b <= bEnd - 2; b += bStep) {
        if (axis === 'x') { sample(a - e, b, cL); sample(a + e, b, cR); }
        else { sample(b, a - e, cL); sample(b, a + e, cR); }
        sum += Math.abs(cL[0] - cR[0]) + Math.abs(cL[1] - cR[1]) + Math.abs(cL[2] - cR[2]);
        cnt++;
      }
      vals[i] = cnt ? sum / cnt : 0;
    }
    return { a0, step, vals };
  }
  function lookup(prof, a) {
    const t = (a - prof.a0) / prof.step;
    const n = prof.vals.length;
    if (t <= 0) return prof.vals[0];
    if (t >= n - 1) return prof.vals[n - 1];
    const i = t | 0, f = t - i;
    return prof.vals[i] * (1 - f) + prof.vals[i + 1] * f;
  }

  let cs = s0, cx = x, cy = y;
  const weights = [0.6, 1, 1, 1, 1, 1, 1, 1, 0.6];
  for (let pass = 0; pass < 2; pass++) {
    const margin = cs * 0.9;
    const profV = edgeProfile('x', cx - margin, cx + 8 * cs + margin, cy, cy + 8 * cs);
    const profH = edgeProfile('y', cy - margin, cy + 8 * cs + margin, cx, cx + 8 * cs);
    const score = (dx, dy, ds) => {
      const s = cs + ds, x0 = cx + dx, y0 = cy + dy;
      let t = 0;
      for (let k = 0; k <= 8; k++) {
        t += weights[k] * lookup(profV, x0 + k * s);
        t += weights[k] * lookup(profH, y0 + k * s);
      }
      return t;
    };
    // coarse grid search: ds, and for each ds the best dx / dy independently
    let bestS = -1, bdx = 0, bdy = 0, bds = 0;
    const dsMin = -0.045 * cs, dsMax = 0.045 * cs, dsStep = 0.0015 * cs;
    const dMin = -0.34 * cs, dMax = 0.34 * cs, dStep = 0.012 * cs;
    for (let ds = dsMin; ds <= dsMax + 1e-9; ds += dsStep) {
      const s = cs + ds;
      // choose dx
      let bvx = -1, bvX = 0;
      for (let dx = dMin; dx <= dMax + 1e-9; dx += dStep) {
        let t = 0;
        for (let k = 0; k <= 8; k++) t += weights[k] * lookup(profV, cx + dx + k * s);
        if (t > bvx) { bvx = t; bvX = dx; }
      }
      let bvy = -1, bvY = 0;
      for (let dy = dMin; dy <= dMax + 1e-9; dy += dStep) {
        let t = 0;
        for (let k = 0; k <= 8; k++) t += weights[k] * lookup(profH, cy + dy + k * s);
        if (t > bvy) { bvy = t; bvY = dy; }
      }
      const tot = bvx + bvy;
      if (tot > bestS) { bestS = tot; bdx = bvX; bdy = bvY; bds = ds; }
    }
    // fine local search around best
    let fx = 0, fy = 0, fs = 0, fscore = score(bdx, bdy, bds);
    for (let i = 0; i < 3; i++) {
      const rx = dStep * 0.5 ** (i + 1), ry = rx, rs = dsStep * 0.5 ** (i + 1);
      let moved = false;
      for (const [ox, oy, os] of [[rx, 0, 0], [-rx, 0, 0], [0, ry, 0], [0, -ry, 0], [0, 0, rs], [0, 0, -rs]]) {
        const v = score(bdx + fx + ox, bdy + fy + oy, bds + fs + os);
        if (v > fscore + 1e-9) { fscore = v; fx += ox; fy += oy; fs += os; moved = true; }
      }
      if (!moved) continue;
    }
    cx += bdx + fx; cy += bdy + fy; cs += bds + fs;
  }
  // sanity: must stay close to the detector's initial proposal
  if (Math.abs(cs - s0) > 0.06 * s0 || Math.abs(cx - x) > 0.4 * s0 || Math.abs(cy - y) > 0.4 * s0) return null;
  return { x: cx, y: cy, size: 8 * cs, edgeScore: 1 };
}

/** Build the piece-placement part of a FEN from an 8x8 array (row 0 = rank 8) of FEN chars / ''. */
export function placementToFen(pieces) {
  const rows = [];
  for (let r = 0; r < 8; r++) {
    let row = '', empty = 0;
    for (let c = 0; c < 8; c++) {
      const p = pieces[r][c];
      if (!p) empty++;
      else { if (empty) { row += empty; empty = 0; } row += p; }
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return rows.join('/');
}
