# Chesslens — licence and third-party notices

Chesslens is free software: you can redistribute it and/or modify it under the
terms of the **GNU Affero General Public License, version 3 or (at your option)
any later version** (AGPL-3.0-or-later). See [`LICENSE`](LICENSE) and
[`app/licenses/AGPL-3.0.txt`](app/licenses/AGPL-3.0.txt).

Copyright (C) 2026 Marleny Nunez.

## Corresponding source

The corresponding source for the deployed app is published at:

**https://github.com/marlenunez/chesslens**

The `app/` directory contains the complete source of the PWA (HTML, CSS,
JavaScript modules, service worker, models, and vendored runtime binaries);
`tools/` contains the local development server and test suite. If you interact
with a hosted copy of Chesslens, you can obtain the source of the deployed
version from that repository (tagged releases match deployments).

## Third-party components shipped in `app/`

| Component | Location | Licence | Attribution / source |
|---|---|---|---|
| Stockfish 19 small-net NNUE WASM build via `@lichess-org/stockfish-web` 0.6.1 (unmodified npm build) | `app/vendor/stockfish/sf_19_smallnet.js`, `sf_19_smallnet.wasm` | **AGPL-3.0-or-later** (as declared by the npm package; its bundled `LICENSE` file contains the GPL-3.0 text) | © the lichess-org/stockfish-web authors — https://github.com/lichess-org/stockfish-web — see `app/licenses/AGPL-3.0.txt` |
| Stockfish 19 engine core (compiled into the WASM build) | `app/vendor/stockfish/sf_19_smallnet.wasm` | **GPL-3.0-or-later** | © the Stockfish developers — https://github.com/official-stockfish/Stockfish — see `app/licenses/GPL-3.0.txt` and `app/vendor/stockfish/LICENSE` |
| Stockfish NNUE network `nn-61e7af4bb97d.nnue` | `app/vendor/stockfish/nn-61e7af4bb97d.nnue` | **CC0 1.0** | Stockfish networks repository — https://github.com/official-stockfish/networks — see `app/licenses/CC0-1.0.txt` |
| ONNX Runtime Web 1.31.1 | `app/vendor/ort/` | **MIT** | © Microsoft Corporation — https://github.com/microsoft/onnxruntime — see `app/licenses/MIT-ORT.txt` |
| chess.js 1.4.0 | `app/vendor/chessjs/chess.js` | **BSD-2-Clause** | © 2025 Jeff Hlywa — see `app/vendor/chessjs/LICENSE` |
| cburnett chess pieces | `app/assets/pieces/cburnett/*.svg` | **GPL-2.0-or-later** | © Colin M. L. Burnett — via lichess-org/lila `public/piece/cburnett` — see `app/licenses/GPL-2.0.txt` |
| Inter (variable) | `app/assets/fonts/Inter-var.woff2` | **SIL Open Font License 1.1** | © The Inter Project Authors — see `app/licenses/OFL-Inter.txt` |
| Space Grotesk (variable) | `app/assets/fonts/SpaceGrotesk-var.woff2` | **SIL Open Font License 1.1** | © The Space Grotesk Project Authors — see `app/licenses/OFL-SpaceGrotesk.txt` |
| Square classifier and coordinate-glyph classifier models | `app/models/square-classifier.onnx`, `app/models/coord-glyphs.onnx` | **AGPL-3.0-or-later** (original work of this project) | Trained from scratch on synthetic boards and coordinate-label patches generated only from permissively licensed piece sets |
| Demo sample images and PWA icons | `app/assets/samples/`, `app/assets/icons/` | **AGPL-3.0-or-later** (original work of this project) | Rendered by `tools/make_assets.mjs` from the cburnett/chessnut/merida piece sets listed above |

## Models

The shipped recognition models are original work of this project, trained
only on synthetic data generated from permissively licensed piece sets. No
non-commercial, proprietary, freeware or unknown-licence piece art is included
in the app or used to train the shipped models.

## App licence texts available inside the PWA

The deployed app exposes this information at `/licenses.html`, linked from every
screen in the footer, with copies of all licence texts under `/licenses/`.

## Warranty

Chesslens and its bundled components are distributed in the hope that they will
be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero General
Public License for more details.
