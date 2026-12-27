#!/bin/bash
# measure.sh <server|web>: compares the official nightly with the patched one on this machine, in turns.
set -uo pipefail
home=$HOME/.local/share/t3code-fork; . "$home/env.sh"; a=$home/trees/nightly-official b=$home/trees/nightly-patched
out=$home/bench/$1; rm -rf "$out"; mkdir -p "$out"
cd "$b" || exit 1; export PATH=$PWD/node_modules/.bin:$PATH
case $1 in
server) timeout -k 10 3000 node scripts/metrics/server/server-metrics.ts ab --quick --rounds 2 --only startup,rest,firstWord,streaming,working,pipeline --out-dir "$out" "$a" "$b" ;;
firstword) timeout -k 10 3000 node scripts/metrics/server/server-metrics.ts ab --quick --rounds 5 --only firstWord --out-dir "$out" "$a" "$b" ;;
web)
  node scripts/node_modules/playwright-core/cli.js install --only-shell chromium >"$out/browser.log" 2>&1
  timeout -k 10 3000 node scripts/metrics/web/client-metrics.ts ab --rounds 2 --out-dir "$out" "$a" "$b" ;;
esac >"$out/log" 2>&1
echo "$1 exit $?"; tail -80 "$out/log"
