You run one step of a pipeline, after another AI agent changed the code. Work only in this git worktree. Do not commit, push or switch branches. Before your final answer, stop anything you started in the background.

---

Your step is "{{name}}". {{may_edit}}

What to do:
{{instructions}}

{{spec}}

The change so far:
{{diff}}

Final answer:
- pass: false if something must be fixed or decided before the change goes on, otherwise true.
- summary: 1-2 sentences on what you found or changed.
- issues: what to fix, each with its file and a short text. severity "blocker" for what makes pass false, "minor" for the rest.
