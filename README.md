# TigerMilk

**Know why every line changed.**

AI agents write the code. TigerMilk shows you what they changed, why, and which files nobody asked for. You approve the plan, review the parts that matter, and merge.

![A review in TigerMilk. One prompt wrote the change, and two files are marked "not asked".](docs/images/review-asked.png)

*Example data: the prompt asked for a retry, and the change also touched a login file and a type.*

## What it does

- **Flags what you didn't ask for.** Your prompts are matched to the changes they led to. Files that no prompt explains come first.
- **Gives a reason for every change that isn't obvious**, with the line that backs it up. Ask about any of them, or press "Fix this" to send it back.
- **Separates important from boring.** Logins, billing and migrations get your full attention. Tests and generated files are summed up. You set the rules.
- **Runs the whole path**, from a sentence to a merged pull request: spec, build, checks, review, merge. Lock the files an agent must not touch, and any change to them is undone.
- **Never merges without you.** No setting turns that off.

It reviews any local branch or GitHub pull request too, also ones TigerMilk had nothing to do with.

![A card on a change says what it does, gives an example and quotes the code](docs/images/review-change.png)

## Try it

See an example review in a minute. You need Node 24 or newer and git, but no agent and no account:

```bash
git clone https://github.com/miladd3/tigermilk && cd tigermilk
npm install
npm run demo        # prints a link to open
```

The explanations in the demo were written in advance. For your own code you also need the [`claude`](https://code.claude.com/docs) command line tool, signed in. `codex` is optional.

```bash
npm run tigermilk   # opens on http://127.0.0.1:4317
```

Then add a folder on the home page.

## Run it on your server

```bash
curl -fsSL https://raw.githubusercontent.com/miladd3/tigermilk/main/install.sh | sh
```

This sets it up in Docker on Linux and can put it behind Tailscale, so you can review from your phone. There is also an [install without Docker](docs/guide.md#run-it-on-a-server).

## How it works

1. You write a task. An agent reads the code and writes a **spec**: a page with the goal, a checklist and the files it will touch.
2. You **approve** it, or say what to change.
3. An agent **builds** it on a branch of its own, in a separate copy of your code. Your tests and a second AI check it.
4. You **review** the important files and approve. TigerMilk opens the pull request.
5. You **merge**.

The agents are the official `claude` and `codex` programs, running on your machine. Every prompt they get is a file you can [read and change](server/prompts/README.md).

## Good to know

- It is made for **one person**: one instance, your own accounts.
- It is **young**. Try it on a project where a mistake is cheap.
- Agents can read what the user running TigerMilk can read. Give its GitHub token only the repositories it should work on.
- It understands code best in TypeScript, JavaScript, Python and Rust.

## More

- [Guide](docs/guide.md): all features, servers, settings, tests and code layout
- [Spec](SPEC.md): what it is and why it works this way
- [Contributing](CONTRIBUTING.md) and [reporting a security problem](SECURITY.md)

TigerMilk is an independent project, not made or endorsed by Anthropic or OpenAI.

## License

[MIT](LICENSE)
