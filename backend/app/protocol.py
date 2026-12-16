"""Binärformat für Live-Segmente (Frontend → Backend).

Ein Segment = genau eine binäre WebSocket-Nachricht:

    Offset  Typ      Inhalt
    0       4 Byte   Magic "LRV1"
    4       uint32   Segment-ID (vom Client vergeben)
    8       uint16   Breite  (96)
    10      uint16   Höhe    (96)
    12      uint16   fps     (25)
    14      uint16   reserviert (0)
    16      uint32   Anzahl Frames T
    20      T·96·96  Graustufen-Pixel (uint8), Frame für Frame, zeilenweise

Alle Zahlen little-endian.
"""

from __future__ import annotations

import struct

import numpy as np

MAGIC = b"LRV1"
HEADER = struct.Struct("<4sIHHHHI")
SIZE = 96
FPS = 25
MAX_FRAMES = 30 * FPS


class ProtocolError(ValueError):
    pass


def parse_segment(buf: bytes) -> tuple[int, np.ndarray]:
    if len(buf) < HEADER.size:
        raise ProtocolError("Nachricht zu kurz")
    magic, seg_id, width, height, fps, _reserved, count = HEADER.unpack_from(buf)
    if magic != MAGIC:
        raise ProtocolError("Unbekanntes Format")
    if (width, height) != (SIZE, SIZE) or fps != FPS:
        raise ProtocolError(f"Erwarte {SIZE}×{SIZE} bei {FPS} fps")
    if not 1 <= count <= MAX_FRAMES:
        raise ProtocolError(f"Segment muss 1 … {MAX_FRAMES} Frames haben")
    expected = HEADER.size + count * SIZE * SIZE
    if len(buf) != expected:
        raise ProtocolError("Länge passt nicht zur Frame-Anzahl")
    frames = np.frombuffer(buf, dtype=np.uint8, offset=HEADER.size).reshape(count, SIZE, SIZE).copy()
    return seg_id, frames


def encode_segment(seg_id: int, frames: np.ndarray) -> bytes:
    """Gegenstück für Tests und Skripte."""
    count = int(frames.shape[0])
    return HEADER.pack(MAGIC, seg_id, SIZE, SIZE, FPS, 0, count) + np.ascontiguousarray(frames, dtype=np.uint8).tobytes()
