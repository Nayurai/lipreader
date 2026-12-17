"""Meldungen an die Oberfläche – auf Deutsch und Englisch.

Der Client schickt seine Oberflächensprache mit (`ui=de|en`); Fehler und Warnungen
tragen einen Schlüssel und werden erst beim Senden übersetzt.
"""

from __future__ import annotations

UI_LANGS = ("de", "en")

TEXTS: dict[str, dict[str, str]] = {
    "de": {
        "model_loading": "Modell wird noch geladen",
        "model_missing": "Für diese Sprache ist kein Modell geladen",
        "internal_live": "Interner Fehler bei der Erkennung",
        "internal_file": "Interner Fehler bei der Verarbeitung",
        "busy": "Server ist ausgelastet – Segment verworfen",
        "too_large": "Datei ist größer als {mb} MB",
        "empty_upload": "Leerer Upload",
        "bad_lang": "Unbekannte Sprache",
        "proto_short": "Nachricht zu kurz",
        "proto_format": "Unbekanntes Format",
        "proto_header": "Kopfdaten fehlerhaft",
        "proto_frames": "Segment muss 1 … {max} Frames haben",
        "proto_track": "Bildspur fehlerhaft: {track}",
        "proto_length": "Länge passt nicht zu den Kopfdaten",
        "video_unreadable": "Datei ist kein lesbares Video.",
        "video_no_stream": "Die Datei enthält keine Videospur.",
        "video_no_size": "Videoauflösung konnte nicht gelesen werden.",
        "video_too_long": "Video ist {minutes} min lang – erlaubt sind {limit} min.",
        "no_face": "In diesem Video wurde kein Gesicht gefunden.",
        "no_face_dark": "In diesem Video wurde kein Gesicht gefunden. Das Video wirkt sehr dunkel.",
        "warn_multiple_faces": "Mehrere Gesichter erkannt – gelesen wird jeweils das größte.",
        "warn_too_dark": "Das Video ist sehr dunkel – die Erkennung wird ungenauer.",
        "warn_no_speech": "Keine Lippenbewegung erkannt. Tipp: 'Nur Sprechpassagen' ausschalten.",
    },
    "en": {
        "model_loading": "Model is still loading",
        "model_missing": "No model is loaded for this language",
        "internal_live": "Internal error during recognition",
        "internal_file": "Internal error during processing",
        "busy": "Server is busy – segment dropped",
        "too_large": "File is larger than {mb} MB",
        "empty_upload": "Empty upload",
        "bad_lang": "Unknown language",
        "proto_short": "Message too short",
        "proto_format": "Unknown format",
        "proto_header": "Invalid header",
        "proto_frames": "A segment must have 1 … {max} frames",
        "proto_track": "Invalid image track: {track}",
        "proto_length": "Length does not match the header",
        "video_unreadable": "The file is not a readable video.",
        "video_no_stream": "The file contains no video track.",
        "video_no_size": "Could not read the video resolution.",
        "video_too_long": "The video is {minutes} min long – the limit is {limit} min.",
        "no_face": "No face was found in this video.",
        "no_face_dark": "No face was found in this video. It looks very dark.",
        "warn_multiple_faces": "Several faces detected – the largest one is read.",
        "warn_too_dark": "The video is very dark – recognition will be less accurate.",
        "warn_no_speech": "No lip movement detected. Tip: turn off 'Speech only'.",
    },
}


def ui_lang(value: str | None) -> str:
    value = (value or "").lower()[:2]
    return value if value in UI_LANGS else "de"


def tr(lang: str, key: str, **params) -> str:
    table = TEXTS.get(lang, TEXTS["de"])
    text = table.get(key) or TEXTS["de"].get(key) or key
    return text.format(**params) if params else text


class Localized(Exception):
    """Fehler mit Übersetzungsschlüssel. str() liefert den deutschen Text (für Logs)."""

    def __init__(self, key: str, **params) -> None:
        self.key = key
        self.params = params
        super().__init__(tr("de", key, **params))

    def text(self, lang: str) -> str:
        return tr(lang, self.key, **self.params)
