#!/bin/bash
# Instructions of the same replay on each tree; they do not depend on the machine's load.
S=$(dirname "$(dirname "$(readlink -f "$0")")"); . ~/.local/share/t3code-fork/env.sh
TO=${TO:-55000}
for i in $(seq 1 ${ROUNDS:-3}); do for t in base step1 step2; do echo -n "$t "; $S/bench/count node --no-warnings --experimental-import-meta-resolve $S/bench/replay.mjs $S/trees/$t $S/reference/statev2.sqlite $S/run/seed.sqlite $S/run/out-$t.sqlite 25291 $TO 2>&1 | tr '\n' ' '; echo; done; done
