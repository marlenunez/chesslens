#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Marleny Nunez
/**
 * Minimal zero-dependency static server for the Chesslens PWA.
 *
 *   node tools/serve.mjs            -> http://127.0.0.1:4173
 *   PORT=8080 node tools/serve.mjs
 *   HOST=0.0.0.0 node tools/serve.mjs   (expose to a phone on the same LAN)
 *
 * Also implements a tiny in-memory fallback for the PWA share target
 * (POST /share-target, GET /shared-image) so sharing can be exercised without
 * relying on the service worker.
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', 'app');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};
const NO_CACHE = new Set(['.html', '.css', '.js', '.mjs', '.webmanifest']);

/** @type {{buf: Buffer, type: string} | null} */
let sharedImage = null;

function send(res, status, headers, body) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

async function readBody(req, limit = 25 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handleShare(req, res) {
  let saved = null;
  try {
    const body = await readBody(req);
    const ct = req.headers['content-type'] || '';
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (m && /multipart\/form-data/i.test(ct)) {
      const boundary = Buffer.from(`--${(m[1] || m[2]).trim()}`);
      let pos = body.indexOf(boundary);
      while (pos !== -1) {
        const next = body.indexOf(boundary, pos + boundary.length);
        if (next === -1) break;
        let part = body.subarray(pos + boundary.length, next);
        if (part.subarray(0, 2).toString() === '\r\n') part = part.subarray(2);
        if (part.subarray(-2).toString() === '\r\n') part = part.subarray(0, -2);
        const sep = part.indexOf('\r\n\r\n');
        if (sep !== -1) {
          const head = part.subarray(0, sep).toString('utf8');
          const data = part.subarray(sep + 4);
          const nameM = /name="([^"]*)"/i.exec(head);
          const fileM = /filename="([^"]*)"/i.exec(head);
          const typeM = /content-type:\s*([^\r\n]+)/i.exec(head);
          if (nameM && fileM && data.length && ['images', 'file'].includes(nameM[1])) {
            saved = { buf: Buffer.from(data), type: typeM ? typeM[1].trim() : 'image/jpeg' };
            break;
          }
        }
        pos = next;
      }
    }
  } catch (err) {
    return send(res, 413, { 'Content-Type': 'text/plain; charset=utf-8' }, `Upload failed: ${err.message}`);
  }
  if (saved) {
    sharedImage = saved;
    return send(res, 303, { Location: '/?shared=1' }, '');
  }
  return send(res, 303, { Location: '/?shared=none' }, '');
}

async function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try { rel = decodeURIComponent(rel); } catch { return send(res, 400, { 'Content-Type': 'text/plain' }, 'Bad request'); }
  // Match Cloudflare Pages pretty URLs locally as well.
  if (rel === '/licenses' || rel === '/privacy') rel += '.html';
  const filePath = path.resolve(ROOT, `.${rel}`);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    return send(res, 403, { 'Content-Type': 'text/plain' }, 'Forbidden');
  }
  let stat;
  try { stat = await fsp.stat(filePath); } catch { return send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found'); }
  if (stat.isDirectory()) return send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': String(stat.size),
    'Cache-Control': NO_CACHE.has(ext) ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    // Cross-origin isolation: lets Stockfish's pthread-based WASM build spawn its
    // engine thread via SharedArrayBuffer. Everything is same-origin.
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  if (path.basename(filePath) === 'sw.js') headers['Service-Worker-Allowed'] = '/';
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const { pathname } = url;
    if (req.method === 'POST' && pathname === '/share-target') return await handleShare(req, res);
    if (req.method === 'GET' && pathname === '/shared-image') {
      if (!sharedImage) return send(res, 404, { 'Content-Type': 'text/plain' }, 'No shared image');
      return send(res, 200, { 'Content-Type': sharedImage.type, 'Content-Length': String(sharedImage.buf.length) }, sharedImage.buf);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, { 'Content-Type': 'text/plain', Allow: 'GET, HEAD, POST' }, 'Method not allowed');
    }
    return await serveStatic(req, res, pathname);
  } catch (err) {
    console.error('Request failed:', err);
    if (!res.headersSent) send(res, 500, { 'Content-Type': 'text/plain' }, 'Internal error');
    else res.destroy();
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Try: PORT=${PORT + 1} node tools/serve.mjs`);
  else console.error(err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Chesslens running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  if (HOST === '0.0.0.0') console.log('LAN access enabled (use your computer\'s IP address from a phone on the same network).');
});
