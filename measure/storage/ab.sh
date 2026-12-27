#!/bin/bash
# ab.sh <base tree> <new tree> <seconds> <rounds> <gapMs>: both sides at once, on one busy disk
S=$(dirname "$(dirname "$(readlink -f "$0")")"); . ~/.local/share/t3code-fork/env.sh
R=$S/run/ab-$$; mkdir -p "$R"; X="node --no-warnings --experimental-import-meta-resolve $S/bench/stall.mjs"
for i in $(seq 1 $4); do
  node "$S/bench/load.mjs" "$R/load" "$3" & L=$!
  MIN=50 node "$S/bench/sample.mjs" $X "$1" "$R/a" "$3" "$5" > "$R/a.log" 2>&1 & A=$!
  MIN=50 node "$S/bench/sample.mjs" $X "$2" "$R/b" "$3" "$5" > "$R/b.log" 2>&1 & B=$!
  wait $A $B $L; echo "round $i base"; cat "$R/a.log"; echo "round $i new"; cat "$R/b.log"
done
rm -rf "$R"
