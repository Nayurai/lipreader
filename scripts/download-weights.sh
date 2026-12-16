#!/usr/bin/env sh
# Lädt einen vortrainierten Auto-AVSR-VSR-Checkpoint (LRS3, Englisch) nach ./models
# Quelle: Model Zoo in https://github.com/mpc001/auto_avsr (Google Drive)
#
#   ./scripts/download-weights.sh                   # Standard: bestes Modell (WER 20,3 %)
#   ./scripts/download-weights.sh vsr_trlrs3_base.pth
set -eu

NAME="${1:-vsr_trlrs2lrs3vox2avsp_base.pth}"
case "$NAME" in
  vsr_trlrs2lrs3vox2avsp_base.pth) ID=1r1kx7l9sWnDOCnaFHIGvOtzuhFyFA88_; MD5=49f77 ;;
  vsr_trlrs3vox2_base.pth)         ID=1shcWXUK2iauRhW9NbwCc25FjU1CoMm8i; MD5=774a6 ;;
  vsr_trlrs3_base.pth)             ID=12PNM5szUsk_CuaV1yB9dL_YWvSM1zvAd; MD5=c00a7 ;;
  *) echo "Unbekannter Checkpoint: $NAME" >&2; exit 1 ;;
esac

DIR="$(cd "$(dirname "$0")/.." && pwd)/models"
mkdir -p "$DIR"
OUT="$DIR/$NAME"

if ! python3 -m gdown --version >/dev/null 2>&1; then
  echo "Installiere gdown (Google-Drive-Downloader) …"
  python3 -m pip install --user --quiet gdown
fi

python3 -m gdown "https://drive.google.com/uc?id=$ID" -O "$OUT"

SUM="$(python3 -c "import hashlib,sys;h=hashlib.md5();f=open(sys.argv[1],'rb');[h.update(c) for c in iter(lambda:f.read(1<<20),b'')];print(h.hexdigest())" "$OUT")"
case "$SUM" in
  "$MD5"*) echo "OK: $OUT (MD5 $SUM)" ;;
  *) echo "MD5 passt nicht ($SUM, erwartet $MD5…). Datei prüfen oder manuell laden." >&2; exit 1 ;;
esac
