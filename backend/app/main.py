"""LipReader-Backend: FastAPI + Auto-AVSR.

Endpunkte
  GET  /api/health            Modellstatus
  WS   /ws/transcribe         Mund-Segmente (binär, siehe protocol.py) → Text
  POST /api/transcribe-video  Video im Request-Body → NDJSON-Fortschritt + Text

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
from .engine import EngineNotReady, VSREngine
from .pipeline import Cancelled, run_file_pipeline
from .protocol import ProtocolError, parse_segment
from .video import VideoError

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("lipreader")

settings = load_settings()
engine = VSREngine(settings)
file_jobs = threading.BoundedSemaphore(2)
WS_QUEUE = 6


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Laden im Hintergrund – /api/health antwortet sofort mit state=loading
    threading.Thread(target=engine.load, name="model-loader", daemon=True).start()
    yield


app = FastAPI(title="LipReader", lifespan=lifespan, docs_url=None, redoc_url=None)


@app.get("/api/health")
async def health() -> dict:
    return {
        "status": "ok",
        "model": engine.status(),
        "max_upload_mb": settings.max_upload_mb,
        "max_video_seconds": settings.max_video_seconds,
    }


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
    send_lock = asyncio.Lock()

    async def send(payload: dict) -> None:
        async with send_lock:
            await ws.send_text(json.dumps(payload, ensure_ascii=False))

    queue: asyncio.Queue = asyncio.Queue(maxsize=WS_QUEUE)

    async def worker() -> None:
        while True:
            seg_id, frames = await queue.get()
            try:
                await send({"type": "processing", "id": seg_id})
                result = await asyncio.to_thread(engine.transcribe, frames)
                await send(
                    {
                        "type": "result",
                        "id": seg_id,
                        "text": result.text,
                        "raw": result.raw,
                        "frames": result.frames,
                        "ms": result.inference_ms,
                    }
                )
            except EngineNotReady as exc:
                await send({"type": "error", "id": seg_id, "code": "model", "message": str(exc)})
            except (WebSocketDisconnect, RuntimeError):
                return
            except Exception:  # noqa: BLE001
                log.exception("Live-Segment %s fehlgeschlagen", seg_id)
                await send({"type": "error", "id": seg_id, "code": "internal", "message": "Interner Fehler bei der Erkennung"})
            finally:
                del frames

    task = asyncio.create_task(worker())
    try:
        await send({"type": "hello", "model": engine.status()})
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes") is not None:
                try:
                    seg_id, frames = parse_segment(msg["bytes"])
                except ProtocolError as exc:
                    await send({"type": "error", "id": None, "code": "protocol", "message": str(exc)})
                    continue
                if queue.full():
                    await send({"type": "error", "id": seg_id, "code": "busy", "message": "Server ist ausgelastet – Segment verworfen"})
                    continue
                queue.put_nowait((seg_id, frames))
            elif msg.get("text"):
                try:
                    data = json.loads(msg["text"])
                except ValueError:
                    continue
                if data.get("type") == "ping":
                    await send({"type": "pong", "model": engine.status()})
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
):
    if engine.state != "ready":
        return JSONResponse({"detail": engine.error or "Modell wird noch geladen"}, status_code=503)

    limit = settings.max_upload_mb * 1024 * 1024
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        return JSONResponse({"detail": f"Datei ist größer als {settings.max_upload_mb} MB"}, status_code=413)

    # Body direkt in den RAM lesen – kein multipart, also auch kein Spool auf die Platte
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > limit:
            data.clear()
            return JSONResponse({"detail": f"Datei ist größer als {settings.max_upload_mb} MB"}, status_code=413)
    if not data:
        return JSONResponse({"detail": "Leerer Upload"}, status_code=400)

    loop = asyncio.get_running_loop()
    events: asyncio.Queue = asyncio.Queue()
    cancelled = threading.Event()

    def emit(event: dict | None) -> None:
        loop.call_soon_threadsafe(events.put_nowait, event)

    def work() -> None:
        try:
            if not file_jobs.acquire(blocking=False):
                emit({"type": "stage", "stage": "queued"})
                file_jobs.acquire()
            try:
                run_file_pipeline(data, engine, settings, emit, cancelled.is_set, sensitivity, mode)
            finally:
                file_jobs.release()
        except Cancelled:
            log.info("Datei-Job abgebrochen")
        except (VideoError, EngineNotReady) as exc:
            emit({"type": "error", "message": str(exc)})
        except Exception:  # noqa: BLE001
            log.exception("Datei-Job fehlgeschlagen")
            emit({"type": "error", "message": "Interner Fehler bei der Verarbeitung"})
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
