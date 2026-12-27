#!/bin/bash
# drop.sh <checkout> <src> <from> <to>: replay with and without the repeated tool updates, three times each
S=$(dirname "$(dirname "$(readlink -f "$0")")"); . ~/.local/share/t3code-fork/env.sh
for i in 1 2 3; do for d in "" 1; do DROP=$d node --no-warnings --experimental-import-meta-resolve $S/bench/replay.mjs $1 $2 - $S/run/drop.sqlite $3 $4; done; done
rm -f $S/run/drop.sqlite*
