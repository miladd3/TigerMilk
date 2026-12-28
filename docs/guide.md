# TigerMilk guide

Everything beyond the [README](../README.md): all features, servers, configuration, tests and the code layout.

> **Installed before 23 December 2026?** The app was called Factory then. An update keeps your folders, service and data under the old name, so read `factory` where this page says `tigermilk` in a path or a command, and `FACTORY_` for settings. Repositories with `factory.yaml` and `.factory/` keep working too.

## Features

This build covers milestones M1–M3:

- **M1 review UI**: any local branch or GitHub pull request. Important files in full, boring files collapsed with an AI summary (rules from `tigermilk.yaml`, AI flags, your override). Why each file changed, and a card on each change with the reason and the line that proves it; what you asked the agent, matched to the changes it wrote, with a warning on files nobody asked for; Ask about a change or a file, saved as review notes. tree-sitter code intel for TypeScript/JavaScript, Python and Rust.
- **M2 agents**: `claude` (stream-json) and `codex` (`app-server`) runners, one git worktree per task, a queue where Ask and explanations you ask for always go first, background runs that stop at `reserve_for_review`, and pause/resume of the same agent session at the plan limit (SPEC §8.2).
- **M3 pipeline**: spec with touch map, the three gates (spec, code review, merge), verify commands plus an AI second-opinion review, PR creation, merge, and a `tigermilk.yaml` editor.

The home page is one box. It starts a discussion, unless you switch it to **Build**, which starts a task or adds it to the backlog (tasks take no images or model pick). Right under it, **Needs you** lists the tasks and discussions that wait for you, in all repositories; then come your recent discussions and one line that counts the tasks being built and in the backlog, linking to the Board. **Show all** opens `/discussions`, the full list, when the home page can't hold it.

On top of the pipeline, a task is a conversation:

- **Type on a task at any time.** What a message does depends on the state: while an agent works it is stopped, given the message, and resumed in the same session; at the spec gate it asks for a new draft; when blocked it answers; at review or merge it sends the code back; on a failed task it retries with it.
- **Read the spec as a page**: the agent writes HTML with diagrams (or Markdown, `spec.format` in `tigermilk.yaml`). Ask about it in a chat, say what to change to get a new draft, or go back to an earlier one.
- **Edit the spec at its gate**: goal, criteria, and each touch-map path as Important, Boring or Don't touch. A class you pick wins in the review. Locked paths (files or globs) are listed in the agent's prompt, and any change to them is reverted after the run, logged, and sent back to the agent. Unlock from the task page.
- **Preview**: with `preview.command` in `tigermilk.yaml`, TigerMilk runs the task's branch (and, to compare, the base branch) on a free `$PORT` and shows it in the page.
- **Fix this** in the review: click a line number, or "Fix this…" on the card of a change, to save a change request. Open fixes go to the agent with Request changes and block Approve until then.
- **Discussions**: talk freely to `claude` or `codex` about a repository, see HTML pages it draws as cards in the chat, and turn the talk into a pull request or a pipeline task (SPEC §6.5).
- **Board**: every task in the stage it is in (Spec, Build, Review), the ones that wait for you first. Cards move by themselves; a question or a failure stays in the stage where it happened.
- **What next?** on a merged task starts a follow-up task from what you type and the AI review's leftover notes.

Every page works on a phone (FRONTEND.md §7).

## Run it locally

Needs Node 24 or newer (tested on 26), git, and the `claude` CLI logged in (`claude auth login`). `codex` is optional (`codex login`).

```bash
npm install
npm run tigermilk          # builds the UI and serves http://127.0.0.1:4317
```

Then on the home page, add a repository path (a local clone). For a quick look without your own repo:

```bash
npm run demo             # serves an example review on http://127.0.0.1:4318 and prints its link
```

The demo needs no agent and no account: its explanations and answers were written in advance (`scripts/demo-agent.ts`). It keeps everything in `data/demo` and starts fresh each time. To have your own agent review the same change, run `bash scripts/make-demo.sh`, start TigerMilk, and open **Review** with the repository `data/demo/shop` (absolute path) and the branch `tigermilk/retry-charges`.

Development with hot reload: `npm run dev` (API on :4317, UI on :5173).

## Run it on a server

On a Linux server (Intel/AMD or ARM), either way:

| | Docker (default) | Native |
| --- | --- | --- |
| Run as | root or a sudo user | a user made for TigerMilk, without sudo or docker |
| Command | `curl -fsSL https://raw.githubusercontent.com/miladd3/tigermilk/main/install.sh \| sh` | `curl -fsSL https://raw.githubusercontent.com/miladd3/tigermilk/main/install.sh \| sh -s -- --native` |
| Agents are kept from the server by | the container | the user's own rights |
| Tools agents can use | Node, Python, a C compiler (in the image) | whatever the server has |
| Previews | not yet | yes |
| Data | Docker volume `tigermilk-data` | `~/.local/share/tigermilk/data` |

Both print the address and a setup code. Open the address, enter the code, choose a password, connect GitHub and pick a repository.

**Sign in to Claude** in a terminal on the server: the installer and the page both show the command (`claude auth login`, run inside the container with Docker). Add `--console` to pay per use through the Claude Console instead of using a plan. The sign-in is between you and Claude Code: TigerMilk never sees it, only asks `claude auth status` if there is one. It stays when you update.

**Updating**: when `main` has something newer, an **Update** button appears at the top of every page, with the list of changes. On a native install it updates TigerMilk: it builds the new version while the old one keeps working, restarts, and goes back to the old one if the new one does not start. Running tasks continue by themselves after the restart; an answer in a discussion that was cut off waits for **Continue**. In Docker the button only shows the command to run on the server. Running the install command from the table again also updates, both ways. Data and settings are kept.

Docker installs Docker if needed and offers Tailscale for private HTTPS access. Native installs Node.js and the `claude` CLI into the user's home and runs TigerMilk as a systemd user service (`systemctl --user status tigermilk`, `journalctl --user -u tigermilk -f`); it needs `git` and `curl`, and refuses to run as root or as a user in the `sudo`, `docker` or similar groups, because agents get that user's rights. Its settings are in `~/.config/tigermilk/env` ([the server](#the-server)).

To build from a checkout instead of downloading the image: `sh install.sh --build .`

- **Where it listens**: with Tailscale, only there. On a private network, on port 4317 over plain HTTP. On a server with a public address, only on the server itself (use the printed `ssh -L` line). `TIGERMILK_BIND` overrides this. Cloud servers behind NAT look like a private network: keep the provider's firewall closed.
- **Forgot the password**: `cd /opt/tigermilk && sudo docker compose exec tigermilk node server/reset-password.ts && sudo docker compose restart`, then read the new code with `sudo docker compose exec tigermilk cat /data/setup-code`. Native: `cd ~/.local/share/tigermilk/app && TIGERMILK_DATA_DIR=../data ../node/bin/node server/reset-password.ts && systemctl --user restart tigermilk`, code in `~/.local/share/tigermilk/data/setup-code`.
- **Uninstall native**: `systemctl --user disable --now tigermilk`, then delete `~/.local/share/tigermilk`, `~/.config/tigermilk` and `~/.config/systemd/user/tigermilk.service`.
- **codex** (optional): `cd /opt/tigermilk && sudo docker compose exec tigermilk codex login --device-auth`.
- **More tools for your projects**: the image has Node, Python and a C compiler. For others, build an image `FROM tigermilk:local` and install with `TIGERMILK_IMAGE=your-image sh install.sh`.
- **Your own compose changes** go in `/opt/tigermilk/compose.override.yaml`.
- **Previews** don't work in Docker yet: their ports are not published.
- **Several GitHub accounts**: on the welcome page, **Add another account** takes one token per account, or per organization, because a fine-grained token covers one owner. TigerMilk uses the account that has access to the repository, and tries the next one when GitHub refuses. When more than one has access, choose which in the repository's settings; its pull requests are then opened in that name.
- **Agents run as the same user as TigerMilk** (in the container, or the native user), so treat what it can read (including the saved GitHub tokens) as readable by agents. Give each token only the repositories TigerMilk works on.

## Configuration

Everything is a file. Without any of them, TigerMilk uses its defaults.

| To change | Edit | Counts from |
| --- | --- | --- |
| How TigerMilk works on a repository: agents, models, effort, your instructions, tools, subagents, limits, gates, checks, own steps, merging | `tigermilk.yaml` in that repository | the next task or message |
| The words agents get, and the texts of commits and pull requests | `.tigermilk/prompts/` in that repository | the next task or message |
| The server: how much runs at once, waiting times, notifications, default models | the server's settings file | a restart |

Agents can propose changes to the files in a repository like any other change, and the review always marks those important. TigerMilk reads the repository's main checkout, so a proposal does nothing until you merge it.

These stay fixed on purpose:

- **Merging needs you.** No file can turn that off.
- **Agents that only read can't be given tools that write**, and agents never get TigerMilk's secrets.
- **Password, address and GitHub token** are only in the server's settings, never in a repository.
- **The answer formats**, because TigerMilk's code reads the answers, and **the look of the app**.

### A repository

`tigermilk.yaml` is also editable on the Settings page, which shows every option with its default. A name TigerMilk doesn't know, like a typing mistake, is reported there, and no task starts until it is fixed. See SPEC §7. Note the importance list form: `- default: boring` and `- ai_flags: true` are list items (the SPEC example puts `ai_flags` after the list, which is not valid YAML).

Preview, to try a task's branch in the browser:

```yaml
preview:
  command: npm run dev -- --port $PORT   # must listen on $PORT; runs in the task's worktree
  path: /                                # page to open
```

The command runs with TigerMilk's secrets removed, in its own process group (stopped with the task, on merge, and when TigerMilk exits). `timeout: 2m` is how long it may take to start listening.

The prompts are explained in [`server/prompts`](../server/prompts/README.md).

### The server

One `NAME=value` per line in:

| Install | File | Then |
| --- | --- | --- |
| Docker | `/opt/tigermilk/tigermilk.env` | `cd /opt/tigermilk && sudo docker compose up -d` |
| Native | `~/.config/tigermilk/env` | `systemctl --user restart tigermilk` |
| A checkout | `tigermilk.env` in it | start it again |

Updates keep the file. In Docker, leave `PORT`, `HOST` and `TIGERMILK_DATA_DIR` out of it: the port and address are chosen when you install.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT`, `HOST` | `4317`, `127.0.0.1` | Where to listen |
| `TIGERMILK_PASSWORD` | none | One password, for the login page (or HTTP basic auth from scripts). Without it, keep the server on localhost or behind Tailscale |
| `TIGERMILK_SETUP` | none (`1` in Docker) | Stay locked until the setup code is entered and a password chosen |
| `TIGERMILK_REPOS` | `./data/repos` | Where repositories picked from GitHub are cloned |
| `TIGERMILK_DATA_DIR` | `./data` | SQLite database and worktrees |
| `TIGERMILK_MODEL_FAST` / `TIGERMILK_MODEL_SMART` | `haiku` / `sonnet` | claude models for the explanations on the review page and for everything else |
| `TIGERMILK_MODEL_CODEX` | codex default | codex model |
| `GITHUB_TOKEN` | none | A GitHub account that is always connected, next to those added on the welcome page. For PR review, push and PR creation (fine-grained token: contents and pull requests read/write) |
| `TIGERMILK_MAX_DISCUSSIONS` | `2` | How many discussions can be answered at the same time, next to the task runs |
| `TIGERMILK_MAX_INTERACTIVE` | `3` | The same for questions and explanations on the review page |
| `TIGERMILK_SESSIONS` | on | `0` stops the review from reading the session logs of Claude Code, Codex and Copilot on this machine to find what was asked (reviews of tasks don't need them) |
| `TIGERMILK_VSCODE_USER` | found by itself | VS Code `User` folder with the Copilot chats, when it is not in the usual place |
| `TIGERMILK_NOTIFY_URL` | none | Webhook for pause/resume and "needs you" notifications (ntfy-compatible POST) |
| `TIGERMILK_WINDOW_TOKENS` | none | Token budget of one plan window, used only when a CLI doesn't report its usage |
| `TIGERMILK_ALLOWED_HOSTS` | none | Extra host names (comma separated) the UI may be opened by when no password is set. Without a password, only IP addresses, `localhost` and Tailscale `*.ts.net` names are accepted (protection against DNS rebinding) |
| `TIGERMILK_VERIFY_TIMEOUT_MS` | 600000 | Timeout for each verify command (the whole process group is killed), when `tigermilk.yaml` has no `verify.timeout` |
| `TIGERMILK_PREVIEW_TIMEOUT_MS` | 120000 | The same for `preview.timeout` |
| `TIGERMILK_RETRY_BASE_MS` | 30000 | Wait before the first retry of a failed run; it doubles each time |
| `TIGERMILK_LIMIT_BACKOFF_MS` | 900000 | Wait at a plan limit that doesn't say when it ends; it doubles each time |
| `TIGERMILK_PR_POLL_MS` | 120000 | How often TigerMilk checks whether PRs were merged or closed on GitHub |

Agents and verify commands run with TigerMilk's secrets removed from their environment (`GITHUB_TOKEN`, `TIGERMILK_*`, API keys).

## Configure the pipeline

- **Prompts**: copy one from [`server/prompts`](../server/prompts/README.md) to `.tigermilk/prompts/` in your repo and edit it. That page lists all of them.
- **Models, your own steps, skipped stages**: in `tigermilk.yaml`, see [SPEC §7.2](../SPEC.md#72-models-own-steps-skipped-stages).
- **What an agent really got**: open **Log** on a run of a task, then "What the agent was sent".

New tasks use your edits at once, committed or not. A running task keeps the pipeline it started with.

## Tests

```bash
npm test                 # unit + API tests (fake claude/codex CLIs, fake GitHub, throwaway repos)
npm run e2e              # Playwright: desktop 1366x860 and phone 390x844 with touch
npm run typecheck
SHOTS=1 npx playwright test e2e/screens.spec.ts   # screenshot tour into test-results/shots
```

No test touches real GitHub or spends your plan, except the opt-in smoke test: `node scripts/smoke-real-claude.ts` runs one small task on a throwaway repo with the real `claude` CLI.

## Testing against real GitHub

With `gh` logged in (scope `repo`): `node scripts/smoke-real-github.ts`. It creates one private throwaway repository on your account and checks, with the real `claude` CLI and real GitHub: reviewing an outside PR (M1), a task through to a PR that TigerMilk opens and merges (M3), a PR merged on GitHub being noticed, a PR closed on GitHub failing its task, and that the token never lands in the database or logs. The token comes from `gh auth token` into the server's environment only. The script prints the command to delete the repository afterwards.

Doing the same by hand:

Use a throwaway repository you own:

```bash
# 1. a throwaway repo and a fine-grained token limited to it (contents + pull requests: read/write)
gh repo create tigermilk-sandbox --private --clone && cd tigermilk-sandbox
printf 'export function add(a: number, b: number) {\n  return a + b\n}\n' > math.ts
cat > tigermilk.yaml <<'EOF'
version: 1
agents: { default: claude, spec: claude, implement: claude, review: claude }
gates: { spec_approval: true, code_review: important_only, merge: human }
importance:
  - path: "**/*.ts"
    class: important
  - default: boring
  - ai_flags: true
verify: { commands: [] }
git: { host: github, branch_prefix: tigermilk/ }
EOF
git add -A && git commit -m init && git push -u origin main

# 2. start TigerMilk with the token
cd /path/to/tigermilk && GITHUB_TOKEN=github_pat_... npm run tigermilk

# 3. in the UI: add the repo path, create a task ("add a subtract function"), approve the spec,
#    open the review, mark the important file reviewed, approve. A PR appears on GitHub; click Merge.
# 4. M1 on a PR: Review > Pull request > the PR number.
```

## Layout

`server/` (Node, no framework) and `web/src/` (Vue 3) have the same folders, one per feature:

| Folder | What is in it |
| --- | --- |
| `tasks/` | A task from spec to merge, and its preview |
| `review/` | The review page: diff, notes, what was asked, Ask, fixes |
| `discussions/` | Chat with an agent, hand-off to a pull request or a task |
| `repos/` | The list of repositories and `tigermilk.yaml` |
| `setup/` | Login, connecting GitHub and Claude |
| `update/` | Noticing a new version of TigerMilk, and installing it |
| `shared/` | What more than one feature uses |

Only in `server/`: `app.ts` lists every API route, `agents/` runs the `claude` and `codex` CLIs and their queue, and `prompts/` holds every prompt and the texts of commits and pull requests.

In `server/tasks/`, each file has one job:

| File | What it does |
| --- | --- |
| `actions.ts` | The buttons: create, start, approve the spec, answer, retry, delete |
| `messages.ts` | What a message typed on a task does |
| `read.ts` | What the pages show |
| `runs.ts` | Starts a stage, waits for plan limits, retries, and picks what comes next |
| `stage-spec.ts`, `stage-build.ts`, `stage-checks.ts` | What each stage does |
| `merge.ts` | Opens the review and the pull request, and merges |
| `stages.ts`, `spec.ts`, `worktree.ts`, `call-agent.ts`, `store.ts` | What the files above build on: the settings, the spec, the task's copy of the code, the agent, the database |
| `preview.ts` | Runs the app from a task's code |

Next to them: `shared/` (types both sides use), `test/` (unit and API tests, fakes), `e2e/` (Playwright) and `docs/notes/` (decisions and surprises, one per file).
