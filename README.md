# Chesslens

**Live app:** <https://chesslens-pwa.netlify.app>

On-device chess position analysis PWA: import a 2-D chess board image (screenshot, diagram, or shared image), verify the recognised position, and get Stockfish 19 analysis for White, Black, or both sides to move. Everything runs locally in the browser — no uploads, accounts, or tracking.

## Run locally

```bash
npm start        # http://127.0.0.1:4173 (no build step, no dependencies)
```

Open the URL in Chrome. Tap a sample or choose/drop/paste an image. `HOST=0.0.0.0 npm start` exposes it on your LAN for a phone.

This GitHub repository is the source only — it is not a hosted site. To use Chesslens on a phone, deploy the **`app/`** folder to an HTTPS static host that supports custom headers (Netlify or Cloudflare Pages: configurations are included in `netlify.toml` and `app/_headers`). The bundled Stockfish WASM build needs `SharedArrayBuffer`, so the host must send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`; `tools/serve.mjs` does this locally. Install as a PWA from the deployed HTTPS URL; Android Chrome supports the share target (`POST /share-target`) and offline use after the first load.

## Licence & source

Chesslens is free software under **AGPL-3.0-or-later** — see [`LICENSE`](LICENSE). Because it bundles the AGPL-licensed `@lichess-org/stockfish-web` wrapper and the GPL-licensed Stockfish engine, the combined app is distributed under AGPL-3.0-or-later with corresponding source at <https://github.com/marlenunez/chesslens>. Third-party notices are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md); the app also exposes `/licenses.html` (source offer + notices) and `/privacy.html` (zero-data policy) from the footer of every screen.
