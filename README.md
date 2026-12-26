# t3code-fork

Keeps a personal T3 Code fork up to date with the original, and builds the version with my patches.

- `main`, `stable` and `nightly` are exact copies of the original.
- `mine/<number>-<name>` holds one patch each. `mine/<number>-pr<N>` is an open pull request of the original, under its author's name; it drops out once the original merges it.
- `patched/<channel>` is the channel with the patches on top. A patch that conflicts is left out, and named in the commit message, in a warning of the checks and in the desktop notification.
- `checks.yml` runs in GitHub Actions on every new `patched/nightly`: format, lint, types, translations and the tests of the changed files. A new nightly is built only when they pass, and then shows up as an update inside the app, which gets it from `t3code-fork-feed.service` on this PC.
- `pre-push` refuses a push to a pull request that carries a takeover label of the original, because the push takes it out of the maintainer's automated merge pipeline.

`./install.sh` links `t3code-fork` into `~/.local/bin` and starts the update server and the timer (every 30 minutes, never while the game runs). `t3code-fork --help` lists the commands.
