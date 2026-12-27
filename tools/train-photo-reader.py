"""Train the two networks that read a PHOTO of a real chess board. Made for a Kaggle GPU (internet on).

    python train-photo-reader.py [--shards 12] [--hours 2]

1. corners: finds the four corners of the board.
2. reader: names the piece on each of the 64 squares, from 64 upright cutouts seen together.

Data, downloaded by the script:
- Chessboard renders by Peter A. Massih, CC BY 4.0 (huggingface.co/datasets/PeterAM4/chessboard-renders)
- ChessReD2K, real phone photos, by Masouris and van Gemert, CC BY-NC-SA 4.0 (data.4tu.nl)

Files *_free.pt have seen renders only. Files *_real.pt were then also trained on the ChessReD2K
training photos, so they are for non-commercial use. Photos of the ChessReD2K test games are only
used for the final figures.
"""
import argparse, json, math, multiprocessing as mp, os, pathlib, struct, subprocess, sys, time, zipfile, zlib
from concurrent.futures import ThreadPoolExecutor
import cv2, numpy as np, torch, torch.nn as nn, torch.nn.functional as F

W, H, S = 48, 72, 256                       # cutout width and height, side of the corner picture
PIECES = ".PNBRQKpnbrqk"
HF = "https://huggingface.co/datasets/PeterAM4/chessboard-renders/resolve/main/data/"
TU = "https://data.4tu.nl/file/99b5c721-280b-450b-b058-b2900b69a90f/"
cv2.setNumThreads(1)

# ---------------------------------------------------------------- pictures
def squares(corners):
    """a1, h1, h8, a8 in pixels -> x, y, pixels per square and flatness of the 64 squares, a8 first"""
    M = cv2.getPerspectiveTransform(np.float32([[0, 0], [8, 0], [8, 8], [0, 8]]), np.float32(corners)).astype(np.float64)
    out = []
    for i in range(64):
        x, y, w = M @ np.array([i % 8 + .5, 7.5 - i // 8, 1.])
        s = np.linalg.svd((M[:2, :2] - np.outer([x / w, y / w], M[2, :2])) / w, compute_uv=False)
        out.append((x / w, y / w, s[0], s[1] / s[0]))
    return np.array(out)

def cut(img, corners):
    q = squares(corners); f = min(1., 45. / np.median(q[:, 2]))
    if f < .8: img = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_AREA); q[:, :3] *= f
    out = np.empty((64, H, W, 3), np.uint8)
    for i, (x, y, k, _) in enumerate(q):
        a = W / (1.7 * k)
        out[i] = cv2.warpAffine(img, np.float32([[a, 0, W / 2 - a * x], [0, a, H * (1 - .6 / 2.55) - a * y]]), (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return out, np.float32(q[:, 3].mean())

def small(img, corners):
    """The whole picture in S x S, with the corners in the same units"""
    f = S / max(img.shape[:2]); s = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)[:S, :S]
    out = np.full((S, S, 3), 110, np.uint8); dy, dx = (S - s.shape[0]) // 2, (S - s.shape[1]) // 2
    out[dy:dy + s.shape[0], dx:dx + s.shape[1]] = s
    return out, np.float32(corners) * f + np.float32([dx, dy]), (f, dx, dy)

def label(fen):
    return np.array([PIECES.index(c) for c in "".join("." * int(c) if c.isdigit() else c for c in fen.split()[0].replace("/", ""))], np.uint8)

def example(img, corners, y):
    c, f = cut(img, corners); s, k, _ = small(img, corners); return c, f, y, s, k

def render_row(r):
    return example(cv2.imdecode(np.frombuffer(r["image"]["bytes"], np.uint8), 1)[..., ::-1], r["corners"], label(r["fen"]))

def photo_row(a):
    b, k, y = a
    return example(cv2.imdecode(np.frombuffer(b, np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)[..., ::-1], k, y)

# ---------------------------------------------------------------- data
def fetch(url, path):
    if path.exists(): return path
    tmp = path.with_suffix(".tmp")
    subprocess.run(["curl", "-fsSL", "--retry", "20", "--retry-delay", "15", "--retry-all-errors", "-C", "-", url, "-o", str(tmp)], check=True)
    tmp.rename(path); return path

class Later:
    """Downloads the real photos while the training on renders runs. Their site is often busy, so nothing waits for it."""
    def __init__(self, dirs):
        self.jobs = []
        for name, key in (("annotations.json", "3cae6364-daca-4967-b426-1e4b68cdb64c"), ("chessred2k.zip", "410e41c7-dde5-413f-8722-3e112363a1a2")):
            path = dirs / name; tmp = path.with_suffix(".tmp")
            if not path.exists(): self.jobs.append((subprocess.Popen(["curl", "-fsSL", "--retry", "100", "--retry-delay", "60", "--retry-all-errors", "-C", "-", TU + key, "-o", str(tmp)], stderr=subprocess.DEVNULL), tmp, path))
    @staticmethod
    def whole(path):
        """A busy site can answer with an error page in place of the file."""
        if path.name.startswith("chessred2k"): return zipfile.is_zipfile(path)
        try: return bool(json.load(open(path)))
        except ValueError: return False
    def ready(self):
        good = True
        for job, tmp, path in self.jobs:
            if job.poll() == 0 and self.whole(tmp): tmp.rename(path)
            else: job.kill(); good = False
        self.jobs = []; return good

class Data:
    """Boards on disk: cutouts, flatness, labels, small pictures, corners"""
    def __init__(self, base): self.x, self.s = (np.load(f"{base}_{n}.npy", mmap_mode="r") for n in "xs"); z = np.load(f"{base}_z.npz"); self.f, self.y, self.k = z["f"], z["y"].astype(np.int64), z["k"]
    def __len__(self): return len(self.f)

def save(base, rows, pool, fn, n):
    x = np.lib.format.open_memmap(f"{base}_x.npy", "w+", np.uint8, (n, 64, H, W, 3)); s = np.lib.format.open_memmap(f"{base}_s.npy", "w+", np.uint8, (n, S, S, 3)); f, y, k = [], [], []
    for i, r in enumerate(pool.imap(fn, rows, 8)): x[i], s[i] = r[0], r[3]; f.append(r[1]); y.append(r[2]); k.append(r[4])
    assert len(f) == n; x.flush(); s.flush(); np.savez(f"{base}_z.npz", f=np.array(f), y=np.stack(y), k=np.stack(k))

def renders(name, dirs, pool):
    base = dirs / name.replace("/", "_")
    if not pathlib.Path(f"{base}_z.npz").exists():
        import pyarrow.parquet as pq
        p = fetch(HF + name + ".parquet", pathlib.Path(f"{base}.parquet")); t = pq.ParquetFile(p)
        save(base, (r for b in t.iter_batches(32, columns=["image", "corners", "fen"]) for r in b.to_pylist()), pool, render_row, t.metadata.num_rows)
        p.unlink(); print("ready:", name, flush=True)
    return Data(base)

def photos(dirs, pool, limit):
    a = json.load(open(dirs / "annotations.json")); z = zipfile.ZipFile(dirs / "chessred2k.zip")
    names = {pathlib.Path(n).name: n for n in z.namelist() if n.endswith(".jpg")}; img = {i["id"]: i["file_name"] for i in a["images"]}
    corner = {c["image_id"]: [c["corners"][k] for k in ("bottom_left", "bottom_right", "top_right", "top_left")] for c in a["annotations"]["corners"]}; kind = {c["id"]: c["name"] for c in a["categories"]}; y = {}
    for p in a["annotations"]["pieces"]:
        c, t = kind[p["category_id"]].split("-"); t = "n" if t == "knight" else t[0]; q = p["chessboard_position"]
        y.setdefault(p["image_id"], np.zeros(64, np.uint8))[(8 - int(q[1])) * 8 + ord(q[0]) - 97] = PIECES.index(t.upper() if c == "white" else t)
    out = {}
    for part in ("train", "val", "test"):
        ids = [i for i in a["splits"]["chessred2k"][part]["image_ids"] if i in corner and img[i] in names]
        if limit: ids = ids[::max(1, len(ids) // limit)]
        base = dirs / f"photos_{part}{limit or ''}"; rows = lambda: ((z.read(names[img[i]]), corner[i], y[i]) for i in ids)
        if not pathlib.Path(f"{base}_z.npz").exists(): save(base, rows(), pool, photo_row, len(ids)); print("ready: real photos", part, len(ids), flush=True)
        out[part] = Data(base); out[part].rows = rows
    return out

# ---------------------------------------------------------------- networks
def cbr(i, o, s=1): return nn.Sequential(nn.Conv2d(i, o, 3, s, 1, bias=False), nn.BatchNorm2d(o), nn.ReLU(inplace=True))
class Res(nn.Module):
    def __init__(self, c): super().__init__(); self.a = cbr(c, c); self.b = nn.Sequential(nn.Conv2d(c, c, 3, 1, 1, bias=False), nn.BatchNorm2d(c))
    def forward(self, x): return F.relu(x + self.b(self.a(x)))

class Reader(nn.Module):
    def __init__(self, w=(32, 64, 128, 192), n=(0, 1, 2, 2), d=192, layers=4):
        super().__init__(); L = []; i = 3
        for c, k in zip(w, n): L += [cbr(i, c, 2)] + [Res(c) for _ in range(k)]; i = c
        self.body = nn.Sequential(*L); self.fc = nn.Linear(w[-1] * 5 * 3, d); self.pos = nn.Parameter(torch.randn(64, d) * .02); self.flat = nn.Linear(1, d)
        self.mix = nn.TransformerEncoder(nn.TransformerEncoderLayer(d, 6, d * 2, .1, batch_first=True, norm_first=True), layers, enable_nested_tensor=False); self.solo = nn.Linear(d, 13); self.out = nn.Linear(d, 13)
    def forward(self, x, flat):
        e = F.relu(self.fc(self.body(x.flatten(0, 1)).flatten(1))).view(len(x), 64, -1); solo = self.solo(e)
        return solo + self.out(self.mix(e + self.pos + self.flat(flat[:, None, None]))), solo

class Corners(nn.Module):
    """256 x 256 picture -> 128 x 128 map with a peak at each corner"""
    def __init__(self, w=(24, 48, 96, 160, 192)):
        super().__init__(); self.down = nn.ModuleList(); i = 3
        for c in w: self.down.append(nn.Sequential(cbr(i, c, 2), Res(c))); i = c
        self.up = nn.ModuleList(cbr(a + b, b) for a, b in zip(w[:0:-1], w[-2::-1])); self.out = nn.Conv2d(w[0], 1, 3, 1, 1); nn.init.constant_(self.out.bias, -5.)
    def forward(self, x):
        s = []
        for m in self.down: x = m(x); s.append(x)
        for m, k in zip(self.up, s[-2::-1]): x = m(torch.cat([F.interpolate(x, scale_factor=2., mode="nearest"), k], 1))
        return self.out(x)[:, 0]

def peaks(h):
    """Four strongest peaks of a 128 x 128 map -> points in the S x S picture, in circle order"""
    h = torch.sigmoid(h.float()).cpu(); top = F.max_pool2d(h[None, None], 9, 1, 4)[0, 0]; v, i = torch.where(h == top, h, 0 * h).flatten().topk(4); P = []
    for j in i.tolist():
        y, x = divmod(j, S // 2); y0, x0 = max(0, y - 2), max(0, x - 2); b = h[y0:y + 3, x0:x + 3]; n = b.sum()
        P.append((float((b.sum(0) * (torch.arange(b.shape[1]) + x0)).sum() / n), float((b.sum(1) * (torch.arange(b.shape[0]) + y0)).sum() / n)))
    P = np.float32(P) * 2 + 1; c = P.mean(0); return P[np.argsort(-np.arctan2(P[:, 1] - c[1], P[:, 0] - c[0]))], float(v[3])

# ---------------------------------------------------------------- random changes
def light(x, lead):
    b, d = len(x), x.device; r = lambda: torch.rand(b, *lead, 1, 1, device=d); n = lambda c: torch.randn(b, *lead[:-1], c, 1, 1, device=d); ch = x.ndim - 3
    g = x.mean(ch, keepdim=True); x = (g + (x - g) * r() * 1.3 * (r() > .15)).clamp(1e-3, 1) ** torch.exp(n(1) * .3) * torch.exp(n(3) * .12)
    x = (x - .5) * (.7 + .7 * r()) + .5 + (r() - .5) * .3
    if torch.rand(1) < .4: f = x.flatten(0, -4) if x.ndim == 5 else x; f = F.avg_pool2d(F.pad(f, (1, 1, 1, 1), mode="replicate"), 3, 1).view_as(x); m = r(); x = x * (1 - m) + f * m
    return (x + torch.randn_like(x) * .03 * r()).clamp(0, 1)

def change_boards(x, y):
    b, d = len(x), x.device; idx = torch.arange(64, device=d).view(8, 8)   # the photo does not say which side is white's: turn the board
    I = torch.stack([torch.rot90(idx, int(k)).flatten() for k in torch.randint(0, 4, (b,))]); x = torch.gather(x, 1, I[:, :, None, None, None].expand_as(x)); y = torch.gather(y, 1, I)
    if torch.rand(1) < .5: J = idx.flip(1).flatten(); x, y = x.flip(-1)[:, J], y[:, J]
    a, z = torch.randn(b, device=d) * .06, 1 + torch.randn(b, device=d) * .06; t = torch.zeros(b, 2, 3, device=d)   # corners a little off, camera tilted
    t[:, 0, 0], t[:, 0, 1], t[:, 1, 0], t[:, 1, 1] = z, -a * 1.5, a / 1.5, z; t[:, :, 2] = torch.randn(b, 2, device=d) * .06; t = t[:, None].repeat(1, 64, 1, 1); t[..., 2] += torch.randn(b, 64, 2, device=d) * .03
    s = x.flatten(0, 1); x = F.grid_sample(s, F.affine_grid(t.flatten(0, 1), s.shape, align_corners=False), padding_mode="border", align_corners=False).view_as(x)
    return light(x, (1, 1)), y

def change_pictures(x, k):
    b, d = len(x), x.device; a, z = torch.randn(b, device=d) * .12, torch.exp(torch.randn(b, device=d) * .22) * 1.05; f = (torch.rand(b, device=d) < .5) * 2. - 1
    M = torch.stack([torch.stack([z * torch.cos(a) * f, -z * torch.sin(a)], 1), torch.stack([z * torch.sin(a) * f, z * torch.cos(a)], 1)], 1); o = (torch.rand(b, 2, device=d) - .5) * .4
    c = torch.einsum("bij,bkj->bki", torch.linalg.inv(M), (k / S * 2 - 1) - o[:, None]); x = F.grid_sample(x, F.affine_grid(torch.cat([M, o[:, :, None]], 2), x.shape, align_corners=False), padding_mode="border", align_corners=False)
    return light(x, (1,)), (c + 1) / 2 * S

def target(k):
    g = torch.arange(S // 2, device=k.device) * 2 + 1.; dx, dy = g[None, None] - k[:, :, :1], g[None, None] - k[:, :, 1:]
    return torch.exp(-(dx[:, :, None] ** 2 + dy[:, :, :, None] ** 2) / 18).amax(1)

norm = lambda x: (x - .45) / .25
def tensor(x, dev): return torch.from_numpy(x).to(dev, non_blocking=True).movedim(-1, -3).float() / 255

# ---------------------------------------------------------------- training
def train(kind, m, sets, minutes, peak, bs, dev, out, seed=0):
    """sets: [(list of Data, share)]"""
    rng = np.random.default_rng(seed); amp = dev == "cuda"; opt = torch.optim.AdamW(m.parameters(), peak, weight_decay=.02); scaler = torch.amp.GradScaler(enabled=amp); ex = ThreadPoolExecutor(4)
    ema = {k: v.detach().clone() for k, v in m.state_dict().items()}; pools = [([(d, i) for d in g for i in range(len(d))], s) for g, s in sets]
    def batch(j):
        if kind == "reader": return np.stack([d.x[i] for d, i in j]), np.array([d.f[i] for d, i in j], np.float32), np.stack([d.y[i] for d, i in j])
        return np.stack([d.s[i] for d, i in j]), np.stack([d.k[i] for d, i in j])
    def pick(): return [p[k] for p, s in pools for k in rng.integers(0, len(p), max(1, round(bs * s)))]
    wait = [ex.submit(batch, pick()) for _ in range(8)]; t = last = time.time(); step = 0; avg = 0.; w = torch.ones(13, device=dev); w[0] = .4; m.train()
    while (e := (time.time() - t) / 60 / minutes) < 1:
        for g in opt.param_groups: g["lr"] = peak * min(1, (step + 1) / 200) * (.01 + .99 * .5 * (1 + math.cos(math.pi * e)))
        b = wait.pop(0).result(); wait.append(ex.submit(batch, pick())); x = tensor(b[0], dev)
        with torch.no_grad():
            if kind == "reader": x, y = change_boards(x, torch.from_numpy(b[2]).to(dev))
            else: x, k = change_pictures(x, torch.from_numpy(b[1]).to(dev)); g = target(k)
        with torch.autocast(dev, enabled=amp):
            if kind == "reader":
                o, solo = m(norm(x), torch.from_numpy(b[1]).to(dev)); loss = F.cross_entropy(o.flatten(0, 1).float(), y.flatten(), w, label_smoothing=.02) + .3 * F.cross_entropy(solo.flatten(0, 1).float(), y.flatten(), w)
            else:
                h = m(norm(x)).float(); p = torch.sigmoid(h); loss = (F.binary_cross_entropy_with_logits(h, g, reduction="none") * ((g - p).abs() ** 2 + g * .05)).sum() / len(x) / 40
        opt.zero_grad(); scaler.scale(loss).backward(); scaler.unscale_(opt); torch.nn.utils.clip_grad_norm_(m.parameters(), 1.); scaler.step(opt); scaler.update(); step += 1; avg = .98 * avg + .02 * loss.item()
        keep = min(.998, step / (step + 10))
        with torch.no_grad():
            for k, v in m.state_dict().items():
                if v.is_floating_point(): ema[k].lerp_(v, 1 - keep)
                else: ema[k].copy_(v)
        if time.time() - last > 60: last = time.time(); print(f"  {kind} step {step} {100 * e:.0f}% loss {avg / (1 - .98 ** step):.4f}", flush=True)
    ex.shutdown(cancel_futures=True); m.load_state_dict(ema); m.eval(); torch.save({"model_state_dict": {k: v.half().cpu() if v.is_floating_point() else v.cpu() for k, v in ema.items()}}, out); print(f"saved {out.name} after {step} steps", flush=True)

@torch.no_grad()
def test_reader(m, d, dev, n=2000):
    P = []
    for i in range(0, min(n, len(d)), 50): P.append(m(norm(tensor(np.array(d.x[i:min(i + 50, n)]), dev)), torch.from_numpy(d.f[i:min(i + 50, n)]).to(dev))[0].argmax(-1).cpu())
    P = torch.cat(P); bad = P != torch.from_numpy(d.y[:len(P)])
    return {"boards": len(P), "squares_right": round(1 - bad.float().mean().item(), 5), "wrong_per_board": round(bad.sum(1).float().mean().item(), 3), "perfect_boards": round((bad.sum(1) == 0).float().mean().item(), 4), "at_most_1_wrong": round((bad.sum(1) <= 1).float().mean().item(), 4)}

def corner_error(p, k):
    side = np.linalg.norm(k - np.roll(k, 1, 0), axis=1).mean() / 8; return min(np.linalg.norm(np.roll(q, s, 0) - k, axis=1).max() for q in (p, p[::-1]) for s in range(4)) / side

@torch.no_grad()
def test_corners(m, d, dev, n=2000):
    E = []
    for i in range(0, min(n, len(d)), 50):
        h = m(norm(tensor(np.array(d.s[i:i + 50]), dev))); E += [corner_error(peaks(a)[0], k) for a, k in zip(h, d.k[i:i + 50])]
    E = np.array(E); return {"boards": len(E), "median_error_in_squares": round(float(np.median(E)), 3), "all_4_within_0.3_square": round(float((E < .3).mean()), 4)}

@torch.no_grad()
def test_photos(c, r, rows, dev):
    """Whole way: photo -> own corners -> pieces. The turn of the board is not counted as a mistake."""
    n = perfect = wrong = 0
    for b, _, y in rows():
        im = cv2.imdecode(np.frombuffer(b, np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)[..., ::-1]; s, _, (f, dx, dy) = small(im, [[0, 0]] * 4)
        p, _ = peaks(c(norm(tensor(s[None], dev)))[0]); x, fl = cut(im, (p - np.float32([dx, dy])) / f)
        q = r(norm(tensor(x[None], dev)), torch.tensor([fl], device=dev))[0][0].argmax(-1).cpu().numpy().reshape(8, 8); e = min(int((np.rot90(q, k) != y.reshape(8, 8)).sum()) for k in range(4)); n += 1; wrong += e; perfect += e == 0
    return {"boards": n, "squares_right": round(1 - wrong / n / 64, 5), "wrong_per_board": round(wrong / n, 3), "perfect_boards": round(perfect / n, 4)}

def main():
    a = argparse.ArgumentParser(); a.add_argument("--shards", type=int, default=12); a.add_argument("--hours", type=float, default=2.); a.add_argument("--batch", type=int, default=64); a.add_argument("--photos", type=int, default=0, help="limit, for a quick check")
    a.add_argument("--data", default="/kaggle/temp/photo-reader" if os.path.isdir("/kaggle") else "photo-data"); a.add_argument("--out", default="/kaggle/working" if os.path.isdir("/kaggle") else "photo-out"); a = a.parse_args()
    dirs, out = pathlib.Path(a.data), pathlib.Path(a.out); dirs.mkdir(parents=True, exist_ok=True); out.mkdir(parents=True, exist_ok=True); torch.manual_seed(0); dev = "cuda" if torch.cuda.is_available() else "cpu"; print("device:", dev, flush=True)
    if dev == "cpu" and a.hours > .5: sys.exit("No GPU: switch on a GPU in the notebook settings first.")
    later = Later(dirs); pool = mp.get_context("fork").Pool(os.cpu_count())
    base = [renders(f"train/{i:05d}", dirs, pool) for i in range(a.shards)]; tests = {n: renders(f"{n}/00000", dirs, pool) for n in ("test_iid", "test_unseen_pieces")}
    torch.backends.cudnn.benchmark = True; M = a.hours * 60; res = {}; files = []; reader, corners = Reader().to(dev), Corners().to(dev); print("weights:", sum(p.numel() for p in reader.parameters()), sum(p.numel() for p in corners.parameters()), flush=True)
    def pack():
        json.dump(res, open(out / "photo-results.json", "w"), indent=1)
        with zipfile.ZipFile(out / "photo-reader.zip", "w", zipfile.ZIP_DEFLATED) as z:
            for f in ["photo-results.json"] + files: z.write(out / f, f)
    def report(tag, sets, real=None):
        for n, d in sets.items(): res[f"{tag} reader {n}"] = test_reader(reader, d, dev); res[f"{tag} corners {n}"] = test_corners(corners, d, dev)
        if real: res[f"{tag} photo to pieces, real test photos"] = test_photos(corners, reader, real["test"].rows, dev)
        for k, v in res.items():
            if k.startswith(tag): print(k, v, flush=True)
        pack()
    def fit(tag, real, minutes, peak, seed):
        for kind, m, share, part in (("reader", reader, .3, .75), ("corners", corners, .4, .25)):
            train(kind, m, [(base, 1. - share), ([real["train"]], share)] if real else [(base, 1.)], minutes * part, peak, a.batch, dev, out / f"photo-{kind}_{tag}.pt", seed); files.append(f"photo-{kind}_{tag}.pt")
    fit("free", None, M * .72, 1.5e-3, 0); report("renders only:", tests)
    if later.ready():
        real = photos(dirs, pool, a.photos); sets = {"real photos (test games)": real["test"]}
        report("renders only:", sets, real); fit("real", real, M * .28, 6e-4, 1); report("renders and real:", {**tests, **sets}, real)
    else: print("The site with the real photos did not answer, so only the *_free.pt files were made.", flush=True)
    pool.terminate(); print("DONE. Download photo-reader.zip", flush=True)

if __name__ == "__main__": main()
