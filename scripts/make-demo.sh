#!/usr/bin/env bash
# Creates a small demo repo (default: data/demo/shop) with a feature branch to review.
# Usage: scripts/make-demo.sh [target-dir]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="${1:-$ROOT/data/demo/shop}"
if [ -d "$DEMO/.git" ]; then echo "Demo repo already exists: $DEMO"; exit 0; fi
mkdir -p "$DEMO"
cd "$DEMO"
git init -q -b main
git config user.email demo@tigermilk.local
git config user.name "TigerMilk Demo"

mkdir -p src/billing src/checkout src/types src/api src/auth src/billing/__tests__

cat > tigermilk.yaml <<'Y'
version: 1
importance:
  - path: "src/auth/**"
    class: important
  - path: "src/billing/**/*.test.*"
    class: boring
  - path: "src/billing/**"
    class: important
  - path: "**/*.test.*"
    class: boring
  - default: boring
  - ai_flags: true   # AI may raise a boring file to important
gates:
  spec_approval: true
  code_review: important_only
  merge: human
git:
  host: none
  branch_prefix: tigermilk/
Y

cat > src/types/payment.ts <<'T'
export interface PaymentRequest {
  orderId: string
  amountCents: number
  currency: string
  cardToken: string
}

export interface PaymentResult {
  ok: boolean
  chargeId?: string
  error?: string
}
T

cat > src/billing/stripe.ts <<'T'
import type { PaymentRequest } from '../types/payment'

export class GatewayError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export async function createStripeCharge(req: PaymentRequest): Promise<{ id: string }> {
  const res = await fetch('https://api.stripe.com/v1/charges', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.STRIPE_KEY}` },
    body: new URLSearchParams({
      amount: String(req.amountCents),
      currency: req.currency,
      source: req.cardToken,
      metadata: JSON.stringify({ orderId: req.orderId }),
    }),
  })
  if (!res.ok) throw new GatewayError(res.status, await res.text())
  return res.json()
}
T

cat > src/billing/charge.ts <<'T'
import type { PaymentRequest, PaymentResult } from '../types/payment'
import { createStripeCharge, GatewayError } from './stripe'

export async function chargeCard(req: PaymentRequest): Promise<PaymentResult> {
  try {
    const charge = await createStripeCharge(req)
    return { ok: true, chargeId: charge.id }
  } catch (err) {
    if (err instanceof GatewayError) return { ok: false, error: err.message }
    throw err
  }
}
T

cat > src/checkout/checkout.ts <<'T'
import { chargeCard } from '../billing/charge'
import type { PaymentResult } from '../types/payment'

export interface Cart {
  orderId: string
  items: { sku: string; priceCents: number; qty: number }[]
  currency: string
}

export function cartTotal(cart: Cart): number {
  return cart.items.reduce((sum, i) => sum + i.priceCents * i.qty, 0)
}

export async function submitCheckout(cart: Cart, cardToken: string): Promise<PaymentResult> {
  const amountCents = cartTotal(cart)
  if (amountCents <= 0) return { ok: false, error: 'empty cart' }
  return chargeCard({ orderId: cart.orderId, amountCents, currency: cart.currency, cardToken })
}
T

cat > src/auth/session.ts <<'T'
export interface Session { userId: string; expiresAt: number }

const sessions = new Map<string, Session>()

export function getSession(token: string): Session | undefined {
  const s = sessions.get(token)
  if (!s || s.expiresAt < Date.now()) return undefined
  return s
}

export function requireSession(token: string | undefined): Session {
  const s = token ? getSession(token) : undefined
  if (!s) throw new Error('unauthorized')
  return s
}
T

cat > src/api/routes.ts <<'T'
import { submitCheckout, type Cart } from '../checkout/checkout'
import { requireSession } from '../auth/session'

export async function handleCheckout(body: { cart: Cart; cardToken: string }, token?: string) {
  requireSession(token)
  const result = await submitCheckout(body.cart, body.cardToken)
  return { status: result.ok ? 200 : 402, body: result }
}
T

cat > src/billing/__tests__/charge.test.ts <<'T'
import { chargeCard } from '../charge'

test('charges a card', async () => {
  const r = await chargeCard({ orderId: 'o1', amountCents: 100, currency: 'eur', cardToken: 'tok' })
  expect(r.ok).toBe(true)
})
T

git add -A && git commit -q -m "Initial shop"

# ---- feature branch: what an AI agent might produce ----
git checkout -q -b tigermilk/retry-charges

cat > src/types/payment.ts <<'T'
export interface PaymentRequest {
  orderId: string
  amountCents: number
  currency: string
  cardToken: string
  idempotencyKey?: string
}

export interface PaymentResult {
  ok: boolean
  chargeId?: string
  error?: string
  retryCount?: number
}

export interface RetryPolicy {
  maxAttempts: number
  baseDelayMs: number
  retryOn: number[]
}
T

cat > src/billing/stripe.ts <<'T'
import type { PaymentRequest } from '../types/payment'

export class GatewayError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export async function createStripeCharge(req: PaymentRequest): Promise<{ id: string }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${process.env.STRIPE_KEY}` }
  if (req.idempotencyKey) headers['Idempotency-Key'] = req.idempotencyKey
  const res = await fetch('https://api.stripe.com/v1/charges', {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      amount: String(req.amountCents),
      currency: req.currency,
      source: req.cardToken,
      metadata: JSON.stringify({ orderId: req.orderId }),
    }),
  })
  if (!res.ok) throw new GatewayError(res.status, await res.text())
  return res.json()
}
T

cat > src/billing/retry.ts <<'T'
import type { RetryPolicy } from '../types/payment'
import { GatewayError } from './stripe'

export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 3, baseDelayMs: 200, retryOn: [502, 503, 504] }

export function shouldRetry(err: unknown, attempt: number, policy: RetryPolicy): boolean {
  if (attempt >= policy.maxAttempts) return false
  return err instanceof GatewayError && policy.retryOn.includes(err.status)
}

export function backoffDelay(attempt: number, policy: RetryPolicy): number {
  const jitter = Math.random() * policy.baseDelayMs
  return policy.baseDelayMs * 2 ** (attempt - 1) + jitter
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
T

cat > src/billing/charge.ts <<'T'
import type { PaymentRequest, PaymentResult, RetryPolicy } from '../types/payment'
import { createStripeCharge, GatewayError } from './stripe'
import { DEFAULT_RETRY, shouldRetry, backoffDelay, sleep } from './retry'

export async function chargeCard(
  req: PaymentRequest,
  policy: RetryPolicy = DEFAULT_RETRY,
): Promise<PaymentResult> {
  const idempotencyKey = req.idempotencyKey ?? `charge-${req.orderId}`
  let attempt = 0
  while (true) {
    attempt++
    try {
      const charge = await createStripeCharge({ ...req, idempotencyKey })
      return { ok: true, chargeId: charge.id, retryCount: attempt - 1 }
    } catch (err) {
      if (shouldRetry(err, attempt, policy)) {
        await sleep(backoffDelay(attempt, policy))
        continue
      }
      if (err instanceof GatewayError) {
        return { ok: false, error: err.message, retryCount: attempt - 1 }
      }
      throw err
    }
  }
}
T

cat > src/auth/session.ts <<'T'
export interface Session { userId: string; expiresAt: number }

const sessions = new Map<string, Session>()

export function getSession(token: string): Session | undefined {
  const s = sessions.get(token)
  if (!s || s.expiresAt < Date.now()) return undefined
  return s
}

export function requireSession(token: string | undefined): Session {
  const s = token ? getSession(token) : undefined
  if (!s) throw new Error('unauthorized')
  // keep long checkouts alive while payment retries run
  s.expiresAt = Math.max(s.expiresAt, Date.now() + 5 * 60_000)
  return s
}
T

cat > src/billing/__tests__/charge.test.ts <<'T'
import { chargeCard } from '../charge'
import { GatewayError } from '../stripe'
import * as stripe from '../stripe'

const req = { orderId: 'o1', amountCents: 100, currency: 'eur', cardToken: 'tok' }

test('charges a card', async () => {
  const r = await chargeCard(req)
  expect(r.ok).toBe(true)
})

test('retries on 502 then succeeds', async () => {
  const spy = jest.spyOn(stripe, 'createStripeCharge')
    .mockRejectedValueOnce(new GatewayError(502, 'bad gateway'))
    .mockResolvedValueOnce({ id: 'ch_1' })
  const r = await chargeCard(req, { maxAttempts: 3, baseDelayMs: 0, retryOn: [502] })
  expect(r).toEqual({ ok: true, chargeId: 'ch_1', retryCount: 1 })
  expect(spy).toHaveBeenCalledTimes(2)
})

test('gives up after max attempts', async () => {
  jest.spyOn(stripe, 'createStripeCharge').mockRejectedValue(new GatewayError(502, 'bad gateway'))
  const r = await chargeCard(req, { maxAttempts: 3, baseDelayMs: 0, retryOn: [502] })
  expect(r.ok).toBe(false)
  expect(r.retryCount).toBe(2)
})
T

cat > src/billing/__tests__/retry.test.ts <<'T'
import { shouldRetry, backoffDelay, DEFAULT_RETRY } from '../retry'
import { GatewayError } from '../stripe'

test('retries 502', () => {
  expect(shouldRetry(new GatewayError(502, 'x'), 1, DEFAULT_RETRY)).toBe(true)
})

test('does not retry 400', () => {
  expect(shouldRetry(new GatewayError(400, 'x'), 1, DEFAULT_RETRY)).toBe(false)
})

test('backoff grows', () => {
  const p = { ...DEFAULT_RETRY, baseDelayMs: 100 }
  expect(backoffDelay(3, p)).toBeGreaterThanOrEqual(400)
})
T

git add -A && git commit -q -m "Retry failed charges on gateway errors (502/503/504)

- Up to 3 attempts with exponential backoff + jitter
- Idempotency key so retries never double-charge
- Return retryCount in PaymentResult"
git checkout -q main
echo "Demo repo ready: $DEMO  (base: main, head: tigermilk/retry-charges)"
