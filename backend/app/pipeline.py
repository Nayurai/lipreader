"""Datei-Modus: Video → Mund-Ausschnitte → Segmente → Text, mit Fortschrittsereignissen."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable

import numpy as np

from .activity import FPS, detect_segments, full_segments
from .config import Settings
from .engine import VSREngine
from .mouth import FaceTracker, crop_mouth, smooth_points
from .video import VideoError, iter_detection_frames, iter_gray_frames, probe, rotate, sample_frames, strip_audio

log = logging.getLogger("lipreader.pipeline")

Emit = Callable[[dict], None]


class Cancelled(Exception):
    pass


def detect_rotation(video_only: bytes, face_model: str) -> int:
    """Handyvideos tragen die Drehung oft nur als Metadatum – wir prüfen, wo ein Gesicht steht."""
    frames = sample_frames(video_only, count=6, max_seconds=10)
    if not frames:
        return 0
    scores: dict[int, int] = {}
    with FaceTracker(face_model, video_mode=False) as tracker:
        for deg in (0, 90, 270, 180):
            scores[deg] = sum(tracker.observe(rotate(f, deg), (1, 1)) is not None for f in frames)
            if deg == 0 and scores[0] * 2 >= len(frames):
                return 0
    best = max(scores, key=lambda d: scores[d])
    return best if scores[best] > 0 else 0


def _fill(track: list[np.ndarray | None], start: int, end: int) -> list[np.ndarray] | None:
    """Fehlende Punkte innerhalb eines Segments mit dem nächstgelegenen gültigen Wert füllen."""
    window = track[start:end]
    valid = [i for i, p in enumerate(window) if p is not None]
    if not valid:
        return None
    out: list[np.ndarray] = []
    for i in range(len(window)):
        j = min(valid, key=lambda v: abs(v - i))
        out.append(window[i] if window[i] is not None else window[j])
    return out


def run_file_pipeline(
    data: bytearray,
    engine: VSREngine,
    settings: Settings,
    emit: Emit,
    is_cancelled: Callable[[], bool],
    sensitivity: float = 5,
    mode: str = "activity",
) -> None:
    started = time.perf_counter()

    def check() -> None:
        if is_cancelled():
            raise Cancelled()

    # 1) Tonspur entfernen, Original-Bytes sofort freigeben
    emit({"type": "stage", "stage": "prepare"})
    video_only, had_audio = strip_audio(data)
    data.clear()
    info = probe(video_only, had_audio)
    if info.duration > settings.max_video_seconds:
        raise VideoError(
            f"Video ist {info.duration / 60:.1f} min lang – erlaubt sind {settings.max_video_seconds / 60:.0f} min."
        )
    check()
    rotation = detect_rotation(video_only, str(settings.face_model))
    emit(
        {
            "type": "info",
            "duration": round(info.duration, 2),
            "frames": info.frames,
            "width": info.width,
            "height": info.height,
            "source_fps": round(info.source_fps, 2),
            "rotation": rotation,
            "audio_removed": had_audio,
        }
    )

    # 2) Pass 1: Gesichter und Lippenmerkmale je 25-fps-Frame
    if rotation in (90, 270):
        full = (info.height, info.width)
    else:
        full = (info.width, info.height)
    points: list[np.ndarray | None] = []
    features: list[np.ndarray | None] = []
    multi_frames = 0
    dark_frames = 0
    with FaceTracker(str(settings.face_model), video_mode=True) as tracker:
        for tick, rgb in iter_detection_frames(video_only, rotation):
            obs = tracker.observe(rgb, full, tick * 1000 // FPS)
            points.append(obs.points if obs else None)
            features.append(obs.features if obs else None)
            if obs and obs.faces > 1:
                multi_frames += 1
            if tick % 25 == 0 and float(rgb.mean()) < 40:
                dark_frames += 1
            if tick % 10 == 0:
                check()
                emit({"type": "progress", "stage": "faces", "done": tick + 1, "total": max(info.frames, tick + 1)})
    total = len(points)
    emit({"type": "progress", "stage": "faces", "done": total, "total": total})

    face_frames = sum(p is not None for p in points)
    if face_frames == 0:
        hint = " Das Video wirkt sehr dunkel." if dark_frames * 25 > total * 0.5 else ""
        raise VideoError("In diesem Video wurde kein Gesicht gefunden." + hint)
    if multi_frames > total * 0.1:
        emit({"type": "warning", "code": "multiple_faces", "message": "Mehrere Gesichter erkannt – gelesen wird jeweils das größte."})
    if dark_frames and dark_frames * 25 > total * 0.3:
        emit({"type": "warning", "code": "too_dark", "message": "Das Video ist sehr dunkel – die Erkennung wird ungenauer."})

    segments = detect_segments(features, sensitivity) if mode == "activity" else full_segments(features)
    emit(
        {
            "type": "segments",
            "count": len(segments),
            "ranges": [[round(s.start / FPS, 2), round(s.end / FPS, 2)] for s in segments],
        }
    )
    if not segments:
        emit({"type": "warning", "code": "no_speech", "message": "Keine Lippenbewegung erkannt. Tipp: 'Nur Sprechpassagen' ausschalten."})
        emit({"type": "done", "segments": 0, "elapsed": round(time.perf_counter() - started, 1)})
        return

    # 3) Pass 2: Mund ausschneiden und Segment für Segment lesen
    smoothed = smooth_points(points)
    filled = [_fill(smoothed, s.start, s.end) for s in segments]
    seg_idx = 0
    crops: list[np.ndarray] = []
    emit({"type": "progress", "stage": "read", "done": 0, "total": len(segments)})
    for tick, gray in iter_gray_frames(video_only, rotation):
        while seg_idx < len(segments) and (tick >= segments[seg_idx].end or filled[seg_idx] is None):
            seg_idx += 1
            crops = []
        if seg_idx >= len(segments):
            break
        seg = segments[seg_idx]
        if tick < seg.start:
            continue
        crops.append(crop_mouth(gray, filled[seg_idx][tick - seg.start]))
        if tick == seg.end - 1:
            check()
            result = engine.transcribe(np.stack(crops))
            emit(
                {
                    "type": "segment",
                    "index": seg_idx,
                    "start": round(seg.start / FPS, 2),
                    "end": round(seg.end / FPS, 2),
                    "text": result.text,
                    "raw": result.raw,
                    "ms": result.inference_ms,
                }
            )
            emit({"type": "progress", "stage": "read", "done": seg_idx + 1, "total": len(segments)})
            seg_idx += 1
            crops = []
    del video_only
    emit({"type": "done", "segments": len(segments), "elapsed": round(time.perf_counter() - started, 1)})
