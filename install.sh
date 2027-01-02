#!/bin/bash
# Links t3code-fork from this checkout, starts its timer (the one that installs by itself stays off) and its update server, and turns on the check before each push of the fork.
set -euo pipefail
here=$(dirname "$(readlink -f "$0")")
units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
mkdir -p "$HOME/.local/bin" "$units"
ln -sfn "$here/t3code-fork" "$HOME/.local/bin/t3code-fork"
if ! command -v mergiraf >/dev/null 2>&1 && [[ $(uname -sm) == 'Linux x86_64' ]]; then
  tmp=$(mktemp)
  if curl -fsSL https://codeberg.org/mergiraf/mergiraf/releases/download/v0.20.0/mergiraf_x86_64-unknown-linux-gnu.tar.gz -o "$tmp" &&
    echo "4341127da8d1da29eced669fbacc1e5d6e530115098de0b82cc9dc551a1acf37  $tmp" | sha256sum -c --quiet -; then
    tar -xzf "$tmp" -C "$HOME/.local/bin" mergiraf
    chmod +x "$HOME/.local/bin/mergiraf"
  fi
  rm -f "$tmp"
fi
# A fresh clone: the original as a second remote, and each patch as a branch of its own.
git -C "$here" remote get-url upstream >/dev/null 2>&1 || git -C "$here" remote add upstream https://github.com/pingdotgg/t3code.git
git -C "$here" for-each-ref --format='%(refname:lstrip=3)' refs/remotes/origin/mine refs/remotes/origin/{stable,nightly} refs/remotes/origin/patched/nightly |
  while read -r branch; do
    git -C "$here" show-ref -q --verify "refs/heads/$branch" || git -C "$here" branch -q "$branch" "origin/$branch"
  done
install -m 0644 "$here"/t3code-fork{,-idle}.{service,timer} "$here/t3code-fork-feed.service" "$units/"
# Heavy work of other programs pushes the app's memory into swap, and then its window stutters while it comes back.
# The desktop names the scope of what it starts, and the app one of its own.
for scope in app-Hyprland-t3code- app-com.t3tools.T3Code-; do
  mkdir -p "$units/$scope.scope.d"
  printf '[Scope]\nMemorySwapMax=0\n' >"$units/$scope.scope.d/memory.conf"
done
systemctl --user daemon-reload
mkdir -p "$HOME/.local/share/t3code-fork/feed"
systemctl --user enable --now t3code-fork.timer t3code-fork-feed.service
# In the shared config, so it holds in every worktree and beside the hooks of the original.
git -C "$here" config set hook.takeover.command "$here/pre-push"
git -C "$here" config set hook.takeover.event pre-push
