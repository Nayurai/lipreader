"""Visuelle Sprachaktivität: Lippenbewegung → Segmente.

Gleicher Algorithmus wie frontend/src/lib/segmenter.ts (live), hier offline
über eine ganze Datei. Pro Frame (25 fps) gibt es einen Merkmalsvektor aus
Lippenabständen (relativ zum Augenabstand) oder None, wenn kein Gesicht da ist.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

FPS = 25
EMA_ALPHA = 0.35
START_FRAMES = 3  # so viele Frames über der Schwelle starten ein Segment
END_STILL_FRAMES = FPS  # 1 s Stillstand beendet ein Segment
PRE_ROLL = 8  # Frames vor dem Start mitnehmen (Erkennung reagiert verzögert)
POST_ROLL = 6  # Frames nach der letzten Bewegung behalten
MIN_ACTIVE = 8  # kürzere Bewegungen gelten als Rauschen
MAX_LEN = 12 * FPS  # längere Segmente werden an der ruhigsten Stelle geteilt
MIN_SPLIT = 6 * FPS
MAX_FACE_GAP = 12  # so viele Frames ohne Gesicht beenden ein Segment


def base_threshold(sensitivity: float) -> float:
    """Empfindlichkeit 1 … 10 (Standard 5) → Startschwelle für die Bewegungsenergie."""
    s = float(np.clip(sensitivity, 1, 10))
    return 0.03 * (1.25 ** (5 - s))


def motion_series(features: list[np.ndarray | None]) -> np.ndarray:
    """Geglättete Bewegungsenergie je Frame (0 ohne Gesicht)."""
    out = np.zeros(len(features), dtype=np.float32)
    prev = None
    ema = 0.0
    for i, f in enumerate(features):
        if f is None:
            prev, ema = None, 0.0
            continue
        raw = float(np.abs(f - prev).sum()) if prev is not None else 0.0
        ema = EMA_ALPHA * raw + (1 - EMA_ALPHA) * ema
        out[i] = ema
        prev = f
    return out


@dataclass
class Segment:
    start: int  # erster Frame (inklusive)
    end: int  # letzter Frame (exklusive)

    @property
    def seconds(self) -> tuple[float, float]:
        return self.start / FPS, self.end / FPS


def detect_segments(features: list[np.ndarray | None], sensitivity: float = 5) -> list[Segment]:
    motion = motion_series(features)
    has_face = np.array([f is not None for f in features])
    base_on = base_threshold(sensitivity)
    noise = base_on / 4

    segments: list[Segment] = []
    active = False
    above = still = gap = 0
    seg_start = last_motion = 0
    active_count = 0

    def close(end_idx: int) -> None:
        nonlocal active
        end = min(last_motion + 1 + POST_ROLL, end_idx)
        if active_count >= MIN_ACTIVE and end - seg_start >= START_FRAMES:
            segments.extend(split_long(Segment(seg_start, end), motion))
        active = False

    for i in range(len(features)):
        on = max(base_on, noise * 2.5)
        off = on * 0.55
        m = float(motion[i])
        if not active:
            if has_face[i]:
                noise = min(0.97 * noise + 0.03 * m, base_on)
            above = above + 1 if (has_face[i] and m > on) else 0
            if above >= START_FRAMES:
                active = True
                seg_start = max(0, i - START_FRAMES + 1 - PRE_ROLL)
                last_motion = i
                still = gap = 0
                active_count = above
            continue

        if not has_face[i]:
            gap += 1
            if gap > MAX_FACE_GAP:
                close(i - gap + 1)
                above = 0
            continue
        gap = 0
        if m > off:
            still = 0
            last_motion = i
            active_count += 1
        else:
            still += 1
            if still >= END_STILL_FRAMES:
                close(i + 1)
                above = 0
    if active:
        close(len(features))
    return segments


def split_long(seg: Segment, motion: np.ndarray) -> list[Segment]:
    """Teilt Segmente > MAX_LEN an der ruhigsten Stelle zwischen MIN_SPLIT und MAX_LEN."""
    parts: list[Segment] = []
    start = seg.start
    while seg.end - start > MAX_LEN:
        window = motion[start + MIN_SPLIT : start + MAX_LEN]
        cut = start + MIN_SPLIT + int(np.argmin(window))
        parts.append(Segment(start, cut))
        start = cut
    parts.append(Segment(start, seg.end))
    return parts


def full_segments(features: list[np.ndarray | None]) -> list[Segment]:
    """Ohne Pausenerkennung: alle zusammenhängenden Gesichts-Abschnitte, in ≤12 s zerlegt."""
    motion = motion_series(features)
    segments: list[Segment] = []
    start = None
    gap = 0
    for i, f in enumerate(features + [None] * (MAX_FACE_GAP + 1)):
        if f is not None:
            if start is None:
                start = i
            gap = 0
            continue
        if start is None:
            continue
        gap += 1
        if gap > MAX_FACE_GAP:
            end = i - gap + 1
            if end - start >= FPS // 2:
                segments.extend(split_long(Segment(start, end), motion))
            start, gap = None, 0
    return segments
