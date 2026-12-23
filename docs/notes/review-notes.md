Review notes hang on change blocks (unbroken runs of +/- lines) and are only trusted when the line they quote is in the block.

Ported from PR Xray, where this replaced hover labels per name. Things that are easy to get wrong:

- Block ids (B1, B2, …) are per file and per review. Notes are cached by the hash of the file's blocks, so a new commit redoes only the files it touched, and moved lines don't count as a change.
- What was asked for a task comes from `task_commits`, not from session logs: the log of a task's run holds Tigermilk's own prompt, not the human's words. That is why `readSessions` skips `task-*` worktrees. Tasks from before that table existed show no asks.
- Lines an agent wrote with a shell command (sed, a formatter) are not in its session log, so outside tasks they show as "not from an agent session".
- `linguist-generated` is read from the base commit. Read from the head, a change could take its own files out of the review.
- The tests point CLAUDE_CONFIG_DIR, CODEX_HOME, COPILOT_HOME and TIGERMILK_VSCODE_USER at empty folders. Without that a review in a test reads the developer's real logs.
- Playwright's `hover()` can scroll a long line sideways, and scrolling closes a card: use `pointAt` from e2e/fixture.ts.
