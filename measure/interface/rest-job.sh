#!/bin/bash
# rest-job.sh: checks and tests the resting-use patch, builds the page without and with it, and compares both at rest.
set -uo pipefail
. ~/.local/share/t3code-fork/env.sh; T=$HOME/dev/t3code-wait; H=$(dirname "$(readlink -f "$0")"); export PATH=$T/node_modules/.bin:$PATH
cd $T; [[ ${1:-} != build ]] || {
B=$(git branch --show-current); mkdir -p $H/dists; unset VITE_HTTP_URL VITE_WS_URL T3CODE_WEB_SOURCEMAP
build() { (cd apps/web && timeout -k 10 600 vp build >$H/build-$1.log 2>&1) || { tail -30 $H/build-$1.log; exit 1; }; rm -rf $H/dists/$1; cp -a --reflink=auto apps/web/dist $H/dists/$1; echo "built $1"; }
build rest
git switch -q --detach origin/nightly && build base; git switch -q $B
}
[[ -x $H/insn ]] || gcc -O2 -o $H/insn $H/insn.c
[[ ${1:-} != build ]] || exit 0
cd $H; [[ -f stream.ndjson ]] || node mkstream.mjs
[[ ${1:-} == seed ]] && { SIDE=8 node seed.mjs $T 6; exit; }
PHASES=none EXTRA=rest.mjs node m.mjs $T results/rest.json ${ROUNDS:-2} base=dists/base rest=dists/rest
