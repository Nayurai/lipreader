"""MultiVSR-Gewichte verschlanken: 4,5 GB → ca. 0,7 GB.

Die veröffentlichten Checkpoints enthalten Optimizer-Zustände und das komplette
VTP-Trainingsmodell. Für die Erkennung reichen die Modellgewichte und der
Gesichts-Encoder – als float16 gespeichert (gerechnet wird beim Laden wieder in float32).

    python -m app.slim_multivsr --model model.pth --features feature_extractor.pth --out multivsr_slim.pth
"""

from __future__ import annotations

import argparse
from pathlib import Path

import torch


def _half(sd: dict) -> dict:
    return {k: (v.half() if v.is_floating_point() else v).clone() for k, v in sd.items()}


def slim(model_path: Path, features_path: Path, out: Path) -> None:
    model = torch.load(model_path, map_location="cpu", weights_only=True, mmap=True)["state_dict"]
    model = {k.removeprefix("module."): v for k, v in model.items()}
    feats = torch.load(features_path, map_location="cpu", weights_only=True, mmap=True)["state_dict"]
    visual = {k.replace("module.face_encoder.", ""): v for k, v in feats.items() if "face_encoder" in k}
    if not model or not visual:
        raise SystemExit("Unerwartetes Checkpoint-Format")
    out.parent.mkdir(parents=True, exist_ok=True)
    torch.save({"model": _half(model), "visual": _half(visual), "format": "lipreader-multivsr-1"}, out)
    print(f"{out} geschrieben ({out.stat().st_size / 1e6:.0f} MB)")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--model", type=Path, required=True)
    p.add_argument("--features", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    a = p.parse_args()
    slim(a.model, a.features, a.out)


if __name__ == "__main__":
    main()
