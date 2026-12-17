"""Binärformat für Live-Segmente (Frontend → Backend).

Ein Segment = genau eine binäre WebSocket-Nachricht:

    Offset  Typ      Inhalt
    0       4 Byte   Magic "LRV2"
    4       uint32   Länge L der Kopfdaten (little-endian)
    8       L Byte   Kopfdaten als JSON (UTF-8)
    8+L     …        Bildspuren, direkt hintereinander in der Reihenfolge von "tracks"

Kopfdaten:

    {"id": 7, "lang": "en" | "de" | "auto", "fps": 25, "frames": T,
     "tracks": [
       {"kind": "mouth", "size": 96, "channels": 1, "enc": "raw"},
       {"kind": "face",  "size": 96, "channels": 3, "enc": "jpeg", "sizes": [n0, n1, …]}
     ]}

- mouth: am Durchschnittsgesicht ausgerichteter Mund, Graustufen (Auto-AVSR, Englisch)
- face:  unteres Gesicht, Farbe (MultiVSR, Deutsch/Automatisch)
- enc "raw":  T·size·size·channels Bytes, Frame für Frame, zeilenweise (RGB bei 3 Kanälen)
- enc "jpeg": ein JPEG je Frame, Länge laut "sizes"

Es werden nur die Spuren geschickt, die die gewählte Sprache braucht.
"""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass

import cv2
import numpy as np

from .messages import Localized

MAGIC = b"LRV2"
PREFIX = struct.Struct("<4sI")
SIZE = 96
FPS = 25
MAX_FRAMES = 30 * FPS
MAX_HEADER = 64 * 1024
LANGS = ("en", "de", "auto")
TRACKS = {"mouth": 1, "face": 3}


class ProtocolError(Localized):
    pass


@dataclass
class Clip:
    """Ein Sprechsegment in den Formaten, die die Modelle brauchen."""

    mouth: np.ndarray | None = None  # (T, 96, 96) uint8
    face: np.ndarray | None = None  # (T, 96, 96, 3) uint8, RGB

    @property
    def frames(self) -> int:
        for track in (self.mouth, self.face):
            if track is not None:
                return int(track.shape[0])
        return 0


@dataclass
class Segment:
    seg_id: int
    lang: str
    clip: Clip


def _decode_jpeg(data: bytes, channels: int) -> np.ndarray:
    flag = cv2.IMREAD_GRAYSCALE if channels == 1 else cv2.IMREAD_COLOR
    img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), flag)
    if img is None:
        raise ValueError("JPEG")
    if channels == 3:
        img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    return img


def parse_segment(buf: bytes) -> Segment:
    if len(buf) < PREFIX.size:
        raise ProtocolError("proto_short")
    magic, header_len = PREFIX.unpack_from(buf)
    if magic != MAGIC:
        raise ProtocolError("proto_format")
    if not 2 <= header_len <= MAX_HEADER or PREFIX.size + header_len > len(buf):
        raise ProtocolError("proto_header")
    try:
        head = json.loads(bytes(buf[PREFIX.size : PREFIX.size + header_len]).decode("utf-8"))
        seg_id = int(head["id"])
        lang = str(head.get("lang", "en"))
        count = int(head["frames"])
        fps = int(head.get("fps", FPS))
        tracks = list(head["tracks"])
    except (ValueError, KeyError, TypeError) as exc:
        raise ProtocolError("proto_header") from exc
    if lang not in LANGS or fps != FPS or not tracks:
        raise ProtocolError("proto_header")
    if not 1 <= count <= MAX_FRAMES:
        raise ProtocolError("proto_frames", max=MAX_FRAMES)

    clip = Clip()
    pos = PREFIX.size + header_len
    for track in tracks:
        kind = track.get("kind") if isinstance(track, dict) else None
        if kind not in TRACKS or getattr(clip, kind) is not None:
            raise ProtocolError("proto_track", track=str(kind))
        channels = TRACKS[kind]
        if int(track.get("size", 0)) != SIZE or int(track.get("channels", 0)) != channels:
            raise ProtocolError("proto_track", track=kind)
        shape = (count, SIZE, SIZE) if channels == 1 else (count, SIZE, SIZE, channels)
        enc = track.get("enc", "raw")
        if enc == "raw":
            n = count * SIZE * SIZE * channels
            if pos + n > len(buf):
                raise ProtocolError("proto_length")
            frames = np.frombuffer(buf, dtype=np.uint8, count=n, offset=pos).reshape(shape).copy()
            pos += n
        elif enc == "jpeg":
            sizes = track.get("sizes")
            if not isinstance(sizes, list) or len(sizes) != count:
                raise ProtocolError("proto_track", track=kind)
            frames = np.empty(shape, dtype=np.uint8)
            for i, n in enumerate(sizes):
                n = int(n)
                if n <= 0 or pos + n > len(buf):
                    raise ProtocolError("proto_length")
                try:
                    img = _decode_jpeg(buf[pos : pos + n], channels)
                except ValueError as exc:
                    raise ProtocolError("proto_track", track=kind) from exc
                if img.shape[:2] != (SIZE, SIZE):
                    raise ProtocolError("proto_track", track=kind)
                frames[i] = img
                pos += n
        else:
            raise ProtocolError("proto_track", track=kind)
        setattr(clip, kind, frames)
    if pos != len(buf):
        raise ProtocolError("proto_length")
    return Segment(seg_id, lang, clip)


def encode_segment(seg_id: int, lang: str = "en", mouth: np.ndarray | None = None, face: np.ndarray | None = None, jpeg: bool = False) -> bytes:
    """Gegenstück für Tests und Skripte."""
    tracks, payload = [], []
    count = 0
    for kind, frames in (("mouth", mouth), ("face", face)):
        if frames is None:
            continue
        frames = np.ascontiguousarray(frames, dtype=np.uint8)
        count = int(frames.shape[0])
        entry = {"kind": kind, "size": SIZE, "channels": TRACKS[kind], "enc": "jpeg" if jpeg else "raw"}
        if jpeg:
            blobs = []
            for f in frames:
                img = cv2.cvtColor(f, cv2.COLOR_RGB2BGR) if f.ndim == 3 else f
                ok, data = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])
                assert ok
                blobs.append(data.tobytes())
            entry["sizes"] = [len(b) for b in blobs]
            payload.extend(blobs)
        else:
            payload.append(frames.tobytes())
        tracks.append(entry)
    head = json.dumps({"id": seg_id, "lang": lang, "fps": FPS, "frames": count, "tracks": tracks}).encode()
    return PREFIX.pack(MAGIC, len(head)) + head + b"".join(payload)
