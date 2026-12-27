#!/bin/bash
# stall.sh <checkout> <seconds> <trace|plain> <load|idle>
S=$(dirname "$(dirname "$(readlink -f "$0")")"); . ~/.local/share/t3code-fork/env.sh
R=$S/run/stall-$$; mkdir -p "$R"
N="node --no-warnings --experimental-import-meta-resolve $S/bench/stall.mjs $1 $R/db $2"
if [ "$4" = load ]; then node "$S/bench/load.mjs" "$R/load" "$2" & L=$!; fi
if [ "$3" = trace ]; then node "$S/bench/sample.mjs" $N; else $N; fi
[ -n "$L" ] && wait $L
rm -rf "$R"
