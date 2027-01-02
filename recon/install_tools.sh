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
curl -fsSL -o "$BIN/phoneinfoga" \
  "https://github.com/sundowndev/phoneinfoga/releases/latest/download/phoneinfoga_Linux_x86_64" \
  && chmod +x "$BIN/phoneinfoga" && echo "[tools] phoneinfoga ok" || echo "[tools] FAILED: phoneinfoga"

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
