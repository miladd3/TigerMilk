Discussions keep one `codex app-server` open (`server/agents/codex-live.ts`), like T3 Code and like Claude (claude-live.md). Tasks, Ask and the review still start one per call (`codex.ts`).

Observed 2026-12-23 with codex 0.174.0 and 0.180.0, against a local stand-in for the API:

- `turn/steer` reaches a running turn at once: Codex drops the text it is writing and answers with the message in mind. Tigermilk keeps the dropped text in the chat. A `userMessage` item with our `clientUserMessageId` proves that it was read. After the end of a turn the call fails with "no active turn to steer", so what is unread then gets a turn of its own.
- `turn/interrupt` ends the turn and the same process answers the next message. The message that was still waiting is not answered.
- `turn/start` takes a model and an effort, for this turn and the next ones. A running turn keeps its model. An effort can't be unset, so going back to auto starts the app-server again on the same thread.
- Questions: GPT-6 models have a tool `request_user_input_async`. It arrives as an `agentMessage` with `questions` (title, options), and Codex goes on without waiting. The answer is the next message. GPT-5.5 doesn't get the tool and asks in words. A question without options is shown as text.
- Commands left running outlive the turn, so Tigermilk calls `thread/backgroundTerminals/clean` after each one. It needs `experimentalApi`.
- **Helpers are off** (`agents.enabled=false`). Codex has subagents, but they get the sandbox of the main agent. An agent role with `sandbox_mode = "read-only"` or `default_permissions = ":read-only"` had its instructions applied, and its helper still wrote a file. To turn them on, first check that a newer Codex keeps a role read-only.
