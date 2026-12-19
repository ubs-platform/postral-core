#!/usr/bin/env bash
# Prints the apps that get released as Docker images, one per line.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

for APP_DIR in apps/*/; do
    APP=$(basename "$APP_DIR")

    ## TODO: Testo uygulaması hazır değil.
    ## TODO: Integration Iyzico uygulaması hazır değil. Tamamlanınca release edilecek.
    if [ "$APP" = "testo" ] || [ "$APP" = "integration-iyzico" ]; then
        continue
    fi

    echo "$APP"
done
