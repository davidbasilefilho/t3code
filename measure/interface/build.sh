#!/bin/bash
# build.sh <name>: builds the web app of the work tree and keeps it as dists/<name>.
set -euo pipefail
. ~/.local/share/t3code-fork/env.sh; T=$HOME/dev/t3code-wait; H=$(dirname "$(readlink -f "$0")")
export PATH=$T/node_modules/.bin:$PATH; cd $T/apps/web; unset VITE_HTTP_URL VITE_WS_URL T3CODE_WEB_SOURCEMAP
timeout -k 10 600 vp build >"$H/build-$1.log" 2>&1 || { tail -40 "$H/build-$1.log"; exit 1; }
mkdir -p "$H/dists"; rm -rf "$H/dists/$1"; cp -a --reflink=auto dist "$H/dists/$1"; echo "built $1"
