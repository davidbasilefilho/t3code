#!/bin/bash
# checks the staged and changed files of ~/dev/t3code-wait at low priority
cd ~/dev/t3code-wait || exit 1
. ~/.local/share/t3code-fork/env.sh; export PATH=$PWD/node_modules/.bin:$PATH
mapfile -t files < <(git diff HEAD --name-only)
vp fmt "${files[@]}" >/dev/null 2>&1
nice -n 15 vp run check "${files[@]}" 2>&1 | tail -"${1:-60}"
