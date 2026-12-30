// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/* Chesslens service worker: offline shell, runtime caching, Android share target. */
const VERSION = 'v1.6.2';
const SHELL = `chesslens-shell-${VERSION}`;
const SHARE = 'chesslens-share';

const PIECES = ['wP', 'wN', 'wB', 'wR', 'wQ', 'wK', 'bP', 'bN', 'bB', 'bR', 'bQ', 'bK'].map((p) => `/assets/pieces/cburnett/${p}.svg`);
const CORE = [
  '/', '/index.html', '/styles.css', '/manifest.webmanifest', '/licenses', '/privacy',
  '/licenses/AGPL-3.0.txt', '/licenses/GPL-3.0.txt', '/licenses/GPL-2.0.txt', '/licenses/MIT-ORT.txt',
  '/licenses/OFL-Inter.txt', '/licenses/OFL-SpaceGrotesk.txt', '/licenses/CC0-1.0.txt',
  '/licenses/CC-BY-4.0.txt', '/licenses/Apache-2.0.txt', '/licenses/MIT-chess-art.txt',
  '/vendor/stockfish/LICENSE', '/vendor/chessjs/LICENSE',
  '/js/app.js', '/js/board.js', '/js/chess-utils.js', '/js/detect-board.js',
  '/js/engine.js', '/js/engine-worker.js', '/js/vision.js', '/js/coords.js',
  '/vendor/chessjs/chess.js', '/vendor/stockfish/sf_19_smallnet.js', '/vendor/stockfish/nn-61e7af4bb97d.nnue',
  '/vendor/ort/ort.wasm.min.js', '/vendor/ort/ort-wasm-simd-threaded.mjs', '/vendor/ort/ort-wasm-simd-threaded.wasm',
  '/models/square-classifier.onnx', '/models/coord-glyphs.onnx',
  '/assets/fonts/Inter-var.woff2', '/assets/fonts/SpaceGrotesk-var.woff2',
  '/assets/icons/favicon-64.png', '/assets/icons/icon-192.png', '/assets/icons/apple-touch-icon.png',
  '/assets/samples/sample-1.jpg', '/assets/samples/sample-2.jpg', '/assets/samples/sample-3.jpg',
  ...PIECES,
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // Tolerant precache: a single missing optional asset must not break installation.
    await Promise.allSettled(CORE.map((u) => cache.add(new Request(u, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== SHELL && k !== SHARE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function handleShare(request) {
  try {
    const form = await request.formData();
    const files = [...form.getAll('images'), ...form.getAll('file')]
      .filter((f) => f && typeof f === 'object' && typeof f.size === 'number' && f.size > 0);
    if (files.length) {
      const f = files[0];
      const cache = await caches.open(SHARE);
      await cache.put('/shared-image', new Response(f, {
        headers: { 'Content-Type': f.type || 'image/jpeg', 'X-File-Name': encodeURIComponent(f.name || 'shared-image') },
      }));
      return Response.redirect(new URL('/?shared=1', self.location.origin).href, 303);
    }
  } catch (err) {
    // fall through to the "no image" redirect
  }
  return Response.redirect(new URL('/?shared=none', self.location.origin).href, 303);
}

async function serveShared(request) {
  const cache = await caches.open(SHARE);
  const hit = await cache.match('/shared-image');
  if (hit) return hit;
  try { return await fetch(request); } catch { return new Response('Not found', { status: 404 }); }
}

const LEGACY_HTML = { '/licenses.html': '/licenses', '/privacy.html': '/privacy' };
const PAGE_PATHS = new Set(['/licenses', '/privacy']);

async function handleNavigate(request) {
  const url = new URL(request.url);
  const legacy = LEGACY_HTML[url.pathname];
  if (legacy) return Response.redirect(new URL(legacy, url.origin).href, 302);
  const rel = url.pathname;
  const isPage = PAGE_PATHS.has(rel);
  const cache = await caches.open(SHELL);
  const fallback = async () => {
    const direct = await cache.match(rel, { ignoreSearch: true });
    if (direct) return direct;
    if (isPage) return null;
    return (await cache.match('/index.html')) || (await cache.match('/')) || null;
  };
  try {
    const res = await fetch(request);
    if (res && res.ok) {
      cache.put(isPage ? rel : '/index.html', res.clone()).catch(() => {});
      return res;
    }
    // A dead host/tunnel can return a 404/5xx page instead of throwing; keep the
    // installed PWA and its licence/privacy pages usable from cache.
    const hit = await fallback();
    return hit || res;
  } catch {
    const hit = await fallback();
    return hit || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  }
}

async function handleAsset(request, url, mode) {
  const cache = await caches.open(SHELL);
  if (mode === 'network-first') {
    try {
      const res = await fetch(request);
      if (res && res.ok) cache.put(request, res.clone()).catch(() => {});
      return res;
    } catch {
      const hit = await cache.match(request, { ignoreSearch: true });
      return hit || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    }
  }
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (res && res.ok) cache.put(request, res.clone()).catch(() => {});
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.method === 'POST' && url.pathname === '/share-target') { event.respondWith(handleShare(req)); return; }
  if (req.method !== 'GET') return;
  if (url.pathname === '/shared-image') { event.respondWith(serveShared(req)); return; }
  if (req.mode === 'navigate') { event.respondWith(handleNavigate(req)); return; }
  const netFirst = url.pathname.startsWith('/js/') || url.pathname === '/styles.css' || url.pathname === '/sw.js';
  event.respondWith(handleAsset(req, url, netFirst ? 'network-first' : 'cache-first'));
});
