"""Wählt je Sprache das passende Modell.

    en    Auto-AVSR (Mund, Graustufen) – genauer für Englisch (WER ≈ 20 %)
    de    MultiVSR mit vorgegebener Sprache Deutsch (WER ≈ 40 %)
    auto  MultiVSR bestimmt die Sprache (en/de); Englisch liest dann Auto-AVSR,
          wenn der Mund-Ausschnitt mitgeschickt wurde

Fehlt ein Modell, springt das andere ein, wo es geht (Englisch auch über MultiVSR).
"""

from __future__ import annotations

import logging

from .config import Settings
from .engine import EngineNotReady, Transcription, VSREngine
from .multivsr import MultiVSREngine
from .protocol import Clip

log = logging.getLogger("lipreader.recognizer")

LANGS = ("en", "de", "auto")


class NotAvailable(EngineNotReady):
    """Für diese Sprache ist kein Modell geladen (oder der nötige Ausschnitt fehlt)."""


class Recognizer:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.avsr = VSREngine(settings)
        self.multi = MultiVSREngine(settings)

    def load(self) -> None:
        # Nacheinander: halbiert den Spitzen-RAM beim Start
        self.avsr.load()
        self.multi.load()

    # ---------------------------------------------------------------- Status
    @property
    def loading(self) -> bool:
        return "loading" in (self.avsr.state, self.multi.state) or "idle" in (self.avsr.state, self.multi.state)

    def available(self) -> dict[str, bool]:
        a = self.avsr.state == "ready"
        m = self.multi.state == "ready"
        return {"en": a or m, "de": m, "auto": m}

    def tracks(self, lang: str) -> list[str]:
        """Welche Ausschnitte der Client für diese Sprache schicken soll."""
        if lang == "en":
            return ["mouth"] if self.avsr.state == "ready" or self.multi.state != "ready" else ["face"]
        if lang == "de":
            return ["face"]
        return ["mouth", "face"] if self.avsr.state == "ready" else ["face"]

    def status(self) -> dict:
        return {
            "state": "loading" if self.loading else ("ready" if any(self.available().values()) else "error"),
            "languages": self.available(),
            "tracks": {lang: self.tracks(lang) for lang in LANGS},
            "models": {"avsr": self.avsr.status(), "multivsr": self.multi.status()},
            "device": (self.avsr.status()["device"] or self.multi.status()["device"]),
        }

    # -------------------------------------------------------------- Inferenz
    def transcribe(self, clip: Clip, lang: str) -> Transcription:
        if lang not in LANGS:
            raise ValueError(lang)
        avsr_ok = self.avsr.state == "ready" and clip.mouth is not None
        multi_ok = self.multi.state == "ready" and clip.face is not None

        if lang == "en":
            if avsr_ok:
                return self.avsr.transcribe(clip.mouth)
            if multi_ok:
                return self.multi.transcribe(clip.face, "en")
        elif lang == "de":
            if multi_ok:
                return self.multi.transcribe(clip.face, "de")
        else:
            if multi_ok:
                detected, confidence = self.multi.detect_language(clip.face)
                if detected == "en" and avsr_ok:
                    result = self.avsr.transcribe(clip.mouth)
                else:
                    result = self.multi.transcribe(clip.face, detected)
                result.lang, result.lang_confidence = detected, confidence
                return result
            if avsr_ok:  # ohne MultiVSR bleibt nur Englisch
                return self.avsr.transcribe(clip.mouth)

        if self.loading:
            raise EngineNotReady("model_loading")
        raise NotAvailable("model_missing")
