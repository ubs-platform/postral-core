#!/usr/bin/env bash
# Builds everything of an installed Postral All In One into dist_postral/:
# the backend, the user interface (public), the supervisor and Engine5.
#
#   --skip-ui       Keep the user interface of the last build
#   --skip-backend  Keep main.js of the last build
#   --lotus-web     Folder of lotus-web (default: ../lotus-web)
#   --engine5       Folder of Engine5 (default: ../engine5go). The supervisor
#                   always takes the client from ../engine5go
#
# postral.env is created once and never replaced. The modules are found in
# node_modules of this repository, so the folder does not work elsewhere.
# tools/package-postral.js makes one that does.
set -euo pipefail

START_DIR=$PWD
cd "$(dirname "${BASH_SOURCE[0]}")/.."
TARGET="$PWD/dist_postral"
LOTUS_WEB="$PWD/../lotus-web"
ENGINE5="$PWD/../engine5go"
UI=true
BACKEND=true

while [[ $# -gt 0 ]]; do
    case $1 in
        --skip-ui) UI=false ;;
        --skip-backend) BACKEND=false ;;
        --lotus-web)
            [[ -n "${2:-}" ]] || { echo "$1 needs a folder" >&2; exit 1; }
            [[ $2 = /* ]] && LOTUS_WEB=$2 || LOTUS_WEB="$START_DIR/$2"
            shift ;;
        --engine5)
            [[ -n "${2:-}" ]] || { echo "$1 needs a folder" >&2; exit 1; }
            [[ $2 = /* ]] && ENGINE5=$2 || ENGINE5="$START_DIR/$2"
            shift ;;
        *) echo "Unknown parameter: $1" >&2; exit 1 ;;
    esac
    shift
done

if $UI && [[ ! -x "$LOTUS_WEB/tools/build-postral-ui.sh" ]]; then
    echo "lotus-web was not found in $LOTUS_WEB. Use --lotus-web or --skip-ui" >&2
    exit 1
fi
if [[ ! -x "$ENGINE5/build.sh" ]]; then
    echo "$ENGINE5 has no build.sh. Check out a branch there that has it (feature/go-supervisor until it is merged)" >&2
    exit 1
fi
mkdir -p "$TARGET"

# Replaces a file in one step: a running program cannot be written to.
install_file() {
    cp "$1" "$2.new"
    mv -f "$2.new" "$2"
}

echo "== Supervisor"
supervisor/build.sh
install_file supervisor/dist/postral-supervisor "$TARGET/postral-supervisor"
install_file supervisor/dist/postral-supervisor.exe "$TARGET/postral-supervisor.exe"

echo "== Engine5"
"$ENGINE5/build.sh"
install_file "$ENGINE5/dist/engine5" "$TARGET/engine5"
install_file "$ENGINE5/dist/engine5.exe" "$TARGET/engine5.exe"

if $BACKEND; then
    echo "== Backend"
    # Its own output folder: dist can belong to a running "nest start".
    npx nest build payment -p apps/payment/tsconfig.dist-postral.json \
        --webpackPath apps/payment/webpack.dist-postral.js
    install_file "$TARGET/.backend/main.js" "$TARGET/main.js"
    rm -rf "$TARGET/.backend"
fi

if $UI; then
    echo "== User interface"
    "$LOTUS_WEB/tools/build-postral-ui.sh" --target "$TARGET/public"
fi

if [[ ! -e "$TARGET/postral.env" ]]; then
    (
        umask 077
        secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
        sed -e "s/^NX_SECRET_JWT=$/NX_SECRET_JWT=$(secret)/" \
            -e "s/^NX_SECRET_PW=$/NX_SECRET_PW=$(secret)/" \
            apps/payment/postral.env.example > "$TARGET/postral.env"
    )
    echo
    echo "Created $TARGET/postral.env. Before the first start, fill in at least"
    echo "POSTRAL_DB_PASSWORD, UBS_USERS_INITIAL_PW and UBS_USERS_INITIAL_EMAIL."
fi

echo
echo "Ready: $TARGET/postral-supervisor"
