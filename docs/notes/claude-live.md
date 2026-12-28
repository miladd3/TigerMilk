Discussions keep one `claude` open through the Agent SDK (`server/agents/claude-live.ts`), as T3 Code and AgentsInTheCloud do. Tasks, Ask and the review stay on `claude -p`: they run from start to end by themselves.

The SDK only talks to the CLI. `pathToClaudeCodeExecutable` points it at the installed `claude`, which uses its own login; TigerMilk never sees the token. The SDK also ships a `claude` of its own as optional packages (300 MB). It is never used, and the image and install.sh prune it. Its peer packages are only needed for types, hence `legacy-peer-deps` in `.npmrc`.

Observed 2026-12-23 with claude 2.1.357 and SDK 0.3.357, against a local stand-in for the API:

- A message with `priority: 'next'` sent while a tool runs is read right after the tool, in the same reply. Sent while Claude writes its last text, it gets a reply of its own after a first `result` that says `queued_turn_count: 0`. So TigerMilk counts what was read: with `--replay-user-messages` the CLI repeats each message when it reads it, and a reply is over at the first `result` with nothing unread.
- `interrupt()` ends a reply with a `result` of `error_during_execution`; the same process answers the next message. A message still waiting then runs anyway, so when there is one, TigerMilk closes the CLI instead.
- `setModel` and `applyFlagSettings({ effortLevel })` work between and during replies.
- `usage` is per result, `total_cost_usd` is for the whole session, as with `--resume`.
- AskUserQuestion comes in through `canUseTool`. TigerMilk shows it and denies the call with "their answer is the next message". Nothing waits, so an open question takes no discussion slot and survives a restart.
- `canUseTool` denies everything else. The tools in `allowedTools` never get there, so the limits are the same as with `claude -p`.
- `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`: otherwise a finished background command starts a reply nobody asked for.

Subagents are started with the `Agent` tool, and TigerMilk defines their one type. Observed the same way:

- A subagent gets exactly the tools of its definition. Bash is not one of them, because it can write; a call of `Write` answers "No such tool available". It can't start subagents either.
- `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1` removes the built-in types. `general-purpose` can write, and is otherwise there next to ours. `fork`, a copy of the main agent with all its tools, stays, so a `PreToolUse` hook refuses every type but ours.
- `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY=4` (`discussions.subagents`) is the cap: the fifth starts when one is done. It counts every tool that runs side by side, so also Claude's own reads.
- With background tasks off, Claude waits for its subagents. A message with `priority: 'next'` is read when they are done.
- `task_started` and `task_notification` carry the `tool_use_id` of the `Agent` call; the subagent's own messages have it as `parent_tool_use_id`. `interrupt()` stops the subagents too.
- `usage` in the result leaves subagents out, `modelUsage` counts them, for the session so far. So a reply's tokens are the difference; the first reply after a resume counts only the main agent.
