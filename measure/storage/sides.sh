#!/bin/bash
# sides.sh <from> <to> <rounds> <tree...>: replays the same real events with each tree in turn, then prints what is stored
S=$(dirname "$(dirname "$(readlink -f "$0")")"); . ~/.local/share/t3code-fork/env.sh
from=$1 to=$2 rounds=$3; shift 3
for i in $(seq 1 $rounds); do for t in "$@"; do n=$(basename $t); echo -n "$n "; node --no-warnings --experimental-import-meta-resolve $S/bench/replay.mjs $t $S/reference/statev2.sqlite $S/run/seed.sqlite $S/run/out-$n.sqlite $from $to; done; done
for t in "$@"; do node --no-warnings $S/bench/sizes-out.mjs $S/run/out-$(basename $t).sqlite; done
