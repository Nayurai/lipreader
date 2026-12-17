"""Laufzeit-Einstellungen, ausschließlich über Umgebungsvariablen."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    return int(raw) if raw else default


def _path(name: str, default: str) -> Path:
    return Path(os.environ.get(name, "").strip() or default)


@dataclass(frozen=True)
class Settings:
    # Checkout von github.com/mpc001/auto_avsr (enthält espnet/, datamodule/, spm/)
    auto_avsr_dir: Path
    # Vortrainierter Auto-AVSR-Checkpoint (LRS3, Englisch)
    checkpoint: Path
    # MediaPipe-Modell für die serverseitige Mund-Erkennung im Datei-Modus
    face_model: Path
    # "auto" → CUDA wenn verfügbar, sonst CPU. Alternativ "cpu", "cuda", "cuda:1" …
    device: str
    # 0 → automatisch (40 auf GPU, 12 auf CPU)
    beam_size: int
    torch_threads: int
    max_upload_mb: int
    max_video_seconds: int
    # Zusätzlich erlaubte Origins für den WebSocket (kommagetrennt). Same-Origin ist immer erlaubt.
    allowed_origins: tuple[str, ...]
    # Gebaute Frontend-Dateien, die das Backend selbst ausliefert (leer = nur API)
    static_dir: Path | None
    # Checkout von github.com/Sindhu-Hegde/multivsr (models.py, checkpoints/multilingual/)
    multivsr_dir: Path
    # MultiVSR-Gewichte: entweder die schlanke Datei aus slim_multivsr.py …
    multivsr_model: Path
    # … oder model.pth plus VTP-Merkmalsextraktor im Originalformat
    multivsr_features: Path
    # 0 → automatisch (20 auf GPU, 5 auf CPU)
    multivsr_beam: int
    # Sprachen, die "Automatisch" unterscheidet (Whisper-Codes)
    auto_langs: tuple[str, ...]


def load_settings() -> Settings:
    origins = os.environ.get("LIPREADER_ALLOWED_ORIGINS", "")
    return Settings(
        auto_avsr_dir=_path("LIPREADER_AUTO_AVSR_DIR", "/opt/auto_avsr"),
        checkpoint=_path("LIPREADER_CHECKPOINT", "/weights/vsr_trlrs2lrs3vox2avsp_base.pth"),
        face_model=_path("LIPREADER_FACE_MODEL", "/opt/models/face_landmarker.task"),
        device=os.environ.get("LIPREADER_DEVICE", "auto").strip() or "auto",
        beam_size=_int("LIPREADER_BEAM_SIZE", 0),
        torch_threads=_int("LIPREADER_TORCH_THREADS", 0),
        max_upload_mb=_int("LIPREADER_MAX_UPLOAD_MB", 200),
        max_video_seconds=_int("LIPREADER_MAX_VIDEO_SECONDS", 600),
        allowed_origins=tuple(o.strip().rstrip("/") for o in origins.split(",") if o.strip()),
        static_dir=Path(os.environ["LIPREADER_STATIC_DIR"]) if os.environ.get("LIPREADER_STATIC_DIR") else None,
        multivsr_dir=_path("LIPREADER_MULTIVSR_DIR", "/opt/multivsr"),
        multivsr_model=_path("LIPREADER_MULTIVSR_MODEL", "/weights/multivsr/multivsr_slim.pth"),
        multivsr_features=_path("LIPREADER_MULTIVSR_FEATURES", "/weights/multivsr/feature_extractor.pth"),
        multivsr_beam=_int("LIPREADER_MULTIVSR_BEAM", 0),
        auto_langs=tuple(
            c.strip() for c in os.environ.get("LIPREADER_AUTO_LANGS", "en,de").split(",") if c.strip()
        ),
    )
