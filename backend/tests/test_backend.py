"""Backend-Tests ohne echte Modellgewichte.

Die Modell-Tests laufen mit zufälligen Gewichten (Text ist dann Unsinn, aber der
komplette Pfad Frontend-Format → Modell → Beam Search wird durchlaufen).

    LIPREADER_AUTO_AVSR_DIR=/pfad/zu/auto_avsr \
    LIPREADER_MULTIVSR_DIR=/pfad/zu/multivsr \
    LIPREADER_FACE_MODEL=/pfad/zu/face_landmarker.task \
    python -m pytest tests -q
"""

from __future__ import annotations

import dataclasses
import fractions
import io
import json
import math
import os
from pathlib import Path

import av
import numpy as np
import pytest

from app import activity, messages, mouth, protocol, video
from app.engine import Transcription, pretty_text
from app.protocol import Clip

AUTO_AVSR = os.environ.get("LIPREADER_AUTO_AVSR_DIR", "")
MULTIVSR = os.environ.get("LIPREADER_MULTIVSR_DIR", "")
FACE_MODEL = os.environ.get("LIPREADER_FACE_MODEL", "")
needs_model = pytest.mark.skipif(not Path(AUTO_AVSR, "espnet").is_dir(), reason="auto_avsr-Checkout fehlt")
needs_multivsr = pytest.mark.skipif(not Path(MULTIVSR, "models.py").is_file(), reason="multivsr-Checkout fehlt")
needs_face = pytest.mark.skipif(not Path(FACE_MODEL).is_file(), reason="face_landmarker.task fehlt")


def make_video(seconds: float = 2.0, fps: int = 30, with_audio: bool = True) -> bytes:
    buf = io.BytesIO()
    with av.open(buf, mode="w", format="mp4") as c:
        vs = c.add_stream("mpeg4", rate=fps)
        vs.width, vs.height, vs.pix_fmt = 320, 240, "yuv420p"
        a_s = c.add_stream("aac", rate=16000) if with_audio else None
        n = int(seconds * fps)
        for i in range(n):
            img = np.full((240, 320, 3), (i * 4) % 255, dtype=np.uint8)
            for p in vs.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
                c.mux(p)
        for p in vs.encode():
            c.mux(p)
        if a_s is not None:
            samples = int(seconds * 16000)
            t = np.arange(samples) / 16000
            tone = (0.2 * np.sin(2 * math.pi * 440 * t)).astype(np.float32)[None, :]
            for off in range(0, samples, 1024):
                frame = av.AudioFrame.from_ndarray(tone[:, off : off + 1024], format="fltp", layout="mono")
                frame.sample_rate = 16000
                frame.pts = off
                frame.time_base = fractions.Fraction(1, 16000)
                for p in a_s.encode(frame):
                    c.mux(p)
            for p in a_s.encode():
                c.mux(p)
    return buf.getvalue()


# ------------------------------------------------------------------ Geometrie
def test_identity_alignment_centres_mouth():
    m = mouth.crop_matrix(mouth.REFERENCE.copy())
    mouth_pt = m[:, :2] @ mouth.REFERENCE[3] + m[:, 2]
    assert np.allclose(mouth_pt, [48, 48], atol=1e-6)


def test_similarity_recovers_rotation_and_scale():
    angle, scale, shift = math.radians(17), 2.3, np.array([310.0, -42.0])
    rot = np.array([[math.cos(angle), -math.sin(angle)], [math.sin(angle), math.cos(angle)]])
    src = (mouth.REFERENCE @ rot.T) * scale + shift
    m = mouth.similarity(src, mouth.REFERENCE)
    back = src @ m[:, :2].T + m[:, 2]
    assert np.allclose(back, mouth.REFERENCE, atol=1e-6)


def test_crop_is_96_grayscale():
    gray = np.random.default_rng(0).integers(0, 255, (480, 640), dtype=np.uint8)
    pts = mouth.REFERENCE * 1.5 + np.array([100, 50])
    crop = mouth.crop_mouth(gray, pts)
    assert crop.shape == (96, 96) and crop.dtype == np.uint8


def test_smoothing_keeps_current_centroid():
    rng = np.random.default_rng(1)
    track = [mouth.REFERENCE + rng.normal(0, 2, (4, 2)) for _ in range(30)]
    track[10] = None
    sm = mouth.smooth_points(track)
    assert all(p is not None for p in sm)
    assert np.allclose(sm[5].mean(axis=0), track[5].mean(axis=0))


def fake_landmarks(cx: float = 320, cy: float = 240, half: float = 100) -> np.ndarray:
    """478 Punkte in einer Box; Augen-/Nasen-Indizes auf typische Höhen gesetzt."""
    rng = np.random.default_rng(6)
    lm = np.column_stack([rng.uniform(cx - half, cx + half, 478), rng.uniform(cy - half, cy + half, 478)])
    lm[mouth.LOWER_LID, 1] = cy - 0.2 * half
    lm[mouth.NOSE_BOTTOM, 1] = cy + 0.25 * half
    return lm


def test_face_region_matches_calibration():
    lm = fake_landmarks()
    lo, hi = lm.min(axis=0), lm.max(axis=0)
    bs = max(hi - lo) / 2
    cx, cy, side, mask = mouth.face_region(lm)
    assert math.isclose(side, mouth.FACE_SIDE * bs)
    assert math.isclose(cy, (lo[1] + hi[1]) / 2 + mouth.FACE_DY * bs)
    assert mouth.MASK_MIN <= mask <= mouth.MASK_MAX


def test_face_crop_masks_upper_part():
    rgb = np.random.default_rng(7).integers(0, 255, (480, 640, 3), dtype=np.uint8)
    region = mouth.face_region(fake_landmarks())
    crop = mouth.crop_face(rgb, region)
    assert crop.shape == (96, 96, 3) and crop.dtype == np.uint8
    rows = int(round(region[3]))
    assert (crop[:rows] == mouth.FACE_FILL).all()
    assert crop[rows:].std() > 10


# ------------------------------------------------------------------- Protokoll
def test_protocol_roundtrip_raw_and_jpeg():
    rng = np.random.default_rng(2)
    mouths = rng.integers(0, 255, (40, 96, 96), dtype=np.uint8)
    faces = np.full((40, 96, 96, 3), 90, dtype=np.uint8)
    seg = protocol.parse_segment(protocol.encode_segment(7, "en", mouth=mouths))
    assert seg.seg_id == 7 and seg.lang == "en" and np.array_equal(seg.clip.mouth, mouths) and seg.clip.face is None
    seg = protocol.parse_segment(protocol.encode_segment(8, "auto", mouth=mouths, face=faces, jpeg=True))
    assert seg.lang == "auto" and seg.clip.face.shape == (40, 96, 96, 3)
    assert np.abs(seg.clip.face.astype(int) - 90).max() <= 3  # JPEG-Verlust


def test_protocol_rejects_bad_messages():
    good = protocol.encode_segment(1, "de", face=np.zeros((10, 96, 96, 3), np.uint8))
    for bad in (good[:-5], good + b"x", b"LRV1" + good[4:], good.replace(b'"de"', b'"xx"')):
        with pytest.raises(protocol.ProtocolError):
            protocol.parse_segment(bad)


def test_messages_have_both_languages():
    assert set(messages.TEXTS["de"]) == set(messages.TEXTS["en"])
    err = protocol.ProtocolError("proto_frames", max=750)
    assert "750" in err.text("en") and "Frames" in str(err)


# ---------------------------------------------------------------- Aktivität
def test_activity_finds_speech_between_still_parts():
    rng = np.random.default_rng(3)
    feats: list[np.ndarray | None] = []
    for i in range(250):
        base = np.array([0.05, 0.05, 0.05, 0.4, 0.9], dtype=np.float32)
        if 75 <= i < 150:  # 3 s "Sprechen"
            base[:4] += 0.15 * abs(math.sin(i * 0.9))
        feats.append(base + rng.normal(0, 0.002, 5).astype(np.float32))
    segs = activity.detect_segments(feats)
    assert len(segs) == 1
    s = segs[0]
    assert 60 <= s.start <= 80 and 145 <= s.end <= 165


def test_activity_splits_long_segments():
    feats = [np.array([0.05 + 0.15 * abs(math.sin(i * 0.9)), 0, 0, 0, 0], dtype=np.float32) for i in range(800)]
    segs = activity.detect_segments(feats)
    assert len(segs) >= 3 and all(s.end - s.start <= activity.MAX_LEN for s in segs)


def test_pretty_text():
    assert pretty_text("I THINK I'M READY") == "I think I'm ready"
    assert pretty_text("  ") == ""


# -------------------------------------------------------------------- Video
def test_strip_audio_and_resample():
    data = make_video(seconds=2.0, fps=30, with_audio=True)
    with av.open(io.BytesIO(data)) as c:
        assert c.streams.audio, "Testvideo sollte Ton haben"
    video_only, had_audio = video.strip_audio(bytearray(data))
    assert had_audio
    with av.open(io.BytesIO(video_only)) as c:
        assert not c.streams.audio
    info = video.probe(video_only, had_audio)
    assert 1.9 <= info.duration <= 2.1
    ticks = [t for t, _ in video.iter_gray_frames(video_only, 0)]
    assert ticks == list(range(len(ticks))) and 49 <= len(ticks) <= 51


# ---------------------------------------------------------------- Sprachwahl
class FakeEngine:
    def __init__(self, name: str, detect: str = "de") -> None:
        self.name, self.state, self.detect, self.calls = name, "ready", detect, []

    def transcribe(self, frames, lang=None):
        self.calls.append((frames.ndim, lang))
        return Transcription(self.name, self.name, len(frames), 1, lang or "en")

    def detect_language(self, frames):
        return self.detect, 0.9

    def status(self):
        return {"state": self.state, "device": "cpu"}


def make_recognizer(detect: str = "de"):
    from app.config import load_settings
    from app.recognizer import Recognizer

    rec = Recognizer(load_settings())
    rec.avsr, rec.multi = FakeEngine("avsr"), FakeEngine("multi", detect)
    return rec


def test_recognizer_routes_languages():
    m = np.zeros((20, 96, 96), np.uint8)
    f = np.zeros((20, 96, 96, 3), np.uint8)
    rec = make_recognizer("de")
    assert rec.transcribe(Clip(mouth=m), "en").text == "avsr"
    assert rec.transcribe(Clip(face=f), "de").text == "multi"
    r = rec.transcribe(Clip(mouth=m, face=f), "auto")
    assert r.text == "multi" and r.lang == "de" and r.lang_confidence == 0.9
    rec = make_recognizer("en")
    r = rec.transcribe(Clip(mouth=m, face=f), "auto")
    assert r.text == "avsr" and r.lang == "en"  # Englisch liest das genauere Modell


def test_recognizer_fallbacks_and_tracks():
    from app.engine import EngineNotReady

    f = np.zeros((20, 96, 96, 3), np.uint8)
    rec = make_recognizer()
    assert rec.tracks("en") == ["mouth"] and rec.tracks("de") == ["face"] and rec.tracks("auto") == ["mouth", "face"]
    rec.avsr.state = "error"
    assert rec.tracks("en") == ["face"]
    assert rec.transcribe(Clip(face=f), "en").text == "multi"  # Englisch über MultiVSR
    rec.multi.state = "error"
    assert rec.available() == {"en": False, "de": False, "auto": False}
    with pytest.raises(EngineNotReady):
        rec.transcribe(Clip(face=f), "de")


# -------------------------------------------------------------------- Modell
@pytest.fixture(scope="module")
def engine():
    from app.config import load_settings
    from app.engine import VSREngine

    eng = VSREngine(load_settings())
    eng._load_weights = lambda model: None  # zufällige Gewichte
    eng.load()
    assert eng.state == "ready", eng.error
    return eng


@pytest.fixture(scope="module")
def multi_engine():
    from app.config import load_settings
    from app.multivsr import MultiVSREngine

    eng = MultiVSREngine(dataclasses.replace(load_settings(), multivsr_beam=2))
    eng._load_weights = lambda model, visual: None  # zufällige Gewichte
    eng.load()
    assert eng.state == "ready", eng.error
    return eng


@needs_model
def test_engine_runs_on_frontend_format(engine):
    frames = np.random.default_rng(4).integers(0, 255, (30, 96, 96), dtype=np.uint8)
    result = engine.transcribe(frames)
    assert isinstance(result.text, str) and result.frames == 30


@needs_multivsr
def test_multivsr_runs_on_face_format(multi_engine):
    from app.multivsr import EOT, WhisperText

    faces = np.random.default_rng(8).integers(0, 255, (20, 96, 96, 3), dtype=np.uint8)
    lang, conf = multi_engine.detect_language(faces)
    assert lang in ("en", "de") and 0.5 <= conf <= 1.0
    result = multi_engine.transcribe(faces, "de")
    assert isinstance(result.text, str) and result.lang == "de" and result.frames == 20
    text = WhisperText(Path(MULTIVSR, "checkpoints", "multilingual", "vocab.json"))
    assert text.decode([]) == "" and text.decode([EOT, EOT + 5]) == ""


@needs_model
@needs_face
def test_api_end_to_end(engine, monkeypatch):
    from fastapi.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect

    from app import main

    rec = make_recognizer()
    rec.avsr = engine
    rec.multi.state = "error"  # nur Englisch geladen
    monkeypatch.setattr(main, "recognizer", rec)
    client = TestClient(main.app)
    health = client.get("/api/health").json()
    assert health["model"]["state"] == "ready"
    assert health["model"]["languages"] == {"en": True, "de": False, "auto": False}

    frames = np.random.default_rng(5).integers(0, 255, (20, 96, 96), dtype=np.uint8)
    faces = np.zeros((20, 96, 96, 3), np.uint8)
    with client.websocket_connect("/ws/transcribe?ui=en") as ws:
        assert json.loads(ws.receive_text())["type"] == "hello"
        ws.send_bytes(protocol.encode_segment(1, "en", mouth=frames))
        assert json.loads(ws.receive_text()) == {"type": "processing", "id": 1}
        result = json.loads(ws.receive_text())
        assert result["type"] == "result" and result["id"] == 1 and result["lang"] == "en"
        ws.send_bytes(protocol.encode_segment(2, "de", face=faces, jpeg=True))
        assert json.loads(ws.receive_text())["type"] == "processing"
        err = json.loads(ws.receive_text())
        assert err["type"] == "error" and err["code"] == "model" and "language" in err["message"]
        ws.send_bytes(b"LRV2garbage")
        err = json.loads(ws.receive_text())
        assert err["code"] == "protocol" and err["message"] == messages.tr("en", "proto_header")

    with pytest.raises(WebSocketDisconnect):  # fremde Origin wird abgewiesen
        with client.websocket_connect("/ws/transcribe", headers={"origin": "https://evil.example"}):
            pass

    body = make_video(seconds=1.5)
    assert client.post("/api/transcribe-video?lang=de", content=body).status_code == 503
    resp = client.post("/api/transcribe-video?lang=en", content=body, headers={"content-type": "video/mp4"})
    events = [json.loads(line) for line in resp.text.splitlines() if line]
    kinds = [e["type"] for e in events]
    assert kinds[0] == "stage" and "info" in kinds
    info = next(e for e in events if e["type"] == "info")
    assert info["audio_removed"] is True
    assert events[-1]["type"] == "error" and "kein Gesicht" in events[-1]["message"]
    resp = client.post("/api/transcribe-video?lang=en&ui=en", content=body)
    assert "No face" in resp.text.splitlines()[-1]
