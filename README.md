# Chess Predictor

A chess board that guesses, after every move, **who will win** and **what the next move will be**, for players of any rating. It runs fully on your own device: no internet, no account.

It is the app for the models trained in [chess-ml-prediction](https://github.com/sankil-sudrik/chess-ml-prediction).

## Download

Get the files from the [latest release](https://github.com/sankil-sudrik/chess-ml-app/releases/latest).

| Device | File | How |
| --- | --- | --- |
| Windows 10 / 11 | `ChessPredictor-…-windows-portable.exe` | Double-click. Nothing is installed. |
| Windows 10 / 11 | `ChessPredictor-…-windows-setup.exe` | Installs a Start menu entry. |
| Android 8 or newer | `ChessPredictor-…-android.apk` | Open it on the phone and allow installing from this source. |

Windows may say "unknown publisher" because the app is not signed with a paid certificate: choose *More info → Run anyway*.

## Models inside

| | Result right | Next move right |
| --- | --- | --- |
| **EloSight** (latest, used by default) | 63.7% | 46.6% |
| **First model (GRU)** | 61.8% | 10.8% |

Measured on the validation games of chess-ml-prediction. The model needs 8 half-moves of history before its first guess. Move chances are shared between legal moves only.

Each model is a folder in [`web/models`](web/models) with its `checkpoint.pt`, `config.json`, `metrics.json` and `manifest.json`. More models can be added inside the app under **Models** with the same three files from training.

The first model's `metrics.json` is unchanged from training. Its `move_top1/3/5_accuracy` values are correct moves per batch, not percentages, so the app shows the corrected 10.84%, stored in `manifest.json`.

## Read a board from a photo or screenshot

**Read picture** takes a photo of a real board, or a screenshot of a board from another app or website (on a computer you can also paste it):

1. It finds the board and names the piece on every square. Squares it is not sure about are marked.
2. It counts the pieces on the board and lists the dead ones. An impossible board is refused. Tap a square to correct it.
3. You say whose turn it is, both ratings and, if you know it, the last move. The last move makes the guess better.
4. The model shows its winning chances and top moves at once.

Everything happens on the device.

### Screenshots

The piece names come from a small network (0.7 MB) trained by `tools/train-board-reader.py` on drawn squares in 22 piece styles from open packages. Tested on whole drawn screenshots:

| Piece style | Squares right |
| --- | --- |
| 10 of the 22 styles it was trained on | 100% (120 boards) |
| 4 styles hidden from training | 100%, 99.8%, 95.7% and 92.4% (25 boards each) |

With an unusual piece style, compare the board before you go on.

### Photos of a real board

Stand at an angle, not straight above, and keep the whole board in view. One small network finds the four corners, a second names the pieces (13 MB together). If the frame is wrong, drag its corners.

| Real photos | Squares right | Whole board right |
| --- | --- | --- |
| ChessReD2K, games not used in training (306 photos, corners found by the app) | 99.9% | 95% |
| A second chess set, mostly from straight above (60 photos, positions not used in training) | 92.4% | 8% |
| The same second set before the network had seen any photo of it | 88.4% | 2% |

The first set was also used for training (other games), so expect a new chess set to be closer to the last rows, above all from straight above. Most wrong squares are marked "please check".

`tools/train-photo-reader.py` trains both networks on rendered boards (a GPU is needed), `tools/tune-photo-reader.py` tunes them on real photos. Because of the ChessReD2K photos the two `photo-*.pt` files are for non-commercial use (CC BY-NC-SA 4.0).

## How it works

The first version of this app packed Python and PyTorch and was 523 MB. Now the network runs in the page itself:

- `web/engine/checkpoint.js` reads PyTorch `.pt` files directly, without running anything inside them.
- `web/engine/engine.js` and `kernels/kernels.c` (4 KB of WebAssembly) do the maths, in a background thread.
- `web/engine/boardfinder.js`, `boardreader.js`, `photoreader.js` and `position.js` read a board from a picture.
- `web/engine/backend.js` holds the game, the models and the saved data.
- `windows/` (Tauri) and `android/` (plain Java) are thin windows around the same `web/` folder.

The answers equal PyTorch's to within 0.0001 on 60 test positions, for both models (`tests/engine.test.js`).

Saved games go to `Documents\Chess Predictor` on Windows and `Download/Chess Predictor` on Android, as `.pgn` and `.json` with the predictions.

## Build

```bash
npm ci
npm test                         # engine and app checks
cd windows && npx tauri build    # on Windows, needs Rust
cd android && gradle assembleRelease   # needs the Android SDK and JDK 17
```

To publish, raise `version` in `windows/tauri.conf.json` and create a release on GitHub with a new tag such as `v1.0.1`. GitHub builds both apps, uses them on a real Windows machine and an Android emulator, and adds the files to the release.

## Third-party files

See [`web/vendor/LICENSES.md`](web/vendor/LICENSES.md).
