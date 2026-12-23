# Contributing

Bug reports and ideas are welcome as [issues](https://github.com/miladd3/tigermilk/issues). For anything bigger than a small fix, open an issue first, so you don't build something that won't fit.

## Set up

You need Node 24 or newer and git.

```bash
npm install
npm run demo        # an example review, no account needed
npm run dev         # hot reload: API on :4317, UI on :5173
```

## Before you open a pull request

```bash
npm run typecheck
npm test
npx playwright install chromium   # once
npm run e2e
```

The tests use stand-ins for the agents and GitHub, so they cost nothing and need no login.

- Keep a pull request to one thing, and say why the change is needed.
- Add a test for what you change.
- Code for the page follows [FRONTEND.md](FRONTEND.md).
- What TigerMilk is, and what it won't do, is in [SPEC.md](SPEC.md). The [guide](docs/guide.md#layout) shows where the code is.

You are responsible for what you send in, also when an agent wrote it. Your contribution is published under the [MIT license](LICENSE).
