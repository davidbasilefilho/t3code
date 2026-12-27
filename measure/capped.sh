#!/bin/bash
# runs a test that starts processes with a ceiling on their number, memory and time
exec systemd-run --user --scope --quiet --collect --slice-inherit -p TasksMax=${TASKS:-400} -p MemoryMax=6G -p MemorySwapMax=0 -- nice -n 15 timeout -k 10 "${CAP:-300}" "$@"
