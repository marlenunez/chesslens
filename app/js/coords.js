// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/**
 * Printed-coordinate orientation reader.
 *
 * Crops candidate rank/file label slots around the detected board (inside edge
 * squares and in the margin just outside), classifies each with a tiny ONNX
 * glyph model, and infers which side's home edge is at the bottom from the
 * printed rank/file sequences (e.g. ranks 1..8 top-to-bottom => Black at bottom).
 *
 * If the diagram has no readable labels the caller falls back to the existing
 * piece-placement heuristic.
 */
const MODEL_URL = '/models/coord-glyphs.onnx';
const INPUT = 32;
const CLASSES = 17;
const PATCH_FRAC = 0.46; // patch side as a fraction of one square
const MIN_PROB = 0.5;    // candidate top-1 confidence needed to be considered
const CLASS_NAMES = ['', '1', '2', '3', '4', '5', '6', '7', '8', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

const RANKS_WHITE = ['8', '7', '6', '5', '4', '3', '2', '1'];
const RANKS_BLACK = ['1', '2', '3', '4', '5', '6', '7', '8'];
const FILES_WHITE = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const FILES_BLACK = ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'];

let coordSessionPromise = null;
let coordSession = null;
let coordError = null;

export function isCoordsLoaded() { return !!coordSession; }
export function getCoordsError() { return coordError; }

/** Load (or reuse) the coordinate glyph classifier. */
export function initCoords() {
  if (coordSessionPromise) return coordSessionPromise;
  coordError = null;
  coordSessionPromise = (async () => {
    const ort = globalThis.ort;
    if (!ort) throw new Error('ONNX Runtime failed to load');
    ort.env.wasm.wasmPaths = '/vendor/ort/';
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';
    const resp = await fetch(MODEL_URL);
    if (!resp.ok) throw new Error(`Coordinate model download failed (${resp.status})`);
    const buf = new Uint8Array(await resp.arrayBuffer());
    const session = await ort.InferenceSession.create(buf, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    coordSession = session;
    return session;
  })().catch((err) => {
    coordError = err;
    coordSessionPromise = null;
    throw err;
  });
  return coordSessionPromise;
}

/**
 * Build all label-slot candidate patches for a board box.
 * Each candidate knows which edge/axis/slot it belongs to.
 */
function candidatesForBox(box) {
  const cell = box.size / 8;
  const P = cell * PATCH_FRAC;
  const x0 = box.x, y0 = box.y;
  const x1 = x0 + box.size, y1 = y0 + box.size;
  const out = [];
  const add = (edge, axis, index, x, y, region) => out.push({ edge, axis, index, x, y, region });

  for (let r = 0; r < 8; r++) {
    const top = y0 + r * cell, bot = top + cell;
    // Rank labels inside the left/right edge squares (top or bottom corner).
    add('left', 'rank', r, x0, top, 'inside');
    add('left', 'rank', r, x0, bot - P, 'inside');
    add('right', 'rank', r, x1 - P, top, 'inside');
    add('right', 'rank', r, x1 - P, bot - P, 'inside');
    // Rank labels in the margin outside the board (top / centre / bottom aligned).
    for (const yy of [top, top + (cell - P) / 2, bot - P]) {
      add('left', 'rank', r, x0 - P, yy, 'outside');
      add('right', 'rank', r, x1, yy, 'outside');
    }
  }
  for (let c = 0; c < 8; c++) {
    const left = x0 + c * cell, right = left + cell;
    // File labels inside the top/bottom edge squares (left or right corner).
    add('top', 'file', c, left, y0, 'inside');
    add('top', 'file', c, right - P, y0, 'inside');
    add('bottom', 'file', c, left, y1 - P, 'inside');
    add('bottom', 'file', c, right - P, y1 - P, 'inside');
    // File labels in the margin outside the board (left / centre / right aligned).
    for (const xx of [left, left + (cell - P) / 2, right - P]) {
      add('top', 'file', c, xx, y0 - P, 'outside');
      add('bottom', 'file', c, xx, y1, 'outside');
    }
  }
  return { candidates: out, patch: P };
}

/**
 * Infer orientation from per-edge ranked label sequences.
 * edges: [{ axis: 'rank' | 'file', labels: Array(8) of label chars or null }]
 * Returns { bottomSide: 'white' | 'black', matches, recognized, confidence } or null.
 */
export function inferOrientationFromSlots(edges) {
  let matchesWhite = 0, matchesBlack = 0, recognized = 0;
  let confidenceSum = 0;
  for (const edge of edges) {
    const expW = edge.axis === 'rank' ? RANKS_WHITE : FILES_WHITE;
    const expB = edge.axis === 'rank' ? RANKS_BLACK : FILES_BLACK;
    for (let i = 0; i < 8; i++) {
      const lab = edge.labels?.[i];
      if (!lab) continue;
      const isRank = /^[1-8]$/.test(lab);
      const isFile = /^[a-h]$/.test(lab);
      // Ignore a glyph from the other axis (e.g. a piece fragment misread as a letter
      // on a rank edge) — it is not evidence for either orientation.
      if (edge.axis === 'rank' && !isRank) continue;
      if (edge.axis === 'file' && !isFile) continue;
      recognized++;
      if (lab === expW[i]) matchesWhite++;
      if (lab === expB[i]) matchesBlack++;
      confidenceSum += edge.probs?.[i] ?? 1;
    }
  }
  const total = matchesWhite + matchesBlack;
  let winning = 'white', win = matchesWhite, lose = matchesBlack;
  if (matchesBlack > matchesWhite) { winning = 'black'; win = matchesBlack; lose = matchesWhite; }
  // Require a clear consensus across recognisable labels. One misread glyph is
  // tolerated; disagreement between axes is treated as ambiguous (fallback).
  if (win < 4 || lose > 1 || win < lose + 3 || win < recognized * 0.6) return null;
  return {
    bottomSide: winning,
    matches: win,
    recognized,
    confidence: recognized ? +(win / recognized).toFixed(3) : 0,
    total,
  };
}

/** Classify candidate patches in one batch and return per-candidate predictions. */
async function classifyCandidates(imageCanvas, candidates, patchSize) {
  const s = coordSession || (await initCoords());
  const ort = globalThis.ort;
  const N = candidates.length;
  const w = imageCanvas.width, h = imageCanvas.height;
  // Draw all patches side by side into one strip canvas.
  const strip = document.createElement('canvas');
  strip.width = N * INPUT; strip.height = INPUT;
  const sctx = strip.getContext('2d', { willReadFrequently: true });
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  // Neutral margin colour for patches that extend beyond the source image.
  sctx.fillStyle = '#20252c';
  sctx.fillRect(0, 0, strip.width, strip.height);
  for (let i = 0; i < N; i++) {
    const c = candidates[i];
    // Clamp source drawing to the image. Patches fully outside stay neutral.
    const sx = Math.max(0, c.x), sy = Math.max(0, c.y);
    const ex = Math.min(w, c.x + patchSize), ey = Math.min(h, c.y + patchSize);
    if (ex <= sx || ey <= sy) continue;
    // Normalized destination fractions keep clipped patches aligned to their slot.
    const fx = (sx - c.x) / patchSize, fy = (sy - c.y) / patchSize;
    const fw = (ex - sx) / patchSize, fh = (ey - sy) / patchSize;
    sctx.drawImage(imageCanvas, sx, sy, ex - sx, ey - sy,
      i * INPUT + fx * INPUT, fy * INPUT, fw * INPUT, fh * INPUT);
  }
  const px = sctx.getImageData(0, 0, strip.width, strip.height).data;
  const plane = INPUT * INPUT;
  const input = new Float32Array(N * 3 * plane);
  for (let i = 0; i < N; i++) {
    const base = i * 3 * plane;
    const rowStart = i * INPUT;
    for (let y = 0; y < INPUT; y++) {
      let p = ((y * strip.width) + rowStart) * 4;
      for (let x = 0; x < INPUT; x++, p += 4) {
        const j = y * INPUT + x;
        input[base + j] = px[p] / 255;
        input[base + plane + j] = px[p + 1] / 255;
        input[base + 2 * plane + j] = px[p + 2] / 255;
      }
    }
  }
  const tensor = new ort.Tensor('float32', input, [N, 3, INPUT, INPUT]);
  const out = await s.run({ input: tensor });
  const logits = out.logits.data;
  const preds = [];
  for (let i = 0; i < N; i++) {
    const off = i * CLASSES;
    let mx = -Infinity;
    for (let k = 0; k < CLASSES; k++) if (logits[off + k] > mx) mx = logits[off + k];
    let sum = 0;
    const probs = new Float32Array(CLASSES);
    for (let k = 0; k < CLASSES; k++) { probs[k] = Math.exp(logits[off + k] - mx); sum += probs[k]; }
    let best = 0, bestP = 0;
    for (let k = 0; k < CLASSES; k++) {
      probs[k] /= sum;
      if (probs[k] > bestP) { bestP = probs[k]; best = k; }
    }
    preds.push({ cls: best, prob: bestP });
  }
  return preds;
}

/**
 * Read printed coordinate labels around a detected board and infer which side
 * is at the bottom. Returns { bottomSide, matches, recognized, confidence } or
 * null when labels are missing/unreadable/ambiguous. Never throws.
 */
export async function readBoardOrientation(imageCanvas, box) {
  try {
    if (!box || !(box.size > 0)) return null;
    // Need a minimum board size for glyphs to carry any signal.
    if (box.size < 96) return null;
    const { candidates, patch } = candidatesForBox(box);
    const preds = await classifyCandidates(imageCanvas, candidates, patch);

    // One prediction per edge slot: keep the highest-confidence candidate patch.
    const slotBest = new Map(); // "edge|axis|index" -> {label, prob}
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i], p = preds[i];
      if (!p || p.cls <= 0 || p.prob < MIN_PROB) continue;
      const label = CLASS_NAMES[p.cls];
      if (!label) continue;
      const key = `${c.edge}|${c.axis}|${c.index}`;
      const cur = slotBest.get(key);
      if (!cur || p.prob > cur.prob) slotBest.set(key, { label, prob: p.prob });
    }
    const edgeDefs = [
      ['left', 'rank'], ['right', 'rank'], ['top', 'file'], ['bottom', 'file'],
    ];
    const edges = edgeDefs.map(([edge, axis]) => {
      const labels = new Array(8).fill(null);
      const probs = new Array(8).fill(0);
      for (let i = 0; i < 8; i++) {
        const b = slotBest.get(`${edge}|${axis}|${i}`);
        if (b) { labels[i] = b.label; probs[i] = b.prob; }
      }
      return { edge, axis, labels, probs };
    });
    const result = inferOrientationFromSlots(edges);
    if (!result) return null;
    return {
      ...result,
      evidence: edges
        .map((e) => ({ edge: e.edge, axis: e.axis, labels: e.labels.join('') }))
        .filter((e, i) => edges[i].labels.some(Boolean)),
    };
  } catch (err) {
    console.warn('Coordinate orientation read failed', err);
    return null;
  }
}
