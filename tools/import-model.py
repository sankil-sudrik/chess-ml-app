"""Add a trained model to the app as a built-in model.

    python tools/import-model.py RUN_FOLDER MODEL_ID "Display name" [--move-top1 0.1084]

RUN_FOLDER holds best_checkpoint.pt (or checkpoint.pt), config.json and
metrics.json. Optimizer data is dropped because it is only needed for training.
config.json and metrics.json are copied unchanged. --move-top1 replaces the move
accuracy shown in the app when metrics.json holds a wrong value.
"""
import argparse, datetime, hashlib, json, pathlib, shutil
import torch

p = argparse.ArgumentParser()
p.add_argument("run", type=pathlib.Path); p.add_argument("model_id"); p.add_argument("name")
p.add_argument("--move-top1", type=float); p.add_argument("--checkpoint", type=pathlib.Path)
a = p.parse_args()

out = pathlib.Path(__file__).resolve().parent.parent / "web" / "models" / a.model_id
out.mkdir(parents=True, exist_ok=True)
src = a.checkpoint or next(f for f in (a.run / "best_checkpoint.pt", a.run / "checkpoint.pt") if f.is_file())
state = torch.load(src, map_location="cpu", weights_only=True)["model_state_dict"]
torch.save({"model_state_dict": {k: v.detach().clone().contiguous() for k, v in state.items()}}, out / "checkpoint.pt")
for name in ("config.json", "metrics.json"):
    shutil.copyfile(a.run / name, out / name)

files = [{"field": n.split(".")[0], "stored_name": n, "bytes": (out / n).stat().st_size,
          "sha256": hashlib.sha256((out / n).read_bytes()).hexdigest()}
         for n in ("checkpoint.pt", "config.json", "metrics.json")]
manifest = {"model_id": a.model_id, "name": a.name,
            "uploaded_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "files": files, "checkpoint_sha256": files[0]["sha256"]}
if a.move_top1 is not None:
    manifest["move_top1_accuracy"] = a.move_top1
(out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
print(a.model_id, files[0]["bytes"], "bytes")
