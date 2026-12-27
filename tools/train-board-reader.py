"""Train the small network that names the piece on one square of a screenshot.

    python tools/train-board-reader.py PIECE_SETS OUT.pt [--hide set1,set2] [--steps 3000]

PIECE_SETS holds one folder per piece set with wK.png ... bp.png (letters in any
case, transparent background). Training pictures are drawn here on random board
colours, with the things real screenshots have: highlights, move dots, arrows,
coordinates, a slightly wrong frame, blur. Hidden sets are only used for testing.
"""
import argparse, json, pathlib, time
import numpy as np, torch
import torch.nn as nn, torch.nn.functional as F
from PIL import Image, ImageDraw, ImageFont

CLASSES = ".PNBRQKpnbrqk"
N = 32

class BoardReader(nn.Module):
    """32x32 colour square -> 48 planes of 8x8 -> 13 classes."""
    def __init__(self, c=96):
        super().__init__()
        conv = lambda i: nn.Sequential(nn.Conv2d(i, c, 3, padding=1, bias=False), nn.BatchNorm2d(c), nn.ReLU())
        self.a, self.b, self.c = conv(48), conv(c), conv(c)
        self.squeeze = nn.Conv2d(c, 16, 1)
        self.hidden, self.out = nn.Linear(1024, 128), nn.Linear(128, 13)
    def forward(self, x):
        x = F.pixel_unshuffle(x, 4)
        x = F.relu(self.squeeze(self.c(self.b(self.a(x))))).flatten(1)
        return self.out(F.dropout(F.relu(self.hidden(x)), 0.3, self.training))

def load_sets(folder):
    out = {}
    for d in sorted(pathlib.Path(folder).iterdir()):
        files = {f.stem.lower(): f for f in d.glob("*.png")}
        imgs = []
        for c in CLASSES[1:]:
            f = files.get(("w" if c.isupper() else "b") + c.lower())
            if f is None: break
            imgs.append(np.asarray(Image.open(f).convert("RGBA").resize((64, 64), Image.LANCZOS), np.float32) / 255)
        if len(imgs) == 12 and min(i[..., 3].mean() for i in imgs) > .02:
            out[d.name] = torch.from_numpy(np.stack(imgs)).permute(0, 3, 1, 2)
    return out

def glyphs():
    out = []
    for name in ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSerif.ttf"):
        try: font = ImageFont.truetype(name, 9)
        except OSError: continue
        for ch in "abcdefgh12345678":
            im = Image.new("L", (N, N)); ImageDraw.Draw(im).text((1, 0), ch, 255, font); out.append(np.asarray(im, np.float32) / 255)
    return torch.from_numpy(np.stack(out))

U = lambda n, a, b: torch.rand(n) * (b - a) + a

def batch(bank, weight, n, text):
    """bank: (sets, 12, 4, 64, 64)"""
    y = torch.where(torch.rand(n) < .22, torch.zeros(n, dtype=torch.long), torch.randint(1, 13, (n,)))
    s = torch.multinomial(weight, n, replacement=True)
    # board colours: any hue, one light, one dark; the square itself is either
    light = U((n, 3), .62, 1) * .5 + U((n, 1), .62, 1) * .5
    dark = light * (U((n, 1), .4, .85) * .7 + U((n, 3), .3, .95) * .3)
    swap = (torch.rand(n, 1) < .5).float()
    own, other = light * swap + dark * (1 - swap), dark * swap + light * (1 - swap)
    hl = (torch.rand(n, 1) < .22).float() * U((n, 1), .3, .9)
    own = own * (1 - hl) + U((n, 3), 0, 1) * hl
    yy, xx = torch.meshgrid(torch.arange(N) / N, torch.arange(N) / N, indexing="ij")
    img = own[:, :, None, None].expand(n, 3, N, N).clone()
    # shading or wood grain
    a, b, amp = U((n, 1, 1), -25, 25), U((n, 1, 1), -25, 25), U((n, 1, 1), 0, .05) * (torch.rand(n, 1, 1) < .4)
    img += (torch.sin(a * xx + b * yy) * amp)[:, None]
    # a wrong frame shows a strip of the neighbour squares
    dx, dy = torch.randn(n) * .035, torch.randn(n) * .035
    zoom = 1 + torch.randn(n) * .03
    edge = ((xx + dx[:, None, None]) < 0) | ((xx + dx[:, None, None]) > 1)
    edge2 = ((yy + dy[:, None, None]) < 0) | ((yy + dy[:, None, None]) > 1)
    img = torch.where((edge ^ edge2)[:, None], other[:, :, None, None], img)
    def blend(mask, colour, alpha):
        nonlocal img
        m = (mask.float() * alpha[:, None, None])[:, None]
        img = img * (1 - m) + colour[:, :, None, None] * m
    # move dots on empty squares, rings on captures
    r = torch.sqrt((xx - .5) ** 2 + (yy - .5) ** 2)[None]
    dot = (torch.rand(n) < .25) & (y == 0)
    grey = U((n, 1), 0, .5).expand(n, 3) * .7 + U((n, 3), 0, .6) * .3
    blend(r < U((n, 1, 1), .1, .2), grey, dot * U(n, .1, .7))
    ring = (torch.rand(n) < .06) & (y > 0)
    blend((r < .5) & (r > U((n, 1, 1), .38, .44)), grey, ring * U(n, .1, .7))
    # the piece
    p = bank[s, (y - 1).clamp(min=0)]
    size = U(n, .74, 1.04) * zoom
    theta = torch.zeros(n, 2, 3)
    theta[:, 0, 0] = theta[:, 1, 1] = 1 / size
    theta[:, 0, 2], theta[:, 1, 2] = 2 * (dx + torch.randn(n) * .015) / size, 2 * (dy + torch.randn(n) * .02) / size
    pre = p.clone(); pre[:, :3] *= p[:, 3:]
    big = F.grid_sample(pre, F.affine_grid(theta, (n, 4, 64, 64), align_corners=False), align_corners=False)
    small = F.avg_pool2d(big, 2)
    alpha = small[:, 3:] * (y > 0).float()[:, None, None, None]
    rgb = small[:, :3] / small[:, 3:].clamp(min=1e-3)
    # other tones and tints: black to dark grey, white to cream
    lo = U((n, 1), 0, .3) * .8 + U((n, 3), 0, .3) * .2
    hi = U((n, 1), .82, 1) * .8 + U((n, 3), .75, 1) * .2
    tone = (torch.rand(n) < .5).float()[:, None, None, None]
    rgb = rgb * (1 - tone) + (lo[:, :, None, None] + rgb * (hi - lo)[:, :, None, None]) * tone
    img = img * (1 - alpha) + rgb * alpha
    # coordinates in a corner
    t = text[torch.randint(len(text), (n,))]
    t = torch.where((torch.rand(n) < .5)[:, None, None], t, torch.roll(t, (N - 12, N - 9), (1, 2)))
    img = img * (1 - (t * (torch.rand(n) < .25)[:, None, None])[:, None]) + other[:, :, None, None] * (t * (torch.rand(n) < .25)[:, None, None])[:, None]
    # arrows
    ang, off = U((n, 1, 1), 0, 3.14), U((n, 1, 1), -.4, .4)
    line = (torch.cos(ang) * (xx - .5) + torch.sin(ang) * (yy - .5) - off).abs() < U((n, 1, 1), .05, .11)
    blend(line, U((n, 3), 0, 1), (torch.rand(n) < .06) * U(n, .3, .8))
    # screenshots that were scaled or compressed
    soft = F.avg_pool2d(F.pad(img, (1, 1, 1, 1), mode="replicate"), 3, 1)
    k = (U(n, -.3, .9) * (torch.rand(n) < .6))[:, None, None, None]
    img = img * (1 - k) + soft * k + torch.randn_like(img) * (U(n, 0, .03) * (torch.rand(n) < .4))[:, None, None, None]
    img = (img - .5) * U((n, 1, 1, 1), .85, 1.1) + .5 + U((n, 1, 1, 1), -.06, .06)
    return img.clamp(0, 1) - .5, y

def weights(names):
    same = [x for x in names if any(k in x for k in ("default", "kol1", "wikipedia", "chessiro", "cburnett", "cmstd"))]
    w = [1 / len(same) * 2 if x in same else .3 if "skulls" in x or "spatial" in x else .5 if "font" in x else 1. for x in names]
    return torch.tensor(w)

def main():
    a = argparse.ArgumentParser(); a.add_argument("sets"); a.add_argument("out"); a.add_argument("--hide", default=""); a.add_argument("--steps", type=int, default=3000)
    a = a.parse_args(); torch.manual_seed(1); torch.set_num_threads(4)
    sets, hide = load_sets(a.sets), [h for h in a.hide.split(",") if h]
    names = [n for n in sets if n not in hide]
    print("training on", len(names), "sets; hidden:", hide, flush=True)
    bank, w, text = torch.stack([sets[n] for n in names]), weights(names), glyphs()
    m = BoardReader(); opt = torch.optim.AdamW(m.parameters(), 2e-3, weight_decay=1e-2)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, 4e-3, a.steps); t = time.time()
    for i in range(1, a.steps + 1):
        with torch.no_grad(): x, y = batch(bank, w, 384, text)
        loss = F.cross_entropy(m(x), y, label_smoothing=.02)
        opt.zero_grad(); loss.backward(); opt.step(); sched.step()
        if i % 250 == 0: print(i, f"loss {loss.item():.3f} {time.time() - t:.0f}s", flush=True)
    m.eval(); torch.save({"model_state_dict": {k: v.half() if v.is_floating_point() else v for k, v in m.state_dict().items()}}, a.out)
    with torch.no_grad():
        for n in names[:0] + hide:
            x, y = batch(sets[n][None], torch.ones(1), 4000, text); pr = m(x).argmax(1); bad = pr != y
            mix = {}
            for g, b in zip(y[bad].tolist(), pr[bad].tolist()): mix[CLASSES[g] + ">" + CLASSES[b]] = mix.get(CLASSES[g] + ">" + CLASSES[b], 0) + 1
            print(n, f"{100 * (~bad).float().mean():.2f}%", sorted(mix.items(), key=lambda v: -v[1])[:5])

if __name__ == "__main__": main()
