#!/bin/bash
# app.sh <profile> <n>: inclusive and self time of the project's and libraries' functions, without React's own
. ~/.local/share/t3code-fork/env.sh; H=$(dirname "$(readlink -f "$0")")
node $H/prof.mjs $1 $H/dists/${D:-base}/assets $HOME/dev/t3code-wait 400 | awk '/^== /{sec=$0;print;n=0;next} /react-dom|scheduler/{next} {if(n++<'${2:-40}')print}' | cut -c1-150
