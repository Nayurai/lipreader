# LipReader als Hugging Face Docker Space: Frontend + Backend in einem Container.
# HTTPS stellt Hugging Face bereit. Dieses Dockerfile liegt im Space-Repo im Wurzelordner;
# scripts/deploy_space.py kopiert es zusammen mit backend/ und frontend/ dorthin.

# ---------------------------------------------------------------- Frontend bauen
FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# frontend/.env.production (vom Deploy-Skript) setzt VITE_PUBLIC_URL auf die Space-Adresse
RUN npm run build

# ---------------------------------------------------------------- Backend
FROM python:3.10-slim

ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
ARG AUTO_AVSR_COMMIT=182b62837773ab01052d4ac21ef1d2203ea7d267
ARG FACE_LANDMARKER_URL=https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
# Checkpoint aus dem Auto-AVSR Model Zoo (Google Drive), WER 20,3 % auf LRS3
ARG CHECKPOINT=vsr_trlrs2lrs3vox2avsp_base.pth
ARG CHECKPOINT_DRIVE_ID=1r1kx7l9sWnDOCnaFHIGvOtzuhFyFA88_
ARG CHECKPOINT_MD5=49f77

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

RUN git init -q /opt/auto_avsr \
 && git -C /opt/auto_avsr remote add origin https://github.com/mpc001/auto_avsr.git \
 && git -C /opt/auto_avsr fetch -q --depth 1 origin "${AUTO_AVSR_COMMIT}" \
 && git -C /opt/auto_avsr checkout -q FETCH_HEAD \
 && rm -rf /opt/auto_avsr/.git /opt/auto_avsr/doc /opt/auto_avsr/tutorials

RUN mkdir -p /opt/models && curl -fsSL -o /opt/models/face_landmarker.task "${FACE_LANDMARKER_URL}"

RUN pip install torch==2.4.1 torchvision==0.19.1 torchaudio==2.4.1 --index-url "${TORCH_INDEX_URL}"

WORKDIR /app
COPY backend/requirements.txt .
RUN pip install -r requirements.txt gdown==5.2.0

# Gewichte beim Build laden (nicht im Repo, ~1 GB) und per MD5 prüfen
RUN mkdir -p /weights \
 && gdown "https://drive.google.com/uc?id=${CHECKPOINT_DRIVE_ID}" -O "/weights/${CHECKPOINT}" \
 && python -c "import hashlib,sys; h=hashlib.md5(); f=open(sys.argv[1],'rb'); [h.update(c) for c in iter(lambda: f.read(1<<20), b'')]; d=h.hexdigest(); print('MD5', d); sys.exit(0 if d.startswith(sys.argv[2]) else 1)" "/weights/${CHECKPOINT}" "${CHECKPOINT_MD5}"

COPY backend/app ./app
COPY --from=web /web/dist ./static

# Hugging Face startet Container mit UID 1000
RUN useradd --create-home --uid 1000 user
USER user

ENV HOME=/home/user \
    LIPREADER_AUTO_AVSR_DIR=/opt/auto_avsr \
    LIPREADER_FACE_MODEL=/opt/models/face_landmarker.task \
    LIPREADER_CHECKPOINT=/weights/${CHECKPOINT} \
    LIPREADER_STATIC_DIR=/app/static \
    LIPREADER_MAX_UPLOAD_MB=100 \
    LIPREADER_MAX_VIDEO_SECONDS=300

EXPOSE 7860
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860", "--proxy-headers", "--forwarded-allow-ips", "*", "--ws-max-size", "16777216"]
