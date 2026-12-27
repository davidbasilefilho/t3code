#!/bin/bash
# quiet.sh: the timing round, alone on the machine. Trees are frozen copies. Sides alternate, so load drifts hit both.
S=$(dirname "$(dirname "$(readlink -f "$0")")"); . ~/.local/share/t3code-fork/env.sh; X="node --no-warnings --experimental-import-meta-resolve"
for i in 1 2 3 4; do for t in base step1 step2; do echo -n "$t "; $X $S/bench/replay.mjs $S/trees/$t $S/reference/statev2.sqlite $S/run/seed.sqlite $S/run/out-$t.sqlite 25291 55000; done; done
for i in 1 2 3; do for d in "" 1; do echo -n "drop=$d "; DROP=$d $X $S/bench/replay.mjs $S/trees/step2 $S/reference/statev2.sqlite $S/run/seed.sqlite $S/run/out-d.sqlite 25291 55000; done; done
rm -f $S/run/out-d.sqlite*
sync -f $S/run
for i in 1 2 3 4; do for t in base step2; do python3 $S/bench/cold.py $S/run/out-$t.sqlite; echo "open $t"; $X $S/bench/load.window.mjs $S/trees/$t $S/run/out-$t.sqlite 40 | grep window; done; done
