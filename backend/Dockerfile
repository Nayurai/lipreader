# LipReader-Backend: Python 3.10, FastAPI, PyTorch, Auto-AVSR
#
# Standard ist ein schlankes CPU-Image. Für NVIDIA-GPUs:
#   docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
# (setzt TORCH_INDEX_URL auf die CUDA-Wheels)

FROM python:3.10-slim

ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
# Auto-AVSR fest auf einen geprüften Commit pinnen
ARG AUTO_AVSR_COMMIT=182b62837773ab01052d4ac21ef1d2203ea7d267
ARG FACE_LANDMARKER_URL=https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# libgl1/libglib2.0-0: OpenCV (von MediaPipe), git/curl nur für den Build
RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

RUN git init -q /opt/auto_avsr \
 && git -C /opt/auto_avsr remote add origin https://github.com/mpc001/auto_avsr.git \
 && git -C /opt/auto_avsr fetch -q --depth 1 origin "${AUTO_AVSR_COMMIT}" \
 && git -C /opt/auto_avsr checkout -q FETCH_HEAD \
 && rm -rf /opt/auto_avsr/.git /opt/auto_avsr/doc /opt/auto_avsr/tutorials

RUN mkdir -p /opt/models \
 && curl -fsSL -o /opt/models/face_landmarker.task "${FACE_LANDMARKER_URL}"

RUN pip install torch==2.4.1 torchvision==0.19.1 torchaudio==2.4.1 --index-url "${TORCH_INDEX_URL}"

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY app ./app

RUN useradd --system --uid 10001 --home-dir /tmp lipreader
USER lipreader

ENV LIPREADER_AUTO_AVSR_DIR=/opt/auto_avsr \
    LIPREADER_FACE_MODEL=/opt/models/face_landmarker.task \
    LIPREADER_CHECKPOINT=/weights/vsr_trlrs2lrs3vox2avsp_base.pth \
    HOME=/tmp

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4).status == 200 else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*", "--ws-max-size", "16777216"]
