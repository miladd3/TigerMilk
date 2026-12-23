The pipeline is configured with files in the repo, without a screen for it: prompts in `.tigermilk/prompts`, everything else in `tigermilk.yaml`. The owner decided this: "No need for screen its in the repo!"

- The order of the stages is fixed, and a repo adds steps after implement or after verify. The locks, the review and the retries rely on that order. Merging stays with the human.
- A step after verify can't change files: the change would reach the review unchecked.
- A task keeps agents, models, efforts, instructions, tools, spec format, steps, skip, gates, verify commands and prompts from its start (`tasks.setup`). Limits, importance, git and preview stay live, and so does the review page.
- Prompts come from the working tree only. `tigermilk.yaml` also falls back to HEAD, but for a prompt that would bring back a file the human just deleted to get the default again.
- `tigermilk.yaml` and `.tigermilk/**` are always important in a review, whatever the rules say.
- `run_prompts` holds what every run was sent. It goes away with the task.
- `instructions` in tigermilk.yaml instead of `--setting-sources project`: that would also load the repo's hooks and permissions from `.claude/`, which run commands and widen what an agent may do. It works for Codex too, which reads `AGENTS.md` by itself but not `CLAUDE.md`.
- An open discussion agent can't be given another role or other tools, so when the files changed, the next message closes it and goes on with the same session (`liveSetup`).
- The server has one settings file, the environment file, and no YAML of its own: native installs had it already, and the secrets in it must not be in a repo.
- Unknown names in tigermilk.yaml are problems. Before, a typing mistake did nothing without a word.
