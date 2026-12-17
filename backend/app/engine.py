"""Wrapper um das vortrainierte Auto-AVSR VSR-Modell (Conformer, LRS3, Englisch).

Für Deutsch und die automatische Spracherkennung siehe multivsr.py; welches Modell
ein Segment liest, entscheidet recognizer.py.

Eingabe sind ausgerichtete Mund-Ausschnitte: (T, 96, 96) uint8, Graustufen, 25 fps –
genau das Format, das das Frontend per WebSocket schickt und das der Datei-Modus
serverseitig erzeugt. Die Vorverarbeitung entspricht `VideoTransform(subset="test")`
aus auto_avsr: CenterCrop(88), /255, Normalize(0.421, 0.165).
"""

from __future__ import annotations

import logging
import re
import sys
import threading
import time
from dataclasses import dataclass

import numpy as np
import torch

from .config import Settings

log = logging.getLogger("lipreader.engine")

FPS = 25
CROP = 96
MODEL_CROP = 88
MEAN, STD = 0.421, 0.165
MIN_FRAMES = 10  # 0,4 s – darunter liefert das Modell nur Rauschen
MAX_FRAMES = 30 * FPS


class EngineNotReady(RuntimeError):
    pass


@dataclass
class Transcription:
    text: str
    raw: str
    frames: int
    inference_ms: int
    lang: str | None = "en"
    lang_confidence: float | None = None


def resolve_device(wanted: str) -> torch.device:
    wanted = wanted.lower()
    if wanted == "auto":
        return torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if wanted.startswith("cuda") and not torch.cuda.is_available():
        log.warning("CUDA angefordert, aber nicht verfügbar – nutze CPU")
        return torch.device("cpu")
    return torch.device(wanted)


def pretty_text(raw: str) -> str:
    """LRS3-Ausgabe ist durchgehend groß geschrieben – für die Anzeige normalisieren."""
    text = " ".join(raw.lower().split())
    if not text:
        return ""
    text = re.sub(r"\bi\b", "I", text)
    text = re.sub(r"\bi'(m|ll|ve|d)\b", lambda m: "I'" + m.group(1), text)
    return text[0].upper() + text[1:]


class VSREngine:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.state = "idle"  # idle | loading | ready | error
        self.error: str | None = None
        self.device = torch.device("cpu")
        self.beam_size = 0
        self._lock = threading.Lock()
        self._model = None
        self._beam = None
        self._text = None

    # ------------------------------------------------------------------ Laden
    def _load_weights(self, model: torch.nn.Module) -> None:
        path = self.settings.checkpoint
        if not path.is_file():
            raise FileNotFoundError(
                f"Checkpoint fehlt: {path}. Siehe README → 'Modellgewichte herunterladen'."
            )
        # weights_only: Der Checkpoint ist ein reines state_dict, kein Pickle-Code nötig.
        state = torch.load(path, map_location="cpu", weights_only=True)
        if isinstance(state, dict) and "state_dict" in state:
            state = {k.removeprefix("model."): v for k, v in state["state_dict"].items()}
        model.load_state_dict(state)

    def load(self) -> None:
        self.state = "loading"
        started = time.perf_counter()
        try:
            repo = self.settings.auto_avsr_dir
            if not (repo / "espnet").is_dir() or not (repo / "spm").is_dir():
                raise FileNotFoundError(f"Auto-AVSR-Code nicht gefunden unter {repo}")
            if str(repo) not in sys.path:
                sys.path.insert(0, str(repo))

            from datamodule.transforms import TextTransform  # type: ignore
            from espnet.nets.batch_beam_search import BatchBeamSearch  # type: ignore
            from espnet.nets.pytorch_backend.e2e_asr_conformer import E2E  # type: ignore
            from espnet.nets.scorers.length_bonus import LengthBonus  # type: ignore

            if self.settings.torch_threads > 0:
                torch.set_num_threads(self.settings.torch_threads)

            self.device = resolve_device(self.settings.device)
            text = TextTransform()
            token_list = text.token_list
            model = E2E(len(token_list), "video")
            self._load_weights(model)
            model.eval().to(self.device)

            # Entspricht get_beam_search_decoder() aus auto_avsr/lightning.py
            ctc_weight = 0.1
            scorers = model.scorers()
            scorers["lm"] = None
            scorers["length_bonus"] = LengthBonus(len(token_list))
            self.beam_size = self.settings.beam_size or (40 if self.device.type == "cuda" else 12)
            beam = BatchBeamSearch(
                beam_size=self.beam_size,
                vocab_size=len(token_list),
                weights={"decoder": 1.0 - ctc_weight, "ctc": ctc_weight, "lm": 0.0, "length_bonus": 0.0},
                scorers=scorers,
                sos=model.odim - 1,
                eos=model.odim - 1,
                token_list=token_list,
                pre_beam_score_key="decoder",
            )
            beam.to(self.device).eval()

            self._model, self._beam, self._text = model, beam, text
            self.state = "ready"
            self.error = None
            log.info(
                "VSR-Modell geladen: %s auf %s, Beam %d (%.1f s)",
                self.settings.checkpoint.name,
                self.device,
                self.beam_size,
                time.perf_counter() - started,
            )
        except Exception as exc:  # noqa: BLE001 – Zustand wird an die UI gemeldet
            self.state = "error"
            self.error = str(exc)
            log.exception("Modell konnte nicht geladen werden")

    def status(self) -> dict:
        return {
            "state": self.state,
            "error": self.error,
            "device": self.device.type if self.state == "ready" else None,
            "checkpoint": self.settings.checkpoint.name,
            "beam_size": self.beam_size or None,
        }

    # --------------------------------------------------------------- Inferenz
    def transcribe(self, frames: np.ndarray) -> Transcription:
        """frames: (T, 96, 96) uint8, ausgerichtete Mund-Ausschnitte mit 25 fps."""
        if self.state != "ready" or self._model is None:
            raise EngineNotReady(self.error or "Modell wird noch geladen")
        if frames.ndim != 3 or frames.shape[1:] != (CROP, CROP) or frames.dtype != np.uint8:
            raise ValueError(f"Erwarte (T, {CROP}, {CROP}) uint8, bekam {frames.shape} {frames.dtype}")
        if frames.shape[0] < MIN_FRAMES:
            return Transcription("", "", int(frames.shape[0]), 0)
        frames = frames[:MAX_FRAMES]

        o = (CROP - MODEL_CROP) // 2
        x = torch.from_numpy(np.ascontiguousarray(frames[:, o : o + MODEL_CROP, o : o + MODEL_CROP]))
        x = (x.float() / 255.0 - MEAN) / STD
        x = x.unsqueeze(1)  # T x 1 x 88 x 88

        started = time.perf_counter()
        with self._lock, torch.no_grad():
            x = x.to(self.device)
            feats = self._model.frontend(x.unsqueeze(0))
            feats = self._model.proj_encoder(feats)
            enc, _ = self._model.encoder(feats, None)
            hyps = self._beam(enc.squeeze(0))
        elapsed = int((time.perf_counter() - started) * 1000)

        if not hyps:
            return Transcription("", "", int(frames.shape[0]), elapsed)
        token_ids = torch.tensor([int(t) for t in hyps[0].yseq[1:]])
        raw = self._text.post_process(token_ids).replace("<eos>", "").strip()
        return Transcription(pretty_text(raw), raw, int(frames.shape[0]), elapsed)
