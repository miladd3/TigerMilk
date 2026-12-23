#!/usr/bin/env node
// Stands in for the `claude` CLI in `npm run demo`. It answers about the demo change only, with texts written in
// advance, in the same format as the real one (docs/notes/claude-stream-json.md).
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

interface Said { title: string; text: string; evidence: string }
interface About {
  summary: string
  why: string
  /** Why a reviewer must look, when they must. */
  risk?: string
  /** What it does that nobody asked for. */
  extra?: string
  /** An edited file: notes on its change blocks. */
  notes?: (Said & { blocks: string[] })[]
  skipped?: string[]
  /** A new file: what to know about it. */
  points?: Said[]
  /** Answers to the questions the page suggests: what to check or what could break, how it works, an example, a simpler way. */
  check?: string
  how?: string
  example?: string
  simpler?: string
}

const FILES: Record<string, About> = {
  'src/auth/session.ts': {
    summary: 'Every request now keeps the login alive.',
    risk: 'Changes how long people stay signed in',
    extra: 'Keeps people signed in for longer on every request. Retrying a charge does not need that.',
    why: 'This file decides who is signed in. The agent changed it so that a login cannot run out while a payment is being retried. But the waits add up to about a second, so the payment does not need this. Nobody asked for it.',
    notes: [{ blocks: ['B1'], title: 'A login no longer runs out while used',
      text: 'Each request now gives a login at least 5 more minutes. It used to end at a fixed time. This counts for every request that checks the login, not only for payments.\n\nExample: someone steals a login that ends at 14:00. If they send a request every few minutes, it never ends.',
      evidence: 's.expiresAt = Math.max(s.expiresAt, Date.now() + 5 * 60_000)' }],
    check: 'Whether you want this at all. `src/auth/session.ts:15` moves the end of a login forward on **every** request. A login that is used every few minutes never ends, also when it was stolen.\n\nNo test covers it, and the retry works without it.',
    how: '1. `requireSession` looks up the login (line 12) and stops if there is none.\n2. New: if it ends within 5 minutes, the end moves to 5 minutes from now (line 15).\n3. The request goes on as before.',
    example: 'A login ends at 14:00. A request at 13:58 moves the end to 14:03. One more at 14:02 moves it to 14:07, and so on.',
    simpler: 'Yes: remove both lines. The login is checked once, before the payment starts, so it cannot run out during a retry.',
  },
  'src/billing/charge.ts': {
    summary: 'Tries a failed charge up to three times.',
    risk: 'Money: a wrong retry can charge a customer twice',
    why: 'This file charges the card. When the payment provider was down for a moment, the order failed at once. Now it waits and tries again, which is what you asked for.',
    notes: [{ blocks: ['B3'], title: 'Tries again when the provider is down',
      text: 'One short outage used to fail the order. Now the charge is tried up to three times, with the same payment ID each time, so the customer pays once.\n\nExample: the provider takes a $40 payment, but its answer is lost. The second try has the same ID, so the customer pays $40, not $80.',
      evidence: 'const idempotencyKey = req.idempotencyKey ?? `charge-${req.orderId}`' }],
    skipped: ['B1', 'B2'],
    check: 'The payment ID on line 9. It is the same for every payment of one order. If a card is declined and the buyer tries **another card**, Stripe sees a known ID with other details and refuses it.\n\nAlso, a provider that cannot be reached at all is not retried (`src/billing/retry.ts:8`).',
    how: '1. Make one payment ID for the order (line 9).\n2. Try the charge (line 14). If it works, return the result.\n3. On a 502, 503 or 504, wait and go back to step 2 (line 17).\n4. After the third failure, or on any other error from the provider, return the error (line 22).',
    example: 'A buyer pays $40 while the provider restarts:\n\n- Try 1: 502. Wait about 0.3 seconds.\n- Try 2: 503. Wait about 0.5 seconds.\n- Try 3: it works. The buyer pays $40 once and notices a short wait.',
    simpler: 'Not much. The loop is about as small as it can be. A library could do the retry, but that is one more package for some 15 lines.',
  },
  'src/billing/retry.ts': {
    summary: 'Decides when to try again, and how long to wait.',
    risk: 'Decides which failed payments are sent again',
    why: 'This new file holds the rules for trying again: which errors count, how often, and how long to wait in between. Without it, the charge would not know when to stop.',
    points: [
      { title: 'Only retries when the provider is down', text: 'It tries again on the errors 502, 503 and 504. A declined card is not tried again, because the answer would be the same.',
        evidence: 'export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 3, baseDelayMs: 200, retryOn: [502, 503, 504] }' },
      { title: 'A lost connection is not retried', text: 'Only errors the provider sends back count. If it cannot be reached at all, the charge still fails at the first try. You asked for a retry when it is down, so check if this is what you want.',
        evidence: 'return err instanceof GatewayError && policy.retryOn.includes(err.status)' },
      { title: 'Waits longer after each try', text: 'This gives the provider time to recover. A random part keeps many customers from trying again at the same moment.\n\nExample: the second try comes after 0.2 to 0.4 seconds, the third after another 0.4 to 0.6.',
        evidence: 'return policy.baseDelayMs * 2 ** (attempt - 1) + jitter' },
    ],
    check: 'Line 8. It only counts errors the provider sends back. If the provider cannot be reached at all, nothing is retried, although you asked for a retry when it is down.',
    how: '- `shouldRetry` says yes when there are tries left and the error is a 502, 503 or 504.\n- `backoffDelay` doubles the wait after each try and adds a random part.\n- `sleep` waits.',
    example: 'A 503 on the first try: `shouldRetry` says yes, and the wait is 0.2 to 0.4 seconds. A declined card (402): `shouldRetry` says no, and the buyer sees the error at once.',
    simpler: 'A fixed wait would save two lines. But then many customers would try again at the same moment, just when the provider comes back.',
  },
  'src/billing/stripe.ts': {
    summary: 'Sends a payment ID, so a retry is not a new payment.',
    risk: 'Money: this is the request that charges the card',
    why: 'This file sends the charge to Stripe. It now sends an ID along with it. Without the ID, Stripe would see each retry as a new payment.',
    notes: [{ blocks: ['B1', 'B2'], title: 'Lets Stripe recognize a repeated payment',
      text: 'If a reply is lost, we cannot tell whether the card was charged. Stripe sees the same ID on the next try and does not charge again.',
      evidence: "if (req.idempotencyKey) headers['Idempotency-Key'] = req.idempotencyKey" }],
    check: 'That the same ID is never used for two different payments. Today the ID comes from the order number, so a second attempt with another card has the same ID, and Stripe refuses it.',
    how: '1. Build the headers with the secret key, as before (line 10).\n2. Add the payment ID when there is one (line 11).\n3. Send the charge.',
    example: 'Try 1 for order 81 sends the ID `charge-81`. Stripe charges $40, but the reply is lost. Try 2 sends `charge-81` again, and Stripe returns the first charge instead of making a new one.',
    simpler: 'No, this is two lines. The ID could be required instead of optional, so that no charge can go without one.',
  },
  'src/types/payment.ts': {
    summary: 'Adds the retry settings, a payment ID and a retry count.',
    risk: 'Adds a field to what the checkout sends back',
    extra: 'Adds a retry count to the payment result, and the checkout sends that to the buyer. No prompt asked for it.',
    why: 'This file describes what a payment looks like. The retry needs two of the additions: the payment ID and the retry settings. The third, a count of the retries, is extra.',
    notes: [{ blocks: ['B2'], title: 'The buyer can see the number of retries',
      text: 'The payment result now has a retry count. The checkout sends the whole result to the browser, so this internal detail goes with it. The rest of this change is the retry settings.',
      evidence: 'retryCount?: number' }],
    skipped: ['B1'],
    check: 'The retry count. The checkout sends the whole payment result to the browser (`src/api/routes.ts:7`), so buyers can now see it.',
    how: 'It only describes data, so nothing runs here. A payment can carry an ID, a result can carry a retry count, and `RetryPolicy` lists the settings for a retry.',
    example: 'A buyer whose payment worked on the second try gets `{ "ok": true, "chargeId": "ch_1", "retryCount": 1 }` in the browser.',
    simpler: 'Yes: leave out the retry count and write it to a log. The other two are needed.',
  },
  'src/billing/__tests__/charge.test.ts': {
    summary: 'Tests a retry that works and one that gives up.',
    why: 'These tests check the new behavior of a charge: one short outage still ends in a payment, and a long one ends in a clear error.',
    notes: [{ blocks: ['B3'], title: 'Checks both ways a retry can end',
      text: 'One test has the provider fail once and then work. The other has it fail every time, and checks that the charge stops after three tries.',
      evidence: "test('gives up after max attempts', async () => {" }],
    skipped: ['B1', 'B2'],
  },
  'src/billing/__tests__/retry.test.ts': {
    summary: 'Tests which errors are retried, and the waits.',
    why: 'These tests check the rules for trying again: an outage is retried, a wrong request is not, and the wait grows.',
    points: [{ title: 'An error on our side is not retried', text: 'A 400 means the request was wrong. Sending it again would not help.', evidence: "test('does not retry 400', () => {" }],
  },
}

const ANSWERS: { about: RegExp; text: string }[] = [
  { about: /twice|double|idempot|same (id|key)|charged again|two payments/i,
    text: 'Not by trying again. Every retry sends the same key, `charge-` plus the order number (`src/billing/charge.ts:9`), and Stripe charges once per key.\n\nOne thing to check: the key stays the same for the whole order. If the first card is declined and the buyer tries **another card**, Stripe sees a known key with other details and refuses it. Adding a number per checkout attempt to the key would fix that.' },
  { about: /session|log ?in|sign|expir|5 min|five min|auth|stolen/i,
    text: 'It is not needed for this change. The waits between the tries add up to about a second, and the login is checked once, before the payment starts (`src/api/routes.ts:5`).\n\nWhat it does do is keep every login alive for as long as it is used. If you want that, it deserves its own change. If not, press **Fix this** and ask to remove it.' },
  { about: /network|connect|reach|time ?out|offline|\bdown\b/i,
    text: 'Only partly. `shouldRetry` looks at errors the provider sends back: 502, 503 and 504 (`src/billing/retry.ts:8`). When the provider cannot be reached at all, `fetch` throws another kind of error, and the charge fails at the first try.\n\nThe payment ID makes it safe to retry those too.' },
  { about: /how long|wait|delay|slow|backoff|jitter|how (many|often)/i,
    text: 'At most three tries. The waits are 0.2 to 0.4 seconds, then 0.4 to 0.6 (`src/billing/retry.ts:13`). So the buyer waits about one second longer at most, plus the time the provider takes to answer.' },
  { about: /retry ?count|buyer|browser|response|public/i,
    text: 'Yes, it reaches the buyer. `handleCheckout` sends the whole payment result back (`src/api/routes.ts:7`), and `retryCount` is now part of it. It does no harm, but nobody asked for it. A log line would tell you the same.' },
  { about: /test|cover/i,
    text: 'The tests cover a retry that works, giving up after three tries, a 400 that is not retried, and waits that grow.\n\nNot covered: the change to the login, the payment ID that is sent to Stripe, and a provider that cannot be reached.' },
]
const TRY = 'I can only answer a few questions here. Try one of these:\n\n- Can this charge a customer twice?\n- Why did the login change?\n- What if the provider cannot be reached?\n- How long does the buyer wait?\n- What do the tests not cover?'
const NOTE = '*This is the demo: the answer was written in advance. With your own code, your agent reads it and answers.*'

const args = process.argv.slice(2)
if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: args[1] === 'status' }))
  process.exit(0)
}
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
// Opened for a conversation, or asked for its models, it gets no prompt.
const prompt = args.includes('--input-format') ? '' : readFileSync(0, 'utf8')
const files = Object.entries(FILES).map(([path, f]) => ({ path, ...f }))
/** The files whose diff is in the prompt. */
const shown = files.filter((f) => prompt.includes(`+++ b/${f.path}\n`))
// The session's name holds the file, for when only the next question comes in.
const session = flag('--resume') ?? `demo-${files.indexOf(shown[0])}-${randomUUID()}`
const out = (o: object) => console.log(JSON.stringify({ ...o, session_id: session }))
const schema = Object.keys(JSON.parse(flag('--json-schema') ?? '{}').properties ?? {}).join()
const explained = (list: Said[] = []) => list.map((n) => ({ ...n, unsure: false }))

// Somebody else's code: there is nothing true to say about it.
if (schema && !shown.length) fail()
else if (schema === 'overall,boringSummary,files') answer({
  overall: 'A charge is tried again when the payment provider is down. It also changes how long people stay signed in.',
  boringSummary: 'Tests for the retry: when it tries again, when it gives up, and the waits.',
  files: files.map((f) => ({ path: f.path, summary: f.summary, risky: !!f.risk, reason: f.risk ?? '', why: f.why, points: explained(f.points) })),
})
else if (schema === 'notes,skipped') answer({
  notes: shown.flatMap((f) => (f.notes ?? []).map((n) => ({ file: f.path, ...n, unsure: false }))),
  skipped: shown.filter((f) => f.skipped).map((f) => ({ file: f.path, blocks: f.skipped })),
})
else if (schema === 'notes') answer({ notes: shown.flatMap((f) => explained(f.points)) })
else if (schema === 'files') answer({ files: files.map((f) => ({ path: f.path, asked: !f.extra, reason: f.extra ?? 'P1: the retry it asked for.' })) })
else if (!schema && prompt.includes('\nQuestion: ')) say(reply(prompt.split('\nQuestion: ').at(-1)!))
else if (!schema && flag('--resume')) say(reply(prompt))
else fail()

/** The answer to this question; a more general one is about the file it was asked on. */
function reply(question: string): string {
  const f = files[Number(session.split('-')[1])]
  const text = ANSWERS.find((a) => a.about.test(question))?.text
    ?? (/check|break|wrong|risk/i.test(question) ? f?.check
      : /example/i.test(question) ? f?.example
      : /simpl|better|other way/i.test(question) ? f?.simpler
      : /\b(how|what)\b/i.test(question) ? f?.how
      : /\bwhy\b/i.test(question) ? f?.why : undefined)
  return `${text ?? TRY}\n\n${NOTE}`
}

function answer(data: object) {
  out({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: data })
}

function say(text: string) {
  out({ type: 'result', subtype: 'success', is_error: false, result: text })
}

function fail(): never {
  const why = 'This is the demo, and no AI runs in it. To do this, start TigerMilk with npm run tigermilk and sign in to Claude.'
  console.error(why)
  out({ type: 'result', subtype: 'success', is_error: true, result: why })
  process.exit(1)
}
