#!/bin/bash
# appcost.sh <seconds>: CPU of the running T3 Code app per process type, and the server's disk writes.
app=$(pgrep -o -f 'mount_T3-Code[^ ]*/t3code$|T3-Code.AppImage$' || true)
ids=$(pgrep -f 'mount_T3-Code[^ ]*/t3code')
snap() { for p in $ids; do t=$(awk '{print $14+$15}' /proc/$p/stat 2>/dev/null) || continue; n=$(tr '\0' ' ' </proc/$p/cmdline | grep -oE 'type=[a-z-]+|compileCache|input-type' | head -1); w=$(awk '/^write_bytes/{print $2}' /proc/$p/io 2>/dev/null); echo "$p ${n:-main} $t ${w:-0}"; done; }
a=$(snap); sleep "$1"; b=$(snap)
join <(sort <<<"$a") <(sort <<<"$b") | awk -v s="$1" '{printf "%-14s cpu=%5.1f%%  writes=%.2f MB/s\n",$2,($6-$3)/s,($7-$4)/s/1048576}' | sort -t= -k2 -rn | head -6
