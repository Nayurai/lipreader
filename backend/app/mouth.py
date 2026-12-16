"""Mund-Ausschnitt wie in auto_avsr – mit MediaPipe-FaceLandmarker statt FaceDetection.

auto_avsr richtet jedes Bild per Ähnlichkeitstransformation an einem mittleren
Gesicht (20words_mean_face.npy, 256×256) aus und schneidet 96×96 px um die Mundmitte.
Als stabile Punkte dienen: rechtes Auge, linkes Auge, Nasenunterkante, Mundmitte.

Die gleichen Konstanten und die gleiche Mathematik stecken in
frontend/src/lib/mouth.ts – bei Änderungen beide Seiten anpassen.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

CROP = 96
HALF = CROP // 2
ALIGNED = 256

# Mittelwerte aus auto_avsr/preparation/detectors/mediapipe/20words_mean_face.npy:
# reference[36:42], reference[42:48], reference[31:36], reference[48:68]
REFERENCE = np.array(
    [
        [102.073943, 94.272304],  # rechtes Auge (Bild links)
        [156.361305, 93.578156],  # linkes Auge
        [129.003738, 135.903430],  # Nasenunterkante
        [129.313373, 157.822996],  # Mundmitte
    ],
    dtype=np.float64,
)

# FaceMesh-Indizes (478er Topologie), passend zu den iBUG-68-Gruppen oben
RIGHT_EYE = [33, 160, 158, 133, 153, 144]
LEFT_EYE = [362, 385, 387, 263, 373, 380]
NOSE_BOTTOM = [98, 97, 2, 326, 327]
MOUTH = [61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91, 78, 81, 13, 311, 308, 402, 14, 178]

# Merkmale für die visuelle Sprachaktivität: Lippenabstände relativ zum Augenabstand
FEATURE_PAIRS = [(13, 14), (82, 87), (312, 317), (0, 17), (61, 291)]


def stable_points(lm: np.ndarray) -> np.ndarray:
    """lm: (478, 2) Pixelkoordinaten → (4, 2)."""
    return np.stack(
        [
            lm[RIGHT_EYE].mean(axis=0),
            lm[LEFT_EYE].mean(axis=0),
            lm[NOSE_BOTTOM].mean(axis=0),
            lm[MOUTH].mean(axis=0),
        ]
    )


def mouth_features(lm: np.ndarray) -> np.ndarray:
    iod = np.linalg.norm(lm[RIGHT_EYE].mean(axis=0) - lm[LEFT_EYE].mean(axis=0))
    iod = max(float(iod), 1e-6)
    return np.array([np.linalg.norm(lm[a] - lm[b]) / iod for a, b in FEATURE_PAIRS], dtype=np.float32)


def similarity(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """Least-Squares-Ähnlichkeitstransformation (Skalierung, Rotation, Verschiebung) src → dst.

    Liefert eine 2×3-Matrix [[a, -b, tx], [b, a, ty]].
    """
    sc, dc = src.mean(axis=0), dst.mean(axis=0)
    s, d = src - sc, dst - dc
    denom = float((s**2).sum()) or 1e-9
    a = float((s[:, 0] * d[:, 0] + s[:, 1] * d[:, 1]).sum()) / denom
    b = float((s[:, 0] * d[:, 1] - s[:, 1] * d[:, 0]).sum()) / denom
    tx = dc[0] - (a * sc[0] - b * sc[1])
    ty = dc[1] - (b * sc[0] + a * sc[1])
    return np.array([[a, -b, tx], [b, a, ty]], dtype=np.float64)


def crop_matrix(points: np.ndarray) -> np.ndarray:
    """2×3-Matrix, die Bildkoordinaten direkt in den 96×96-Mundausschnitt abbildet."""
    m = similarity(points, REFERENCE)
    mouth = m[:, :2] @ points[3] + m[:, 2]
    cx = float(np.clip(mouth[0], HALF, ALIGNED - HALF))
    cy = float(np.clip(mouth[1], HALF, ALIGNED - HALF))
    m = m.copy()
    m[0, 2] -= cx - HALF
    m[1, 2] -= cy - HALF
    return m


def crop_mouth(gray: np.ndarray, points: np.ndarray) -> np.ndarray:
    return cv2.warpAffine(
        gray,
        crop_matrix(points),
        (CROP, CROP),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=0,
    )


def smooth_points(track: list[np.ndarray | None], window_margin: int = 12) -> list[np.ndarray | None]:
    """Zentrierte Glättung wie auto_avsr VideoProcess.crop_patch (±window_margin/2 Frames).

    Lücken bis 12 Frames werden vorher linear interpoliert; längere bleiben None.
    """
    pts = interpolate_gaps(track, max_gap=12)
    out: list[np.ndarray | None] = [None] * len(pts)
    half = window_margin // 2
    n = len(pts)
    for i, p in enumerate(pts):
        if p is None:
            continue
        lo, hi = i, i
        while lo - 1 >= 0 and i - (lo - 1) <= half and pts[lo - 1] is not None:
            lo -= 1
        while hi + 1 < n and (hi + 1) - i <= half and pts[hi + 1] is not None:
            hi += 1
        m = min(i - lo, hi - i)  # symmetrisches Fenster wie im Original
        win = np.mean([pts[j] for j in range(i - m, i + m + 1)], axis=0)
        win += p.mean(axis=0) - win.mean(axis=0)
        out[i] = win
    return out


def interpolate_gaps(track: list[np.ndarray | None], max_gap: int) -> list[np.ndarray | None]:
    pts = list(track)
    last = None
    for i, p in enumerate(pts):
        if p is None:
            continue
        if last is not None and 1 < i - last <= max_gap + 1:
            a, b = pts[last], p
            for k in range(1, i - last):
                pts[last + k] = a + (b - a) * (k / (i - last))
        last = i
    return pts


@dataclass
class FaceObservation:
    points: np.ndarray  # (4, 2) stabile Punkte in Pixeln
    features: np.ndarray  # (5,) Lippenmerkmale
    faces: int  # Anzahl erkannter Gesichter


class FaceTracker:
    """MediaPipe-FaceLandmarker (VIDEO-Modus) – nimmt bei mehreren Gesichtern das größte."""

    def __init__(self, model_path: str, video_mode: bool = True) -> None:
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions, vision

        self._mp = mp
        self.video_mode = video_mode
        options = vision.FaceLandmarkerOptions(
            base_options=BaseOptions(model_asset_path=model_path),
            running_mode=vision.RunningMode.VIDEO if video_mode else vision.RunningMode.IMAGE,
            num_faces=3,
            min_face_detection_confidence=0.5,
            min_face_presence_confidence=0.5,
            min_tracking_confidence=0.5,
        )
        self._landmarker = vision.FaceLandmarker.create_from_options(options)

    def close(self) -> None:
        self._landmarker.close()

    def __enter__(self) -> "FaceTracker":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def observe(self, rgb: np.ndarray, full_size: tuple[int, int], timestamp_ms: int = 0) -> FaceObservation | None:
        """rgb: (evtl. verkleinertes) Bild für die Erkennung; full_size: (Breite, Höhe) des Originals."""
        image = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))
        if self.video_mode:
            result = self._landmarker.detect_for_video(image, timestamp_ms)
        else:
            result = self._landmarker.detect(image)
        faces = result.face_landmarks or []
        if not faces:
            return None
        w, h = full_size
        best, best_area = None, -1.0
        for face in faces:
            lm = np.array([(p.x * w, p.y * h) for p in face], dtype=np.float64)
            span = lm.max(axis=0) - lm.min(axis=0)
            area = float(span[0] * span[1])
            if area > best_area:
                best, best_area = lm, area
        return FaceObservation(stable_points(best), mouth_features(best), len(faces))
