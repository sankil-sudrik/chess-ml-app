"""Write tests/reference.json: PyTorch answers the app's engine is compared with.

    python tools/make-reference.py PATH_TO/chess-ml-prediction
"""
import json, pathlib, random, sys
import chess, numpy as np, torch

sys.path.insert(0, sys.argv[1])
from src.data.board_encoder import board_to_tensor, encode_move
from src.models.sequence_outcome import SequenceOutcomeModel

root = pathlib.Path(__file__).resolve().parent.parent
rng = random.Random(7)
cases = []

def add(boards, elos):
    cases.append((boards[-8:], elos))

ruy = "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4".split()
b, seq = chess.Board(), [chess.Board()]
for u in ruy:
    b.push_uci(u); seq.append(b.copy())
add(seq, (1500, 1500))
ep = "g1f3 g8f6 b1c3 b8c6 e2e4 a7a6 e4e5 d7d5".split()   # last board has an en passant capture
b, seq = chess.Board(), [chess.Board()]
for u in ep:
    b.push_uci(u); seq.append(b.copy())
add(seq, (1210, 1870))
while len(cases) < 60:                       # random games: castling, en passant, promotions
    b, seq = chess.Board(), []
    for _ in range(rng.randint(8, 220)):
        moves = list(b.legal_moves)
        if not moves: break
        special = [m for m in moves if m.promotion or b.is_en_passant(m) or b.is_castling(m) or chess.square_rank(m.from_square) in (1, 6)]
        b.push(rng.choice(special if special and rng.random() < .5 else moves)); seq.append(b.copy())
    if len(seq) >= 8 and any(b.legal_moves):
        add(seq, (rng.randrange(400, 3001, 10), rng.randrange(400, 3001, 10)))
        promo = [i for i in range(8, len(seq)) if any(m.promotion for m in seq[i - 1].legal_moves)]
        if promo: add(seq[:rng.choice(promo)], (rng.randrange(400, 3001, 10), 1500))

out = []
models = {}
for d in sorted((root / "web/models").iterdir()):
    if d.is_dir():
        state = torch.load(d / "checkpoint.pt", weights_only=True)["model_state_dict"]
        m = SequenceOutcomeModel.for_state_dict(state); m.load_state_dict(state); models[d.name] = m.eval()
for boards, (w, bl) in cases:
    x = torch.from_numpy(np.stack([board_to_tensor(b) for b in boards]))[None]
    legal = [m.uci() for m in boards[-1].legal_moves]
    row = {"fens": [b.fen(en_passant="fen") for b in boards], "white": w, "black": bl, "legal": legal, "logits": {}}
    for name, m in models.items():
        with torch.no_grad(): o, mv = m(x, torch.tensor([float(w)]), torch.tensor([float(bl)]))
        row["logits"][name] = {"outcome": o[0].tolist(), "moves": [mv[0, encode_move(chess.Move.from_uci(u))].item() for u in legal]}
    out.append(row)
(root / "tests/reference.json").write_text(json.dumps(out))
print(len(out), "cases,", sum(any(len(u) == 5 for u in r["legal"]) for r in out), "with promotions,",
      sum(any(f.split()[3] != "-" for f in r["fens"]) for r in out), "with an en passant square")
