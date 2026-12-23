#!/usr/bin/env bash
# Cross-compile AetherStudio.exe from Linux/macOS (needs Go 1.22+): ./build.sh
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p dist
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-H windowsgui -s -w" -o dist/AetherStudio.exe .
echo "Built dist/AetherStudio.exe"
# Regenerate the icon/manifest resource only if build/app.ico or build/app.manifest change:
#   go install github.com/akavel/rsrc@latest
#   rsrc -manifest build/app.manifest -ico build/app.ico -arch amd64 -o rsrc_windows_amd64.syso
