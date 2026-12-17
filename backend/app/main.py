"""LipReader-Backend: FastAPI + Auto-AVSR.

Endpunkte
  GET  /api/health                       Modell- und Sprachstatus
  WS   /ws/transcribe?ui=de|en           Segmente (binär, siehe protocol.py) → Text
  POST /api/transcribe-video?lang=…&ui=…  Video im Request-Body → NDJSON-Fortschritt + Text

Sprachen: en (Auto-AVSR), de (MultiVSR), auto (MultiVSR erkennt en/de) – siehe recognizer.py.

Videos und Frames liegen nur im Arbeitsspeicher und werden nie gespeichert.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

from fastapi import FastAPI, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, StreamingResponse

from .config import load_settings
from .engine import EngineNotReady
from .messages import TEXTS, tr, ui_lang
from .pipeline import Cancelled, run_file_pipeline
from .protocol import ProtocolError, parse_segment
from .recognizer import Recognizer
from .video import VideoError

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("lipreader")

settings = load_settings()
recognizer = Recognizer(settings)
file_jobs = threading.BoundedSemaphore(2)
WS_QUEUE = 6


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Laden im Hintergrund – /api/health antwortet sofort mit state=loading
    threading.Thread(target=recognizer.load, name="model-loader", daemon=True).start()
    yield


app = FastAPI(title="LipReader", lifespan=lifespan, docs_url=None, redoc_url=None)


@app.get("/api/health")
async def health() -> dict:
    return {
        "status": "ok",
        "model": recognizer.status(),
        "max_upload_mb": settings.max_upload_mb,
        "max_video_seconds": settings.max_video_seconds,
    }


def _not_ready_text(exc: Exception, ui: str) -> str:
    key = str(exc)
    return tr(ui, key) if key in TEXTS["de"] else key


# ---------------------------------------------------------------- WebSocket
def _origin_allowed(ws: WebSocket) -> bool:
    origin = ws.headers.get("origin")
    if not origin:  # Nicht-Browser-Clients (Skripte, Tests)
        return True
    origin = origin.rstrip("/")
    if "*" in settings.allowed_origins or origin in settings.allowed_origins:
        return True
    # Hinter Reverse Proxies (Caddy, Hugging Face) zählt auch der weitergereichte Host
    hosts = {ws.headers.get("host", ""), ws.headers.get("x-forwarded-host", "").split(",")[0].strip()}
    return urlsplit(origin).netloc in hosts - {""}


@app.websocket("/ws/transcribe")
async def ws_transcribe(ws: WebSocket) -> None:
    if not _origin_allowed(ws):
        await ws.close(code=1008)
        return
    await ws.accept()
    ui = ui_lang(ws.query_params.get("ui"))
    send_lock = asyncio.Lock()

    async def send(payload: dict) -> None:
        async with send_lock:
            await ws.send_text(json.dumps(payload, ensure_ascii=False))

    queue: asyncio.Queue = asyncio.Queue(maxsize=WS_QUEUE)

    async def worker() -> None:
        while True:
            seg = await queue.get()
            try:
                await send({"type": "processing", "id": seg.seg_id})
                result = await asyncio.to_thread(recognizer.transcribe, seg.clip, seg.lang)
                await send(
                    {
                        "type": "result",
                        "id": seg.seg_id,
                        "text": result.text,
                        "raw": result.raw,
                        "lang": result.lang,
                        "frames": result.frames,
                        "ms": result.inference_ms,
                    }
                )
            except EngineNotReady as exc:
                await send({"type": "error", "id": seg.seg_id, "code": "model", "message": _not_ready_text(exc, ui)})
            except (WebSocketDisconnect, RuntimeError):
                return
            except Exception:  # noqa: BLE001
                log.exception("Live-Segment %s fehlgeschlagen", seg.seg_id)
                await send({"type": "error", "id": seg.seg_id, "code": "internal", "message": tr(ui, "internal_live")})
            finally:
                del seg

    task = asyncio.create_task(worker())
    try:
        await send({"type": "hello", "model": recognizer.status()})
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes") is not None:
                try:
                    seg = parse_segment(msg["bytes"])
                except ProtocolError as exc:
                    await send({"type": "error", "id": None, "code": "protocol", "message": exc.text(ui)})
                    continue
                if queue.full():
                    await send({"type": "error", "id": seg.seg_id, "code": "busy", "message": tr(ui, "busy")})
                    continue
                queue.put_nowait(seg)
            elif msg.get("text"):
                try:
                    data = json.loads(msg["text"])
                except ValueError:
                    continue
                if data.get("type") == "ping":
                    await send({"type": "pong", "model": recognizer.status()})
    except WebSocketDisconnect:
        pass
    finally:
        task.cancel()


# ------------------------------------------------------------ Datei-Upload
@app.post("/api/transcribe-video")
async def transcribe_video(
    request: Request,
    sensitivity: float = Query(5, ge=1, le=10),
    mode: str = Query("activity", pattern="^(activity|full)$"),
    lang: str = Query("en", pattern="^(en|de|auto)$"),
    ui: str = Query("de"),
):
    ui = ui_lang(ui)
    if not recognizer.available()[lang]:
        key = "model_loading" if recognizer.loading else "model_missing"
        return JSONResponse({"detail": tr(ui, key)}, status_code=503)

    limit = settings.max_upload_mb * 1024 * 1024
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        return JSONResponse({"detail": tr(ui, "too_large", mb=settings.max_upload_mb)}, status_code=413)

    # Body direkt in den RAM lesen – kein multipart, also auch kein Spool auf die Platte
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > limit:
            data.clear()
            return JSONResponse({"detail": tr(ui, "too_large", mb=settings.max_upload_mb)}, status_code=413)
    if not data:
        return JSONResponse({"detail": tr(ui, "empty_upload")}, status_code=400)

    loop = asyncio.get_running_loop()
    events: asyncio.Queue = asyncio.Queue()
    cancelled = threading.Event()

    def emit(event: dict | None) -> None:
        if event and event.get("type") == "warning" and "message" not in event:
            event["message"] = tr(ui, "warn_" + event["code"])
        loop.call_soon_threadsafe(events.put_nowait, event)

    def work() -> None:
        try:
            if not file_jobs.acquire(blocking=False):
                emit({"type": "stage", "stage": "queued"})
                file_jobs.acquire()
            try:
                run_file_pipeline(data, recognizer, settings, emit, cancelled.is_set, sensitivity, mode, lang)
            finally:
                file_jobs.release()
        except Cancelled:
            log.info("Datei-Job abgebrochen")
        except VideoError as exc:
            emit({"type": "error", "message": exc.text(ui)})
        except EngineNotReady as exc:
            emit({"type": "error", "message": _not_ready_text(exc, ui)})
        except Exception:  # noqa: BLE001
            log.exception("Datei-Job fehlgeschlagen")
            emit({"type": "error", "message": tr(ui, "internal_file")})
        finally:
            data.clear()
            emit(None)

    async def stream():
        job = asyncio.create_task(asyncio.to_thread(work))
        try:
            while True:
                event = await events.get()
                if event is None:
                    break
                yield json.dumps(event, ensure_ascii=False) + "\n"
        finally:
            # Client weg oder fertig: Worker-Thread bricht beim nächsten Prüfpunkt ab
            cancelled.set()
            del job

    return StreamingResponse(
        stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


# ------------------------------------------------ Frontend (Ein-Container-Betrieb)
# Mit LIPREADER_STATIC_DIR liefert das Backend die gebaute Seite selbst aus –
# z. B. auf Hugging Face Spaces, wo es keinen Caddy davor gibt. Muss nach allen
# API-Routen stehen, weil "/" sonst alles abfängt.
class SecurityHeaders:
    HEADERS = {
        b"permissions-policy": b"camera=(self), microphone=(), geolocation=()",
        b"referrer-policy": b"no-referrer",
        b"x-content-type-options": b"nosniff",
    }

    def __init__(self, inner) -> None:
        self.inner = inner

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.inner(scope, receive, send)
            return

        async def send_with_headers(message) -> None:
            if message["type"] == "http.response.start":
                present = {k.lower() for k, _ in message.get("headers", [])}
                extra = [(k, v) for k, v in self.HEADERS.items() if k not in present]
                message["headers"] = list(message.get("headers", [])) + extra
            await send(message)

        await self.inner(scope, receive, send_with_headers)


if settings.static_dir is not None:
    from fastapi.staticfiles import StaticFiles

    if settings.static_dir.is_dir():
        app.mount("/", StaticFiles(directory=settings.static_dir, html=True), name="static")
        app.add_middleware(SecurityHeaders)
    else:
        log.warning("LIPREADER_STATIC_DIR %s existiert nicht – nur API aktiv", settings.static_dir)
