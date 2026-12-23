// Entry point: load code intel, recover runs from before a restart, serve.
import { createApp } from './app.ts'
import * as auth from './setup/auth.ts'
import { env } from './shared/env.ts'
import { initCodeIntel } from './review/codeintel.ts'
import * as discussions from './discussions/discussions.ts'
import * as merging from './tasks/merge.ts'
import * as runs from './tasks/runs.ts'

auth.prepare()
await initCodeIntel()
runs.recover()
discussions.recover()
setInterval(() => {
  void merging.pollMerged()
  void discussions.pollMerged()
}, env.prPollMs).unref()

const server = createApp().listen(env.port, env.host, () => {
  // PORT=0 lets the system pick a free port, so print the one it picked.
  const { port } = server.address() as { port: number }
  console.log(`tigermilk on http://${env.host}:${port}  (data: ${env.dataDir})`)
  if (!auth.required() && env.host !== '127.0.0.1' && env.host !== 'localhost')
    console.warn('[tigermilk] listening beyond localhost without TIGERMILK_PASSWORD: put it behind Tailscale or set a password')
})
