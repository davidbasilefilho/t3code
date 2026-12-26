#!/bin/bash
# Links t3code-fork from this checkout and starts its timer.
set -euo pipefail
here=$(dirname "$(readlink -f "$0")")
units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
mkdir -p "$HOME/.local/bin" "$units"
ln -sfn "$here/t3code-fork" "$HOME/.local/bin/t3code-fork"
install -m 0644 "$here"/t3code-fork.{service,timer} "$units/"
systemctl --user daemon-reload
systemctl --user enable --now t3code-fork.timer
