#!/usr/bin/env sh
# Lädt die Modellgewichte nach ./models
#   Englisch: Auto-AVSR-Checkpoint (LRS3), https://github.com/mpc001/auto_avsr
#   Deutsch:  MultiVSR (VGG Oxford),      https://github.com/Sindhu-Hegde/multivsr
#
#   ./scripts/download-weights.sh          # beide (~5,5 GB Download)
#   ./scripts/download-weights.sh en       # nur Englisch (~1 GB)
#   ./scripts/download-weights.sh de       # nur Deutsch (~4,5 GB)
set -eu

WHAT="${1:-all}"
DIR="$(cd "$(dirname "$0")/.." && pwd)/models"
mkdir -p "$DIR/multivsr"

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# fetch <Datei> <SHA256> <URL> [Ersatz-Befehl]
fetch() {
  out="$1"; want="$2"; url="$3"
  if [ -f "$out" ] && [ "$(sha256 "$out")" = "$want" ]; then
    echo "Schon vorhanden: $out"; return 0
  fi
  echo "Lade $(basename "$out") …"
  curl -fL --retry 3 -o "$out" "$url" || { [ -n "${4:-}" ] && sh -c "$4"; }
  got="$(sha256 "$out")"
  if [ "$got" != "$want" ]; then
    echo "SHA256 passt nicht für $out ($got). Datei löschen und erneut versuchen." >&2; exit 1
  fi
  echo "OK: $out"
}

if [ "$WHAT" = all ] || [ "$WHAT" = en ]; then
  # Google Drive (Original) sperrt oft – daher zuerst ein fest gepinnter Hugging-Face-Spiegel
  fetch "$DIR/vsr_trlrs2lrs3vox2avsp_base.pth" \
    fbf7cd70ff1c0e694b3030fb779dbb4570f04e4b841d62f9296c229e94878ddb \
    https://huggingface.co/PLB/vsr_trlrs2lrs3vox2avsp_base/resolve/0f7944cb1040470642a3401b58aac4e4f68e0bda/vsr_trlrs2lrs3vox2avsp_base.pth \
    "python3 -m pip install --user --quiet gdown && python3 -m gdown 'https://drive.google.com/uc?id=1r1kx7l9sWnDOCnaFHIGvOtzuhFyFA88_' -O '$DIR/vsr_trlrs2lrs3vox2avsp_base.pth'"
fi

if [ "$WHAT" = all ] || [ "$WHAT" = de ]; then
  fetch "$DIR/multivsr/model.pth" \
    cd89f095cb3c653bacea5d18155b2235d78f9c36bd001db7aef60cca2a0cbf2c \
    https://www.robots.ox.ac.uk/~vgg/research/multivsr/model.pth
  fetch "$DIR/multivsr/feature_extractor.pth" \
    3c822d0ec5a6d3f9abd9f2aac86eb73ec6af0eb8795bc7438ec205013a97125c \
    https://www.robots.ox.ac.uk/~vgg/research/vtp-for-lip-reading/checkpoints/extended_train_data/feature_extractor.pth
  echo "Tipp: auf ~0,6 GB verschlanken (spart RAM und Platz), siehe README → Modellgewichte."
fi
