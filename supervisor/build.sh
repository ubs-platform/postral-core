#!/usr/bin/env bash
# Builds the supervisor for Linux and Windows into dist/.
set -euo pipefail
cd "$(dirname "$0")"
if [[ ! -f ../../engine5go/clients/go/go.mod ]]; then
    echo "../../engine5go has no clients/go/go.mod. Check out a branch there that has it (feature/go-supervisor until it is merged)" >&2
    exit 1
fi
export CGO_ENABLED=0 GOARCH="${GOARCH:-amd64}"
GOOS=linux go build -trimpath -ldflags='-s -w' -o dist/postral-supervisor .
# windowsgui: no console window behind the tray icon.
GOOS=windows go build -trimpath -ldflags='-s -w -H=windowsgui' -o dist/postral-supervisor.exe .
ls -lh dist
