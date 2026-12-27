"""Write tests/board-reader.json: PyTorch answers for the board reader. Needs only the shipped file."""
import importlib.util, json, pathlib, torch
root = pathlib.Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("train", root / "tools/train-board-reader.py")
train = importlib.util.module_from_spec(spec); spec.loader.exec_module(train)
m = train.BoardReader()
m.load_state_dict({k: v.float() if v.is_floating_point() else v for k, v in torch.load(root / "web/engine/board-reader.pt", weights_only=True)["model_state_dict"].items()})
torch.manual_seed(3); x = torch.randint(0, 256, (6, 3, 4, 4)).float().div(255).sub(.5)
x = torch.nn.functional.interpolate(x, size=32, mode="bilinear")
with torch.no_grad(): p = torch.softmax(m.eval()(x), 1)
json.dump([{"pixels": [round(v, 5) for v in a.flatten().tolist()], "chances": b.tolist()} for a, b in zip(x, p)], open(root / "tests/board-reader.json", "w"))
