# Using the fork

What my patches add for the person using T3 Code. Each part names its patch. The rest is in the original's [user guide](https://github.com/pingdotgg/t3code/tree/main/docs/user).

## Updates wait for running threads

Patches 50 and 65.

An update downloads at once and restarts the machine when its threads finish, even with the window closed. Choose **Restart now** to interrupt them or **Cancel** to stay on the current version. On mobile both are in **Settings → Environments**.

- Working threads, queued messages, awaited subagents or commands, and unanswered questions, approvals or secrets hold the restart. Paused queues, dev servers and your own terminal commands don't.
- On Linux working Claude threads, their commands, questions and approvals continue through the restart and don't hold it. Claude waits up to 2 minutes for T3 Code to return. Set `T3CODE_KEEP_AGENTS=0` to end Claude with T3 Code instead.
- Scheduled tasks and webhooks that arrive meanwhile run afterwards. Fixed-time tasks more than ten minutes late are skipped.
- Older servers, `t3 update`, a retried desktop update and **Check for Updates → Restart** restart right away. Windows apps don't wait for threads on their WSL server.

## Stop the server between two commands

Patch 51.

Before your own script stops the server or desktop app, run `t3 prepare-restart` on that machine.

```sh
t3 prepare-restart && ./stop-and-install.sh
```

Claude threads finish their running commands and hold the next one. With **Continue threads after restarts** on, they resume afterwards. Threads with other agents must finish their turn first.

- After exit code 0, commands stay held for 2 minutes (`--hold-for 10m`, up to 30). Press Ctrl+C earlier to call it off.
- It waits up to 5 minutes (`--wait 10m`) for work a restart would lose, such as questions, queues, background commands and subagents, then exits with an error. `--ready-anyway` goes ahead and loses that work.

## Messages to a working or idle thread

Patches 52, 54 and 88.

T3 Code stops Claude after a few minutes without work and starts it again as soon as you write in the thread. When you steer, running commands and subagents move to the background, and the commands lined up after them wait until Claude has read your message.

## Stop with Escape

Patch 90. The first Escape only says that a second one stops the run. Press it again within two seconds. The Stop button and any other shortcut you set for **Thread: Stop** stop at once.

## Edit a steer

Patch 84. On web and desktop, use the pencil on a message still marked **waiting to be read** to take it back into the composer. Saving steers again. It is never sent while you edit.

## Compact idle threads

Patch 76. In **Settings → Providers → Advanced → Compact idle threads**, **Before the cache expires (beta)** starts at 100k tokens and also covers Codex (GPT-5.6 and later) and Antigravity, assuming their cache lasts 30 minutes.

## Clean start

Patch 87. Turn on **Clean start** beside the model to work without your own configuration. Your sign-in stays. Agents can ask for it when they delegate a task. Use a new thread, since earlier messages keep what they carried.

| Agent       | Leaves out                                                            | Still applies                                         |
| ----------- | --------------------------------------------------------------------- | ----------------------------------------------------- |
| Claude      | Rules, skills, plugins, hooks and MCP servers, yours and the project's | Permissions and T3 Code's own tools                   |
| Codex       | Global rules, skills, plugins, hooks, MCP servers and ChatGPT apps    | Model provider, trusted projects, the project's rules |
| Antigravity | Global rules, skills, plugins, hooks and MCP servers                  | The project's rules                                   |
| Grok Build  | Cursor settings, rules, skills, hooks, plugins and MCP servers        | The project's rules and the team's settings           |
| Pi          | Global rules, skills, prompts, extensions and MCP servers             | `models.json`, trusted projects, the project's rules  |
