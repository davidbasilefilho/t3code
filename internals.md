# How the patches work

Constraints the code cannot show, for whoever changes a patch. The original's own are in its [internal docs](https://github.com/pingdotgg/t3code/tree/main/docs/internals).

## Waiting for running threads

Patch 50.

- The server owns the wait, so it survives a closed client. A request without `waitForWork`, as older
  clients send, restarts now. The waiting state lives in memory only.
- `KeepAwake.restartBlockers` is what a restart would cut off, not what keeps a machine awake. It
  counts threads waiting on a person and queued messages. There is no deadline, so always say what
  the wait is for and offer a way out.
- Close the `RestartGate` before the last check and keep it closed until the server stops. Every new
  way to start a turn that does not end in the orchestrator's `dispatch` must pass it before storing
  anything. Webhooks are stored and run after the restart, since their sender rarely retries.
- The server commits a waiting desktop update itself. A client doing so would leave a gap after the check.

## Holding tool calls for a restart

Patch 51.

`t3 prepare-restart` serves an outside installer on a server that is never idle. A `PreToolUse` hook
holds Claude's next tool call and recovery continues the turn after the restart.

- Kill the process as the SDK aborts the hook. If Claude Code ends normally or the message stream is
  interrupted during a hold, it records the call as refused by the user and the continued thread obeys.
- Keep the hook's timeout above the longest hold. A hook that times out ends the call unrun.
- Calls that wait for another agent (`Agent`, `t3_thread_wait`) don't count as running, since that
  agent's calls are held. Add new tools that wait this way to the list.
- Close the `RestartGate` only for the last check, or it holds back the answers the wait is for.

## Agents that outlive the server

Patches 65 and 83.

On Linux a small shell holds the named pipes of each Claude process (`agentHolder.ts`), so the next
server can go on reading.

- An update cannot replace a running shell. Keep logic in the server, and keep reading the old form
  of the pipes, record and journal.
- The journal is what the agent printed since its turn began. The next server reads it into a new run,
  which moves every item it repeats there. So it reads only what is not settled: the model's latest
  message and the background work still running.
- A thread is held only while its agent works. Recovery must continue a held thread whatever its
  settings say, because an agent nobody takes over ends after two minutes.
- Leave held agents out of anything that stops processes at shutdown or start.
- A T3 tool call is answered by the server, so it cannot survive. It is told that T3 Code restarted.

`node scripts/prove-agent-holder.mjs` replaces a real server under a real Claude CLI with a fake model.

## Trace sampling

Patch 64. Any span without events that succeeds in under 1 ms is sampled like a routine one, about 1 in 256, in the local trace file and Diagnostics.
