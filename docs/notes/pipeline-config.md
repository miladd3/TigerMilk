The pipeline is configured with files in the repo, without a screen for it: prompts in `.factory/prompts`, everything else in `factory.yaml`. The owner decided this: "No need for screen its in the repo!"

- The order of the stages is fixed, and a repo adds steps after implement or after verify. The locks, the review and the retries rely on that order. Merging stays with the human.
- A step after verify can't change files: the change would reach the review unchecked.
- A task keeps agents, models, spec format, steps, skip, gates, verify commands and prompts from its start (`tasks.setup`). Limits, importance, git and preview stay live, and so does the review page.
- Prompts come from the working tree only. `factory.yaml` also falls back to HEAD, but for a prompt that would bring back a file the human just deleted to get the default again.
- `factory.yaml` and `.factory/**` are always important in a review, whatever the rules say.
- `run_prompts` holds what every run was sent. It goes away with the task.
