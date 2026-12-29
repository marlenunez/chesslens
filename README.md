# Chesslens

On-device chess position analysis PWA: import a 2-D chess board image (screenshot, diagram, or shared image), verify the recognised position, and get Stockfish 19 analysis for White, Black, or both sides to move. Everything runs locally in the browser — no uploads, accounts, or tracking.

## Run locally

```bash
npm start        # http://127.0.0.1:4173 (no build step, no dependencies)
```

Open the URL in Chrome. Tap a sample or choose/drop/paste an image. `HOST=0.0.0.0 npm start` exposes it on your LAN for a phone.

The bundled Stockfish WASM build needs `SharedArrayBuffer`, so the server sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Any production host must send these headers too (Netlify and Cloudflare Pages configurations are included: `netlify.toml` and `app/_headers`). Install as a PWA over HTTPS; Android Chrome supports the share target (`POST /share-target`) and offline use after the first load.

## Licence & source

Chesslens is free software under **AGPL-3.0-or-later** — see [`LICENSE`](LICENSE). Because it bundles the AGPL-licensed `@lichess-org/stockfish-web` wrapper and the GPL-licensed Stockfish engine, the combined app is distributed under AGPL-3.0-or-later with corresponding source at <https://github.com/marlenunez/chesslens>. Third-party notices are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md); the app also exposes `/licenses.html` (source offer + notices) and `/privacy.html` (zero-data policy) from the footer of every screen.
