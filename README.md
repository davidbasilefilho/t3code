# t3code-fork

Keeps a personal T3 Code fork up to date with the original, and installs the version with my patches.

- `main`, `stable` and `nightly` are exact copies of the original.
- `mine/<number>-<name>` holds one patch each. `mine/<number>-pr<N>` is an open pull request of the original, under its author's name; it drops out once the original merges it. So does a patch of mine whose own pull request was merged. One the original made needless in another way goes in `solved`, and the log of `sync` names those it already holds in part.
- `fork/docs` holds what my patches need written down, for use and for whoever changes them. A patch changes nothing under `docs/`, because the original rewrites its docs often and the patch would stop fitting; only one that is also a pull request of mine may. Nothing builds from it.
- `merge-syntax` tries Git's own merge first and falls back to `mergiraf` on conflict for TypeScript, JavaScript and JSON. `merge-translations` merges the catalogs of translations by entry, and `merge-context-budget` merges `agentContextBudget.json` by byte delta, also for a patch fitted by hand in this repository. By place in the file, nearly every new text or budget change of the original clashed with one of mine.
- `bases` overrides the git ancestry base of a patch that was flattened without rewriting published history (`none` for the original, or the single branch it still depends on).
- `patched/nightly` is the nightly with the patches on top. When any kept patch conflicts with the newest nightly, `sync` leaves `patched/nightly` at the newest nightly where every kept patch fits (and builds it if not built yet), recording the hold in `fork/state:hold.json` without failing the GitHub Actions run or commit status. Real check or build failures still fail the run. Only when a hold lasts a week does `news` show a desktop notice, once.
- When `hold.json` reports a conflict and no game or heavy work is running, `news` wakes a local T3 Code webhook scheduled task (URL kept privately in `~/.local/share/t3code-fork/repair-webhook-url`, never in Git) once per blocked nightly to mend the conflicting `mine/*` branch headlessly. When nothing is held back it costs nothing.
- `.github/workflows/nightly.yml` does all of it on GitHub, when my PC sees a new nightly and every six hours: it follows the original, applies the patches, and tests and builds a version that is new. The tests are format, lint, types, translations, the tests of the changed files and the ones beside each changed file, and the newest Claude Code working on while the server is replaced under it. Beside them the app is built and opened on an older database. When both pass, that same file is kept in a draft release of the fork, which only I can see, and the commit gets a green status. `gh workflow run nightly.yml -f again=true` tests and builds the same version again.
- This PC only downloads the result (`t3code-fork.timer`). It shows up as an update inside the app, which gets it from `t3code-fork-feed.service` on this PC, with what changed in my patches and in the original since the installed version. `t3code-fork-idle.timer` installs it by itself once no thread has worked for two minutes and no game or heavy work of another session runs. Once the installed version is one whose Claude threads go on through a restart, working threads do not hold it: it waits until the pointer has not moved for ten minutes. The file `wait-for-threads` beside the builds takes that away again: then it always waits until no thread works. A build of the installed nightly with newer patches of mine is never shown in the app, which compares only the numbers, so this timer alone installs it.
- A version is installed only when it is newer than the installed one, or the same one with newer patches, and knows the last change made to the database, because T3 Code does not open on a database newer than itself. The original's build, installed by hand or with `t3code-fork official`, is never replaced by itself: `t3code-fork install` goes back to mine.

The fork's default branch is `fork/sync`, because GitHub runs a schedule only from there. The routine writes with a deploy key of this repository, kept in the environment `compose`, which only `fork/sync` can use.

- `pre-push` refuses a push to a pull request that carries a takeover label of the original, because the push takes it out of the maintainer's automated merge pipeline.

## On a new system

Everything is in the fork, so nothing has to be saved first. The app itself comes from a draft release only I can see, so `gh` must be signed in.

```sh
gh auth login
git clone --filter=blob:none https://github.com/davidbasilefilho/t3code.git ~/dev/t3code
git -C ~/dev/t3code worktree add ../t3code-fork-sync fork/sync
~/dev/t3code-fork-sync/install.sh
```

Then install the official nightly of T3 Code as `~/.local/share/t3code/T3-Code.AppImage`, open it once and run `t3code-fork install`. `measure/` holds the tools I measure with. The same steps put it on a second PC: each one takes the patches the other published. The app alone, copied to another PC, gets no updates, because it asks this tool for them. Threads and accounts are data, not part of the fork.

## Parts

`./install.sh` links `t3code-fork` into `~/.local/bin` and starts the update server and the timers (a look for a new version every 30 minutes, never while the game runs; the idle check every minute). `t3code-fork --help` lists the commands. It also keeps the app's memory out of swap, so heavy work of other programs does not make its window stutter.
