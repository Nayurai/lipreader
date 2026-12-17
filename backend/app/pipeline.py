"""Datei-Modus: Video → Mund-/Gesichtsausschnitte → Segmente → Text, mit Fortschrittsereignissen."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable

import cv2
import numpy as np

from .activity import FPS, detect_segments, full_segments
from .config import Settings
from .mouth import FaceTracker, crop_face, crop_mouth, smooth_points, smooth_series
from .protocol import Clip
from .recognizer import Recognizer
from .video import VideoError, iter_detection_frames, iter_rgb_frames, probe, rotate, sample_frames, strip_audio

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
    recognizer: Recognizer,
    settings: Settings,
    emit: Emit,
    is_cancelled: Callable[[], bool],
    sensitivity: float = 5,
    mode: str = "activity",
    lang: str = "en",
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
            "video_too_long", minutes=f"{info.duration / 60:.1f}", limit=f"{settings.max_video_seconds / 60:.0f}"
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
    regions: list[np.ndarray | None] = []
    features: list[np.ndarray | None] = []
    multi_frames = 0
    dark_frames = 0
    with FaceTracker(str(settings.face_model), video_mode=True) as tracker:
        for tick, rgb in iter_detection_frames(video_only, rotation):
            obs = tracker.observe(rgb, full, tick * 1000 // FPS)
            points.append(obs.points if obs else None)
            regions.append(obs.region if obs else None)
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
        raise VideoError("no_face_dark" if dark_frames * 25 > total * 0.5 else "no_face")
    if multi_frames > total * 0.1:
        emit({"type": "warning", "code": "multiple_faces"})
    if dark_frames and dark_frames * 25 > total * 0.3:
        emit({"type": "warning", "code": "too_dark"})

    segments = detect_segments(features, sensitivity) if mode == "activity" else full_segments(features)
    emit(
        {
            "type": "segments",
            "count": len(segments),
            "ranges": [[round(s.start / FPS, 2), round(s.end / FPS, 2)] for s in segments],
        }
    )
    if not segments:
        emit({"type": "warning", "code": "no_speech"})
        emit({"type": "done", "segments": 0, "elapsed": round(time.perf_counter() - started, 1)})
        return

    # 3) Pass 2: Ausschnitte erzeugen und Segment für Segment lesen
    tracks = recognizer.tracks(lang)
    want_mouth, want_face = "mouth" in tracks, "face" in tracks
    smoothed = smooth_points(points) if want_mouth else []
    smoothed_regions = smooth_series(regions) if want_face else []
    filled_mouth = [_fill(smoothed, s.start, s.end) if want_mouth else [] for s in segments]
    filled_face = [_fill(smoothed_regions, s.start, s.end) if want_face else [] for s in segments]
    usable = [m is not None and f is not None for m, f in zip(filled_mouth, filled_face)]
    seg_idx = 0
    mouths: list[np.ndarray] = []
    faces: list[np.ndarray] = []
    emit({"type": "progress", "stage": "read", "done": 0, "total": len(segments)})
    for tick, rgb in iter_rgb_frames(video_only, rotation):
        while seg_idx < len(segments) and (tick >= segments[seg_idx].end or not usable[seg_idx]):
            seg_idx += 1
            mouths, faces = [], []
        if seg_idx >= len(segments):
            break
        seg = segments[seg_idx]
        if tick < seg.start:
            continue
        k = tick - seg.start
        if want_mouth:
            mouths.append(crop_mouth(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY), filled_mouth[seg_idx][k]))
        if want_face:
            faces.append(crop_face(rgb, filled_face[seg_idx][k]))
        if tick == seg.end - 1:
            check()
            clip = Clip(np.stack(mouths) if mouths else None, np.stack(faces) if faces else None)
            result = recognizer.transcribe(clip, lang)
            emit(
                {
                    "type": "segment",
                    "index": seg_idx,
                    "start": round(seg.start / FPS, 2),
                    "end": round(seg.end / FPS, 2),
                    "text": result.text,
                    "raw": result.raw,
                    "lang": result.lang,
                    "ms": result.inference_ms,
                }
            )
            emit({"type": "progress", "stage": "read", "done": seg_idx + 1, "total": len(segments)})
            seg_idx += 1
            mouths, faces = [], []
    del video_only
    emit({"type": "done", "segments": len(segments), "elapsed": round(time.perf_counter() - started, 1)})
