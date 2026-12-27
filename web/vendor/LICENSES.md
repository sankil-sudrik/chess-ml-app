# Bundled third-party files

All files below are stored locally in this folder. The app makes no network
requests at runtime.

| Component | Version | Files | License | Source | License file |
| --- | --- | --- | --- | --- | --- |
| chessboard.js | 1.0.0 | `chessboard.js`, `chessboard.css` | MIT | https://github.com/oakmac/chessboardjs tag `v1.0.0` (commit `bfa31a05da24e6c3877f7acfa12dfa77ad763bf`) | `LICENSE-chessboard.js.txt` |
| jQuery | 3.7.1 | `jquery.min.js` | MIT | https://www.npmjs.com/package/jquery/v/3.7.1 | `LICENSE-jquery.txt` |
| chess.js | 0.10.3 | `chess.js` (unminified) | BSD-2-Clause | https://www.npmjs.com/package/chess.js/v/0.10.3 (https://github.com/jhlywa/chess.js) | `LICENSE-chess.js.txt` |
| Patrick Hand | 5.3.1 (font by Patrick Wagesreiter) | `fonts/PatrickHand-Regular.woff2` (Latin subset) | SIL Open Font License 1.1 | https://www.npmjs.com/package/@fontsource/patrick-hand/v/5.3.1 | `fonts/OFL.txt` |
| Wikipedia chess pieces (Cburnett) | chessboard.js 1.0.0 set | `pieces/{w,b}{K,Q,R,B,N,P}.png` | BSD-3-Clause (Cburnett artwork; this distribution uses the BSD-3-Clause option) | https://github.com/oakmac/chessboardjs/tree/v1.0.0/website/img/chesspieces/wikipedia ; original artwork https://commons.wikimedia.org/wiki/Template:SVG_chess_pieces | notice below |

## Notes on local copies

- `chessboard.js` and `chessboard.css` come from the `v1.0.0` tag's `lib/` folder. One line of `chessboard.js` is changed (marked "changed for this app").
  The build placeholder `@VERSION` was replaced with `1.0.0` and
  `RUN_ASSERTS = true` was replaced with `RUN_ASSERTS = false`, as the project's
  own `scripts/build.js` does. No other code changes were made.
- `chess.js` is the unminified browser build from the npm package. It exposes
  the global `Chess`. The file is used unmodified.
- The Patrick Hand `.woff2` file is the `latin-400-normal` subset from the
  Fontsource package. It is used unmodified. The app does not link to Google
  Fonts.
- The piece PNGs are the unmodified files from chessboard.js's `wikipedia`
  piece set. They are renderings of the Wikimedia Commons Cburnett pieces.

## Piece artwork notice (Cburnett, BSD-3-Clause)

```text
Wikipedia chess piece artwork
The PNG files in this directory are renderings of the standard Wikipedia
chess pieces originally created by Wikimedia Commons user Cburnett.
They are redistributed from the chessboard.js project:
https://github.com/oakmac/chessboardjs/tree/master/website/img/chesspieces/wikipedia

The author offers the artwork under multiple licenses. This distribution
elects the 3-clause BSD license:

Copyright (c) Cburnett
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice,
   this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. Neither the name of the author nor the names of its contributors may be
   used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```

## Board reader

`engine/board-reader.pt` was trained for this app on pictures drawn with the pieces of these packages (none of their files are included): @alepot55/chessboardjs (ISC), @kolkrabbi/kol-chess, @mirasen/chessboard, chessboard-element, chessiro-canvas, dawikk-chessboard, cm-chessboard (MIT), kokopu-react (LGPL-3.0-or-later), and the DejaVu Sans and FreeSerif fonts.

## Photo reader

`engine/photo-reader.pt` and `engine/photo-corners.pt` were trained for this app and are licensed CC BY-NC-SA 4.0 (non-commercial), because of the second source:

- Chessboard renders by Peter A. Massih, CC BY 4.0, https://huggingface.co/datasets/PeterAM4/chessboard-renders
- ChessReD2K by Athanasios Masouris and Jan van Gemert, CC BY-NC-SA 4.0, https://doi.org/10.4121/99b5c721-280b-450b-b058-b2900b69a90f
- chess-pieces-merged by dopaul, CC BY 4.0, https://huggingface.co/datasets/dopaul/chess-pieces-merged (`tests/board-photo.jpg` is from this set too)
