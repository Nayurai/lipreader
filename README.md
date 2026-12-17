# LipReader

Web-App, die über die Webcam dein Gesicht erkennt, die Lippenbewegungen abliest und das Gesprochene als Text anzeigt – **nur aus dem Bild, ohne Audio**. Erkannt werden **Englisch** mit dem vortrainierten [Auto-AVSR](https://github.com/mpc001/auto_avsr)-Modell (LRS3) und **Deutsch** mit [MultiVSR](https://github.com/Sindhu-Hegde/multivsr) (VGG, Universität Oxford). Die Oberfläche gibt es auf Deutsch und Englisch.

> **Einwilligung:** Filme nur dein eigenes Gesicht oder Personen, die ausdrücklich zugestimmt haben.

## Funktionen

- **Live-Modus:** Kamerabild mit Gesichts-Box und markierter Mundregion, Status *Bereit / Liest ab / Verarbeitet*. Segmente starten automatisch, sobald sich der Mund bewegt, und enden nach 1 s Stillstand; zusätzlich gibt es einen Start/Stopp-Button.
- **Sprachen:** Auswahl *Englisch*, *Deutsch* oder *Erkennen (EN/DE)* – bei *Erkennen* bestimmt MultiVSR die Sprache und Englisch geht dann an das genauere Auto-AVSR. Die Oberfläche lässt sich oben rechts zwischen DE und EN umschalten (Start: Sprache des Browsers).
- **Transkript:** erkannte Sätze mit Zeitstempel und Sprach-Kennung, neuester oben, Kopieren und Download als `.txt`.
- **Datei-Modus:** MP4 hochladen und komplett transkribieren, mit Fortschrittsanzeige (Upload → Gesicht verfolgen → Lippen lesen).
- **Fehlerzustände:** Kamera verweigert/fehlt/belegt, kein Gesicht, mehrere Gesichter (das größte wird genommen), zu dunkel, Server nicht erreichbar, Modell fehlt.

## Datenschutz

| Was | Wie |
| --- | --- |
| Mikrofon | wird nie angefragt (`getUserMedia({ audio: false })`, `Permissions-Policy: microphone=()`) |
| Live-Bild, Englisch | Gesichtserkennung läuft im Browser; an den Server gehen nur **96 × 96 px Mund-Ausschnitte in Graustufen** |
| Live-Bild, Deutsch / Erkennen | MultiVSR braucht mehr vom Gesicht: an den Server geht das **untere Gesicht, 96 × 96 px in Farbe** (JPEG). Alles oberhalb der Linie zwischen Unterlid und Nase – Augen, Stirn, Haare – malt der Browser vorher grau. Die Vorschau „An Server“ zeigt genau dieses Bild |
| Datei-Upload | Server packt zuerst nur den Videostream um und verwirft die Tonspur, bevor irgendetwas dekodiert wird |
| Speicherung | keine: Upload wird direkt in den RAM gelesen (kein multipart-Spooling), Container läuft `read_only` mit `/tmp` als tmpfs |
| Drittanbieter | keine: MediaPipe-WASM und Gesichtsmodell werden von der eigenen Domain ausgeliefert |

## Architektur

```
Browser (Vite + TypeScript)                              Server (FastAPI + PyTorch)
┌──────────────────────────────────────────┐             ┌─────────────────────────────────────┐
│ getUserMedia (nur Video)                 │             │ /ws/transcribe                      │
│ MediaPipe FaceLandmarker (WASM/GPU)      │   Segment   │   LRV2 → Mund (T,96,96) grau        │
│ 25 fps: Mund grau (EN) und/oder unteres  │ ──────────► │        und/oder Gesicht (T,96,96,3) │
│   Gesicht farbig, oben grau (DE)         │  WebSocket  │   en → Auto-AVSR (Conformer)        │
│ Sprachaktivität: Bewegung → Segment      │ ◄────────── │   de → MultiVSR (VTP + Transformer) │
│ JPEG im Web Worker, Overlay per rAF      │    JSON     │   auto → Sprache erkennen, routen   │
└──────────────────────────────────────────┘             │ /api/transcribe-video               │
                                                         │   Ton entfernen → 25 fps → Gesicht  │
            Caddy (HTTPS, Reverse Proxy)                 │   → Crops → Segmente → Text (NDJSON)│
                                                         └─────────────────────────────────────┘
```

Der Mund-Ausschnitt entspricht der Vorverarbeitung von Auto-AVSR: Ähnlichkeitstransformation von rechtem Auge, linkem Auge, Nasenunterkante und Mundmitte auf das mittlere Gesicht (`20words_mean_face.npy`, 256 × 256), dann 96 × 96 px um die Mundmitte. Der Gesichts-Ausschnitt für MultiVSR ist ein Quadrat von 2,34 × der halben Gesichtsbreite, leicht nach oben versetzt – so wie die Trainingsdaten nach Skalierung auf 160 px und Mitten-Crop auf 96 px aussehen. Browser (`frontend/src/lib/mouth.ts`, `face.ts`) und Server (`backend/app/mouth.py`) nutzen dieselben Konstanten.

```
LipReader/
├── backend/            FastAPI-App, Dockerfile, Tests
│   └── app/            recognizer (Sprach-Routing) · engine (Auto-AVSR) · multivsr · mouth (Crops) · activity · video · pipeline · protocol · messages (DE/EN) · main
├── frontend/           Vite-App, Caddyfile, Dockerfile
│   ├── src/            main · i18n · live · file · lib/ (camera, landmarker, mouth, face, segmenter, socket, jpeg.worker, overlay, transcript, upload)
│   └── scripts/        prepare-assets (MediaPipe lokal) · make-og-image (Vorschaubild)
├── models/             hier liegen die Gewichte (nicht im Repo)
├── vendor/             Code von auto_avsr und multivsr für den Betrieb auf dem eigenen PC (nicht im Repo)
├── space/              Dockerfile + README für den Hugging Face Space (ein Container)
├── scripts/            setup-local.ps1 · start-online.ps1 · download-weights.sh / .ps1 · deploy_space.py
├── online-starten.cmd  Doppelklick: auf dem eigenen PC starten und per Tunnel online stellen
├── .github/workflows/  CI (Tests, Build) · Deploy auf Hugging Face
├── docker-compose.yml
└── docker-compose.gpu.yml
```

## Modellgewichte herunterladen

| Sprache | Datei(en) | Quelle | Größe | Genauigkeit |
| --- | --- | --- | --- | --- |
| Englisch | `models/vsr_trlrs2lrs3vox2avsp_base.pth` | [Auto-AVSR Model Zoo](https://github.com/mpc001/auto_avsr#model-zoo) (Google Drive) bzw. [gepinnter Spiegel auf Hugging Face](https://huggingface.co/PLB/vsr_trlrs2lrs3vox2avsp_base) | 1,0 GB | WER 20,3 % auf LRS3 |
| Deutsch | `models/multivsr/model.pth` + `feature_extractor.pth` | [MultiVSR](https://github.com/Sindhu-Hegde/multivsr) / [VTP](https://www.robots.ox.ac.uk/~vgg/research/vtp-for-lip-reading/) (Universität Oxford) | 3,4 + 1,1 GB | WER 40,4 % (Deutsch, MultiVSR-Testset) |

Automatisch (lädt per HTTPS und prüft die SHA256; `en` oder `de` lädt nur eine Sprache):

```sh
./scripts/download-weights.sh
```

```powershell
.\scripts\download-weights.ps1
```

Google Drive sperrt den Auto-AVSR-Checkpoint oft („Too many users have viewed or downloaded this file recently“). Die Skripte nehmen deshalb zuerst einen Spiegel auf Hugging Face, der auf einen Commit festgelegt ist und dessen Datei mit dem Original übereinstimmt (MD5 beginnt mit `49f77` wie im Model Zoo); Google Drive ist nur der Ersatzweg.

**Verschlanken (empfohlen):** Die MultiVSR-Dateien enthalten Optimizer-Zustände und ein komplettes Trainingsmodell. Für die Erkennung reichen 0,6 GB:

```sh
docker compose run --rm -v ./models:/w backend python -m app.slim_multivsr \
  --model /w/multivsr/model.pth --features /w/multivsr/feature_extractor.pth --out /w/multivsr/multivsr_slim.pth
```

Danach können `model.pth` und `feature_extractor.pth` gelöscht werden. Ohne `multivsr_slim.pth` nimmt das Backend automatisch die Originale.

> **Lizenzen – bitte vor öffentlichem Einsatz lesen.** Der Code von Auto-AVSR steht unter Apache 2.0; für die vortrainierten Gewichte gelten laut Projekt eigene Bedingungen aus den Trainingsdatensätzen (u. a. LRS3, nur nicht-kommerziell). Das MultiVSR-Repository nennt **keine Lizenz**; Code und Gewichte sind als Forschungsergebnis veröffentlicht. LipReader lädt beides nur herunter und verteilt es nicht weiter – für einen kommerziellen oder großen öffentlichen Einsatz vorher die Rechteinhaber fragen.

## Online stellen vom eigenen Windows-PC (kostenlos)

LipReader läuft auf deinem Rechner – mit NVIDIA-Grafikkarte deutlich schneller als jede kostenlose Cloud – und ein [Cloudflare Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) macht es unter einer `https://….trycloudflare.com`-Adresse erreichbar, auch vom Handy aus. Kein Konto, keine Portfreigabe im Router.

Voraussetzungen: Windows 10/11, [uv](https://docs.astral.sh/uv/) (`winget install --id astral-sh.uv`), Node.js (`winget install --id OpenJS.NodeJS.LTS`), git und cloudflared (`winget install --id Cloudflare.cloudflared`).

**Doppelklick auf `online-starten.cmd`.** Beim ersten Mal richtet `scripts\setup-local.ps1` alles ein (Modell-Code nach `vendor\`, Gewichte nach `models\`, Python-Umgebung `backend\.venv` mit PyTorch für CUDA oder CPU, Frontend-Build) – das dauert je nach Leitung 10–30 Minuten. Danach startet `scripts\start-online.ps1` den Server, lädt die Modelle, öffnet den Tunnel und zeigt die Adresse an (sie liegt auch in der Zwischenablage).

```powershell
.\scripts\start-online.ps1          # wie der Doppelklick
.\scripts\start-online.ps1 -Local   # ohne Tunnel, nur http://localhost:8000
.\scripts\setup-local.ps1 -Cpu      # PyTorch ohne Grafikkarte einrichten
```

Gut zu wissen:

- Die Adresse gilt nur, solange das Fenster offen ist; bei jedem Start gibt es eine neue. Eine feste Adresse geht mit einem kostenlosen Cloudflare-Konto und eigener Domain (*Named Tunnel*).
- Wer die Adresse kennt, kann LipReader benutzen – gerechnet wird auf deinem PC. Der Server hört nur auf `127.0.0.1`, im Heimnetz ist er also nicht direkt offen.
- Uploads im Datei-Modus sind auf 100 MB begrenzt (Grenze von Cloudflare). Logs liegen in `logs\`.

## Online stellen: Hugging Face Space (PRO-Abo nötig)

> **Hinweis:** Hugging Face verlangt für Docker-Spaces inzwischen ein PRO-Abo; ohne Abo bricht `deploy_space.py` mit *402 Payment Required* ab. Kostenlos sind nur noch statische Spaces, die für LipReader nicht reichen.

Der Code liegt auf GitHub, laufen tut die Seite als [Docker Space](https://huggingface.co/docs/hub/spaces-sdks-docker) auf Hugging Face: ein Container mit Frontend und Backend, HTTPS inklusive, CPU mit 2 Kernen und 16 GB RAM. Die Modellgewichte (Englisch und Deutsch) lädt der Space beim Build selbst, prüft sie per SHA256 und verschlankt MultiVSR – sie liegen weder im GitHub- noch im Space-Repo.

Einmalig:

1. Konto auf [huggingface.co](https://huggingface.co/join) anlegen, [PRO](https://huggingface.co/pro) abschließen und unter *Settings → Access Tokens* einen Token mit **Write**-Recht erstellen.
2. Lokal anmelden (der Token wird nur lokal gespeichert):
   ```sh
   uvx --from huggingface_hub hf auth login
   ```
3. Space anlegen und hochladen:
   ```sh
   uv run --with "huggingface_hub>=0.34" python scripts/deploy_space.py
   ```
   Der Build dauert beim ersten Mal 15–30 Minuten (rund 5,5 GB Gewichte); danach ist die Seite unter `https://<nutzer>-lipreader.hf.space` erreichbar.

Automatisch bei jedem Push auf `main` (`.github/workflows/deploy-space.yml`): den Token als Repository-Secret hinterlegen – `gh secret set HF_TOKEN` fragt ihn verdeckt ab.

Gut zu wissen: Spaces auf der Basis-CPU schlafen nach rund 48 Stunden ohne Besuch ein und brauchen beim nächsten Aufruf ein bis zwei Minuten zum Aufwachen. Auf der CPU dauert ein Satz einige Sekunden (Deutsch etwas länger als Englisch); mit GPU-Hardware (kostenpflichtig, in den Space-Einstellungen) wird der Live-Modus flüssig. Upload-Grenzen im Space: 100 MB, 5 Minuten. Die Kamera funktioniert am zuverlässigsten direkt unter der `*.hf.space`-Adresse.

## Deployment mit Docker (eigener Server)

Voraussetzung: Docker mit Compose v2, Gewichte in `models/` (siehe oben). Fehlt eine Sprache, läuft die andere trotzdem; die fehlende ist in der Auswahl ausgegraut.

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
docker compose restart backend      # z. B. nach Austausch der Gewichte
```

## Lokale Entwicklung

**Backend** (Python 3.10):

```sh
git clone https://github.com/mpc001/auto_avsr ../auto_avsr
git clone https://github.com/Sindhu-Hegde/multivsr ../multivsr
cd backend
python -m venv .venv && . .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install torch==2.4.1 torchvision==0.19.1 torchaudio==2.4.1 --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt -c constraints.txt   # constraints: torch nicht aktualisieren
curl -L -o ../models/face_landmarker.task https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task

export LIPREADER_AUTO_AVSR_DIR=../../auto_avsr
export LIPREADER_MULTIVSR_DIR=../../multivsr
export LIPREADER_CHECKPOINT=../models/vsr_trlrs2lrs3vox2avsp_base.pth
export LIPREADER_MULTIVSR_MODEL=../models/multivsr/multivsr_slim.pth   # oder model.pth
export LIPREADER_MULTIVSR_FEATURES=../models/multivsr/feature_extractor.pth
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

**Tests** (laufen mit zufälligen Gewichten, prüfen Ausrichtung, Gesichts-Ausschnitt, Protokoll, Sprach-Routing, Segmentierung, Ton-Entfernung, WebSocket, Upload und DE/EN-Meldungen):

```sh
cd backend
pip install pytest httpx
LIPREADER_AUTO_AVSR_DIR=../../auto_avsr LIPREADER_MULTIVSR_DIR=../../multivsr \
  LIPREADER_FACE_MODEL=../models/face_landmarker.task python -m pytest tests -q
```

**Vorschaubild** neu erzeugen (1200 × 630, `public/og-image.png`): `npm run og-image`.

## Konfiguration (Backend)

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `LIPREADER_CHECKPOINT` | `/weights/vsr_trlrs2lrs3vox2avsp_base.pth` | Auto-AVSR-Checkpoint (Englisch) |
| `LIPREADER_AUTO_AVSR_DIR` | `/opt/auto_avsr` | Checkout von auto_avsr (im Image gepinnt) |
| `LIPREADER_MULTIVSR_MODEL` | `/weights/multivsr/multivsr_slim.pth` | MultiVSR-Gewichte (Deutsch); fehlt die Datei, wird `model.pth` daneben genommen |
| `LIPREADER_MULTIVSR_FEATURES` | `/weights/multivsr/feature_extractor.pth` | VTP-Merkmalsextraktor (nur mit den Original-Gewichten nötig) |
| `LIPREADER_MULTIVSR_DIR` | `/opt/multivsr` | Checkout von multivsr (im Image gepinnt) |
| `LIPREADER_MULTIVSR_BEAM` | `0` (auto: 20 GPU / 5 CPU) | Beam-Breite für MultiVSR |
| `LIPREADER_AUTO_LANGS` | `en,de` | Sprachen, zwischen denen *Erkennen* wählt |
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

**`GET /api/health`** → `{ "model": { "state": "ready|loading|error", "languages": {"en": true, "de": true, "auto": true}, "tracks": {"en": ["mouth"], "de": ["face"], "auto": ["mouth", "face"]}, "models": {…}, "device": "cpu" }, "max_upload_mb": 200, … }`

**`WS /ws/transcribe?ui=de|en`** – pro Segment eine binäre Nachricht: `LRV2`, uint32 Länge des Kopfs (little-endian), JSON-Kopf, dann die Bildspuren hintereinander:

```json
{"id": 7, "lang": "de", "fps": 25, "frames": 110,
 "tracks": [{"kind": "mouth", "size": 96, "channels": 1, "enc": "raw"},
            {"kind": "face", "size": 96, "channels": 3, "enc": "jpeg", "sizes": [2351, 2290, …]}]}
```

`lang` ist `en`, `de` oder `auto`; welche Spuren nötig sind, steht in `tracks` von `/api/health`. `raw` = T · 96 · 96 · channels Byte, `jpeg` = T einzelne JPEGs mit den Längen aus `sizes`. Antworten (JSON): `hello`, `processing {id}`, `result {id, text, raw, lang, frames, ms}`, `error {id, code, message}`; `{"type":"ping"}` → `pong`. `ui` wählt die Sprache der Fehlermeldungen.

**`POST /api/transcribe-video?lang=en|de|auto&ui=de|en&sensitivity=5&mode=activity|full`** – Video als Request-Body (`Content-Type: video/mp4`). Antwort ist NDJSON:

```
{"type":"stage","stage":"prepare"}
{"type":"info","duration":12.4,"frames":310,"rotation":0,"audio_removed":true,…}
{"type":"progress","stage":"faces","done":120,"total":310}
{"type":"segments","count":2,"ranges":[[0.4,4.1],[5.0,9.8]]}
{"type":"segment","index":0,"start":0.4,"end":4.1,"text":"How are you today","raw":"HOW ARE YOU TODAY","lang":"en","ms":830}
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

- Lippenlesen ist grundsätzlich mehrdeutig: Selbst unter Idealbedingungen liegt die Wortfehlerrate bei rund 20 % (Englisch) bzw. 40 % (Deutsch) – auf Deutsch ist also etwa jedes zweite bis dritte Wort falsch. Frontales Gesicht, gutes Licht und deutliche Artikulation helfen.
- Englisch wurde auf TED/TEDx-Videos trainiert, Deutsch auf YouTube-Videos (rund 650 Stunden). Andere Sprachen kennt LipReader nicht; *Erkennen* wählt nur zwischen Englisch und Deutsch.
- Auf der CPU dauert ein Satz je nach Rechner ein bis mehrere Sekunden (Deutsch etwa 3–6 s); eine GPU macht den Live-Modus deutlich flüssiger.
- Die Schwellen der Sprachaktivität sind Startwerte – mit dem Regler *Empfindlichkeit* lassen sie sich anpassen (die Markierung im Balken zeigt die Startschwelle).
