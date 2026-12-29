// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/**
 * Chesslens — app controller.
 * Flow: import -> scan (detect + classify) -> review (edit) -> analysis (Stockfish 19 WASM).
 */
import { detectBoard, placementToFen } from './detect-board.js';
import { initVision, isVisionLoaded, classifyBoard, CLASS_TO_FEN } from './vision.js';
import { initCoords, readBoardOrientation } from './coords.js';
import { createBoard, arrowMarkup, squareName, nameToRC } from './board.js';
import { Engine } from './engine.js';
import {
  pieceLongName, castlingRights, buildFen, positionIssues, toWhiteScore, formatEval, evalSign, evalLabel,
  winFraction, replayLine, tokensToText, uciToText, formatNodes, orientationScore, rotatePieces, noMovesOutcome,
  fenOutcome,
} from './chess-utils.js';

// ---------------------------------------------------------------------------
// Constants & tiny helpers
// ---------------------------------------------------------------------------
const MAX_DIM = 1600;            // processing canvas cap (px on longest side)
const UNCERTAIN_THRESHOLD = 0.8; // below this top-1 probability a square is flagged
const ORIENT_STRONG = 7;         // |orientation score| needed to auto-rotate a diagram (see applyRecognition)
const MOVETIME = 2800;           // ms of search per side-to-move
const DEEP_MS = 10000;           // first "Deeper" budget; doubles on each further tap
const LIVE_MOVETIME = 350;       // ms for the opt-in per-step live evaluation
const LIVE_DEBOUNCE_MS = 140;    // settle time before evaluating a newly displayed position
const LIVE_CACHE_MAX = 200;
const MULTIPV = 3;

const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const nextPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function emptyPieces() { return Array.from({ length: 8 }, () => new Array(8).fill('')); }

const PIECE_LABELS = ['Empty', 'Pawn', 'Knight', 'Bishop', 'Rook', 'Queen', 'King', 'Pawn', 'Knight', 'Bishop', 'Rook', 'Queen', 'King'];
const PIECE_ART = ['', 'wP', 'wN', 'wB', 'wR', 'wQ', 'wK', 'bP', 'bN', 'bB', 'bR', 'bQ', 'bK'];

const WARN_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 18px;margin-top:1px"><path d="M12 3.6L2.9 19.4h18.2L12 3.6z"/><path d="M12 10v4.2M12 17.3v.1"/></svg>';

// ---------------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------------
const screens = {
  import: $('screen-import'), scan: $('screen-scan'), crop: $('screen-crop'),
  review: $('screen-review'), analysis: $('screen-analysis'),
};
const btnBack = $('btnBack'), brand = $('brand');
const dropzone = $('dropzone'), fileInput = $('fileInput'), samplesRow = $('samplesRow');
const scanCanvas = $('scanCanvas'), scanImgWrap = $('scanImgWrap'), scanBox = $('scanBox'), scanSteps = $('scanSteps');
const scanError = $('scanError'), scanErrorMsg = $('scanErrorMsg');
const cropStage = $('cropStage'), cropCanvas = $('cropCanvas'), cropBox = $('cropBox'), cropSub = $('cropSub');
const reviewBoardEl = $('reviewBoard'), sideHint = $('sideHint');
const fenText = $('fenText'), fenLabel = $('fenLabel'), reviewWarn = $('reviewWarn'), btnAnalyze = $('btnAnalyze');
const bottomSeg = $('bottomSeg'), orientHint = $('orientHint');
const analyzeSplit = $('analyzeSplit'), btnAnalyzeSide = $('btnAnalyzeSide'), analyzeSideWrap = $('analyzeSideWrap');
const analyzeSideMenu = $('analyzeSideMenu'), analyzeSideLabel = $('analyzeSideLabel');
const analyzeOptions = [...analyzeSideMenu.querySelectorAll('.analyze-option[data-side]')];
const sheet = $('sheet'), sheetTitle = $('sheetTitle'), sheetSub = $('sheetSub'), paletteEl = $('palette');
const toastEl = $('toast');
const engineTabs = $('engineTabs'), evalFill = $('evalFill'), evalNum = $('evalNum'), evalWord = $('evalWord');
const evalBar = $('evalBar'), searchMeta = $('searchMeta'), linesList = $('linesList'), searchState = $('searchState');
const pvControls = $('pvControls'), pvPos = $('pvPos'), arrowLayer = $('arrowLayer'), analysisBoardEl = $('analysisBoard');
const btnAnalyzeCopy = $('btnCopyAnalysis'), btnShareAnalysis = $('btnShareAnalysis');
const btnDeeper = $('btnDeeper'), btnLiveEval = $('btnLiveEval'), btnUncertain = $('btnUncertain'), viewNote = $('viewNote');
const amberLegend = $('amberLegend');
const btnInstall = $('btnInstall');

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  screen: 'import',
  canvas: null,       // processing-resolution copy of the source image
  sourceName: '',
  detect: null,       // last detectBoard() result
  box: null,          // board box in canvas pixels {x, y, size}
  // Raw recognition in the picture's own orientation (row 0 = top of the image).
  recog: null,         // { pieces, conf, uncertain }
  bottomSide: 'white', // which side's home edge is at the bottom of the PICTURE ('white' | 'black')
  orientMode: 'auto',  // 'labels' (printed coords) | 'auto' (strong placement) | 'assumed' | 'manual'
  orientLabels: null,  // { bottomSide, ... } when printed coordinates settled orientation
  // Canonical position derived from recog + bottomSide (White's home at the bottom).
  pieces: emptyPieces(),
  conf: null,          // Float32Array(64) top-1 confidences (canonical order)
  uncertain: new Set(),
  orientation: 'white', // VIEW: which side is drawn at the bottom of the board on screen
  side: 'both',       // 'white' | 'black' | 'both'
  selected: null,     // {r,c} while palette is open
  edited: false,      // true once the user changed a square by hand (guards Rescan)
  fixQueue: false,    // stepping through uncertain squares from the "Fix" button
  analysis: null,
  liveEval: false,    // opt-in: evaluate the displayed PV step with a short Stockfish search
};

let scanToken = 0;
const engines = {};
let analysisSeq = 0;
let analysisRaf = 0;
let pendingBoardForce = false;
let lastBoardKey = '';
let toastTimer = 0;
// Live evaluation (opt-in) uses its own warm worker so root/Deeper searches are untouched.
let liveEngine = null;
let liveTimer = 0;
let liveReqId = 0;
let liveJob = null;       // { fen, id, status: 'pending'|'searching'|'done'|'paused'|'error', white, depth, nodes, result, error }
const liveCache = new Map(); // displayed FEN -> { white, depth, nodes }

// ---------------------------------------------------------------------------
// Feedback helpers
// ---------------------------------------------------------------------------
function toast(msg, ms = 2300) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

async function copyText(text, okMsg) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); toast(okMsg); return; }
  } catch { /* fall through to legacy path */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    toast(ok ? okMsg : 'Copy failed');
  } catch { toast('Copy failed'); }
}

// ---------------------------------------------------------------------------
// Screen navigation
// ---------------------------------------------------------------------------
// In-app back/forward: every real screen gets its own session-history entry so
// Android's system Back gesture (and the browser Back button) steps through the
// app instead of closing it. `histDepth` counts the entries we pushed above the
// one we booted on. Transient screens (scan) replace the current entry.
let histDepth = 0;
let histIgnore = 0;     // popstates caused by our own history.back() (sheet close)
let histReset = false;  // set while walking back to the root on "New screenshot"
function histPush(entry) {
  try { history.pushState({ cl: entry }, ''); histDepth++; } catch { /* ignore */ }
}
function histReplace(entry) {
  try { history.replaceState({ cl: entry }, ''); } catch { /* ignore */ }
}

function showScreen(name, hist = 'push') {
  state.screen = name;
  for (const [key, el] of Object.entries(screens)) {
    if (key === name) {
      el.hidden = false;
      el.style.animation = 'none';
      void el.offsetWidth; // restart the entry animation
      el.style.animation = '';
    } else {
      el.hidden = true;
    }
  }
  btnBack.hidden = name === 'import' || name === 'scan';
  if (name !== 'review') setAnalyzeMenu(false);
  if (hist === 'push') histPush(name);
  else if (hist === 'replace') histReplace(name);
  window.scrollTo(0, 0);
}

/**
 * Reset everything and show the import screen.
 *   'push'    forward navigation (e.g. brand tapped) — adds a history entry
 *   'replace' we were redirected here by a popstate — relabel the current entry
 *   'root'    "New screenshot": drop all in-app entries so system Back leaves the app
 */
function goImport(hist = 'push') {
  scanToken++;
  crop.drag = null;
  stopAnalysis();
  closeSheet(true, true); // the history walk below removes the sheet's entry too
  state.canvas = null; state.sourceName = '';
  state.detect = null; state.box = null;
  state.recog = null; state.bottomSide = 'white'; state.orientMode = 'auto';
  state.orientLabels = null;
  state.pieces = emptyPieces(); state.conf = null; state.uncertain = new Set();
  state.orientation = 'white';
  state.side = 'both';
  state.edited = false; state.fixQueue = false;
  if (hist === 'root') {
    if (histDepth > 0) {
      histReset = true;
      try { history.go(-histDepth); } catch { histReset = false; }
      histDepth = 0;
      showScreen('import', 'replace'); // relabel the entry we landed on
    } else {
      showScreen('import', 'replace');
    }
  } else {
    showScreen('import', hist === 'replace' ? 'replace' : hist);
  }
}

/** Mirror a browser Back/Forward landing on `target` without adding entries. */
function handlePop(target) {
  if (target === 'review' && state.canvas && state.recog) {
    if (state.screen === 'analysis') stopAnalysis();
    showScreen('review', 'replace');
    renderReview();
    return;
  }
  // 'import', the transient 'scan', null (boot / shared URL) or an analysis we no
  // longer keep in memory (forward navigation): fall back to a clean import screen.
  goImport('replace');
}

/** On-screen back chevron: use session history when we own an entry. */
function requestBack() {
  if (histDepth > 0) {
    try { history.back(); return; } catch { /* fall through */ }
  }
  if (state.canvas && state.recog) goImport('replace');
}

window.addEventListener('popstate', (e) => {
  if (histIgnore > 0) { histIgnore--; return; }
  if (histReset) { histReset = false; return; }
  histDepth = Math.max(0, histDepth - 1);
  if (!sheet.hidden) { closeSheet(false, true); return; } // system Back closes the piece sheet
  handlePop(e.state && e.state.cl ? e.state.cl : 'import');
});

// ---------------------------------------------------------------------------
// Importing images
// ---------------------------------------------------------------------------
async function decodeImage(file) {
  if ('createImageBitmap' in window) {
    try { const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); return { src: bmp, cleanup: () => bmp.close?.() }; } catch { /* try fallbacks */ }
    try { const bmp = await createImageBitmap(file); return { src: bmp, cleanup: () => bmp.close?.() }; } catch { /* try <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return { src: img, cleanup: () => URL.revokeObjectURL(url) };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

async function loadFile(file) {
  if (!file) return;
  const isImage = (file.type && file.type.startsWith('image/')) || /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(file.name || '');
  if (!isImage) { toast("That file doesn't look like an image"); return; }
  let decoded;
  try { decoded = await decodeImage(file); } catch (err) { console.warn('decode failed', err); toast("Couldn't open that image"); return; }
  const src = decoded.src;
  const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
  if (!sw || !sh) { decoded.cleanup?.(); toast("Couldn't read that image"); return; }
  const scale = Math.min(1, MAX_DIM / Math.max(sw, sh));
  const cw = Math.max(1, Math.round(sw * scale)), ch = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  try { ctx.drawImage(src, 0, 0, cw, ch); } catch (err) { decoded.cleanup?.(); toast("Couldn't read that image"); return; }
  decoded.cleanup?.();

  stopAnalysis();
  closeSheet(true);
  state.canvas = canvas;
  state.sourceName = file.name || 'image';
  state.detect = null; state.box = null;
  state.recog = null; state.bottomSide = 'white'; state.orientMode = 'auto';
  state.orientLabels = null;
  state.pieces = emptyPieces(); state.conf = null; state.uncertain = new Set();
  state.orientation = 'white'; state.selected = null;
  state.side = 'both'; // every new picture starts with the safe default "Both"
  state.edited = false; state.fixQueue = false;
  // Start downloading the vision models in the background so the scan feels instant.
  initVision().catch(() => {});
  initCoords().catch(() => {});
  startScan({ mode: 'auto' });
}

// ---------------------------------------------------------------------------
// Scanning (detect board + classify squares)
// ---------------------------------------------------------------------------
function drawScanPreview() {
  scanCanvas.width = state.canvas.width;
  scanCanvas.height = state.canvas.height;
  scanCanvas.getContext('2d').drawImage(state.canvas, 0, 0);
  scanBox.hidden = true;
  scanImgWrap.classList.remove('detected');
}

function placeScanBox(box) {
  const w = state.canvas.width, h = state.canvas.height;
  scanBox.style.left = `${(box.x / w) * 100}%`;
  scanBox.style.top = `${(box.y / h) * 100}%`;
  scanBox.style.width = `${(box.size / w) * 100}%`;
  scanBox.style.height = `${(box.size / h) * 100}%`;
  scanBox.hidden = false;
  scanImgWrap.classList.add('detected');
}

function setScanStates(a, b) {
  const steps = scanSteps.querySelectorAll('.scan-step');
  [a, b].forEach((st, i) => {
    const el = steps[i];
    if (!el) return;
    el.classList.remove('active', 'done');
    if (st) el.classList.add(st);
  });
}

function showScanError(message) {
  scanSteps.hidden = true;
  scanError.hidden = false;
  scanErrorMsg.textContent = message || 'Unknown error';
}

/**
 * Recompute the canonical position (White's home at the bottom) from the raw
 * picture-orientation recognition + the chosen bottom side.
 */
function rebuildFromRecognition() {
  const r = state.recog;
  if (!r) return;
  const flip = state.bottomSide === 'black';
  state.pieces = flip ? rotatePieces(r.pieces) : r.pieces.map((row) => row.slice());
  if (!r.conf) { state.conf = null; }
  else if (!flip) { state.conf = r.conf.slice(); }
  else {
    const rc = new Float32Array(64);
    for (let i = 0; i < 64; i++) rc[63 - i] = r.conf[i];
    state.conf = rc;
  }
  state.uncertain = new Set(flip ? [...r.uncertain].map((i) => 63 - i) : r.uncertain);
}

function applyRecognition(res, labels = null) {
  // 1. Keep the raw picture-orientation result. Edits made later in review are
  //    written back here, so the diagram orientation can be changed at any time.
  const pieces = emptyPieces();
  const uncertain = new Set();
  for (let i = 0; i < 64; i++) {
    pieces[i >> 3][i & 7] = CLASS_TO_FEN[res.indices[i]] || '';
    if (res.conf[i] < UNCERTAIN_THRESHOLD) uncertain.add(i);
  }
  state.recog = { pieces, conf: res.conf, uncertain };

  // 2. Decide which side's home edge is at the bottom of the diagram.
  //    Printed coordinate labels are authoritative when readable: they settle
  //    sparse tactics/endgames where piece placement alone is ambiguous (e.g.
  //    advanced pieces sitting deep in the opponent's half). Otherwise fall
  //    back to placement evidence: positive score = White's home looks like the
  //    bottom; only STRONG evidence (|score| >= ORIENT_STRONG) auto-rotates,
  //    while weak evidence keeps the picture as shown for the user to confirm.
  const rawScore = orientationScore(pieces);
  state.orientScore = rawScore;
  state.orientLabels = labels;
  if (labels) {
    state.bottomSide = labels.bottomSide;
    state.orientMode = 'labels';
  } else {
    state.bottomSide = rawScore <= -ORIENT_STRONG ? 'black' : 'white';
    state.orientMode = Math.abs(rawScore) >= ORIENT_STRONG ? 'auto' : 'assumed';
  }
  state.autoFlipped = (state.orientMode === 'labels' || state.orientMode === 'auto') && state.bottomSide === 'black';
  // Show the board in the picture's own orientation first ("as shared").
  state.orientation = state.bottomSide;
  state.edited = false; state.fixQueue = false;
  rebuildFromRecognition();
}

async function startScan({ mode = 'auto', box = null } = {}) {
  if (!state.canvas) { goImport(); return; }
  const token = ++scanToken;
  showScreen('scan', 'replace');
  scanError.hidden = true;
  scanSteps.hidden = false;
  scanImgWrap.classList.remove('detected');
  scanBox.hidden = true;
  drawScanPreview();

  let useBox = box;
  if (mode === 'auto') {
    setScanStates('active', '');
    await wait(380);
    if (token !== scanToken) return;
    let det = null;
    try {
      const ctx = state.canvas.getContext('2d', { willReadFrequently: true });
      const { width: w, height: h } = state.canvas;
      const img = ctx.getImageData(0, 0, w, h);
      det = detectBoard(img.data, w, h);
    } catch (err) { console.warn('Board detection failed', err); }
    state.detect = det;
    if (!det || !det.found) {
      openCrop({ from: 'import', box: det && det.confidence > 0.1 ? det : null, hint: "We couldn't spot the board automatically. Drag the gold box around the 8×8 grid." });
      return;
    }
    useBox = { x: det.x, y: det.y, size: det.size };
    placeScanBox(useBox);
    await wait(330);
    if (token !== scanToken) return;
  } else {
    if (!useBox) { goImport(); return; }
    placeScanBox(useBox);
    await wait(160);
    if (token !== scanToken) return;
  }

  setScanStates('done', 'active');
  await nextPaint();
  if (token !== scanToken) return;
  const stepLabel = scanSteps.querySelector('.scan-step[data-step="1"] .step-label');
  try {
    if (!isVisionLoaded()) {
      // First run only: the WASM runtime + model are still being fetched. Say so
      // instead of pretending the 64 squares are being read already.
      stepLabel.textContent = 'Loading the vision engine (first run only)…';
    }
    await initVision();
    if (token !== scanToken) return;
    stepLabel.textContent = 'Reading the 64 squares';
    const [res, labelOrientation] = await Promise.all([
      classifyBoard(state.canvas, useBox),
      readBoardOrientation(state.canvas, useBox),
    ]);
    if (token !== scanToken) return;
    applyRecognition(res, labelOrientation);
    state.box = useBox;
  } catch (err) {
    console.error('Recognition failed', err);
    if (token !== scanToken) return;
    const firstRunOffline = !isVisionLoaded() && navigator.onLine === false;
    showScanError(firstRunOffline
      ? 'The vision engine needs a one-time download (~16 MB). Connect to the internet and tap Try again — after that it works offline.'
      : (err?.message || String(err)));
    return;
  }
  setScanStates('done', 'done');
  await wait(400);
  if (token !== scanToken) return;
  state.selected = null;
  showScreen('review');
  renderReview();
  if (state.autoFlipped) toast('Drawn from Black’s side — position set up correctly. Flip view only changes the view', 3400);
  // For weak orientation evidence no toast is needed: the bottom-side control
  // is visible right under the board and explains the assumption.
}

// ---------------------------------------------------------------------------
// Manual crop fallback
// ---------------------------------------------------------------------------
const crop = { from: 'import', box: { x: 0, y: 0, size: 0 }, drag: null };

function clampCrop(b, w, h) {
  const minSide = Math.min(w, h);
  const minSize = Math.max(20, minSide * 0.06);
  let size = Math.min(Math.max(b.size, minSize), minSide);
  let x = Math.min(Math.max(0, b.x), Math.max(0, w - size));
  let y = Math.min(Math.max(0, b.y), Math.max(0, h - size));
  return { x, y, size };
}

function drawCropCanvas() {
  cropCanvas.width = state.canvas.width;
  cropCanvas.height = state.canvas.height;
  cropCanvas.getContext('2d').drawImage(state.canvas, 0, 0);
}

function openCrop({ from, box = null, hint = '' }) {
  if (!state.canvas) { goImport(); return; }
  crop.from = from;
  crop.drag = null;
  drawCropCanvas();
  const w = state.canvas.width, h = state.canvas.height;
  let b = box && box.size > 0 ? { x: box.x, y: box.y, size: box.size } : null;
  if (!b) {
    const s = Math.min(w, h) * 0.72;
    b = { x: (w - s) / 2, y: (h - s) / 2, size: s };
  }
  crop.box = clampCrop(b, w, h);
  showScreen('crop');
  cropSub.textContent = hint || 'Drag the gold box around the 8×8 board, then read it.';
  layoutCropBox();
}

function layoutCropBox() {
  if (!state.canvas || state.screen !== 'crop') return;
  const stageRect = cropStage.getBoundingClientRect();
  const cRect = cropCanvas.getBoundingClientRect();
  if (!cRect.width) return;
  const ox = cRect.left - stageRect.left, oy = cRect.top - stageRect.top;
  const k = cRect.width / state.canvas.width;
  const b = crop.box;
  cropBox.style.left = `${ox + b.x * k}px`;
  cropBox.style.top = `${oy + b.y * k}px`;
  cropBox.style.width = `${b.size * k}px`;
  cropBox.style.height = `${b.size * k}px`;
}

function cropPointerPos(e) {
  const r = cropCanvas.getBoundingClientRect();
  const k = state.canvas.width / r.width;
  return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k, k };
}

cropStage.addEventListener('pointerdown', (e) => {
  if (state.screen !== 'crop' || !state.canvas) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  const pt = cropPointerPos(e);
  const mode = e.target.closest('#cropHandle') ? 'resize' : e.target.closest('#cropBox') ? 'move' : 'draw';
  crop.drag = { mode, pointerId: e.pointerId, start: { x: pt.x, y: pt.y }, startBox: { ...crop.box } };
  try { cropStage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  if (mode === 'draw') {
    const W = state.canvas.width, H = state.canvas.height;
    const s = Math.max(12, Math.min(W, H) * 0.08);
    crop.box = clampCrop({ x: pt.x - s / 2, y: pt.y - s / 2, size: s }, W, H);
    layoutCropBox();
  }
});

cropStage.addEventListener('pointermove', (e) => {
  const d = crop.drag;
  if (!d || e.pointerId !== d.pointerId || !state.canvas) return;
  e.preventDefault();
  const pt = cropPointerPos(e);
  const W = state.canvas.width, H = state.canvas.height;
  const sb = d.startBox;
  if (d.mode === 'move') {
    crop.box = clampCrop({ x: sb.x + (pt.x - d.start.x), y: sb.y + (pt.y - d.start.y), size: sb.size }, W, H);
  } else if (d.mode === 'resize') {
    crop.box = clampCrop({ x: sb.x, y: sb.y, size: Math.max(pt.x - sb.x, pt.y - sb.y) }, W, H);
  } else {
    const dx = pt.x - d.start.x, dy = pt.y - d.start.y;
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    const x = dx >= 0 ? d.start.x : d.start.x - size;
    const y = dy >= 0 ? d.start.y : d.start.y - size;
    crop.box = clampCrop({ x, y, size: Math.max(size, Math.min(W, H) * 0.05) }, W, H);
  }
  layoutCropBox();
});

function endCropDrag(e) {
  if (!crop.drag) return;
  if (e && e.pointerId !== undefined && e.pointerId !== crop.drag.pointerId) return;
  crop.drag = null;
  try { cropStage.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  layoutCropBox();
}
cropStage.addEventListener('pointerup', endCropDrag);
cropStage.addEventListener('pointercancel', endCropDrag);
cropStage.addEventListener('lostpointercapture', () => { crop.drag = null; });

$('btnCropAuto').addEventListener('click', () => {
  if (!state.canvas) return;
  let det = null;
  try {
    const { width: w, height: h } = state.canvas;
    const img = state.canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h);
    det = detectBoard(img.data, w, h);
  } catch (err) { console.warn(err); }
  state.detect = det;
  if (det && det.found) {
    crop.box = clampCrop({ x: det.x, y: det.y, size: det.size }, state.canvas.width, state.canvas.height);
    layoutCropBox();
    toast('Board found — adjust if needed');
  } else {
    toast('No clear board found — drag the box manually');
  }
});

$('btnCropGo').addEventListener('click', () => {
  if (!state.canvas) return;
  startScan({ mode: 'box', box: { ...crop.box } });
});

// ---------------------------------------------------------------------------
// Review screen
// ---------------------------------------------------------------------------
const reviewBoard = createBoard(reviewBoardEl, {
  interactive: true,
  onTap: (r, c) => openSheet(r, c),
});

function renderReview() {
  reviewBoard.update({
    pieces: state.pieces,
    orientation: state.orientation,
    uncertain: state.uncertain,
    selected: state.selected,
  });
  updateSideUI();
  updateOrientUI();
  updateFenUI();
  updateReviewValidity();
  updateUncertainUI();
}

/** "Fix uncertain squares" helper: only offered when the scan left amber squares. */
function updateUncertainUI() {
  const n = state.uncertain.size;
  // "Amber squares are uncertain" is only explained when there actually are amber squares.
  amberLegend.hidden = n === 0;
  btnUncertain.hidden = n === 0;
  if (n) btnUncertain.querySelector('.uncertain-label').textContent = n === 1 ? 'Fix the uncertain square' : `Fix ${n} uncertain squares`;
}

/** Next amber square after linear index `after` (wraps around), or null. */
function nextUncertain(after) {
  const list = [...state.uncertain].sort((a, b) => a - b);
  if (!list.length) return null;
  return list.find((i) => i > after) ?? list[0];
}

/** Keep the "bottom of the diagram" switch in sync with the state and explain what it means. */
function updateOrientUI() {
  // Orientation reflects the side currently displayed at the bottom, so the
  // segmented control and Flip view always agree.
  for (const b of bottomSeg.querySelectorAll('button')) {
    const on = b.dataset.bottom === state.orientation;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  }
  // Printed coordinates are authoritative; don't let the placement heuristic
  // override them with a false "upside down" warning for advanced positions.
  // If the user manually picks the side opposite to readable labels, flag it.
  const labelSide = state.orientLabels?.bottomSide;
  const upsideDown = (labelSide && state.bottomSide !== labelSide)
    || (!labelSide && orientationScore(state.pieces) < -ORIENT_STRONG);
  let text;
  let attention = false;
  if (upsideDown) {
    attention = true;
    text = 'Pieces look upside down — pick the other side.';
  } else if (state.orientMode === 'manual') {
    text = state.bottomSide === 'black'
      ? 'Set with Black’s side at the bottom of the diagram.'
      : 'Set with White’s side at the bottom of the diagram.';
  } else if (state.orientMode === 'assumed') {
    text = 'Kept as shown — switch if drawn from Black’s side.';
  } else if (state.bottomSide === 'black') {
    text = 'Drawn from Black’s side — the position is set up correctly.';
  } else {
    text = 'White’s side is at the bottom of the diagram.';
  }
  orientHint.textContent = text;
  orientHint.classList.toggle('attention', attention);

  // Flip view is view-only: make it explicit whenever the board is not shown in the picture's orientation.
  const flippedView = state.orientation !== state.bottomSide;
  viewNote.hidden = !flippedView;
  if (flippedView) {
    viewNote.textContent = state.orientation === 'black'
      ? 'Viewing flipped — Black at the bottom. The position is unchanged.'
      : 'Viewing flipped — White at the bottom. The position is unchanged.';
  }
}

const SIDE_SHORT = { both: 'Both', white: 'White', black: 'Black' };
const SIDE_LONG = { both: 'Both sides', white: 'White to move', black: 'Black to move' };

function updateSideUI() {
  for (const b of analyzeOptions) {
    const on = b.dataset.side === state.side;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  }
  const short = SIDE_SHORT[state.side] || 'Both';
  const long = SIDE_LONG[state.side] || 'Both sides';
  analyzeSideLabel.textContent = short;
  btnAnalyzeSide.setAttribute('aria-label', `Analyze for ${long} — change side to move`);
  btnAnalyze.setAttribute('aria-label', state.side === 'both'
    ? 'Analyze position for both sides'
    : `Analyze position with ${cap(state.side)} to move`);
  sideHint.textContent = state.side === 'both'
    ? "We'll analyze both White and Black to move."
    : `We'll analyze with ${cap(state.side)} to move.`;
}

function setAnalyzeMenu(open, { focusOption = false } = {}) {
  if (open && btnAnalyzeSide.disabled) return;
  analyzeSideMenu.hidden = !open;
  btnAnalyzeSide.setAttribute('aria-expanded', String(open));
  analyzeSideWrap.classList.toggle('open', open);
  if (open && focusOption) {
    const current = analyzeSideMenu.querySelector('.analyze-option.active') || analyzeOptions[0];
    current?.focus({ preventScroll: true });
  }
}

function updateFenUI() {
  const placement = placementToFen(state.pieces);
  const rights = castlingRights(state.pieces);
  const fenSide = state.side === 'black' ? 'black' : 'white';
  fenText.textContent = buildFen(placement, fenSide, rights);
  fenLabel.textContent = state.side === 'both' ? 'FEN · White to move' : `FEN · ${cap(fenSide)} to move`;
}

function updateReviewValidity() {
  const issues = positionIssues(state.pieces);
  if (issues.length) {
    reviewWarn.hidden = false;
    reviewWarn.innerHTML = `${WARN_ICON}<div><strong>Position incomplete.</strong> ${esc(issues.join('. '))}. Tap a square to place the missing king${issues.length > 1 ? 's' : ''}.</div>`;
  } else {
    reviewWarn.hidden = true;
  }
  btnAnalyze.disabled = issues.length > 0;
  btnAnalyzeSide.disabled = issues.length > 0;
  analyzeSplit.classList.toggle('disabled', issues.length > 0);
  if (issues.length) setAnalyzeMenu(false);
}

// ---- piece palette sheet ----
function buildPalette() {
  paletteEl.innerHTML = CLASS_TO_FEN.map((ch, cls) => {
    const art = cls === 0
      ? '<span class="pal-empty" aria-hidden="true">×</span>'
      : `<img src="/assets/pieces/cburnett/${PIECE_ART[cls]}.svg" alt="" draggable="false">`;
    return `<button type="button" class="pal" data-cls="${cls}" aria-label="${cls === 0 ? 'Empty square' : pieceLongName(ch)}">${art}<span>${PIECE_LABELS[cls]}</span></button>`;
  }).join('');
}

function openSheet(r, c, pushHistory = true) {
  state.selected = { r, c };
  reviewBoard.update({ pieces: state.pieces, orientation: state.orientation, uncertain: state.uncertain, selected: state.selected });
  const cur = state.pieces[r][c];
  sheetTitle.textContent = `Square ${squareName(r, c)}`;
  sheetSub.textContent = `Currently ${pieceLongName(cur)}`;
  for (const b of paletteEl.querySelectorAll('.pal')) {
    const on = (CLASS_TO_FEN[Number(b.dataset.cls)] || '') === cur;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
  const wasHidden = sheet.hidden;
  sheet.hidden = false;
  document.body.style.overflow = 'hidden';
  // Own history entry so system Back closes the sheet instead of leaving the screen.
  if (wasHidden && pushHistory) histPush('sheet');
  requestAnimationFrame(() => {
    const focusTarget = wasHidden ? paletteEl.querySelector('.pal.active, .pal') : sheetClose;
    focusTarget?.focus({ preventScroll: true });
  });
}

function closeSheet(silent = false, fromPop = false) {
  if (sheet.hidden && !state.selected) return;
  const hadEntry = !fromPop && history.state?.cl === 'sheet';
  sheet.hidden = true;
  document.body.style.overflow = '';
  state.fixQueue = false; // any close ends the guided "fix uncertain squares" run
  if (hadEntry) {
    // Drop the sheet's history entry; the popstate it triggers is ignored.
    histIgnore++;
    histDepth = Math.max(0, histDepth - 1);
    try { history.back(); } catch { histIgnore--; }
  }
  if (state.selected) {
    state.selected = null;
    if (!silent && state.screen === 'review') {
      reviewBoard.update({ pieces: state.pieces, orientation: state.orientation, uncertain: state.uncertain, selected: null });
    }
  }
}

paletteEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.pal');
  if (!btn || !state.selected) return;
  const { r, c } = state.selected;
  const ch = CLASS_TO_FEN[Number(btn.dataset.cls)] || '';
  if (state.recog) {
    // Map the canonical square back to the picture's orientation and store the
    // edit there, so switching "Diagram orientation" later keeps the edit.
    const flip = state.bottomSide === 'black';
    const ir = flip ? 7 - r : r, ic = flip ? 7 - c : c;
    state.recog.pieces[ir][ic] = ch;
    if (state.recog.conf) state.recog.conf[ir * 8 + ic] = 1; // user-confirmed
    state.recog.uncertain.delete(ir * 8 + ic);
    state.edited = true;
    rebuildFromRecognition();
  } else {
    state.pieces[r][c] = ch;
    state.uncertain.delete(r * 8 + c);
    state.edited = true;
  }
  if (state.fixQueue && state.uncertain.size > 0) {
    // Guided fixing: move straight on to the next amber square, sheet stays open.
    const next = nextUncertain(r * 8 + c);
    renderReview();
    if (next != null) { openSheet(next >> 3, next & 7, false); return; }
  }
  closeSheet();
  renderReview();
});
$('sheetClose').addEventListener('click', () => closeSheet());
$('sheetBackdrop').addEventListener('click', () => closeSheet());
btnUncertain.addEventListener('click', () => {
  const next = nextUncertain(-1);
  if (next == null) return;
  state.fixQueue = true;
  openSheet(next >> 3, next & 7);
});
btnAnalyzeSide.addEventListener('click', () => {
  const open = analyzeSideMenu.hidden;
  setAnalyzeMenu(open, { focusOption: open });
});
analyzeSideMenu.addEventListener('click', (e) => {
  const opt = e.target.closest('.analyze-option[data-side]');
  if (!opt) return;
  state.side = opt.dataset.side;
  updateSideUI();
  updateFenUI();
  setAnalyzeMenu(false);
  btnAnalyzeSide.focus({ preventScroll: true });
});
document.addEventListener('click', (e) => {
  if (!analyzeSideMenu.hidden && !e.target.closest('#analyzeSideWrap')) setAnalyzeMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (analyzeSideMenu.hidden) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    setAnalyzeMenu(false);
    btnAnalyzeSide.focus({ preventScroll: true });
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const idx = analyzeOptions.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown'
      ? (idx + 1) % analyzeOptions.length
      : (idx <= 0 ? analyzeOptions.length - 1 : idx - 1);
    analyzeOptions[next].focus({ preventScroll: true });
  }
});

$('btnFlip').addEventListener('click', () => {
  state.orientation = state.orientation === 'white' ? 'black' : 'white';
  renderReview();
});
// Which side's home edge is at the bottom of the PICTURE. Toggling it re-reads
// the recognized pieces from the picture's orientation, so the board keeps
// looking like the shared image while the position (FEN, pawn direction,
// analysis) is turned the right way round.
bottomSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-bottom]');
  if (!b) return;
  const side = b.dataset.bottom;
  if (side === state.orientation) return;
  state.orientation = side;
  if (state.bottomSide !== side) {
    // Reinterpret the picture's orientation too, keeping the diagram visually
    // as shared while the canonical position (FEN) rotates.
    state.bottomSide = side;
    state.orientMode = 'manual';
    rebuildFromRecognition();
    toast(side === 'white' ? 'Position set with White’s side at the bottom' : 'Position set with Black’s side at the bottom');
  }
  renderReview();
});
$('btnReframe').addEventListener('click', () => openCrop({
  from: 'review', box: state.box,
  hint: 'Drag the box to frame just the 8×8 board, then read it again.',
}));
// Rescan throws away manual palette edits, so it takes a second tap to confirm when there are any.
let rescanArmedUntil = 0;
$('btnRescan').addEventListener('click', () => {
  if (state.edited && performance.now() > rescanArmedUntil) {
    rescanArmedUntil = performance.now() + 3500;
    toast('Rescan discards your manual edits — tap Rescan again to confirm', 3200);
    return;
  }
  rescanArmedUntil = 0;
  startScan({ mode: 'auto' });
});
$('btnCopyFen').addEventListener('click', () => copyText(fenText.textContent, 'FEN copied'));
btnAnalyze.addEventListener('click', () => {
  setAnalyzeMenu(false);
  startAnalysis();
});

// ---------------------------------------------------------------------------
// Analysis screen
// ---------------------------------------------------------------------------
const analysisBoard = createBoard(analysisBoardEl, { interactive: false });

function sortedLines(info) {
  return [...info.lines.values()].sort((a, b) => a.multipv - b.multipv);
}

function replayFor(info, line) {
  const key = line.pv.join(' ');
  let rep = info.replayCache.get(line.multipv);
  if (!rep || rep.key !== key) {
    rep = { ...replayLine(info.fen, line.pv, info.fallbackFen), key };
    info.replayCache.set(line.multipv, rep);
  }
  return rep;
}

function stopAnalysis() {
  analysisSeq++;
  for (const k of Object.keys(engines)) {
    try { engines[k]?.terminate(); } catch { /* ignore */ }
    delete engines[k];
  }
  stopLiveEngine();
  state.analysis = null;
  lastBoardKey = '';
  if (analysisRaf) { cancelAnimationFrame(analysisRaf); analysisRaf = 0; }
  pendingBoardForce = false;
}

function fenSide(fen) {
  return (String(fen || '').split(' ')[1] || 'w') === 'b' ? 'black' : 'white';
}

function liveCacheSet(fen, result) {
  liveCache.set(fen, result);
  if (liveCache.size > LIVE_CACHE_MAX) liveCache.delete(liveCache.keys().next().value);
}

function cancelLiveWork({ keepJob = false } = {}) {
  if (liveTimer) { clearTimeout(liveTimer); liveTimer = 0; }
  liveReqId++;
  if (liveEngine) { try { liveEngine.stop(); } catch { /* ignore */ } }
  if (!keepJob) liveJob = null;
  else if (liveJob && (liveJob.status === 'pending' || liveJob.status === 'searching')) liveJob.status = 'paused';
}

function stopLiveEngine() {
  cancelLiveWork();
  liveJob = null;
  if (liveEngine) {
    try { liveEngine.terminate(); } catch { /* ignore */ }
    liveEngine = null;
  }
}

/**
 * Keep the opt-in live-eval job aligned with the displayed PV step. Cached FENs
 * render immediately; new positions wait for a short debounce before searching.
 * Live evaluation pauses during root/Deeper searches and when the tab is hidden.
 */
function ensureLiveEval(A, info, view, displayOutcome) {
  const liveOn = state.liveEval && state.screen === 'analysis' && state.analysis === A && document.visibilityState !== 'hidden';
  if (!liveOn) { cancelLiveWork(); return; }
  const rootBusy = info.status === 'searching' || A.sides.some((s) => A.data[s]?.status === 'searching');
  const wantFen = view.step > 0 && !displayOutcome && info.status === 'done' && !rootBusy && view.fen ? view.fen : null;
  if (!wantFen) { cancelLiveWork(); return; }
  const cached = liveCache.get(wantFen);
  if (cached) {
    if (!liveJob || liveJob.fen !== wantFen || liveJob.status !== 'done') {
      cancelLiveWork();
      liveJob = { fen: wantFen, id: ++liveReqId, status: 'done', result: cached, ...cached };
    }
    return;
  }
  if (liveJob && liveJob.fen === wantFen
    && (liveJob.status === 'pending' || liveJob.status === 'searching' || liveJob.status === 'done' || liveJob.status === 'error')) return;
  cancelLiveWork();
  const reqId = ++liveReqId;
  liveJob = { fen: wantFen, id: reqId, status: 'pending', side: fenSide(wantFen), white: null, depth: 0, nodes: 0 };
  liveTimer = setTimeout(() => { liveTimer = 0; startLiveEval(reqId, wantFen); }, LIVE_DEBOUNCE_MS);
}

function startLiveEval(reqId, fen) {
  if (!state.liveEval || state.screen !== 'analysis' || !state.analysis) return;
  if (document.visibilityState === 'hidden') return;
  if (!liveJob || liveJob.id !== reqId || liveJob.fen !== fen) return;
  liveJob.status = 'searching';
  liveJob.white = null; liveJob.depth = 0; liveJob.nodes = 0;
  scheduleAnalysisRender();
  if (!liveEngine) liveEngine = new Engine();
  const side = fenSide(fen);
  liveEngine.analyze({
    fen, id: `live-${reqId}`, multiPV: 1, movetime: LIVE_MOVETIME,
    onInfo: (m) => {
      if (!liveJob || liveJob.id !== reqId || liveJob.fen !== fen) return;
      if (m.bound || !m.score || !m.pv?.length) return;
      liveJob.status = 'searching';
      liveJob.white = toWhiteScore(m.score, side);
      liveJob.depth = m.depth || 0;
      liveJob.nodes = m.nodes || 0;
      scheduleAnalysisRender();
    },
    onBest: () => {
      if (!liveJob || liveJob.id !== reqId || liveJob.fen !== fen) return;
      if (!liveJob.white) {
        liveJob.status = 'error';
        liveJob.error = 'No evaluation returned';
      } else {
        const result = { white: liveJob.white, depth: liveJob.depth, nodes: liveJob.nodes };
        liveJob.result = result;
        liveJob.status = 'done';
        liveCacheSet(fen, result);
      }
      scheduleAnalysisRender();
    },
    onError: (err) => {
      if (!liveJob || liveJob.id !== reqId || liveJob.fen !== fen) return;
      liveJob.status = 'error';
      liveJob.error = err?.message || String(err);
      scheduleAnalysisRender();
    },
  });
}

function scheduleAnalysisRender(forceBoard = false) {
  if (forceBoard) pendingBoardForce = true;
  if (analysisRaf) return;
  analysisRaf = requestAnimationFrame(() => {
    analysisRaf = 0;
    const force = pendingBoardForce; pendingBoardForce = false;
    if (state.analysis && state.screen === 'analysis') renderAnalysis(force);
  });
}

function startAnalysis() {
  if (positionIssues(state.pieces).length) return;
  stopAnalysis();
  const sides = state.side === 'both' ? ['white', 'black'] : [state.side];
  const placement = placementToFen(state.pieces);
  const rights = castlingRights(state.pieces);
  const A = {
    run: ++analysisSeq,
    sides,
    active: sides[0],
    placement,
    rights,
    movetime: MOVETIME, // grows when the user taps "Deeper"
    startedAt: performance.now(),
    data: {},
  };
  for (const s of sides) {
    A.data[s] = {
      side: s,
      fen: buildFen(placement, s, rights),
      fallbackFen: buildFen(placement, s, '-'),
      status: 'searching',
      lines: new Map(),
      bestmove: null,
      selected: 1,
      step: 0,
      lastDepth: 0,
      error: null,
      outcome: undefined, // checkmate / stalemate, resolved only when the engine reports no legal move
      startedAt: performance.now(),
      elapsed: 0,
      replayCache: new Map(),
    };
  }
  state.analysis = A;
  lastBoardKey = '';
  showScreen('analysis');
  renderAnalysis(true);
  for (const s of sides) runEngine(A, s);
}

function runEngine(A, side, { keep = false } = {}) {
  const info = A.data[side];
  info.status = 'searching'; info.error = null;
  if (!keep) {
    info.lines.clear();
    info.bestmove = null; info.lastDepth = 0; info.replayCache.clear();
    info.outcome = undefined;
  }
  info.startedAt = performance.now(); info.elapsed = 0;
  try { engines[side]?.terminate(); } catch { /* ignore */ }
  const eng = new Engine();
  engines[side] = eng;
  eng.analyze({
    fen: info.fen, id: A.run, multiPV: MULTIPV, movetime: A.movetime || MOVETIME,
    onInfo: (m) => {
      if (state.analysis !== A) return;
      if (m.bound) return;
      if (!m.score || !m.pv || !m.pv.length) return;
      const prev = info.lines.get(m.multipv);
      if (prev && prev.depth > m.depth) return;
      const white = toWhiteScore(m.score, side);
      info.lines.set(m.multipv, {
        multipv: m.multipv, depth: m.depth, seldepth: m.seldepth, white,
        pv: m.pv, nodes: m.nodes, nps: m.nps, time: m.time,
      });
      if (m.depth > info.lastDepth) info.lastDepth = m.depth;
      scheduleAnalysisRender();
    },
    onBest: (m) => {
      if (state.analysis !== A) return;
      info.bestmove = m.move;
      info.status = 'done';
      info.elapsed = performance.now() - info.startedAt;
      scheduleAnalysisRender(true);
    },
    onError: (err) => {
      if (state.analysis !== A) return;
      info.status = 'error';
      info.error = err?.message || String(err);
      scheduleAnalysisRender(true);
    },
  });
  scheduleAnalysisRender(true);
}

function renderTabs(A) {
  const key = A.sides.join(',');
  if (engineTabs.dataset.sides !== key) {
    engineTabs.dataset.sides = key;
    engineTabs.classList.toggle('single', A.sides.length === 1);
    engineTabs.innerHTML = A.sides.map((s) => `
      <button type="button" class="etab" role="tab" data-side="${s}" aria-selected="false">
        <span class="dot" aria-hidden="true"></span>
        <span class="etab-text"><span class="etab-name">${cap(s)} to move</span><span class="etab-eval">…</span></span>
        <span class="etab-spin" aria-hidden="true"></span>
      </button>`).join('');
  }
  for (const btn of engineTabs.querySelectorAll('.etab')) {
    const s = btn.dataset.side;
    const info = A.data[s];
    const active = A.active === s;
    btn.classList.toggle('active', active);
    btn.classList.toggle('done', info.status !== 'searching');
    btn.setAttribute('aria-selected', String(active));
    btn.tabIndex = A.sides.length > 1 ? 0 : -1;
    const best = info.lines.get(1);
    const ev = btn.querySelector('.etab-eval');
    const outcome = info.status === 'done' && !info.lines.size ? outcomeFor(A, info) : null;
    if (info.status === 'error') ev.textContent = 'Engine error';
    else if (best) ev.textContent = best.white.type === 'mate'
      ? `${formatEval(best.white)} · ${best.white.value > 0 ? 'White' : 'Black'} mates`
      : `${formatEval(best.white)} · depth ${best.depth}`;
    else if (outcome) ev.textContent = outcome.checkmate ? `# · ${outcome.winner === 'white' ? 'White' : 'Black'} wins` : '0.00 · stalemate';
    else if (info.status === 'done') ev.textContent = 'No legal moves';
    else ev.textContent = 'Thinking…';
  }
}

/** Memoized checkmate/stalemate resolution for a side that has no legal move. */
function outcomeFor(A, info) {
  if (info.outcome === undefined) info.outcome = noMovesOutcome(A.placement, info.side, A.rights);
  return info.outcome;
}

function renderBoard(A, info, force) {
  const line = info.lines.get(info.selected) || null;
  let view;
  if (!line) {
    view = { line: null, replay: null, step: 0, pieces: state.pieces, arrow: null, lastMove: null, maxStep: 0, tokens: [], fen: info.fen };
  } else {
    const rep = replayFor(info, line);
    const maxStep = rep.moves.length;
    const step = Math.max(0, Math.min(info.step, maxStep));
    const pieces = rep.positions[step] || state.pieces;
    const next = rep.moves[step] || null;
    const played = step > 0 ? rep.moves[step - 1] : null;
    let fen = info.fen;
    if (step > 0) {
      if (rep.fens?.[step]) fen = rep.fens[step];
      else {
        let side = info.side;
        if (next) side = next.color === 'w' ? 'white' : 'black';
        else if (played) side = played.color === 'w' ? 'black' : 'white';
        fen = buildFen(placementToFen(pieces), side, castlingRights(pieces));
      }
    }
    view = {
      line, replay: rep, step, pieces, maxStep, tokens: rep.tokens, fen,
      arrow: next ? { from: next.from, to: next.to } : null,
      lastMove: played ? { from: nameToRC(played.from), to: nameToRC(played.to) } : null,
    };
  }
  const key = [
    A.active, info.selected, view.step, placementToFen(view.pieces), state.orientation,
    view.arrow ? `${view.arrow.from}${view.arrow.to}` : '',
    view.lastMove ? `${view.lastMove.from.r}${view.lastMove.from.c}${view.lastMove.to.r}${view.lastMove.to.c}` : '',
  ].join('|');
  if (force || key !== lastBoardKey) {
    lastBoardKey = key;
    // Keep the view the user chose in review (e.g. the side the diagram was shared in).
    const viewSide = state.orientation === 'black' ? 'black' : 'white';
    analysisBoard.update({ pieces: view.pieces, orientation: viewSide, lastMove: view.lastMove, selected: null });
    arrowLayer.innerHTML = view.arrow ? arrowMarkup(view.arrow.from, view.arrow.to, viewSide, '#f7c873') : '';
  }
  return view;
}

function tokensHtml(info, line, view) {
  const rep = replayFor(info, line);
  if (rep.ok && rep.tokens.length) {
    const activeLine = view.line && view.line.multipv === line.multipv;
    return rep.tokens.map((t, i) => {
      const ply = i + 1;
      const stepActive = activeLine && view.step === ply;
      const label = `${t.prefix ? `${t.prefix} ` : ''}${t.san}`;
      return `<button type="button" class="tok${stepActive ? ' active' : ''}" data-line="${line.multipv}" data-ply="${ply}" aria-label="Jump to move ${ply}, ${esc(label)}"${stepActive ? ' aria-current="step"' : ''}>${t.prefix ? `<span class="num">${esc(t.prefix)}</span>` : ''}${esc(t.san)}</button>`;
    }).join(' ');
  }
  return `<span class="tok">${esc(uciToText(line.pv))}</span>`;
}

function renderLines(A, info, view, outcome) {
  // Preserve keyboard focus across list rebuilds (line picker or individual move).
  const activeEl = document.activeElement;
  const focusTok = activeEl?.closest?.('.tok[data-ply]');
  const focusTokLine = focusTok?.dataset.line;
  const focusTokPly = focusTok?.dataset.ply;
  const focusLine = activeEl?.closest?.('.line-pick')?.dataset.line;

  if (info.status === 'error') {
    linesList.innerHTML = `<div class="lines-msg"><strong>The engine failed to start.</strong><br>${esc(info.error || 'Unknown error')}<div><button class="btn btn-ghost" type="button" data-retry="1">Try again</button></div></div>`;
    return;
  }
  const lines = sortedLines(info);
  if (!lines.length) {
    if (info.status === 'done') {
      linesList.innerHTML = outcome?.checkmate
        ? `<div class="lines-msg"><strong>Checkmate.</strong> ${cap(info.side)} has no legal move — ${outcome.winner === 'white' ? 'White' : 'Black'} wins.</div>`
        : outcome
          ? `<div class="lines-msg"><strong>Stalemate.</strong> ${cap(info.side)} has no legal move and is not in check — it’s a draw.</div>`
          : `<div class="lines-msg"><strong>No legal moves.</strong> ${cap(info.side)} is checkmated or stalemated in this position.</div>`;
    } else {
      linesList.innerHTML = Array.from({ length: MULTIPV }, () => '<div class="line-skel" aria-hidden="true"><span class="sk rank"></span><span class="sk ev"></span><span class="sk mv"></span></div>').join('');
    }
    return;
  }
  linesList.innerHTML = lines.map((ln) => {
    const active = view.line && ln.multipv === view.line.multipv;
    return `<div class="line${active ? ' active' : ''}" data-line="${ln.multipv}">
      <button type="button" class="line-pick" data-line="${ln.multipv}" aria-pressed="${active}" aria-label="Select line ${ln.multipv} from the start position">
        <span class="line-rank">${ln.multipv}</span>
        <span class="line-ev ${evalSign(ln.white)}">${esc(formatEval(ln.white))}</span>
      </button>
      <div class="line-moves" role="group" aria-label="Line ${ln.multipv} moves">${tokensHtml(info, ln, view)}</div>
    </div>`;
  }).join('');
  if (focusTok) linesList.querySelector(`.tok[data-line="${focusTokLine}"][data-ply="${focusTokPly}"]`)?.focus({ preventScroll: true });
  else if (focusLine) linesList.querySelector(`.line-pick[data-line="${focusLine}"]`)?.focus({ preventScroll: true });
}

function renderAnalysis(forceBoard = false) {
  const A = state.analysis;
  if (!A) return;
  const info = A.data[A.active];
  renderTabs(A);
  btnLiveEval.setAttribute('aria-pressed', String(state.liveEval));
  btnLiveEval.classList.toggle('active', state.liveEval);

  const view = renderBoard(A, info, forceBoard);
  const topLine = info.lines.get(1) || sortedLines(info)[0] || null;
  const selectedLine = info.lines.get(info.selected) || topLine;
  const rootW = selectedLine ? selectedLine.white : null;
  const topW = topLine ? topLine.white : null;
  // With no legal moves Stockfish reports an empty bestmove, exactly like an eval
  // of nothing. chess.js tells checkmate from stalemate so the screen can say which.
  const noMoves = info.status === 'done' && !info.lines.size;
  const rootOutcome = noMoves ? outcomeFor(A, info) : null;
  // A stepped position that is checkmate/stalemate is settled locally (no engine call).
  const displayOutcome = view.step > 0 && view.fen ? fenOutcome(view.fen) : null;
  const rootBusy = info.status === 'searching' || A.sides.some((s) => A.data[s]?.status === 'searching');
  const liveActive = state.liveEval && view.step > 0 && info.status === 'done' && !rootBusy && !displayOutcome;

  ensureLiveEval(A, info, view, displayOutcome);

  let metaText = '';
  if (displayOutcome) {
    if (displayOutcome.checkmate) {
      const whiteWins = displayOutcome.winner === 'white';
      evalFill.style.height = whiteWins ? '100%' : '0%';
      evalNum.textContent = '#';
      evalNum.className = `eval-num ${whiteWins ? 'pos' : 'neg'}`;
      evalWord.textContent = `Checkmate · ${whiteWins ? 'White' : 'Black'} wins`;
      evalBar.setAttribute('aria-label', `Checkmate: ${whiteWins ? 'White' : 'Black'} wins`);
    } else {
      evalFill.style.height = '50%';
      evalNum.textContent = '0.00';
      evalNum.className = 'eval-num eq';
      evalWord.textContent = 'Stalemate · draw';
      evalBar.setAttribute('aria-label', 'Stalemate: draw');
    }
    metaText = 'End of line · no legal moves';
  } else if (liveActive) {
    const job = liveJob && liveJob.fen === view.fen ? liveJob : null;
    const w = job && (job.status === 'done' || job.status === 'searching')
      ? (job.result?.white || job.white) : null;
    if (w) {
      const frac = winFraction(w);
      evalFill.style.height = `${(frac * 100).toFixed(1)}%`;
      evalNum.textContent = formatEval(w);
      evalNum.className = `eval-num ${evalSign(w)}`;
      evalWord.textContent = evalLabel(w);
      evalBar.setAttribute('aria-label', `Live evaluation: ${evalLabel(w)}`);
      const depth = job.result?.depth ?? job.depth ?? 0;
      metaText = job.status === 'done' ? `Live · depth ${depth}` : 'Evaluating…';
    } else if (job?.status === 'error') {
      evalFill.style.height = '50%';
      evalNum.textContent = '…';
      evalNum.className = 'eval-num eq';
      evalWord.textContent = 'Live eval unavailable';
      evalBar.setAttribute('aria-label', 'Live evaluation failed');
      metaText = 'Live eval failed';
    } else {
      evalFill.style.height = '50%';
      evalNum.textContent = '…';
      evalNum.className = 'eval-num eq';
      evalWord.textContent = 'Evaluating…';
      evalBar.setAttribute('aria-label', 'Live evaluation: evaluating');
      metaText = 'Evaluating…';
    }
  } else if (rootOutcome?.checkmate) {
    const whiteWins = rootOutcome.winner === 'white';
    evalFill.style.height = whiteWins ? '100%' : '0%';
    evalNum.textContent = '#';
    evalNum.className = `eval-num ${whiteWins ? 'pos' : 'neg'}`;
    evalWord.textContent = `Checkmate · ${whiteWins ? 'White' : 'Black'} wins`;
    evalBar.setAttribute('aria-label', `Checkmate: ${whiteWins ? 'White' : 'Black'} wins`);
    metaText = 'No legal moves';
  } else if (rootOutcome) {
    evalFill.style.height = '50%';
    evalNum.textContent = '0.00';
    evalNum.className = 'eval-num eq';
    evalWord.textContent = 'Stalemate · draw';
    evalBar.setAttribute('aria-label', 'Stalemate: draw');
    metaText = 'No legal moves';
  } else {
    const frac = winFraction(rootW);
    evalFill.style.height = `${(frac * 100).toFixed(1)}%`;
    evalNum.textContent = formatEval(rootW);
    evalNum.className = `eval-num ${evalSign(rootW)}`;
    const baseWord = info.status === 'error' ? 'Engine error'
      : rootW ? evalLabel(rootW)
        : info.status === 'done' ? 'No legal moves' : 'Thinking';
    const stepped = view.step > 0;
    evalWord.textContent = stepped ? `Start position · ${baseWord}` : baseWord;
    evalBar.setAttribute('aria-label', stepped
      ? `Start position evaluation: ${rootW ? evalLabel(rootW) : baseWord}`
      : `Evaluation bar: ${evalLabel(rootW)}`);
  }

  const mateNow = topW && topW.type === 'mate';
  if (!displayOutcome && !liveActive) {
    const bestDepth = selectedLine ? selectedLine.depth : info.lastDepth;
    const nodes = selectedLine ? formatNodes(selectedLine.nodes) : '0';
    if (info.status === 'done') {
      const secs = info.elapsed ? ` · ${(info.elapsed / 1000).toFixed(1)}s` : '';
      if (rootOutcome) metaText = 'No legal moves';
      else if (!selectedLine) metaText = 'Search finished';
      else metaText = `Depth ${bestDepth} · ${nodes} nodes${secs}`;
    } else if (info.status === 'searching') {
      metaText = bestDepth ? `Depth ${bestDepth} · ${nodes} nodes` : 'Warming up…';
    } else {
      metaText = '';
    }
  }
  searchMeta.textContent = metaText;

  // search state pill
  searchState.className = `search-state${info.status === 'done' ? ' done' : info.status === 'error' ? ' error' : ''}`;
  const stateText = info.status === 'error' ? 'Engine error'
    : info.status === 'done'
      ? (rootOutcome ? (rootOutcome.checkmate ? 'Checkmate' : 'Stalemate') : mateNow ? 'Forced mate' : 'Finished')
      : 'Analyzing';
  searchState.innerHTML = `<span class="pulse" aria-hidden="true"></span> ${esc(stateText)}`;

  // "Deeper": re-run the search with a longer budget (2.8 s -> 10 s -> 20 s -> 40 s).
  // Hidden for mates (nothing to improve) and while a search is running.
  const canDeepen = info.status === 'done' && !!topLine && !mateNow && !rootOutcome;
  btnDeeper.hidden = !canDeepen;
  if (canDeepen) {
    const nextS = (A.movetime === MOVETIME ? DEEP_MS : Math.min(A.movetime * 2, 40000)) / 1000;
    btnDeeper.title = `Search longer: ${nextS} s per side instead of ${A.movetime / 1000} s`;
  }

  renderLines(A, info, view, rootOutcome);

  // PV playback controls
  const hasMoves = view.line && view.replay && view.replay.moves.length > 0;
  pvControls.hidden = !hasMoves;
  if (hasMoves) {
    pvControls.querySelector('[data-act="first"]').disabled = view.step <= 0;
    pvControls.querySelector('[data-act="prev"]').disabled = view.step <= 0;
    pvControls.querySelector('[data-act="next"]').disabled = view.step >= view.maxStep;
    pvControls.querySelector('[data-act="last"]').disabled = view.step >= view.maxStep;
    pvPos.textContent = view.step === 0 ? `Start · ${view.maxStep} moves` : `Move ${view.step} of ${view.maxStep}`;
  }
  // With several lines, the label is prefixed "Line N · " (CSS ::before) so the
  // selected line stays visible even after the lines card scrolls out of view.
  pvControls.classList.toggle('multi', info.lines.size > 1);
  pvPos.dataset.line = String(info.selected);
}

engineTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.etab');
  const A = state.analysis;
  if (!btn || !A || A.sides.length < 2) return;
  const s = btn.dataset.side;
  if (s === A.active) return;
  A.active = s;
  renderAnalysis(true);
});

function revealAnalysisBoard() {
  // The board is above the lines card: if the user had scrolled down to pick a
  // move/line and the board is no longer (fully) visible, bring it + the navigation
  // bar back into view so the changed arrow and position are actually seen.
  const boardEl = analysisBoardEl.closest('.an-board-area') || analysisBoardEl;
  const boardR = boardEl.getBoundingClientRect();
  if (!pvControls.hidden && (boardR.top < 64 || boardR.bottom > window.innerHeight)) {
    const top = Math.max(0, window.scrollY + boardR.top - 84);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
  }
}

linesList.addEventListener('click', (e) => {
  const A = state.analysis;
  if (!A) return;
  const info = A.data[A.active];
  if (e.target.closest('[data-retry]')) {
    info.selected = 1; info.step = 0;
    runEngine(A, A.active);
    return;
  }
  const tok = e.target.closest('.tok[data-ply]');
  if (tok) {
    const lineNo = Number(tok.dataset.line);
    const step = Number(tok.dataset.ply);
    const line = info.lines.get(lineNo);
    if (!line) return;
    const rep = replayFor(info, line);
    if (!Number.isFinite(step) || step < 0 || step > rep.moves.length) return;
    info.selected = lineNo;
    info.step = step;
    renderAnalysis(true);
    revealAnalysisBoard();
    return;
  }
  const pick = e.target.closest('.line-pick, .line');
  if (!pick) return;
  const lineNo = Number(pick.dataset.line);
  if (!Number.isFinite(lineNo)) return;
  info.selected = lineNo;
  info.step = 0;
  renderAnalysis(true);
  revealAnalysisBoard();
});

// "Deeper": same position, longer search budget for every side being analyzed.
// Previous lines stay on screen and are replaced as deeper results arrive.
btnDeeper.addEventListener('click', () => {
  const A = state.analysis;
  if (!A) return;
  const info = A.data[A.active];
  if (info.status !== 'done' || !info.lines.size) return;
  A.movetime = A.movetime === MOVETIME ? DEEP_MS : Math.min(A.movetime * 2, 40000);
  for (const s of A.sides) runEngine(A, s, { keep: true });
});

btnLiveEval.addEventListener('click', () => {
  state.liveEval = !state.liveEval;
  if (state.liveEval) {
    if (!liveEngine) liveEngine = new Engine(); // worker pre-warms while idle
  } else {
    stopLiveEngine();
  }
  renderAnalysis();
});

document.addEventListener('visibilitychange', () => {
  if (!state.analysis || state.screen !== 'analysis') return;
  if (document.visibilityState === 'hidden') cancelLiveWork({ keepJob: true });
  else scheduleAnalysisRender();
});

pvControls.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  const A = state.analysis;
  if (!btn || !A) return;
  const info = A.data[A.active];
  const line = info.lines.get(info.selected);
  if (!line) return;
  const rep = replayFor(info, line);
  const maxStep = rep.moves.length;
  const act = btn.dataset.act;
  let step = info.step;
  if (act === 'first') step = 0;
  else if (act === 'prev') step = Math.max(0, step - 1);
  else if (act === 'next') step = Math.min(maxStep, step + 1);
  else if (act === 'last') step = maxStep;
  if (step === info.step) return;
  info.step = step;
  renderAnalysis();
});

$('btnEditBoard').addEventListener('click', () => requestBack());
$('btnNewImage').addEventListener('click', () => goImport('root'));

/** Plain-text summary of the current analysis (shared by Copy and Share). */
function analysisText() {
  const A = state.analysis;
  if (!A) return '';
  const out = ['Chesslens — Stockfish 19 analysis', ''];
  for (const s of A.sides) {
    const info = A.data[s];
    out.push(`${cap(s)} to move — FEN: ${info.fen}`);
    const lines = sortedLines(info);
    if (!lines.length) {
      if (info.status === 'done') {
        const outcome = outcomeFor(A, info);
        out.push(outcome?.checkmate ? `  Checkmate — ${outcome.winner === 'white' ? 'White' : 'Black'} wins.` : outcome ? '  Stalemate — draw.' : '  No legal moves.');
      } else {
        out.push(info.status === 'error' ? `  Engine error: ${info.error}` : '  (still searching)');
      }
    } else {
      for (const ln of lines) {
        const rep = replayFor(info, ln);
        const pvText = rep.ok && rep.tokens.length ? tokensToText(rep.tokens) : uciToText(ln.pv);
        out.push(`  ${ln.multipv}. ${formatEval(ln.white)}  ${pvText}`);
      }
      if (info.status === 'searching') out.push('  (search still running)');
    }
    out.push('');
  }
  out.push("Evaluations are from White's point of view. Analysis by Stockfish 19 (WASM) running on-device.");
  return out.join('\n');
}

btnAnalyzeCopy.addEventListener('click', () => copyText(analysisText(), 'Analysis copied to clipboard'));
btnShareAnalysis.addEventListener('click', async () => {
  const text = analysisText();
  if (!text) return;
  try {
    await navigator.share({ title: 'Chesslens — Stockfish 19 analysis', text });
  } catch (err) {
    if (err?.name !== 'AbortError') copyText(text, 'Analysis copied to clipboard');
  }
});

// ---------------------------------------------------------------------------
// Import screen events
// ---------------------------------------------------------------------------
dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
});
fileInput.addEventListener('change', () => {
  const f = fileInput.files && fileInput.files[0];
  fileInput.value = '';
  if (f) loadFile(f);
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (state.screen !== 'import' || !e.dataTransfer) return;
  if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); dragDepth++; dropzone.classList.add('dragging'); }
});
window.addEventListener('dragover', (e) => {
  if (state.screen !== 'import' || !e.dataTransfer) return;
  if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
});
window.addEventListener('dragleave', (e) => {
  if (state.screen !== 'import') return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropzone.classList.remove('dragging');
});
window.addEventListener('drop', (e) => {
  if (state.screen !== 'import') return;
  const files = e.dataTransfer?.files;
  if (!files || !files.length) return;
  e.preventDefault();
  dragDepth = 0;
  dropzone.classList.remove('dragging');
  loadFile(files[0]);
});

window.addEventListener('paste', (e) => {
  if (state.screen !== 'import') return;
  const items = e.clipboardData?.items || [];
  for (const it of items) {
    if (it.kind === 'file' && (it.type || '').startsWith('image/')) {
      const f = it.getAsFile();
      if (f) { e.preventDefault(); loadFile(f); return; }
    }
  }
});

samplesRow.addEventListener('click', async (e) => {
  const btn = e.target.closest('.sample');
  if (!btn) return;
  const name = btn.dataset.sample;
  try {
    const resp = await fetch(`/assets/samples/${name}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    loadFile(new File([blob], name, { type: blob.type || 'image/jpeg' }));
  } catch (err) {
    console.error(err);
    toast("Couldn't load the sample");
  }
});

// Install prompt (Chrome/Android): only offered when the browser says the app is installable.
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvt = e;
  btnInstall.hidden = false;
});
window.addEventListener('appinstalled', () => {
  installEvt = null;
  btnInstall.hidden = true;
});
btnInstall.addEventListener('click', async () => {
  if (!installEvt) return;
  const evt = installEvt;
  installEvt = null;
  btnInstall.hidden = true;
  try { await evt.prompt(); await evt.userChoice; } catch { /* dismissed or unavailable */ }
});

btnBack.addEventListener('click', requestBack);
brand.addEventListener('click', (e) => {
  e.preventDefault();
  if (state.screen !== 'import') goImport('root');
});
$('scanErrRetry').addEventListener('click', () => startScan({ mode: 'auto' }));
$('scanErrNew').addEventListener('click', () => goImport('root'));

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!sheet.hidden) { e.preventDefault(); closeSheet(); }
  }
});
window.addEventListener('resize', () => { if (state.screen === 'crop') layoutCropBox(); });

// ---------------------------------------------------------------------------
// PWA share target intake + service worker
// ---------------------------------------------------------------------------
async function checkSharedImage() {
  const params = new URLSearchParams(location.search);
  if (!params.has('shared')) return;
  const mode = params.get('shared');
  try { history.replaceState(null, '', '/'); } catch { /* ignore */ }
  if (mode === 'none') { toast('Share an image from another app to analyze it', 3200); return; }
  let resp = null;
  try {
    const cache = await caches.open('chesslens-share');
    resp = await cache.match('/shared-image');
    if (resp) await cache.delete('/shared-image');
  } catch { /* Cache API unavailable */ }
  if (!resp) {
    try { const r = await fetch('/shared-image', { cache: 'no-store' }); if (r.ok) resp = r; } catch { /* ignore */ }
  }
  if (!resp) { toast("We couldn't read the shared image", 3000); return; }
  try {
    const blob = await resp.blob();
    const type = blob.type || 'image/jpeg';
    const ext = type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : type.includes('gif') ? 'gif' : 'jpg';
    await loadFile(new File([blob], `shared.${ext}`, { type }));
  } catch (err) {
    console.error('Shared image failed', err);
    toast("We couldn't read the shared image", 3000);
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('SW registration failed', err));
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
buildPalette();
registerServiceWorker();
checkSharedImage();
histReplace('import'); // base history entry (checkSharedImage above already cleaned the URL synchronously)
if (typeof navigator.share === 'function') btnShareAnalysis.hidden = false;

// Warm the vision engine so the first scan is instant. On a first visit wait until
// the service worker has finished precaching the runtime (~16 MB once), so the
// browser does not download it twice; afterwards it is served from cache.
function warmVision() { initVision().catch(() => { /* retried, with UI feedback, on the first scan */ }); }
if ('serviceWorker' in navigator && !navigator.serviceWorker.controller) {
  navigator.serviceWorker.addEventListener('controllerchange', warmVision, { once: true });
  setTimeout(() => { if (!navigator.serviceWorker.controller) warmVision(); }, 20000);
} else {
  warmVision();
}
