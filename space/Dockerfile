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
ARG MULTIVSR_COMMIT=af28d8c4b687ee7e41942732eb240e0cdfff3ccd
ARG FACE_LANDMARKER_URL=https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task

# Englisch: Auto-AVSR-Checkpoint (WER 20,3 % auf LRS3). Google Drive sperrt oft wegen zu vieler
# Downloads, daher zuerst ein fest gepinnter Hugging-Face-Spiegel; SHA256 prüft beide Wege.
ARG CHECKPOINT=vsr_trlrs2lrs3vox2avsp_base.pth
ARG CHECKPOINT_URL=https://huggingface.co/PLB/vsr_trlrs2lrs3vox2avsp_base/resolve/0f7944cb1040470642a3401b58aac4e4f68e0bda/vsr_trlrs2lrs3vox2avsp_base.pth
ARG CHECKPOINT_DRIVE_ID=1r1kx7l9sWnDOCnaFHIGvOtzuhFyFA88_
ARG CHECKPOINT_SHA256=fbf7cd70ff1c0e694b3030fb779dbb4570f04e4b841d62f9296c229e94878ddb

# Deutsch: MultiVSR (VGG Oxford). 4,5 GB Originale werden beim Build auf ~0,6 GB verschlankt.
ARG MULTIVSR_MODEL_URL=https://www.robots.ox.ac.uk/~vgg/research/multivsr/model.pth
ARG MULTIVSR_MODEL_SHA256=cd89f095cb3c653bacea5d18155b2235d78f9c36bd001db7aef60cca2a0cbf2c
ARG MULTIVSR_FEATURES_URL=https://www.robots.ox.ac.uk/~vgg/research/vtp-for-lip-reading/checkpoints/extended_train_data/feature_extractor.pth
ARG MULTIVSR_FEATURES_SHA256=3c822d0ec5a6d3f9abd9f2aac86eb73ec6af0eb8795bc7438ec205013a97125c

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

RUN git init -q /opt/auto_avsr \
 && git -C /opt/auto_avsr remote add origin https://github.com/mpc001/auto_avsr.git \
 && git -C /opt/auto_avsr fetch -q --depth 1 origin "${AUTO_AVSR_COMMIT}" \
 && git -C /opt/auto_avsr checkout -q FETCH_HEAD \
 && rm -rf /opt/auto_avsr/.git /opt/auto_avsr/doc /opt/auto_avsr/tutorials

RUN git init -q /opt/multivsr \
 && git -C /opt/multivsr remote add origin https://github.com/Sindhu-Hegde/multivsr.git \
 && git -C /opt/multivsr fetch -q --depth 1 origin "${MULTIVSR_COMMIT}" \
 && git -C /opt/multivsr checkout -q FETCH_HEAD \
 && rm -rf /opt/multivsr/.git /opt/multivsr/samples /opt/multivsr/dataset

RUN mkdir -p /opt/models && curl -fsSL -o /opt/models/face_landmarker.task "${FACE_LANDMARKER_URL}"

RUN pip install torch==2.4.1 torchvision==0.19.1 torchaudio==2.4.1 --index-url "${TORCH_INDEX_URL}"

WORKDIR /app
COPY backend/requirements.txt backend/constraints.txt ./
RUN pip install -r requirements.txt -c constraints.txt gdown==5.2.0

# Gewichte beim Build laden (nicht im Repo) und per SHA256 prüfen
RUN mkdir -p /weights \
 && (curl -fL --retry 3 -o "/weights/${CHECKPOINT}" "${CHECKPOINT_URL}" \
     || gdown "https://drive.google.com/uc?id=${CHECKPOINT_DRIVE_ID}" -O "/weights/${CHECKPOINT}") \
 && echo "${CHECKPOINT_SHA256}  /weights/${CHECKPOINT}" | sha256sum -c -

# In einem Schritt laden, prüfen, verschlanken und Originale löschen – so bleiben die 4,5 GB
# nicht in einer Image-Schicht liegen
COPY backend/app/slim_multivsr.py /opt/slim_multivsr.py
RUN mkdir -p /weights/multivsr /tmp/mv \
 && curl -fL --retry 3 -o /tmp/mv/model.pth "${MULTIVSR_MODEL_URL}" \
 && curl -fL --retry 3 -o /tmp/mv/feature_extractor.pth "${MULTIVSR_FEATURES_URL}" \
 && printf '%s  %s\n%s  %s\n' "${MULTIVSR_MODEL_SHA256}" /tmp/mv/model.pth \
      "${MULTIVSR_FEATURES_SHA256}" /tmp/mv/feature_extractor.pth | sha256sum -c - \
 && python /opt/slim_multivsr.py --model /tmp/mv/model.pth --features /tmp/mv/feature_extractor.pth \
      --out /weights/multivsr/multivsr_slim.pth \
 && rm -rf /tmp/mv

COPY backend/app ./app
COPY --from=web /web/dist ./static

# Hugging Face startet Container mit UID 1000
RUN useradd --create-home --uid 1000 user
USER user

ENV HOME=/home/user \
    LIPREADER_AUTO_AVSR_DIR=/opt/auto_avsr \
    LIPREADER_MULTIVSR_DIR=/opt/multivsr \
    LIPREADER_FACE_MODEL=/opt/models/face_landmarker.task \
    LIPREADER_CHECKPOINT=/weights/${CHECKPOINT} \
    LIPREADER_MULTIVSR_MODEL=/weights/multivsr/multivsr_slim.pth \
    LIPREADER_STATIC_DIR=/app/static \
    LIPREADER_MAX_UPLOAD_MB=100 \
    LIPREADER_MAX_VIDEO_SECONDS=300

EXPOSE 7860
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860", "--proxy-headers", "--forwarded-allow-ips", "*", "--ws-max-size", "16777216"]
