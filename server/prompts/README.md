# Prompts

Every prompt TigerMilk uses is a file in this folder, and so are the texts it writes in commits and pull requests. To change one for your repo, copy it to `.tigermilk/prompts/` in that repo, keep the file name, and edit it. Delete your copy to go back to the default. Prompts you don't copy keep improving with TigerMilk updates.

```bash
mkdir -p .tigermilk/prompts
curl -fsSL https://raw.githubusercontent.com/miladd3/tigermilk/main/server/prompts/spec.md -o .tigermilk/prompts/spec.md
```

Rules:

- `{{name}}` is where TigerMilk puts something in. A line that holds only a name goes away when there is nothing to put there. The names in **bold** must stay in the file.
- In a file with two parts, the part above the `---` line is the agent's role and the part below it is the message.
- A file with a mistake is not used. Settings shows what is wrong, and no task starts until it is fixed.
- TigerMilk reads the files in the repo's main checkout, committed or not. An agent that edits them in its task changes nothing about that task, and the review always marks them important.
- A task keeps the prompts it started with. **Retry** on a failed task takes the current ones.
- To add your own rules to every agent at once, you don't need a prompt: name the file in `tigermilk.yaml`, like `instructions: [CLAUDE.md]`. It is put after the role of each agent, subagents and Ask included. The explanations on the review page don't get it.
- The answer format is fixed, because TigerMilk's code reads the answers. You can see it, with the exact text that was sent, under **Log** on each run of a task. The `claude` and `codex` programs add instructions of their own, which TigerMilk can't see.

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

## Discussions

| File | Used for | Names |
| --- | --- | --- |
| [`discussion.md`](discussion.md) | Role of the agent | |
| [`discussion-continue.md`](discussion-continue.md) | When it goes on after a limit or a restart | |
| [`subagent-when.md`](subagent-when.md) | Tells Claude when to start subagents | |
| [`subagent.md`](subagent.md) | Role of a subagent | |
| [`discussion-pr.md`](discussion-pr.md) | Drafting a pull request | **discussion**, files |
| [`discussion-task.md`](discussion-task.md) | Drafting a task | **discussion**, files, base |

## What TigerMilk writes itself

| File | Used for | Names |
| --- | --- | --- |
| [`commit.md`](commit.md) | The commits of a task. The first line is the subject | **title**, summary, id |
| [`pull-request.md`](pull-request.md) | The text of a task's pull request. `{{about}}` is the goal and the criteria of the spec, or the task when there is no spec | about, title, id |
| [`pull-request-discussion.md`](pull-request-discussion.md) | The text of a discussion's pull request. `{{about}}` is the description you edited | about, title |
