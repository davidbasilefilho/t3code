# T3 Code beside a game

What T3 Code and its agents take from a game that runs on the same machine: memory, processor time and disk writes. `beside.mjs` opens a packaged app on a virtual screen with its own data and starts real Claude agents against a model on this machine, so it uses no account and no tokens.

```sh
AGENTS=6 WARM=45 SECONDS_=60 node measure/beside/beside.mjs <unpacked app> out.json
```

The head of the file lists the settings. `DB` is a copy of a real `statev2.sqlite`; only numbers leave the run.

## Targets

| | Start, 28 Dec 2026 | Target | Stretch |
| --- | --- | --- | --- |
| App with six agents | 777 to 886 MB | 600 MB | 450 MB |
| Each agent | 57 MB | 55 MB | 40 MB |
| Server, one core | 10.8 to 14.6 % | 8 % | 5 % |
| Writes per minute | 204 to 223 MB | 100 MB | 50 MB |

## What was tried

| Change | Result | Kept |
| --- | --- | --- |
| `--heap-growing-percent=30` in the server, set after start (mine/71) | server 368 to 308 MB on average; processor 12.4 to 13.4 % | yes |
| `MALLOC_ARENA_MAX=2` | no difference | no |
| Snapshots of threads nobody has open wait 250 ms and share a commit (mine/69) | no gain: 224, 222 and 192 MB a minute with it, 223, 220 and 222 without. Tool events, which are most of the writes, do not go through the shared commit | no, undone |

## Before trusting a number

- Run each side at least three times, taking turns. The server alone varies by 100 MB between equal runs.
- Set V8 options after the start. Before it, they invalidate the compile cache and the start gets slower.
- Do not measure while a game or another heavy job runs: `lease run` keeps the turns.
- The speed of the game itself is measured by its own telemetry, not here.
