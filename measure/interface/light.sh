#!/bin/bash
# light.sh <command>: one light job at idle priority under a memory limit
. ~/.local/share/t3code-fork/env.sh
exec systemd-run --user --scope --quiet --collect --slice-inherit -p MemoryMax=4G -p CPUWeight=${W8:-20} -- nice -n ${NI:-10} timeout -k 10 580 "$@"
