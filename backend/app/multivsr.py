"""MultiVSR (VGG Oxford, ICASSP 2025): mehrsprachiges Lippenlesen, u. a. Deutsch.

Eingabe ist das untere Gesicht, (T, 96, 96, 3) uint8 RGB mit 25 fps – genau die
Mitte (96 von 160 px) der Gesichtsausschnitte aus multivsr/preprocess/run_pipeline.py.
Ablauf: VTP-Merkmalsextraktor → Transformer-Encoder/-Decoder mit Whisper-Tokenizer.
Das erste erzeugte Token ist die Sprache; bei "auto" vergleichen wir nur die
erlaubten Sprachen (Standard en, de), sonst wird die Sprache vorgegeben.

Die Beam-Suche entspricht multivsr/search.py, rechnet aber mit Schlüssel/Wert-Cache:
pro Schritt wird nur das neue Token durch den Decoder geschickt, nicht die ganze
Folge. Das macht sie auf der CPU um ein Vielfaches schneller.
"""

from __future__ import annotations

import importlib.util
import json
import logging
import math
import threading
import time
import warnings
import zlib
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from .config import Settings
from .engine import EngineNotReady, Transcription, resolve_device

log = logging.getLogger("lipreader.multivsr")
# models.py dekoriert mit autocast("cuda") – auf der CPU nur eine harmlose Warnung
warnings.filterwarnings("ignore", message="User provided device_type of 'cuda'")

FPS = 25
CROP = 96
MIN_FRAMES = 10
CHUNK = 14 * FPS  # wie inference.py: lange Videos in 14-s-Stücken
MAX_TOKENS = 100

# Whisper-Tokenizer (multilingual, 99 Sprachen) – feste IDs
EOT = 50257
SOT = 50258
LANG_BASE = 50259
TRANSCRIBE = 50359
NO_TIMESTAMPS = 50363
WHISPER_LANGS = (
    "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la "
    "mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be "
    "tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su"
).split()


def lang_token(code: str) -> int:
    return LANG_BASE + WHISPER_LANGS.index(code)


def _bytes_to_unicode() -> dict[int, str]:
    """Byte↔Zeichen-Tabelle des GPT-2/Whisper-BPE."""
    bs = list(range(ord("!"), ord("~") + 1)) + list(range(ord("¡"), ord("¬") + 1)) + list(range(ord("®"), ord("ÿ") + 1))
    cs = bs[:]
    n = 0
    for b in range(256):
        if b not in bs:
            bs.append(b)
            cs.append(256 + n)
            n += 1
    return dict(zip(bs, map(chr, cs)))


class WhisperText:
    """Nur das Dekodieren – dafür braucht es weder transformers noch tokenizers."""

    def __init__(self, vocab_path: Path) -> None:
        vocab = json.loads(vocab_path.read_text(encoding="utf-8"))
        self.tokens = {i: t for t, i in vocab.items()}
        self.byte_of = {c: b for b, c in _bytes_to_unicode().items()}

    def decode(self, ids: list[int]) -> str:
        text = "".join(self.tokens.get(i, "") for i in ids if i < EOT)
        data = bytes(self.byte_of[c] for c in text if c in self.byte_of)
        return data.decode("utf-8", errors="replace")


def pretty_text(raw: str) -> str:
    text = " ".join(raw.split())
    if not text:
        return ""
    return text[0].upper() + text[1:]


@dataclass
class _Cache:
    self_k: list[torch.Tensor]
    self_v: list[torch.Tensor]
    mem_k: list[torch.Tensor]
    mem_v: list[torch.Tensor]

    def select(self, index: torch.Tensor) -> None:
        self.self_k = [k.index_select(0, index) for k in self.self_k]
        self.self_v = [v.index_select(0, index) for v in self.self_v]


def _heads(mha, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    b = x.size(0)
    k = mha.linears[1](x).view(b, -1, mha.h, mha.d_k).transpose(1, 2)
    v = mha.linears[2](x).view(b, -1, mha.h, mha.d_k).transpose(1, 2)
    return k, v


def _attend(mha, x: torch.Tensor, k: torch.Tensor, v: torch.Tensor) -> torch.Tensor:
    b = x.size(0)
    q = mha.linears[0](x).view(b, -1, mha.h, mha.d_k).transpose(1, 2)
    if k.size(0) != b:
        k, v = k.expand(b, -1, -1, -1), v.expand(b, -1, -1, -1)
    scores = torch.matmul(q, k.transpose(-2, -1)) / math.sqrt(mha.d_k)
    p = F.softmax(scores.float(), dim=-1).to(v.dtype)
    out = torch.matmul(p, v).transpose(1, 2).contiguous().view(b, -1, mha.h * mha.d_k)
    return mha.linears[3](out)


class MultiVSREngine:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.state = "idle"
        self.error: str | None = None
        self.device = torch.device("cpu")
        self.beam_size = 0
        self._lock = threading.Lock()
        self._model = None
        self._visual = None
        self._text: WhisperText | None = None
        self._pe: torch.Tensor | None = None
        self._last: tuple[tuple, torch.Tensor] | None = None  # (Schlüssel, Encoder-Ausgabe) des letzten Stücks
        self.auto_langs = tuple(c for c in settings.auto_langs if c in WHISPER_LANGS) or ("en", "de")

    # ------------------------------------------------------------------ Laden
    def _import_models(self):
        path = self.settings.multivsr_dir / "models.py"
        if not path.is_file():
            raise FileNotFoundError(f"MultiVSR-Code nicht gefunden unter {self.settings.multivsr_dir}")
        spec = importlib.util.spec_from_file_location("multivsr_models", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)  # type: ignore[union-attr]
        return module

    def _load_weights(self, model: torch.nn.Module, visual: torch.nn.Module) -> None:
        path = self.settings.multivsr_model
        if not path.is_file() and path.with_name("model.pth").is_file():
            path = path.with_name("model.pth")  # Originaldatei, noch nicht verschlankt
        if not path.is_file():
            raise FileNotFoundError(f"MultiVSR-Gewichte fehlen: {path}. Siehe README → 'Modellgewichte'.")
        state = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
        if "model" in state and "visual" in state:  # schlanke Datei
            model_sd, visual_sd = state["model"], state["visual"]
        else:
            model_sd = {k.removeprefix("module."): v for k, v in state["state_dict"].items()}
            feats = self.settings.multivsr_features
            if not feats.is_file():
                raise FileNotFoundError(f"VTP-Merkmalsextraktor fehlt: {feats}")
            fstate = torch.load(feats, map_location="cpu", weights_only=True, mmap=True)["state_dict"]
            visual_sd = {
                k.replace("module.face_encoder.", ""): v for k, v in fstate.items() if "face_encoder" in k
            }
        model.load_state_dict({k: v.float() for k, v in model_sd.items()})
        visual.load_state_dict({k: v.float() if v.is_floating_point() else v for k, v in visual_sd.items()})

    def load(self) -> None:
        self.state = "loading"
        started = time.perf_counter()
        try:
            models = self._import_models()
            vocab = self.settings.multivsr_dir / "checkpoints" / "multilingual" / "vocab.json"
            self._text = WhisperText(vocab)
            self.device = resolve_device(self.settings.device)
            model = models.build_model()
            visual = models.build_visual_encoder()
            self._load_weights(model, visual)
            self._model = model.eval().to(self.device)
            self._visual = visual.eval().to(self.device)
            self._pe = self._model.tgt_embed[1].pe
            self.beam_size = self.settings.multivsr_beam or (20 if self.device.type == "cuda" else 5)
            self.state = "ready"
            self.error = None
            log.info(
                "MultiVSR geladen auf %s, Beam %d, Auto-Sprachen %s (%.1f s)",
                self.device,
                self.beam_size,
                ",".join(self.auto_langs),
                time.perf_counter() - started,
            )
        except Exception as exc:  # noqa: BLE001
            self.state = "error"
            self.error = str(exc)
            log.exception("MultiVSR konnte nicht geladen werden")

    def status(self) -> dict:
        return {
            "state": self.state,
            "error": self.error,
            "device": self.device.type if self.state == "ready" else None,
            "beam_size": self.beam_size or None,
        }

    # --------------------------------------------------------------- Inferenz
    def _autocast(self):
        return torch.autocast("cuda", dtype=torch.float16, enabled=self.device.type == "cuda")

    def _encode(self, faces: torch.Tensor, key: tuple | None = None) -> torch.Tensor:
        """key: Kennung des Ausschnitts – Sprache bestimmen und Lesen teilen sich so den teuren Teil."""
        if key is not None and self._last is not None and self._last[0] == key:
            return self._last[1]
        feats = self._visual(faces)  # (1, T, 512)
        mask = torch.ones(1, 1, feats.shape[1], dtype=torch.long, device=self.device)
        memory, _ = self._model.encode(feats, mask)
        self._last = (key, memory) if key is not None else None
        return memory

    @staticmethod
    def _key(faces: np.ndarray, start: int) -> tuple:
        # Adresse + Form + Stichprobe der Pixel: ein neu angelegtes Array an derselben Stelle zählt nicht als gleich
        sample = np.ascontiguousarray(faces[start : start + CHUNK : 3, ::6, ::6]).tobytes()
        return (faces.__array_interface__["data"][0], faces.shape, start, zlib.crc32(sample))

    def _cache(self, memory: torch.Tensor) -> _Cache:
        mem_k, mem_v = [], []
        for layer in self._model.decoder.layers:
            k, v = _heads(layer.src_attn, memory)
            mem_k.append(k)
            mem_v.append(v)
        empty = memory.new_zeros(0)
        n = len(self._model.decoder.layers)
        return _Cache([empty] * n, [empty] * n, mem_k, mem_v)

    def _step(self, tokens: torch.Tensor, pos: int, cache: _Cache) -> torch.Tensor:
        """tokens: (B,) – ein neues Token je Hypothese an Position pos → Logits (B, V)."""
        emb = self._model.tgt_embed[0]
        x = emb.lut(tokens).unsqueeze(1) * math.sqrt(emb.d_model) + self._pe[:, pos : pos + 1].to(emb.lut.weight.dtype)
        for i, layer in enumerate(self._model.decoder.layers):
            h = layer.sublayer[0].norm(x)
            k, v = _heads(layer.self_attn, h)
            if cache.self_k[i].numel():
                k = torch.cat([cache.self_k[i], k], dim=2)
                v = torch.cat([cache.self_v[i], v], dim=2)
            cache.self_k[i], cache.self_v[i] = k, v
            x = x + _attend(layer.self_attn, h, k, v)
            h = layer.sublayer[1].norm(x)
            x = x + _attend(layer.src_attn, h, cache.mem_k[i], cache.mem_v[i])
            x = x + layer.feed_forward(layer.sublayer[2].norm(x))
        x = self._model.decoder.norm(x)
        return self._model.generator.proj(x[:, -1]).float()

    def _run_prefix(self, prefix: list[int], cache: _Cache) -> torch.Tensor:
        logits = None
        for pos, tok in enumerate(prefix):
            logits = self._step(torch.tensor([tok], device=self.device), pos, cache)
        return logits

    def _beam_search(self, memory: torch.Tensor, prefix: list[int]) -> list[int]:
        """Wie multivsr/search.py (Länge-Strafe alpha=1, Ende, wenn der beste Beam endet)."""
        size = self.beam_size
        cache = self._cache(memory)
        logits = self._run_prefix(prefix, cache).expand(size, -1)
        cache.self_k = [k.expand(size, -1, -1, -1).contiguous() for k in cache.self_k]
        cache.self_v = [v.expand(size, -1, -1, -1).contiguous() for v in cache.self_v]

        seqs = torch.tensor([prefix] * size, device=self.device)
        cum = torch.full((size,), float("-inf"), device=self.device)
        cum[0] = 0.0
        finished: list[tuple[float, list[int]]] = []
        offset = len(prefix) - 2  # search.py beginnt nach <|sot|><|lang|> bei Schritt 0
        vocab = logits.size(-1)
        for step in range(MAX_TOKENS):
            log_probs = F.log_softmax(logits, dim=-1) + cum.unsqueeze(1)
            penalty = ((5.0 + (step + offset + 1)) / 6.0) ** 1.0
            scores, ids = (log_probs / penalty).reshape(-1).topk(size)
            cum = scores * penalty
            beam = torch.div(ids, vocab, rounding_mode="floor")
            tok = ids % vocab
            seqs = torch.cat([seqs.index_select(0, beam), tok.unsqueeze(1)], dim=1)
            cache.select(beam)

            done = tok.eq(EOT)
            if step + 1 == MAX_TOKENS or bool(done[0]):
                done[:] = True
            if bool(done.any()):
                for j in torch.nonzero(done).view(-1).tolist():
                    if int(seqs[j].eq(EOT).sum()) < 2:
                        finished.append((float(scores[j]), seqs[j].tolist()))
                if bool(done[0]):
                    break
            logits = self._step(tok, seqs.size(1) - 1, cache)

        best = max(finished, key=lambda f: f[0])[1] if finished else seqs[0].tolist()
        return best[len(prefix) :]

    def _detect_language(self, memory: torch.Tensor) -> tuple[str, float]:
        logits = self._run_prefix([SOT], self._cache(memory))[0]
        ids = torch.tensor([lang_token(c) for c in self.auto_langs], device=logits.device)
        probs = F.softmax(logits.index_select(0, ids), dim=0)
        best = int(torch.argmax(probs))
        return self.auto_langs[best], float(probs[best])

    def prepare(self, faces: np.ndarray) -> torch.Tensor:
        if faces.ndim != 4 or faces.shape[1:] != (CROP, CROP, 3) or faces.dtype != np.uint8:
            raise ValueError(f"Erwarte (T, {CROP}, {CROP}, 3) uint8, bekam {faces.shape} {faces.dtype}")
        x = torch.from_numpy(np.ascontiguousarray(faces)).float().div_(255.0)
        return x.permute(3, 0, 1, 2).unsqueeze(0)  # (1, 3, T, 96, 96)

    def detect_language(self, faces: np.ndarray) -> tuple[str, float]:
        """Nur die Sprache bestimmen (Encoder + ein Decoder-Schritt)."""
        self._ready()
        x = self.prepare(faces[:CHUNK])
        with self._lock, torch.inference_mode(), self._autocast():
            return self._detect_language(self._encode(x.to(self.device), self._key(faces, 0)))

    def transcribe(self, faces: np.ndarray, lang: str = "auto") -> Transcription:
        self._ready()
        x = self.prepare(faces)
        frames = int(x.shape[2])
        if frames < MIN_FRAMES:
            return Transcription("", "", frames, 0, lang if lang != "auto" else None)
        started = time.perf_counter()
        parts: list[str] = []
        detected = None if lang == "auto" else lang
        confidence = None
        with self._lock, torch.inference_mode(), self._autocast():
            for i in range(0, frames, CHUNK):
                chunk = x[:, :, i : i + CHUNK]
                if chunk.shape[2] < MIN_FRAMES:
                    break
                memory = self._encode(chunk.to(self.device), self._key(faces, i))
                if detected is None:
                    detected, confidence = self._detect_language(memory)
                ids = self._beam_search(memory, [SOT, lang_token(detected), TRANSCRIBE, NO_TIMESTAMPS])
                parts.append(self._text.decode(ids).strip())
            self._last = None
        raw = " ".join(p for p in parts if p)
        elapsed = int((time.perf_counter() - started) * 1000)
        return Transcription(pretty_text(raw), raw, frames, elapsed, detected, confidence)

    def _ready(self) -> None:
        if self.state != "ready" or self._model is None:
            raise EngineNotReady(self.error or "MultiVSR wird noch geladen")
