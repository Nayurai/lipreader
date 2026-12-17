"""Video-Dekodierung ausschließlich im Arbeitsspeicher (PyAV/FFmpeg).

* Die Tonspur wird vor jeder Verarbeitung entfernt: Der Videostream wird ohne
  Audio in einen neuen In-Memory-Container umgepackt (kein Re-Encoding), die
  Original-Bytes werden danach verworfen. Audio wird nie dekodiert.
* Bilder werden auf 25 fps umgetaktet (nächstliegender Frame je 40-ms-Raster).
* Nichts wird auf die Festplatte geschrieben.
"""

from __future__ import annotations

import io
import logging
import math
from collections.abc import Iterator
from dataclasses import dataclass

import av
import numpy as np

from .messages import Localized

log = logging.getLogger("lipreader.video")

FPS = 25
DETECT_MAX_SIDE = 640


class VideoError(Localized):
    pass


@dataclass
class VideoInfo:
    width: int
    height: int
    duration: float
    source_fps: float
    frames: int  # erwartete Frames bei 25 fps
    had_audio: bool


def strip_audio(data: bytes | bytearray) -> tuple[bytes, bool]:
    """Packt nur den Videostream in einen neuen Matroska-Container im RAM um.

    Rückgabe: (Video-only-Bytes, ob eine Tonspur vorhanden war).
    """
    try:
        src = av.open(io.BytesIO(data), mode="r")
    except Exception as exc:  # noqa: BLE001 – FFmpeg-Fehler aller Art
        raise VideoError("video_unreadable") from exc
    with src:
        if not src.streams.video:
            raise VideoError("video_no_stream")
        had_audio = bool(src.streams.audio)
        vin = src.streams.video[0]
        buf = io.BytesIO()
        with av.open(buf, mode="w", format="matroska") as dst:
            vout = dst.add_stream(template=vin)
            for packet in src.demux(vin):  # liefert ausschließlich Video-Pakete
                if packet.dts is None:
                    continue
                packet.stream = vout
                dst.mux(packet)
    return buf.getvalue(), had_audio


def probe(video_only: bytes, had_audio: bool) -> VideoInfo:
    with av.open(io.BytesIO(video_only)) as c:
        s = c.streams.video[0]
        duration = 0.0
        if s.duration is not None and s.time_base is not None:
            duration = float(s.duration * s.time_base)
        if duration <= 0 and c.duration:
            duration = c.duration / av.time_base
        rate = float(s.average_rate) if s.average_rate else 0.0
        if duration <= 0 and s.frames and rate:
            duration = s.frames / rate
        width, height = s.codec_context.width, s.codec_context.height
    if not width or not height:
        raise VideoError("video_no_size")
    return VideoInfo(width, height, duration, rate, max(1, math.ceil(duration * FPS)), had_audio)


def _resampled(container: av.container.InputContainer) -> Iterator[tuple[int, av.VideoFrame]]:
    """Nächstliegender Quell-Frame für jeden 25-fps-Zeitpunkt."""
    stream = container.streams.video[0]
    stream.thread_type = "AUTO"
    t0: float | None = None
    prev: av.VideoFrame | None = None
    prev_t = 0.0
    tick = 0
    last_step = 1 / FPS
    for frame in container.decode(stream):
        if frame.time is None:
            continue
        if t0 is None:
            t0 = frame.time
        t = frame.time - t0
        if prev is not None:
            last_step = max(t - prev_t, 1e-3)
            while tick / FPS < (prev_t + t) / 2:
                yield tick, prev
                tick += 1
        prev, prev_t = frame, t
    if prev is not None:
        while tick / FPS < prev_t + last_step / 2:
            yield tick, prev
            tick += 1


def rotate(img: np.ndarray, degrees: int) -> np.ndarray:
    k = (degrees // 90) % 4
    return np.ascontiguousarray(np.rot90(img, k=-k)) if k else img


def iter_detection_frames(video_only: bytes, rotation: int) -> Iterator[tuple[int, np.ndarray]]:
    """RGB-Frames, verkleinert auf max. 640 px, für die Gesichtserkennung."""
    with av.open(io.BytesIO(video_only)) as c:
        s = c.streams.video[0]
        w, h = s.codec_context.width, s.codec_context.height
        scale = min(1.0, DETECT_MAX_SIDE / max(w, h))
        dw, dh = max(2, int(w * scale) // 2 * 2), max(2, int(h * scale) // 2 * 2)
        for tick, frame in _resampled(c):
            yield tick, rotate(frame.to_ndarray(width=dw, height=dh, format="rgb24"), rotation)


def iter_gray_frames(video_only: bytes, rotation: int) -> Iterator[tuple[int, np.ndarray]]:
    """Graustufen-Frames in voller Auflösung für den Mund-Ausschnitt."""
    with av.open(io.BytesIO(video_only)) as c:
        for tick, frame in _resampled(c):
            yield tick, rotate(frame.to_ndarray(format="gray"), rotation)


def iter_rgb_frames(video_only: bytes, rotation: int) -> Iterator[tuple[int, np.ndarray]]:
    """RGB-Frames in voller Auflösung (Mund- und Gesichtsausschnitt)."""
    with av.open(io.BytesIO(video_only)) as c:
        for tick, frame in _resampled(c):
            yield tick, rotate(frame.to_ndarray(format="rgb24"), rotation)


def sample_frames(video_only: bytes, count: int, max_seconds: float) -> list[np.ndarray]:
    """Einige RGB-Frames aus den ersten Sekunden (für die Orientierungserkennung)."""
    picked: list[np.ndarray] = []
    step = max(1, int(max_seconds * FPS / max(count, 1)))
    for tick, rgb in iter_detection_frames(video_only, 0):
        if tick % step == 0:
            picked.append(rgb)
        if len(picked) >= count or tick > max_seconds * FPS:
            break
    return picked
