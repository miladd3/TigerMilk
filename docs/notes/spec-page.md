A spec is a page for the human plus a contract (goal, criteria, touch map) for the pipeline; the page is never parsed.

All wording for the spec agent and the spec chat is in server/tasks/spec.ts as named constants, so it can become configurable. The answer format (SPEC_SCHEMA) stays in code because locks, classes and verify depend on it.
A spec page is served by server/shared/htmlcard.ts like an HTML card, but only Tigermilk's own script runs (a nonce, new for each request), and `meta`, `link` and `base` are made inert: a repository could talk the agent into a page that sends code elsewhere.
Surprise: in Playwright's phone emulation (deviceScaleFactor 3) Chromium lays out a sealed frame at a third of its width. It is the emulation: with `--disable-features=IsolateSandboxedIframes` the frame is as wide as it should be. Real phones have no emulation.
Surprise: full-page screenshots leave parts of a sealed frame blank; scroll to it and take a normal screenshot.
