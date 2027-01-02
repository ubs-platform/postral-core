#!/usr/bin/env bash
# Builds the supervisor for Linux and Windows into dist/.
set -euo pipefail
cd "$(dirname "$0")"
export CGO_ENABLED=0 GOARCH="${GOARCH:-amd64}"
GOOS=linux go build -trimpath -ldflags='-s -w' -o dist/postral-supervisor .
# windowsgui: no console window behind the tray icon.
GOOS=windows go build -trimpath -ldflags='-s -w -H=windowsgui' -o dist/postral-supervisor.exe .
ls -lh dist
