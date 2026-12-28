# TigerMilk — Spec

> A self-hosted software factory. AI writes the boring code. Humans see and review the important code, and actually understand it.

**Status:** draft v0.2 (single-user) · **Date:** 2026-12-01

---

## 1. Problem

AI agents can now turn a task into a pull request. The weak part is the human side:

- Review UIs show a raw diff. You read every line or you trust blindly.
- You can't quickly ask "what does this function do?" or "what runs when a user clicks Pay?"
- Important changes (auth, billing, data) and boring changes (DTOs, tests, renames) look the same.
- Hosted factories need API keys or their own billing. You can't use the Claude or ChatGPT subscription you already pay for, and you can't run them at home.

## 2. Goal

Go from **idea / task / bug → merged code**. A human steps in only where it matters:

1. Approve **what** will be built (the spec).
2. Review the **important** parts of the code, with tools that make it fast to understand.
3. Merge.

Everything else is done by AI.

### Non-goals (for now)

- No hosted SaaS. Self-hosted only.
- No custom agent loop. We drive the official CLIs.
- No multiple users. One person, one instance, their own subscription (see §3, §8.3).
- No enterprise features (SSO, audit export, compliance).

## 3. Users

**One developer** running their own instance on a home server, small VPS or laptop.

- The person who uses the UI is the person whose Claude / ChatGPT plan the agents run on. Nobody else.
- No accounts, no roles. One password (or none, behind Tailscale) protects the UI.
- Approvals record **when** and **which gate**, not who.

> **Why single-user:** sharing one Claude plan across a team risks the account being blocked (see §8.3). Teams come later, and only with each person signed in to their own plan or an API key (M4).

---

## 4. How it works (big picture)

```mermaid
flowchart LR
    subgraph Browser["Browser (laptop / phone via Tailscale)"]
        UI[Web UI<br/>tasks · spec · review]
    end

    subgraph Server["Home server — one Docker container"]
        API[Server<br/>Node/Bun + TS]
        DB[(SQLite)]
        Q[Task queue<br/>+ usage limiter]
        CODE[Code intel<br/>tree-sitter + LSP]
        WT[Git worktrees<br/>one per task]
        CC[claude CLI<br/>official binary]
        CX[codex CLI<br/>app-server]
    end

    GH[(GitHub)]

    UI <--> API
    API <--> DB
    API --> Q
    Q --> CC
    Q --> CX
    CC --> WT
    CX --> WT
    CODE --> WT
    API --> CODE
    API <--> GH
```

**In words:**

- The **server** holds the tasks and their state (SQLite).
- The **queue** starts agent runs, puts interactive requests first, and pauses and resumes runs when the plan limit is hit (§8.2).
- **Agents** are the official `claude` and `codex` programs, logged in once on the server. Each task gets its own **git worktree**, so tasks don't collide.
- **Code intel** parses the code (tree-sitter, language servers). It gives Ask the code around a change, call graphs and citation checks.
- **GitHub** is where branches and PRs go when work is approved.

---

## 5. The pipeline

### 5.1 Stages

```mermaid
flowchart TD
    A[📝 Task / idea / bug] --> B[🤖 Spec<br/>goal · acceptance criteria · touch map]
    B --> G1{👤 Approve spec?}
    G1 -- change it --> B
    G1 -- yes --> C[🤖 Implement<br/>in worktree]
    C --> D[🤖 Verify<br/>tests · lint · AI review]
    D -- fails --> C
    D -- passes --> G2{👤 Review<br/>important parts only}
    G2 -- request changes --> C
    G2 -- approve --> E[🔀 Open / update GitHub PR]
    E --> G3{👤 Merge}
    G3 --> F[✅ Done]
```

🤖 = AI does it. 👤 = human gate. Gates can be turned on or off per rule in `tigermilk.yaml`.

### 5.2 Task states

```mermaid
stateDiagram-v2
    [*] --> Backlog
    Backlog --> Speccing
    Speccing --> AwaitingSpecApproval
    AwaitingSpecApproval --> Speccing: changes requested
    AwaitingSpecApproval --> Implementing: approved
    Implementing --> Verifying
    Verifying --> Implementing: checks failed
    Verifying --> AwaitingReview
    AwaitingReview --> Implementing: changes requested
    AwaitingReview --> ReadyToMerge: approved
    ReadyToMerge --> Done: merged
    Implementing --> Blocked: agent asks a question
    Blocked --> Implementing: human answers
```

Any AI stage (Speccing, Implementing, Verifying) can also be **Waiting for limit**. It goes back to the same stage when the plan resets (§8.2).

### 5.3 What the spec contains

The spec is short. It exists so a human can catch a wrong direction **before** code is written. It has two parts, written together by the spec agent.

**The page** explains the change: what will be different, how it will work, what was decided and what could go wrong, readable in under 3 minutes, with a diagram when a flow, a state or a structure changes. `spec.format` in `tigermilk.yaml` picks HTML (default) or Markdown. An HTML page is shown in the sealed card of §6.5 with a stricter rule: none of its scripts run and it loads nothing.

**The contract** is data, because the build, the locks, the checks and the review use it:

- **Goal**: one or two sentences.
- **Acceptance criteria**: a checklist.
- **Touch map**: the files and modules the agent expects to change, each tagged **important** or **boring** by the rules (§7).

At the gate you can:

- **Ask** about the spec in a chat (§6.5, read only). Answers don't change the spec.
- **Change** it by saying what to change. The agent rewrites both parts together from the current draft, your edits and the chat. Every draft is kept and you can go back to one.
- **Edit** the contract by hand and lock paths. The page then says it is older than your edits.

The build gets the contract and the page. Where they differ, the contract wins.

Example touch map:

| Path                         | Why                     | Class        |
| ---------------------------- | ----------------------- | ------------ |
| `src/billing/charge.ts`      | add retry on 502        | 🔴 important |
| `src/billing/charge.test.ts` | tests for retry         | ⚪ boring    |
| `src/types/payment.ts`       | add `retryCount` field  | ⚪ boring    |

---

## 6. The review UI (the main feature)

This is what makes the product different. Research found no product that explains each change of an AI and checks it against what you asked (see §12).

### 6.1 Layout

```
┌───────────────────────────────────────────────────────────────────────┐
│ Task #42  Retry failed charges          Spec ✓   Verify ✓   Review ◐   │
├──────────────────┬────────────────────────────────────────────────────┤
│ IMPORTANT (2)    │  src/billing/charge.ts                              │
│ ● charge.ts      │                                                     │
│ ● webhook.ts     │  export async function chargeCard(...) {            │
│                  │        ┌────────────────┐                           │
│ BORING (5)  ▸    │  ■     │ Tries again on │  ← the card of a change   │
│  + 3 DTOs        │        │ a 502. Ask Fix │                           │
│  + 2 test files  │        └────────────────┘                           │
│                  │    ...                                              │
│                  │                                                     │
│                  │  ┌─ Ask: Tries again on a 502 ────────────────┐     │
│                  │  │ Q: why 3 retries and not 5?                │     │
│                  │  │ A: spec says max 3 (acceptance #2) …       │     │
│                  │  └────────────────────────────────────────────┘     │
└──────────────────┴────────────────────────────────────────────────────┘
```

### 6.2 Important vs boring

- **Important** files are shown in full and **must** be reviewed before approval.
- Files that `.gitattributes` on the base branch marks `linguist-generated` are boring, unless a rule says important, and are not sent to the AI.
- **Boring** files are collapsed into one-line summaries ("added 3 DTOs, updated 2 tests"). You can expand them, but you don't have to read them to approve.

### 6.3 Why it changed, and what was asked

**Why this file changed** is above the code: 2 to 4 sentences for someone who doesn't know the code. A new important file also lists its 1 to 5 key behaviors there.

**The card of a change.** A change is one unbroken run of added or removed lines. Point at it, tap it, or use the mark beside it:

- a title and a short reason: the purpose, not what the code does line by line
- the line of code that shows it. TigerMilk looks for that line in the change; if it isn't there, or the AI wasn't sure, the note says **Likely**
- **Ask about this change** and **Fix this…**

Notes are written for the important files. Any other file has a button to explain it. Obvious changes (imports, formatting) get no card.

**What you asked.** The review lists what the human asked and which changes each ask wrote. No AI is used to match them:

- A task: its text and what you typed since, matched to the commits TigerMilk made after each run.
- Anything else: the session logs of Claude Code, Codex and Copilot on the machine TigerMilk runs on, matched line by line. A discussion counts with your messages.

Then one AI call checks each file against the asks (and the task's spec). Files that do something nobody asked for, or that no agent wrote, are marked **not asked** and listed first.

### 6.4 Ask

**Ask** opens a small chat on a change or a file.

- Context sent to the agent: the change, what the page said about it, the function around it with its callers and callees, and the intent.
- Answers are **saved as review notes**, so you can find past Q&A later instead of asking again.

```mermaid
flowchart LR
    P[What was asked] --> O[🤖 Overview: important files, why each changed]
    O --> N[🤖 Notes on the changes of important files]
    N --> C[Quoted lines are looked up in the code]
    N --> S[🤖 Each file against what was asked]
```

### 6.5 Discussions

A place to talk to an agent (`claude` or `codex`) about a repository without starting a task. It ends in a pull request, a task, or just an answer.

- Each discussion has one agent session and its own git worktree and branch. The agent can read, run and change code there, and look things up on the web. It never commits or pushes.
- Replies show while they are written. The agent stays open during the talk: it reads a message you send meanwhile, and a stop needs no restart. Another model counts at Claude's next step, and from your next message on for Codex. After 10 quiet minutes the agent closes, and your next message continues the session.
- The agent can ask you to choose between options. Click one or answer in your own words. Older Codex models and the chat about a spec ask in plain text. At the plan limit a discussion waits and goes on like a task (§8.2).
- Claude can start subagents for separate questions, at most 4 at once (`discussions.subagents`). They only read files and the web; Claude itself makes every change. The chat lists what each one is doing and what it reported, and Stop ends them too. A message you send meanwhile is read when they are done. The chat about a spec has no subagents, and neither has Codex: its subagents could write.
- You pick the model and the effort, also between replies. The list, with exact versions, comes from the agent's own CLI.
- Each finished reply says how long it took and its tokens. Under the message box: how full the context is, the tokens, and the CLI's cost estimate. A number the CLI doesn't report is left out. Stopped replies are not counted.
- You can paste or attach images. They are saved in the worktree, in a folder git ignores, and the agent gets their paths.
- **HTML card**: a reply can hold a whole HTML page. It shows as a card in the chat, with Full screen and New tab. The agent designs it as a normal web page: a small one is shown whole, a big one is zoomed out in a window that scrolls. The page is sealed: it runs its own scripts, but has its own origin (CSP `sandbox`), so it can't read TigerMilk's storage or call its API.
- **Open PR**: the agent drafts title and description, you edit them, and TigerMilk commits, pushes and opens it. Then the verify commands run and the review (§6) opens. Merge in TigerMilk needs passed checks and your approval. Request changes goes to the discussion's agent. The agent is told with your next message when the pull request was opened, updated, merged or closed, here or on GitHub.
- **Make a task**: press the button or ask for it in the chat. The agent drafts it from the talk, you edit it, and when you press Start task it starts in the pipeline (§5) with its own branch. Code changed in the discussion is not carried over.

---

## 7. Configuration: `tigermilk.yaml`

This file lives in the repo and is reviewed like code. The UI shows and edits the same text.

```yaml
version: 1

agents:
  default: claude          # claude | codex
  spec: claude
  implement: claude
  review: codex            # a second opinion from a different model

spec:
  format: html             # html (a page with diagrams) | md

limits:
  max_parallel_runs: 2
  reserve_for_review: 85%  # background runs stop here; the rest is for questions
  max_retries: 3           # for real errors; limit pauses don't count

importance:                # first matching rule wins
  - path: "src/auth/**"
    class: important
  - path: "src/billing/**"
    class: important
  - path: "**/migrations/**"
    class: important
  - path: "**/*.test.*"
    class: boring
  - path: "**/generated/**"
    class: boring
  - default: boring
  ai_flags: true           # AI may raise a boring file to important (e.g. public API change)

gates:
  spec_approval: true
  code_review: important_only   # all | important_only | off
  merge: human

verify:
  commands:
    - pnpm test
    - pnpm lint

git:
  host: github
  branch_prefix: tigermilk/
```

`tigermilk.yaml` and everything in `.tigermilk/` are always important, so no rule can hide a change to the rules.

**How a file gets classified:**

```mermaid
flowchart LR
    F[Changed file] --> R{Matches a rule?}
    R -- yes --> C1[Rule's class]
    R -- no --> C2[default]
    C1 --> AI{AI flags it risky?}
    C2 --> AI
    AI -- yes --> I[🔴 important]
    AI -- no --> K[keep class]
    I --> H{👤 Override?}
    K --> H
    H --> Final[Final class]
```

### 7.1 Prompts

Every prompt is a Markdown file in [`server/prompts`](server/prompts/README.md). A repo replaces one with a file of the same name in `.tigermilk/prompts/`. Only the answer formats are fixed, because code reads them. Each run keeps the exact text it sent, next to its log.

### 7.2 Models, own steps, skipped stages

The Settings page shows every option with its default.

```yaml
agents:
  spec: { use: claude, model: opus, effort: high }   # or just: spec: claude
  discussion: codex                    # a new discussion, until you pick another agent there
  explain: { use: claude, model: haiku }   # the summary and the notes on the review page

instructions: [CLAUDE.md]              # files every agent gets after its role

tools:                                 # what Claude may use (read, edit, discuss, subagent)
  read: [Read, Grep, Glob, WebFetch]   # read and subagent: nothing that writes or runs commands

discussions: { subagents: 4 }            # 0 = none
verify: { commands: [npm test], timeout: 10m }
git: { merge_method: squash }          # merge | squash | rebase, on GitHub

steps:                                 # run after the code is written
  - name: security-check
    after: implement                   # implement | verify
    prompt: .tigermilk/steps/security-check.md   # or  command: npm audit
    tools: read                        # read | edit (edit only after implement)
    on_fail: implement                 # implement: back to the agent | ask_me: you decide

skip: [spec]                           # spec, ai_review
```

A step runs an agent with your instructions, or a command. When it finds something, the code goes back to the implementing agent (it counts as a retry), or the task stops and asks you. Without a spec there is no spec approval and there are no locks. The review and the merge can't be replaced.

A task keeps the pipeline it started with; Retry takes the current one. Discussions, `git`, `limits` and the review page use the files as they are now.

`instructions` files are always important in a review, like `tigermilk.yaml`. Settings of the server are not here but in its own file ([guide](docs/guide.md#the-server)), because agents can change files in a repo.

---

## 8. Agents and subscriptions

### 8.1 How we call the models

We **don't** call model APIs ourselves and we **don't** read or store login tokens. We run the official programs:

| Provider  | How                                                         | Login                         |
| --------- | ----------------------------------------------------------- | ----------------------------- |
| Anthropic | the local `claude`: started per run for tasks, kept open through `@anthropic-ai/claude-agent-sdk` for discussions | `claude auth login` on server |
| OpenAI    | `codex app-server` (JSON-RPC)                               | `codex login` (device code)   |

This is the same approach T3 Code uses.

### 8.2 Hitting the plan limit

The point is automation, so the plan's usage limit **will** get hit. That is a normal state, not an error. No work is lost and nothing needs a human to restart it.

**When a run hits the limit:**

1. The runner sees the limit message from the CLI and reads the reset time from it. If no time is given, it waits with growing gaps (15 min, 30 min, 1 h…).
2. The run goes to **Waiting for limit**. Its worktree and agent session are kept.
3. The queue stops starting new runs on that provider.
4. At the reset time the run **resumes the same session** (`claude --resume <id>` / the same codex thread), so it continues where it stopped.
5. The UI shows "paused until 14:30", and a notification is sent on pause and on resume.

```mermaid
stateDiagram-v2
    Running --> WaitingForLimit: limit message
    WaitingForLimit --> Running: reset time reached → resume session
    Running --> Done
    Running --> Failed: real error, after N retries
```

**Keeping the review UI usable:** Ask and explanations you ask for are short and the user is waiting for them, so they always go **before** background runs in the queue. Background runs stop at `reserve_for_review` (e.g. 85% of the plan window), leaving the rest for interactive use. The usage % comes from the CLI when it reports it; otherwise the server estimates it from tokens used in the current window.

**Still in place:**

- **Max parallel runs** (default 2).
- **No retry storms**: real errors back off and give up after N tries. A limit pause is not counted as a retry.
- **No switching between accounts** of the same provider to get around limits.
- Agents get **small, focused context** (spec + touch map), not the whole repo every time, so the plan lasts longer.

### 8.3 One user, one login

The product is **single-user** (decided). The only person using the instance is the owner of the logged-in plan.

- **Why:** Anthropic says third parties must not route other users' requests through a Pro/Max plan. A team sharing one person's plan can count as that, and the account can get blocked. One user on their own plan avoids this.
- **Signing in happens outside TigerMilk**, with `claude auth login` in a terminal on the server. Anthropic doesn't let other apps offer a Claude sign-in or pass its codes along ([rules](https://code.claude.com/docs/en/legal-and-compliance), checked 23 December 2026), so the welcome page only shows the command and checks `claude auth status`.
- **Still to watch:** heavy unattended use is less common than a person at a keyboard. We only use the official CLIs and never switch accounts to get around limits (§8.2). Re-check the current Anthropic and OpenAI terms before each release.
- **Later (M4):** credentials sit behind one interface (`AgentCredentials`), so teams can be added with **per-user logins** or **API keys**, never one shared plan.

---

## 9. Data model (core)

```mermaid
erDiagram
    REPO ||--o{ TASK : has
    TASK ||--o| SPEC : has
    TASK ||--o{ RUN : has
    TASK ||--o{ APPROVAL : needs
    RUN ||--o{ CHANGED_FILE : produces
    TASK ||--o{ TASK_COMMIT : has
    CHANGED_FILE ||--o{ NOTE : has
    CHANGED_FILE ||--o{ ASK_THREAD : has

    TASK {
        int id
        text title
        text state
    }
    SPEC {
        text goal
        json criteria
        json touch_map
    }
    RUN {
        text stage
        text agent
        text worktree
        text status
        int tokens
    }
    CHANGED_FILE {
        text path
        text class
        text class_source
        text summary
    }
    TASK_COMMIT {
        text sha
        text agent
        datetime at
    }
    NOTE {
        json blocks
        text title
        text text
        text evidence
        bool unsure
    }
    ASK_THREAD {
        json blocks
        json messages
    }
    APPROVAL {
        text gate
        text decision
        datetime at
    }
```

---

## 10. Tech stack

| Part        | Choice                                          | Why                                         |
| ----------- | ----------------------------------------------- | ------------------------------------------- |
| Server      | TypeScript on Node or Bun                       | Claude Agent SDK is TS; one language everywhere |
| UI          | React + Monaco (or CodeMirror 6)                | Monaco has hover and inline widgets built in |
| DB          | SQLite                                          | Zero setup on a home server                 |
| Code intel  | tree-sitter + LSP (tsserver, pyright, rust-analyzer) | Symbols, references, call graph, citation checks |
| Git         | worktree per task, GitHub via `gh` / GitHub App | Simple, isolated                            |
| Auth        | one password, or none behind Tailscale          | Single user                                 |
| Deploy      | One Docker image, access via LAN or Tailscale   | Home server friendly                        |
| License     | Open source                                     | People need to trust what touches their code and login |

**Languages supported first:** TypeScript/JavaScript, Python, Rust.

**Frontend rules:** see [FRONTEND.md](FRONTEND.md) (plain CSS, few and wrapped dependencies, components styled from the parent).

---

## 11. Roadmap

```mermaid
flowchart LR
    M1["<b>M1 · Review UI (MVP)</b><br/>point at any branch/PR<br/>why · what you asked · ask · important/boring"]
    M2["<b>M2 · Agents</b><br/>claude/codex runner<br/>worktrees · usage limiter"]
    M3["<b>M3 · Pipeline</b><br/>spec + touch map<br/>gates · tigermilk.yaml"]
    M4["<b>M4 · Team + sync (later)</b><br/>accounts · GitHub Issues / Linear<br/>per-user logins only"]
    M1 --> M2 --> M3 --> M4
```

### M1 — MVP: review UI only

Proves the main idea on code that already exists (written by a human, Claude Code, anything).

- [ ] Open a repo + branch (or GitHub PR) and compute the diff
- [ ] Classify files from `tigermilk.yaml` `importance` rules, with AI flags
- [ ] Important files in full, boring files collapsed with summaries
- [ ] Why each file and each change was made, checked against the code
- [ ] What was asked, matched to the changes; files nobody asked for are marked
- [ ] Ask: a thread per change or file, saved as notes
- [ ] TS/JS, Python, Rust
- [ ] Runs in Docker, single user on their own login

**Done when:** a reviewer can understand and approve a 500-line AI PR faster than on GitHub, and can say what the important parts do.

### M2 — Agents

Runner for `claude` and `codex`, worktrees, queue, usage meter, pause and resume at the plan limit (§8.2).

### M3 — Pipeline

Spec with touch map, the three gates, verify commands, PR creation.

### M4 — Team and sync

Only after the single-user product works. Accounts and roles, who-approved history, GitHub Issues / Linear sync. Each member signs in to **their own** plan or uses an API key. A shared plan is never supported.

---

## 12. Landscape (research, Dec 2026)

| Product                    | What                                | Self-host | Use your own sub | Review / comprehension         |
| -------------------------- | ----------------------------------- | --------- | ---------------- | ------------------------------ |
| **Warp Factories**         | `tigermilk.yaml`, foreman + role agents, gates | VPC option | via own harness | gates; merge stays human |
| **T3 Code**                | GUI that drives claude/codex CLIs; adding workflows | ✅ | ✅ | diff pane + line comments |
| Factory.ai (Droids)        | CLI + cloud agents                  | partial   | API keys only    | —                              |
| Devin                      | Cloud SWE agent                     | ❌        | ChatGPT plan     | Devin Review (PR chat), DeepWiki |
| GitHub Copilot agent       | Issue → draft PR                    | ❌        | ❌               | normal PR UI                   |
| Cursor Cloud Agents        | Background agents                   | ❌        | ❌               | Bugbot, Graphite               |
| OpenAI Codex cloud         | Cloud agent                         | ❌        | ✅ ChatGPT        | —                              |
| Claude Code GH Actions     | Agent in CI                         | ✅ runners | ✅               | PR comments                    |
| OpenHands                  | Open-source agent                   | ✅        | API keys         | —                              |
| Conductor                  | Mac app, parallel agents            | local     | ✅               | diff view                      |
| Vibe Kanban                | Kanban board running CLI agents     | ✅        | ✅               | diff view                      |
| Sculptor (Imbue)           | Parallel agents in containers       | local     | ✅               | —                              |
| CodeRabbit                 | AI PR review                        | ❌        | n/a              | walkthroughs, diagrams, "Change Stack" |
| Linear agents              | Assign issue to an agent            | ❌        | varies           | —                              |

**Gap we target:** nobody combines (a) a factory you host at home on your own subscription with (b) a review UI built for *understanding*: a reason on every change, a check against what you asked, ask-per-change, important/boring split.

---

## 13. Risks and open questions

| Risk / question                                   | Plan                                                    |
| ------------------------------------------------- | ------------------------------------------------------- |
| Claude plan used by others → account blocked      | Single-user only; teams later with own logins/API keys  |
| Automation hits the plan limit often              | Pause, resume same session at reset; review goes first  |
| AI explanations can be wrong                      | Quoted lines are looked up in the code; else "Likely"   |
| Provider policies change                          | Only use official binaries; keep an API-key backend      |
| Notes go stale after new commits                  | Cache key = file + hash of its changes; redone on change |
| Language server setup in Docker (3 languages)     | Ship LSPs in the image; fall back to tree-sitter only   |
| T3 Code may grow into this space                  | Stay focused on the comprehension UI; that's the moat   |
| Product name                                      | TigerMilk (was Factory until 2026-12-23)                |
