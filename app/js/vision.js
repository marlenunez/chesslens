// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/**
 * On-device square classification (ONNX Runtime Web, WASM backend).
 * The model is a small CNN (48x48 RGB -> 13 classes: empty + 12 pieces).
 */
const MODEL_URL = '/models/square-classifier.onnx';
const INPUT = 48;
const CLASSES = 13;
// order: 0 empty, 1..6 white P N B R Q K, 7..12 black p n b r q k
export const CLASS_TO_FEN = ['', 'P', 'N', 'B', 'R', 'Q', 'K', 'p', 'n', 'b', 'r', 'q', 'k'];
export const FEN_TO_CLASS = Object.fromEntries(CLASS_TO_FEN.map((c, i) => [c, i]));

let sessionPromise = null;
let session = null;
let inputName = 'input';
let outputName = 'logits';
let visionError = null;

export function isVisionLoaded() { return !!session; }
export function getVisionError() { return visionError; }

/** Kick off (or reuse) model loading. Resolves with the ORT session. */
export function initVision() {
  if (sessionPromise) return sessionPromise;
  visionError = null;
  sessionPromise = (async () => {
    const ort = globalThis.ort;
    if (!ort) throw new Error('ONNX Runtime failed to load');
    ort.env.wasm.wasmPaths = '/vendor/ort/';
    ort.env.wasm.numThreads = 1; // single-threaded: no cross-origin isolation needed
    ort.env.logLevel = 'error';
    const resp = await fetch(MODEL_URL);
    if (!resp.ok) throw new Error(`Model download failed (${resp.status})`);
    const buf = new Uint8Array(await resp.arrayBuffer());
    const s = await ort.InferenceSession.create(buf, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    inputName = s.inputNames[0];
    outputName = s.outputNames[0];
    session = s;
    return s;
  })().catch((err) => {
    visionError = err;
    sessionPromise = null;
    throw err;
  });
  return sessionPromise;
}

/**
 * Crop the 64 squares of a board box from an image canvas, classify them and
 * return per-square class indices and calibrated-ish confidence values.
 *
 * @param {HTMLCanvasElement} imageCanvas full image canvas
 * @param {{x:number,y:number,size:number}} box board box in image pixels
 * @returns {Promise<{indices: Int8Array, conf: Float32Array, probs: Float32Array[]}>}
 */
export async function classifyBoard(imageCanvas, box) {
  const s = session || (await initVision());
  const ort = globalThis.ort;
  const crop = document.createElement('canvas');
  crop.width = INPUT; crop.height = INPUT;
  const cctx = crop.getContext('2d', { willReadFrequently: true });
  cctx.imageSmoothingEnabled = true;
  cctx.imageSmoothingQuality = 'high';

  const N = 64, plane = INPUT * INPUT;
  const input = new Float32Array(N * 3 * plane);
  const cell = box.size / 8;

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sx = box.x + c * cell, sy = box.y + r * cell;
      cctx.clearRect(0, 0, INPUT, INPUT);
      cctx.drawImage(imageCanvas, sx, sy, cell, cell, 0, 0, INPUT, INPUT);
      const px = cctx.getImageData(0, 0, INPUT, INPUT).data;
      const base = (r * 8 + c) * 3 * plane;
      for (let i = 0, j = 0; i < px.length; i += 4, j++) {
        input[base + j] = px[i] / 255;
        input[base + plane + j] = px[i + 1] / 255;
        input[base + 2 * plane + j] = px[i + 2] / 255;
      }
    }
  }

  const tensor = new ort.Tensor('float32', input, [N, 3, INPUT, INPUT]);
  const out = await s.run({ [inputName]: tensor });
  const logits = out[outputName].data; // Float32Array N*13

  const indices = new Int8Array(N);
  const conf = new Float32Array(N);
  const probs = new Array(N);
  for (let n = 0; n < N; n++) {
    const off = n * CLASSES;
    let mx = -Infinity;
    for (let k = 0; k < CLASSES; k++) if (logits[off + k] > mx) mx = logits[off + k];
    let sum = 0;
    const p = new Float32Array(CLASSES);
    for (let k = 0; k < CLASSES; k++) { p[k] = Math.exp(logits[off + k] - mx); sum += p[k]; }
    let best = 0, bestP = 0;
    for (let k = 0; k < CLASSES; k++) { p[k] /= sum; if (p[k] > bestP) { bestP = p[k]; best = k; } }
    indices[n] = best; conf[n] = bestP; probs[n] = p;
  }
  return { indices, conf, probs };
}
