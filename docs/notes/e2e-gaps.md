End-to-end coverage that is missing today, to add next for faster and safer changes.

What exists: unit tests (config, limits, code intel, change blocks, session logs), API tests against a real server process with fake CLIs and fake GitHub (review, pipeline, limits, on_limit modes, reserve, restart recovery, config editor, state rules), Playwright at 1366×860 and 390×844 touch (review flow, board to merged PR, limit pause, agent question, config editor, no sideways scroll, tap targets on one page), and one opt-in real-claude smoke test.

Missing:
- Real codex: the codex adapter is only tested against the fake app-server. The real usage-limit error shape (usageLimitExceeded vs rateLimitExceeded, resetsAt units) is unconfirmed. Needs a logged-in codex and a scripted run.
- Real plan limit: no test has hit a real claude limit. The fake emits `rate_limit_event` status "rejected" and the "usage limit reached|epoch" text; the real rejected shape was never observed.
- Real GitHub: covered by the opt-in `scripts/smoke-real-github.ts` (passed 2026-12-05: outside-PR review, Factory PR open + merge, merged/closed-on-GitHub poller, no token leak). Not in CI, and it leaves a private repo behind; not covered: forks, private-org SSO, protected branches with required checks, merge conflicts on GitHub.
- Docker: container smoke was done by hand (auth, UI, review on a mounted repo, CLIs present). No automated test builds and runs the image, and no test logs the CLIs in inside the container.
- Python and Rust repos end to end: code intel has unit tests for both, but no review e2e on a Python or Rust repo.
- Large diffs (500+ lines, many files) and binary files in a review: no performance or rendering test. SPEC M1 "done when" (faster than GitHub on a 500-line PR) needs a human timing study.
- Notifications: the ntfy webhook and browser notifications are not tested (only the in-page toast and server log lines).
- Password auth through the browser (HTTP basic) is tested only by curl against Docker.
- Visual regression: screenshots exist (SHOTS=1) but nothing compares them; dark mode is never rendered in tests.
- Tap-target size is asserted on one page only; hover-only checks rely on the review flow running on a touch project.
- Concurrency: two tasks running in parallel against max_parallel_runs, and interactive calls while two background runs are busy, are not tested end to end.
- Long waits: resume after a reset hours away (timer re-arming, server sleep/wake) is only tested with seconds-long resets.
