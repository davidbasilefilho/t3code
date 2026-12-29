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

## The lighter server, 28 Dec 2026

`wip/72-lighter-beside-a-game` lets the tool events of threads nobody reads share a commit. Six agents, about 192 model calls a minute, one core:

| Runs | Server memory | Processor | Written per minute |
| --- | --- | --- | --- |
| Without it (7) | 274 to 309 MB | 10.0 to 12.3 % | 143 to 163 MB |
| With it (4) | 275 to 306 MB | 7.7 to 9.6 % | 83 to 108 MB |

Only one of the four runs is of the exact final code (7.7 %, 106 MB); the other three also held the patch for identical tool updates below. The lab server imitated what the window sends, so the change has to be seen in the real app: opening a working thread, and the rows of the sidebar. Older figures of about 220 MB a minute had eight agents and do not compare.

## Gathering the writes, 29 Dec 2026

`mine/85-gather-writes`: messages of threads nobody has open wait up to 250 ms and share a commit, and a running token count that writes nothing no longer forces one. Six agents, about 252 model calls a minute, the installed build of 28 Dec with only the server changed:

| Runs | Server memory | Processor | Written per minute |
| --- | --- | --- | --- |
| Without it (4) | 314 to 348 MB | about 12 % | 160 to 220 MB |
| Waiting only, 250 ms (3) | 290 to 320 MB | | 140 to 141 MB |
| Both parts, 250 ms (3) | 311 to 325 MB | 11.6 to 11.9 % | 94 to 98 MB |
| Both parts, 1,000 ms (1) | 297 MB | 11.2 % | 91 MB |

A longer wait gives little more, so 250 ms stays. Of the commits forced before the second part, 830 of 949 came from token counts.

## Leads not tried yet

- The window closed to the tray is only hidden and keeps its memory (about 190 MB in a run, 330 MB after an hour of use). It could be closed for real after some seconds and made again from the tray. The notices of finished threads are sent by the window, so they would have to come from the main process.
- The window after a while without focus: what a collection gives back (`HeapProfiler.collectGarbage` and `Memory.simulatePressureNotification` through the `page` of a `STEPS` file), and what it keeps of threads opened before.
- The start of the window peaks at 765 MB with long threads, twice what it settles at.
- The main process (135 MB) and the Chromium helpers (78 MB) have not been looked at.
- Server memory, most promising first:
  - `patches/untried-reader-workers.patch`: the four database readers start in the first second and stay, three of them almost idle. The patch stops the extra ones and bounds their young space. Its 28 tests passed; not measured in the app. It could give back 35 to 60 MB. Measure with `WARM` of at least 150.
  - A smaller young space for the main heap: saved 20 to 30 MB, but processor time went from 12.8 to 14.5 %. Worth another try with fewer commits.
  - Growth over hours: 375 MB after 56 minutes, 79 MB of it outside the heap. Compare heap snapshots from early and late.
  - Each idle worker costs about 11 MB; the checkpoint worker does little and could join another.
- Server writes:
  - Of the commits still forced early, most come from `node.updated`.
  - More kinds of progress on the cheap path, assistant messages first.
  - `patches/untried-duplicate-tool-snapshot.patch`: 151 MB a minute in one run, within the spread.
- With the window hidden behind a game, its open thread could count as unread too. Whether the window knows that it is hidden was not checked.
- Tried without gain: a reader cache of 4 MB instead of 16 MB.

## Before trusting a number

- Run each side at least three times, taking turns. The server alone varies by 100 MB between equal runs.
- Set V8 options after the start. Before it, they invalidate the compile cache and the start gets slower.
- `DB` can hold threads that were at work when it was copied, and the app goes on with them. End them in the copy first. The real folders are read-only for the run, which needs `bwrap`.
- Do not measure while a game or another heavy job runs: `lease run` keeps the turns.
- The speed of the game itself is measured by its own telemetry, not here.

## Frames with the card full

`STEPS=frames.mjs CARD=1` scrolls and types in the window with the graphics card free and then kept at 100 percent by `card-load.sh`. On 28 Dec 2026 the card made no difference: the median frame took 16.7 ms in every case, the 95th percentile 21 to 24 ms with it free and 22 ms with it full, and an answer to a key 16 ms, 24 ms at the 95th percentile. Drawing with the processor changed nothing either. The window was on a screen without a monitor, so what the desktop itself adds is not in these figures. The window that stuttered that evening was short of memory: 3,082 page faults a second while another program held 5.3 GB.
