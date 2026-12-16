# LipReader

Web-App, die über die Webcam dein Gesicht erkennt, die Lippenbewegungen abliest und das Gesprochene als Text anzeigt – **nur aus dem Bild, ohne Audio**. Erkannt wird Englisch mit dem vortrainierten [Auto-AVSR](https://github.com/mpc001/auto_avsr)-Modell (LRS3).

> **Einwilligung:** Filme nur dein eigenes Gesicht oder Personen, die ausdrücklich zugestimmt haben.

## Funktionen

- **Live-Modus:** Kamerabild mit Gesichts-Box und markierter Mundregion, Status *Bereit / Liest ab / Verarbeitet*. Segmente starten automatisch, sobald sich der Mund bewegt, und enden nach 1 s Stillstand; zusätzlich gibt es einen Start/Stopp-Button.
- **Transkript:** erkannte Sätze mit Zeitstempel, neuester oben, Kopieren und Download als `.txt`.
- **Datei-Modus:** MP4 hochladen und komplett transkribieren, mit Fortschrittsanzeige (Upload → Gesicht verfolgen → Lippen lesen).
- **Fehlerzustände:** Kamera verweigert/fehlt/belegt, kein Gesicht, mehrere Gesichter (das größte wird genommen), zu dunkel, Server nicht erreichbar, Modell fehlt.

## Datenschutz

| Was | Wie |
| --- | --- |
| Mikrofon | wird nie angefragt (`getUserMedia({ audio: false })`, `Permissions-Policy: microphone=()`) |
| Live-Bild | Gesichtserkennung läuft im Browser; an den Server gehen nur **96 × 96 px Mund-Ausschnitte in Graustufen** |
| Datei-Upload | Server packt zuerst nur den Videostream um und verwirft die Tonspur, bevor irgendetwas dekodiert wird |
| Speicherung | keine: Upload wird direkt in den RAM gelesen (kein multipart-Spooling), Container läuft `read_only` mit `/tmp` als tmpfs |
| Drittanbieter | keine: MediaPipe-WASM und Gesichtsmodell werden von der eigenen Domain ausgeliefert |

## Architektur

```
Browser (Vite + TypeScript)                              Server (FastAPI + PyTorch)
┌──────────────────────────────────────────┐             ┌─────────────────────────────────────┐
│ getUserMedia (nur Video)                 │             │ /ws/transcribe                      │
│ MediaPipe FaceLandmarker (WASM/GPU)      │   Segment   │   Binärformat → (T,96,96) uint8     │
│ Ausrichtung + 96×96-Crop (OffscreenCanvas│ ──────────► │   CenterCrop 88, Normalize          │
│   Graustufen, 25 fps)                    │  WebSocket  │   Auto-AVSR Conformer + Beam Search │
│ Sprachaktivität: Bewegung → Segment      │ ◄────────── │   → Text                            │
│ Overlay per requestAnimationFrame        │    JSON     │                                     │
└──────────────────────────────────────────┘             │ /api/transcribe-video               │
                                                         │   Ton entfernen → 25 fps → Gesicht  │
            Caddy (HTTPS, Reverse Proxy)                 │   → Crop → Segmente → Text (NDJSON) │
                                                         └─────────────────────────────────────┘
```

Der Mund-Ausschnitt entspricht der Vorverarbeitung von Auto-AVSR: Ähnlichkeitstransformation von rechtem Auge, linkem Auge, Nasenunterkante und Mundmitte auf das mittlere Gesicht (`20words_mean_face.npy`, 256 × 256), dann 96 × 96 px um die Mundmitte. Browser (`frontend/src/lib/mouth.ts`) und Server (`backend/app/mouth.py`) nutzen dieselben Konstanten.

```
LipReader/
├── backend/            FastAPI-App, Dockerfile, Tests
│   └── app/            engine (Modell) · mouth (Crop) · activity (Segmente) · video (RAM-Dekodierung) · pipeline · protocol · main
├── frontend/           Vite-App, Caddyfile, Dockerfile
│   ├── src/            main · live · file · lib/ (camera, landmarker, mouth, segmenter, socket, overlay, transcript, upload)
│   └── scripts/        prepare-assets (MediaPipe lokal) · make-og-image (Vorschaubild)
├── models/             hier liegt der Checkpoint (nicht im Repo)
├── space/              Dockerfile + README für den Hugging Face Space (ein Container)
├── scripts/            download-weights.sh / .ps1 · deploy_space.py
├── .github/workflows/  CI (Tests, Build) · Deploy auf Hugging Face
├── docker-compose.yml
└── docker-compose.gpu.yml
```

## Modellgewichte herunterladen

Die Checkpoints liegen im [Model Zoo von Auto-AVSR](https://github.com/mpc001/auto_avsr#model-zoo) auf Google Drive. Für LipReader braucht es einen **VSR**-Checkpoint (visual speech recognition):

| Datei | Trainingsdaten | WER auf LRS3 | MD5 beginnt mit |
| --- | --- | --- | --- |
| `vsr_trlrs2lrs3vox2avsp_base.pth` (Standard) | 3291 h | 20,3 % | `49f77` |
| `vsr_trlrs3vox2_base.pth` | 1759 h | 24,6 % | `774a6` |
| `vsr_trlrs3_base.pth` | 438 h | 36,0 % | `c00a7` |

Automatisch (installiert bei Bedarf [`gdown`](https://github.com/wkentaro/gdown) und prüft die MD5):

```sh
./scripts/download-weights.sh
```

```powershell
.\scripts\download-weights.ps1
```

Oder manuell über den Link im Model Zoo herunterladen und nach `models/` legen. Bei einer anderen Datei `LIPREADER_CHECKPOINT_FILE` in `.env` anpassen.

> Der Code von Auto-AVSR steht unter Apache 2.0. Für die vortrainierten Gewichte gelten laut Projekt eigene Bedingungen, die sich aus den Trainingsdatensätzen (u. a. LRS3) ableiten – vor einem öffentlichen oder kommerziellen Einsatz prüfen.

## Online stellen: Hugging Face Space (kostenlos)

Der Code liegt auf GitHub, laufen tut die Seite als [Docker Space](https://huggingface.co/docs/hub/spaces-sdks-docker) auf Hugging Face: ein Container mit Frontend und Backend, HTTPS inklusive, kostenlose CPU (2 Kerne, 16 GB RAM). Die Modellgewichte lädt der Space beim Build selbst aus dem Auto-AVSR Model Zoo – sie liegen weder im GitHub- noch im Space-Repo.

Einmalig:

1. Konto auf [huggingface.co](https://huggingface.co/join) anlegen und unter *Settings → Access Tokens* einen Token mit **Write**-Recht erstellen.
2. Lokal anmelden (der Token wird nur lokal gespeichert):
   ```sh
   uvx --from huggingface_hub hf auth login
   ```
3. Space anlegen und hochladen:
   ```sh
   uv run --with "huggingface_hub>=0.34" python scripts/deploy_space.py
   ```
   Der Build dauert beim ersten Mal 10–20 Minuten; danach ist die Seite unter `https://<nutzer>-lipreader.hf.space` erreichbar.

Automatisch bei jedem Push auf `main` (`.github/workflows/deploy-space.yml`): den Token als Repository-Secret hinterlegen – `gh secret set HF_TOKEN` fragt ihn verdeckt ab.

Gut zu wissen: Kostenlose Spaces schlafen nach rund 48 Stunden ohne Besuch ein und brauchen beim nächsten Aufruf ein bis zwei Minuten zum Aufwachen. Auf der CPU dauert ein Satz einige Sekunden; mit GPU-Hardware (kostenpflichtig, in den Space-Einstellungen) wird der Live-Modus flüssig. Upload-Grenzen im Space: 100 MB, 5 Minuten. Die Kamera funktioniert am zuverlässigsten direkt unter der `*.hf.space`-Adresse.

## Deployment mit Docker (eigener Server)

Voraussetzung: Docker mit Compose v2, Checkpoint in `models/`.

```sh
cp .env.example .env          # SITE_ADDRESS setzen
docker compose up -d --build
```

Danach läuft die Seite unter `https://<SITE_ADDRESS>`.

- **Lokal (`SITE_ADDRESS=localhost`):** Caddy erzeugt ein Zertifikat seiner eigenen CA. Die Browser-Warnung einmal bestätigen – oder der CA vertrauen: `docker compose exec frontend caddy trust` bzw. das Root-Zertifikat aus dem Volume `caddy_data` (`/data/caddy/pki/authorities/local/root.crt`) im System importieren.
- **Im LAN, z. B. fürs Handy (`SITE_ADDRESS=192.168.1.20`):** wie lokal, die Warnung auf dem Gerät bestätigen. `getUserMedia` verlangt HTTPS, deshalb geht es ohne Zertifikat nicht.
- **Öffentlich (`SITE_ADDRESS=lipreader.example.com`):** DNS-Eintrag auf den Server zeigen lassen, Ports 80 und 443 freigeben – Caddy holt automatisch ein Let's-Encrypt-Zertifikat und erneuert es.

**GPU (NVIDIA):** NVIDIA-Treiber und [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/) installieren, dann

```sh
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
```

Das Backend nimmt CUDA automatisch, wenn verfügbar (`LIPREADER_DEVICE=auto`), sonst CPU. Ob das Modell geladen ist und auf welchem Gerät, zeigt die Kopfzeile der Seite bzw. `GET /api/health`.

Logs und Neustart:

```sh
docker compose logs -f backend
docker compose restart backend      # z. B. nach Austausch des Checkpoints
```

## Lokale Entwicklung

**Backend** (Python 3.10):

```sh
git clone https://github.com/mpc001/auto_avsr ../auto_avsr
cd backend
python -m venv .venv && . .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install torch==2.4.1 torchvision==0.19.1 torchaudio==2.4.1 --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt
curl -L -o ../models/face_landmarker.task https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task

export LIPREADER_AUTO_AVSR_DIR=../../auto_avsr
export LIPREADER_CHECKPOINT=../models/vsr_trlrs2lrs3vox2avsp_base.pth
export LIPREADER_FACE_MODEL=../models/face_landmarker.task
uvicorn app.main:app --reload --port 8000
```

Für CUDA statt `.../whl/cpu` z. B. `.../whl/cu121` verwenden.

**Frontend** (Node 20.19+):

```sh
cd frontend
npm install
npm run dev        # http://localhost:5173, leitet /api und /ws an localhost:8000 weiter
```

`npm run dev`/`npm run build` kopieren vorher die MediaPipe-WASM-Dateien nach `public/mediapipe/` und laden `face_landmarker.task` nach `public/models/`. Auf `localhost` funktioniert die Kamera auch ohne HTTPS.

**Tests** (laufen mit zufälligen Gewichten, prüfen Ausrichtung, Protokoll, Segmentierung, Ton-Entfernung, WebSocket und Upload):

```sh
cd backend
pip install pytest httpx
LIPREADER_AUTO_AVSR_DIR=../../auto_avsr LIPREADER_FACE_MODEL=../models/face_landmarker.task python -m pytest tests -q
```

**Vorschaubild** neu erzeugen (1200 × 630, `public/og-image.png`): `npm run og-image`.

## Konfiguration (Backend)

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `LIPREADER_CHECKPOINT` | `/weights/vsr_trlrs2lrs3vox2avsp_base.pth` | VSR-Checkpoint |
| `LIPREADER_AUTO_AVSR_DIR` | `/opt/auto_avsr` | Checkout von auto_avsr (im Image gepinnt) |
| `LIPREADER_FACE_MODEL` | `/opt/models/face_landmarker.task` | MediaPipe-Modell für den Datei-Modus |
| `LIPREADER_DEVICE` | `auto` | `auto`, `cpu`, `cuda`, `cuda:1` … |
| `LIPREADER_BEAM_SIZE` | `0` (auto: 40 GPU / 12 CPU) | Beam-Breite der Dekodierung |
| `LIPREADER_TORCH_THREADS` | `0` (PyTorch-Standard) | CPU-Threads |
| `LIPREADER_MAX_UPLOAD_MB` | `200` | maximale Upload-Größe |
| `LIPREADER_MAX_VIDEO_SECONDS` | `600` | maximale Videolänge |
| `LIPREADER_ALLOWED_ORIGINS` | leer | zusätzliche erlaubte Origins für den WebSocket (Same-Origin ist immer erlaubt) |
| `LIPREADER_STATIC_DIR` | leer | gebaute Seite selbst ausliefern (Ein-Container-Betrieb, z. B. Space) |

Im Frontend: `VITE_PUBLIC_URL` (absolute Adresse für `og:image`/`og:url`, im Docker-Build aus `SITE_ADDRESS`), optional `VITE_WS_URL`.

## Schnittstellen

**`GET /api/health`** → `{ "model": { "state": "ready|loading|error", "device": "cuda|cpu", … }, "max_upload_mb": 200, … }`

**`WS /ws/transcribe`** – pro Segment eine binäre Nachricht (little-endian):

| Offset | Typ | Inhalt |
| --- | --- | --- |
| 0 | 4 Byte | `LRV1` |
| 4 | uint32 | Segment-ID |
| 8 / 10 | uint16 | Breite / Höhe (96) |
| 12 | uint16 | fps (25) |
| 14 | uint16 | reserviert |
| 16 | uint32 | Anzahl Frames T |
| 20 | T · 9216 Byte | Graustufen-Pixel |

Antworten (JSON): `hello`, `processing {id}`, `result {id, text, raw, frames, ms}`, `error {id, code, message}`; `{"type":"ping"}` → `pong`.

**`POST /api/transcribe-video?sensitivity=5&mode=activity|full`** – Video als Request-Body (`Content-Type: video/mp4`). Antwort ist NDJSON:

```
{"type":"stage","stage":"prepare"}
{"type":"info","duration":12.4,"frames":310,"rotation":0,"audio_removed":true,…}
{"type":"progress","stage":"faces","done":120,"total":310}
{"type":"segments","count":2,"ranges":[[0.4,4.1],[5.0,9.8]]}
{"type":"segment","index":0,"start":0.4,"end":4.1,"text":"How are you today","raw":"HOW ARE YOU TODAY","ms":830}
{"type":"progress","stage":"read","done":1,"total":2}
{"type":"done","segments":2,"elapsed":14.2}
```

```sh
curl -k -N -X POST --data-binary @video.mp4 -H "Content-Type: video/mp4" https://localhost/api/transcribe-video
```

## Design-Regeln

Umgesetzt in `frontend/src/styles.css`:

1. **Raster:** 12 Spalten; Inhalte liegen auf drei Kanten (links, Split Haupt/Transkript, rechts) plus einheitlichem Innenabstand `--pad`.
2. **Meta-Tags:** `title`, `description`, `theme-color`, Open Graph und Twitter Card, `og:image` 1200 × 630 (`frontend/public/og-image.png`).
3. **≥ 24 fps:** Overlay und Bewegungsbalken laufen in einer `requestAnimationFrame`-Schleife und bewegen sich nur über `transform`/`opacity`; die Erkennungsrate steht live neben den Reglern (unter 24 fps gelb).
4. **Farben:** OKLCH-Familien mit festem Farbton (Neutral/Info 260, Akzent 165, Warnung 80, Fehler 25); Abstufungen ändern nur Helligkeit und Sättigung.
5. **Buttons:** `white-space: nowrap`, kurze Texte, feste Mindestbreite bei wechselnden Beschriftungen.
6. **Verläufe:** keine.

## Grenzen

- Lippenlesen ist grundsätzlich mehrdeutig: Selbst unter Idealbedingungen liegt die Wortfehlerrate des besten Modells bei rund 20 %. Frontales Gesicht, gutes Licht und deutliche Artikulation helfen.
- Das Modell kennt nur **Englisch** und wurde auf TED/TEDx-Videos trainiert.
- Auf der CPU dauert ein Satz je nach Rechner ein bis mehrere Sekunden; eine GPU macht den Live-Modus deutlich flüssiger.
- Die Schwellen der Sprachaktivität sind Startwerte – mit dem Regler *Empfindlichkeit* lassen sie sich anpassen (die Markierung im Balken zeigt die Startschwelle).
