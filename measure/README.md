# Measuring tools

What I used to find where T3 Code spends time, and to compare a change with what was there before. They read a copy of the database or run on made-up data, and never write to the one in use.

They expect to live in `~/.local/share/t3code-fork`:

```sh
cp *.sh *.py *.mjs ~/.local/share/t3code-fork/
mkdir -p ~/.local/share/t3code-fork/areas/interface ~/.local/share/t3code-fork/areas/storage
cp -r interface ~/.local/share/t3code-fork/areas/interface/tools
cp -r storage ~/.local/share/t3code-fork/areas/storage/bench
```

- `env.sh` puts Node and Vite+ in the path. Change the Node version there.
- `capped.sh <command>` runs a test that starts processes with a limit on their number, memory and time. `chk.sh` formats and checks the changed files.
- `waits.py <copy of statev2.sqlite>`: how long messages waited to be read, and behind what.
- `interface/seed.mjs`, then `interface/rest-job.sh bench`: what the app uses while agents work and nobody touches it.
- `interface/m.mjs`: builds of the web app side by side, in opening, typing, scrolling and streaming.
- `interface/idle.py`: processor, memory and disk of the installed app.
- `storage/replay.mjs`: writes a day of recorded events with the store of a given checkout. `storage/copy.mjs` makes the copy it needs.

`QUEUE` names a command that waits for its turn on a shared computer. Without it the heavy ones run at low priority.
