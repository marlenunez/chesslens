# Third-party notices

Chesslens is licensed under **AGPL-3.0-or-later** — see the repository
[`LICENSE`](../../LICENSE) and [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md).
The in-app, user-facing version of these notices is served at
[`/licenses.html`](../licenses.html) (linked from the app footer).

Source code for the deployed app: https://github.com/marlenunez/chesslens

| Component | Location | Licence / attribution |
|---|---|---|
| Stockfish 19 small-net NNUE WASM build via `@lichess-org/stockfish-web@0.6.1` (unmodified) | `stockfish/sf_19_smallnet.js`, `sf_19_smallnet.wasm` | Package: **AGPL-3.0-or-later** (the package's bundled LICENSE text is GPL-3.0); upstream: https://github.com/lichess-org/stockfish-web. See `../licenses/AGPL-3.0.txt`. |
| Stockfish 19 engine core | compiled into `sf_19_smallnet.wasm` | **GPL-3.0-or-later** © Stockfish developers — see `stockfish/LICENSE` / `../licenses/GPL-3.0.txt` |
| NNUE net `nn-61e7af4bb97d.nnue` | `stockfish/nn-61e7af4bb97d.nnue` | **CC0 1.0** — https://github.com/official-stockfish/networks |
| ONNX Runtime Web 1.31.1 | `ort/` | **MIT** © Microsoft Corporation — see `../licenses/MIT-ORT.txt` |
| chess.js 1.4.0 | `chessjs/chess.js` | **BSD-2-Clause** © 2025 Jeff Hlywa — see `chessjs/LICENSE` |
| cburnett piece set | `../assets/pieces/cburnett/*.svg` | **GPL-2.0-or-later** © Colin M. L. Burnett (via lichess-org/lila) — see `../licenses/GPL-2.0.txt` |
| Inter (variable) | `../assets/fonts/Inter-var.woff2` | **SIL OFL 1.1** © The Inter Project Authors — see `../licenses/OFL-Inter.txt` |
| Space Grotesk (variable) | `../assets/fonts/SpaceGrotesk-var.woff2` | **SIL OFL 1.1** © The Space Grotesk Project Authors — see `../licenses/OFL-SpaceGrotesk.txt` |
| Board & coordinate models | `../models/*.onnx` | Original work, **AGPL-3.0-or-later**; trained only on synthetic data from permissively licensed sets |
