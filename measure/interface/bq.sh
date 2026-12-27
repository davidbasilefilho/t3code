#!/bin/bash
# bq.sh <name>: queue a build
cd $(dirname "$(readlink -f "$0")"); LANE=cpu PRIO=7 NEED_MB=5000 timeout 3400 ./gate.sh ./build.sh $1
