"""Veröffentlicht LipReader als Hugging Face Docker Space.

Stellt aus backend/, frontend/ und space/ den Inhalt des Space-Repos zusammen
und lädt ihn hoch. Hugging Face baut daraus das Image (inkl. Modellgewichte)
und stellt die Seite unter https://<nutzer>-<space>.hf.space bereit.

Anmeldung: einmalig `hf auth login` (Token wird lokal gespeichert) oder
Umgebungsvariable HF_TOKEN (z. B. in GitHub Actions).

    python scripts/deploy_space.py                       # Space "lipreader"
    python scripts/deploy_space.py --space mein-name
    python scripts/deploy_space.py --out build/space     # nur zusammenstellen, nichts hochladen
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANAGED = ["backend/**", "frontend/**", "Dockerfile", "README.md", ".dockerignore"]


def space_host(user: str, space: str) -> str:
    return f"{user}-{space}".lower().replace("_", "-").replace(".", "-")


def git_revision() -> str:
    try:
        return subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, text=True).strip()
    except (OSError, subprocess.CalledProcessError):
        return "lokal"


def assemble(out: Path, url: str) -> None:
    shutil.copytree(
        ROOT / "backend",
        out / "backend",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "tests", ".venv", ".pytest_cache", "Dockerfile", ".dockerignore"),
    )
    shutil.copytree(
        ROOT / "frontend",
        out / "frontend",
        ignore=shutil.ignore_patterns("node_modules", "dist", "mediapipe", "models", "Dockerfile", "Caddyfile", ".dockerignore"),
    )
    shutil.copy(ROOT / "space" / "Dockerfile", out / "Dockerfile")
    shutil.copy(ROOT / "space" / "README.md", out / "README.md")
    (out / ".dockerignore").write_text("**/node_modules\n**/dist\n", encoding="utf-8")
    # Absolute Adresse für og:image/og:url im Space-Build
    (out / "frontend" / ".env.production").write_text(f"VITE_PUBLIC_URL={url}\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--space", default="lipreader", help="Name des Space (Standard: lipreader)")
    parser.add_argument("--private", action="store_true", help="Space privat anlegen")
    parser.add_argument("--out", type=Path, help="Nur in diesen Ordner zusammenstellen, nicht hochladen")
    parser.add_argument("--user", default="user", help="Nutzername für --out (nur für die URL)")
    args = parser.parse_args()

    if args.out:
        if args.out.exists():
            shutil.rmtree(args.out)
        args.out.mkdir(parents=True)
        assemble(args.out, f"https://{space_host(args.user, args.space)}.hf.space")
        print(f"Space-Inhalt zusammengestellt in {args.out}")
        return

    from huggingface_hub import HfApi

    api = HfApi(token=os.environ.get("HF_TOKEN") or None)
    user = api.whoami()["name"]
    repo_id = f"{user}/{args.space}"
    url = f"https://{space_host(user, args.space)}.hf.space"
    api.create_repo(repo_id, repo_type="space", space_sdk="docker", private=args.private, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp:
        assemble(Path(tmp), url)
        api.upload_folder(
            folder_path=tmp,
            repo_id=repo_id,
            repo_type="space",
            commit_message=f"Deploy {git_revision()}",
            delete_patterns=MANAGED,  # alte Dateien entfernen, .gitattributes von Hugging Face behalten
        )

    print(f"Hochgeladen nach https://huggingface.co/spaces/{repo_id}")
    print(f"Die Seite ist nach dem Build (ca. 10–20 min) erreichbar unter {url}")


if __name__ == "__main__":
    main()
