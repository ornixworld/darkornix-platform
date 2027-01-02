#!/usr/bin/env bash
# Install the OSINT CLIs into the project at build time so every deploy has them.
# Never fails the build: a tool that cannot install is reported and skipped.
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
LIB="$DIR/pylibs"
BIN="$DIR/bin"
mkdir -p "$LIB" "$BIN"

echo "[tools] python: $(python3 -V 2>&1)"
if ! python3 -m pip --version >/dev/null 2>&1; then
  echo "[tools] pip is not available on this image; skipping python tools"
else
  for pkg in maigret sherlock-project holehe ignorant social-analyzer blackbird; do
    echo "[tools] installing $pkg"
    python3 -m pip install --no-input --disable-pip-version-check --target "$LIB" "$pkg" 2>&1 | tail -3
    if [ $? -ne 0 ]; then echo "[tools] FAILED: $pkg"; fi
  done
fi

echo "[tools] fetching phoneinfoga"
URL="$(curl -fsSL https://api.github.com/repos/sundowndev/phoneinfoga/releases/latest \
  | grep -oE '"browser_download_url": *"[^"]*Linux_x86_64[^"]*"' | head -1 | cut -d'"' -f4)"
echo "[tools] phoneinfoga asset: ${URL:-none}"
if [ -n "${URL:-}" ]; then
  case "$URL" in
    *.tar.gz) curl -fsSL -o /tmp/pif.tgz "$URL" && tar -xzf /tmp/pif.tgz -C "$BIN" && chmod +x "$BIN/phoneinfoga" && echo "[tools] phoneinfoga ok" ;;
    *) curl -fsSL -o "$BIN/phoneinfoga" "$URL" && chmod +x "$BIN/phoneinfoga" && echo "[tools] phoneinfoga ok" ;;
  esac || echo "[tools] FAILED: phoneinfoga download"
else
  echo "[tools] FAILED: no Linux_x86_64 asset in the latest phoneinfoga release"
fi

echo "[tools] installed:"
ls -1 "$BIN" 2>/dev/null
python3 - <<'PY' 2>&1 | tail -20
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath("recon")), "recon", "pylibs"))
for mod in ("maigret", "sherlock", "holehe", "ignorant", "social_analyzer", "blackbird"):
    try:
        __import__(mod)
        print("[tools] import ok:", mod)
    except Exception as e:
        print("[tools] import failed:", mod, type(e).__name__, str(e)[:80])
PY
exit 0
