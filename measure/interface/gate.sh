#!/bin/bash
# gate.sh <command>: the shared queue, with the work tree's tools first in PATH.
. ~/.local/share/t3code-fork/env.sh; export PATH=$HOME/dev/t3code-wait/node_modules/.bin:$PATH
exec ${QUEUE:-nice -n 15} "$@"
