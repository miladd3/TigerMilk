Three fresh-context reviews (one per milestone) found 1 crash, 4 security problems and a dozen correctness bugs; most are fixed with regression tests, the rest are listed here.

Fixed (tests in test/api/hardening.test.ts, test/unit/codex.test.ts):
- A malformed URL or a directory path crashed the server (unhandled rejection). A CLI exiting before reading its prompt crashed it too (EPIPE on stdin).
- Cross-site requests: JSON-only writes, Origin must match Host, and without a password only IP/localhost/*.ts.net/TIGERMILK_ALLOWED_HOSTS hosts (DNS rebinding).
- Secrets: agents and verify commands get an environment without TIGERMILK_*, GitHub tokens or API keys (`server/shared/childenv.ts`). The push token travels in GIT_CONFIG_* env vars, not argv.
- Gate bypass: an old review of a task could approve newer code; Approve now needs the task's current review, and waits for the AI flag pass. Approvals are recorded only after the action succeeds; spec decisions are validated first; one human action per task at a time.
- codex: paused until the weekly reset when only the 5-hour window was full; schemas were not strict enough for structured output (now made strict automatically, and the fake codex rejects loose ones).
- Verify timeout only killed `sh`; commands now run in their own process group.
- Feedback was dropped when a run failed or switched agents; it now stays until a run succeeds.
- Ask on one thread from two devices lost an answer; Asks on a thread now run one after another. First Ask + first Flow raced on the review worktree.
- Changed files could fall outside the 4000-file index; late files in a big diff were never judged; only 80 symbols got labels; PR title/body never reached the AI.
- Closed PRs left tasks stuck; deleted tasks' branches and reused ids leaked old commits into new tasks; a local merge conflict left the checkout mid-merge; "Save and commit" failed with nothing to commit or no git identity; config problems were ignored by the pipeline.
- UI: file view race, binary files, Ask pending state per symbol, tap targets, invalid heading markup, raw colors.

Still open (known, not fixed):
- `reserve_for_review` stops new background runs from starting; a run already going can use the reserve.
- Symbols are resolved by name (tree-sitter only, no LSP): common names like `get` or `__init__` can show another file's label.
- Review worktrees (`data/worktrees/review-*`) are never cleaned up.
- A PR GitHub refuses to merge (conflict) has no "send back to implementing" action; only Delete or merging on GitHub.
- The spec stage reads the main checkout as it is, not the base branch.
