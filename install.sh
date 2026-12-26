#!/bin/bash
# Links t3code-fork from this checkout, starts its timers and its update server, and turns on the check before each push of the fork.
set -euo pipefail
here=$(dirname "$(readlink -f "$0")")
units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
mkdir -p "$HOME/.local/bin" "$units"
ln -sfn "$here/t3code-fork" "$HOME/.local/bin/t3code-fork"
install -m 0644 "$here"/t3code-fork{,-idle}.{service,timer} "$here/t3code-fork-feed.service" "$units/"
systemctl --user daemon-reload
mkdir -p "$HOME/.local/share/t3code-fork/feed"
systemctl --user enable --now t3code-fork.timer t3code-fork-idle.timer t3code-fork-feed.service
# In the shared config, so it holds in every worktree and beside the hooks of the original.
git -C "$here" config set hook.takeover.command "$here/pre-push"
git -C "$here" config set hook.takeover.event pre-push
