# Prompts

Every prompt Factory uses is a file in this folder. To change one for your repo, copy it to `.factory/prompts/` in that repo, keep the file name, and edit it. Delete your copy to go back to the default. Prompts you don't copy keep improving with Factory updates.

```bash
mkdir -p .factory/prompts
curl -fsSL https://raw.githubusercontent.com/miladd3/factory/main/server/prompts/spec.md -o .factory/prompts/spec.md
```

Rules:

- `{{name}}` is where Factory puts something in. A line that holds only a name goes away when there is nothing to put there. The names in **bold** must stay in the file.
- In a file with two parts, the part above the `---` line is the agent's role and the part below it is the message.
- A file with a mistake is not used. Settings shows what is wrong, and no task starts until it is fixed.
- Factory reads the files in the repo's main checkout, committed or not. An agent that edits them in its task changes nothing about that task, and the review always marks them important.
- A task keeps the prompts it started with. **Retry** on a failed task takes the current ones.
- The answer format is fixed, because Factory's code reads the answers. You can see it, with the exact text that was sent, under **Log** on each run of a task. The `claude` and `codex` programs add instructions of their own, which Factory can't see.

## The pipeline

| File | Used for | Names |
| --- | --- | --- |
| [`spec.md`](spec.md) | Writing the spec | **task**, **draft**, **feedback**, talk, page_rules |
| [`spec-change.md`](spec-change.md) | `{{draft}}` in `spec.md`, when there is a draft to change | **draft** |
| [`spec-page-html.md`](spec-page-html.md) | `{{page_rules}}` in `spec.md`, with `spec.format: html` | |
| [`spec-page-md.md`](spec-page-md.md) | `{{page_rules}}` in `spec.md`, with `spec.format: md` | |
| [`spec-chat.md`](spec-chat.md) | Role of the agent that answers questions about a spec | |
| [`implement.md`](implement.md) | Writing the code | **spec**, **feedback**, page, checks |
| [`ai-review.md`](ai-review.md) | The AI review after the verify commands | **spec**, **diff** |
| [`step.md`](step.md) | Around the instructions of your own steps | **instructions**, **diff**, name, spec, may_edit |
| [`resume-limit.md`](resume-limit.md) | Put first when a run goes on after a plan limit or a restart | |
| [`resume-message.md`](resume-message.md) | Put first when a run goes on with your message | |
| [`resume-changes.md`](resume-changes.md) | Put first when you asked for changes to the code | |

## The review page

| File | Used for | Names |
| --- | --- | --- |
| [`overview.md`](overview.md) | The summary, the risky files, why each file changed, and the key behaviors of important new files | **files**, **diff**, intent |
| [`notes.md`](notes.md) | The notes on the edits: of the important files, or of the file you ask about | **diffs**, intent |
| [`behaviors.md`](behaviors.md) | The key behaviors of a new file, when you ask | **diff**, intent |
| [`why.md`](why.md) | Why a file changed, when you ask | **diff**, file, verb, intent, files |
| [`scope.md`](scope.md) | The check of each file against what you asked for | **asked**, **files**, spec |
| [`ask.md`](ask.md) | The first question about a change or a file | **question**, subject, about, intent, diff, file, symbol, where, code, callers, callees |
| [`flow.md`](flow.md) | The runtime flow | **question**, intent, files |

## Discussions

| File | Used for | Names |
| --- | --- | --- |
| [`discussion.md`](discussion.md) | Role of the agent | |
| [`discussion-message.md`](discussion-message.md) | When your message stopped the agent | |
| [`discussion-continue.md`](discussion-continue.md) | When it goes on after a limit or a restart | |
| [`discussion-pr.md`](discussion-pr.md) | Drafting a pull request | **discussion**, files |
| [`discussion-task.md`](discussion-task.md) | Drafting a task | **discussion**, files, base |
