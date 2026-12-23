# TigerMilk build plan (M1–M3, single user)

Source of truth: SPEC.md v0.2 and FRONTEND.md. This is the plan as it was built; the prototype, the board, the settings form and the `on_limit` modes were removed later.

## Stack (kept from the prototype)

- Server: TypeScript run directly by Node 26 (type stripping), `node:http`, `node:sqlite`. No framework.
- UI: Vue 3 + Vite + CodeMirror 6, plain CSS, wrapped dependencies (FRONTEND.md). SPEC §10 says React + Monaco, but FRONTEND.md and the validated prototype chose Vue + CodeMirror, so Vue wins.
- Models: only the official `claude` CLI (stream-json) and `codex app-server` (JSON-RPC over stdio). No tokens are read or stored. An optional API key is passed to the same `claude` CLI as an environment variable for `on_limit: api_key`.
- Live updates: Server-Sent Events (no dependency).
- Tests: `node:test` for unit and API tests, Playwright for end-to-end at desktop and 390×844 touch.

## Milestones

### M1 — Review UI
1. Port the prototype's review engine into a cleaner module layout (review, code intel, classify, labels, ask, flow).
2. Code intel: tree-sitter (WASM) for TS/JS, Python and Rust, with the prototype's regex scanner as fallback. Call edges come from real call expressions, which makes flow citation checks stricter.
3. Reviews persist in SQLite, so a server restart does not lose an open review.
4. GitHub PRs: a `GitHost` interface with a REST implementation and a local fake server for tests. Opening a PR fetches `pull/N/head` into the local clone and reviews it like a branch.
5. Gate rules from `gates.code_review` (all, important_only, off).

### M2 — Agents
1. `AgentProvider` interface with `claude` and `codex` implementations, plus a fake CLI used by tests.
2. Queue: interactive work (hover, Ask, flow) always first; `max_parallel_runs`; background runs stop at `reserve_for_review`, using the CLI's own `rate_limit_event.utilization` when present and a token estimate otherwise.
3. Limit handling (SPEC §8.2): parse the reset time, mark the run "waiting for limit", block the provider, resume the same session at reset, back off 15 min / 30 min / 1 h when no time is given. Limit pauses do not count as retries. `on_limit: switch_agent` and `api_key` supported.
4. One git worktree per task on branch `<branch_prefix><id>-<slug>`.
5. Notifications on pause and resume: in-app event stream, browser notification, and an optional webhook URL (ntfy-compatible).
6. The writing agent returns labels for the symbols it touched; they go into the same label cache the review UI uses.

### M3 — Pipeline
1. Board with the SPEC §5.2 states; phone layout uses a state switcher instead of side-by-side columns.
2. Spec stage: goal, acceptance criteria, touch map classified by the rules.
3. Three gates: spec approval, code review, merge. Approvals record gate, decision and time.
4. Verify: `verify.commands` run in the worktree, then an AI review by `agents.review`. Failures go back to Implementing with the output, up to `max_retries`.
5. PR creation on approval through `GitHost`; merge from the UI or detected when merged on GitHub.
6. `tigermilk.yaml` editor (form plus raw YAML) with validation, writing the file in the repo.
7. Blocked state: the agent can ask a question; the human answers and the run resumes.

### Packaging
- `npm start` builds nothing at runtime; `npm run build && npm start` or one `npm run tigermilk` command.
- One Docker image with git, the `claude` and `codex` CLIs, and a `/data` volume that also holds the CLIs' own login state (they log in inside the container; TigerMilk never touches the tokens).

## How I check my work
- Unit tests: config parsing, classification, code intel, flow verification, limit parsing, queue ordering with a fake clock, task state machine.
- API tests: real server, fake agent CLI, fake GitHub, throwaway git repos in a temp folder.
- Playwright: review page (hover, Ask, flow, approve), board through to merge with the fake agent, config editor, paused-for-limit display. Each runs at desktop size and at 390×844 with touch.
- One opt-in smoke test with the real `claude` CLI on a throwaway repo.
- A fresh-context sub-agent review against SPEC.md and FRONTEND.md at the end of each milestone.

## Risks
- `codex` is not installed on this machine and has no login, so the codex adapter can only be tested against a fake that follows the published app-server protocol. I will read the protocol from the codex package itself (its schema generator) instead of guessing.
- tree-sitter WASM grammar versions must match the runtime; fallback is the regex scanner.
- The exact text of the claude limit error varies; detection uses the `rate_limit_event` status first and message patterns second.
- Agents run with edit and shell tools inside the worktree. That is the point, but it means an agent can run any command the server user can. Docker is the recommended isolation.
- Real end-to-end runs spend the plan, so automated tests use the fake CLI; only the smoke test uses the real one.

## Decisions taken without asking (reversible)
- `tigermilk.yaml` is read from the repo's working tree (then HEAD, then defaults). The editor writes the file; committing it is a separate, explicit button.
- Merge: a human clicks Merge in TigerMilk (calls the GitHub merge API), or merges on GitHub and TigerMilk notices.
- Auth: optional `TIGERMILK_PASSWORD` (HTTP basic), as in the prototype.

## Status (2026-12-05)

M1–M3 are built and verified: 55 unit and API tests, 12 Playwright scenarios (6 at desktop size, 6 at 390×844 with touch), two real-claude smoke runs, and a Docker container check. Three fresh-context reviews (one per milestone) found a crash, security gaps and correctness bugs; those are fixed with regression tests. What is still open is listed in docs/notes/review-findings.md, and missing end-to-end coverage in docs/notes/e2e-gaps.md.
