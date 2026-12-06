// ★★ Account and billing decisions (2026-09-24 / docs/BILLING.md §2.1).
//   ⚠️ **All decisions live here** (`worker.ts` only wires Cloudflare's hooks = runs from `npm test` / same practice as relay).
//
// Endpoints:
//   POST /api/login      CLI (`nyan login`): GitHub token (obtained by the CLI via Device Flow) → machine passphrase
//   GET  /api/license    agent: passphrase (+ the agent's public key) → a ticket signed and addressed to that machine's key
//   POST /api/logout     CLI: discard the passphrase (also removed from relay's ledger)
//   GET  /               the account page ("Sign in with GitHub" if not signed in)
//   GET  /auth/github    → to GitHub / GET /auth/github/callback ← from GitHub
//   POST /billing/checkout, /billing/portal, /machines/revoke, /logout   page forms
//   POST /stripe/webhook from Stripe
//
// ⚠️⚠️ The GitHub token is **used once for verification only** and never stored. ⚠️ Passphrases are stored **as hashes only**.
// ⚠️ Page forms **check Origin** (letting cookies alone through would let other sites trigger them).

import { toBase64Url } from '../../shared/crypto.ts'
import { licenseFor, PLAN_LIMITS, type License } from '../../shared/license.ts'
import { adminPage, DEFAULT_ROOM_SPIKE_DAILY, DEFAULT_SPIKE_DAILY, usageAlerts, type UsageDay } from './ops.ts'
import { accountPage, landingPage, SUPPORT_NAME_MAX } from './pages.ts'
import { cookieOf, makeSession, readSession, SESSION_COOKIE, SESSION_TTL_SEC, setCookie, STATE_COOKIE } from './session.ts'
import { machineGroups, OPEN_STATUSES, planOf, RECHECK_MS, summarize, type AccountRow, type LeaseKind, type Store } from './store.ts'
import type { CheckoutParams, StripeApi } from './stripe.ts'
import { StripeError, verifyWebhook } from './stripe.ts'

/** ★ Prices are in US dollars only (2026-09-24 / user decision = chose simplicity. Card issuers convert yen cards) */
export const PRICE_CHOICES = ['usd-month', 'usd-year'] as const
export type PriceChoice = (typeof PRICE_CHOICES)[number]

export interface GithubApi {
  /**
   * ★★ If the token **was issued to our OAuth App**, its owner (2026-09-24 / codex round 26, high #1).
   *   ⚠️⚠️ Accepting anything that can read `/user` let **a token another app legitimately got from a user** impersonate that user
   *      (a machine passphrase and a Plus ticket could be obtained). ⇒ Verify with GitHub's "Check a token" (requires our client secret).
   *   ⚠️ Unreadable or belonging to another app ⇒ undefined
   */
  checkToken(token: string): Promise<{ id: number; login: string } | undefined>
  /** Web sign-in: code → token (⚠️ undefined on failure) */
  exchange(code: string): Promise<string | undefined>
  /**
   * ★★ Revoke the token at GitHub once its owner is known (2026-12-06 / #34 = review ACC-4).
   *   ⚠️ We never store it, but GitHub kept it valid (an OAuth App token does not expire): whoever held it (the
   *      device-code phishing of #9) could sign in again and again to add machines to that account, and nothing on
   *      our side could end it. ⇒ Revoked right after the check, so it cannot be used again once this sign-in is
   *      through (⚠️ sign-ins sent at the same moment can each pass the check first: that burst is bounded by the
   *      rate limit and the machine limit, and removing those machines then holds). Throws on failure (logged).
   */
  revokeToken(token: string): Promise<void>
}

/** ★ Best effort: a sign-in does not fail because GitHub did not take the revocation (logged, without the token) */
async function revokeGithubToken(d: Deps, token: string): Promise<void> {
  try {
    await d.github.revokeToken(token)
  } catch (e) {
    console.warn(`[login] could not revoke the GitHub token: ${e instanceof Error ? e.message : String(e)}`)
  }
}

export interface Deps {
  store: Store
  stripe: StripeApi
  github: GithubApi
  /** Cloudflare's approximate per-location limit, before any GitHub request. */
  loginRateLimit: { limit(options: { key: string }): Promise<{ success: boolean }> }
  signLicense(l: License): Promise<string>
  /**
   * ★★ Tell relay "this passphrase (`mid`) was removed" (record in the ledger → remove the room ticket → free the slot).
   *   ⚠️⚠️ **Throws on failure** (codex round 27, high #3). The caller does not delete the passphrase = removing again retries.
   *   ⚠️ Whether to free the slot is decided by the ledger (freed if no number in use remains / round 30, medium #2: passing the view at removal start went stale).
   */
  releaseMachine(acct: string, agentKey: string, mid: string): Promise<void>
  /**
   * ★ Ops watcher (ops.ts). ⚠️ Without it, `/admin` shows usage as "not configured" and the watcher does nothing
   *   usage: Cloudflare usage (the last `days` days) / sendAlert: email to the operators (⚠️ throws on failure)
   */
  ops?: { usage(days: number): Promise<UsageDay[]>; sendAlert?(subject: string, text: string, replyTo?: string): Promise<void> }
  /** Milliseconds */
  now(): number
  random(n: number): Uint8Array
  config: {
    /** `https://account.nyan-team.app` */
    origin: string
    /**
     * ★ Origins this Worker also answers on (the names before the 2026-12-06 rename, e.g. `https://account.nyan-remote.app`).
     *   ⚠️⚠️ The API (`/api/*`) and every POST keep working there for good (installed agents and `nyan login` call it until they
     *   update; Stripe may still post there). Only a browser's GET / HEAD of a page is sent on to `origin` (`legacyRedirect`).
     */
    legacyOrigins?: string[]
    githubClientId: string
    sessionSecret: string
    webhookSecret: string
    prices: Record<PriceChoice, string>
    /** ★ GitHub ids that may view `/admin` (⚠️ if empty, nobody can) */
    adminGithubIds?: number[]
    /** ★ Request count reported as a daily spike (worker + DO) */
    spikeDailyRequests?: number
    /** ★ Messages of one relay room in a day reported as a spike (Cloudflare's count / `ops.ts` ③) */
    roomSpikeDaily?: number
    /** Where alerts go (display only = the real recipient is the send_email setting) */
    alertTo?: string
    /**
     * ★★ Plus is on sale (2026-12-06 / user decision: relaunch with no paid plan). Off by default (`SELL_PLUS=1` turns it on).
     *   Off: the page offers no Checkout and `POST /billing/checkout` makes none. ⚠️ Everything else keeps working
     *   (accounts that pay keep "Manage billing", webhooks and re-reads run, tickets are issued) = switching it back on
     *   needs no re-pairing and no migration.
     */
    sellPlus?: boolean
  }
}

/**
 * ★★ Hourly watcher (a / `scheduled` in `worker.ts` / `usageAlerts` in ops.ts). Sends each alert one by one, once only.
 *   ⚠️ Remember "alerted" only after sending succeeded (remembering a failure keeps it silent next time too).
 * @returns number sent (⚠️ 'off' if there is no way to send)
 */
export async function runOps(d: Deps): Promise<number | 'off'> {
  if (!d.ops?.sendAlert) return 'off'
  // ⚠️ +1: yesterday too (on the 1st it is last month), for a room that passed the line late yesterday
  const days = await d.ops.usage(new Date(d.now()).getUTCDate() + 1)
  let sent = 0
  for (const a of usageAlerts(days, d.now(), d.config.spikeDailyRequests ?? DEFAULT_SPIKE_DAILY, d.config.roomSpikeDaily ?? DEFAULT_ROOM_SPIKE_DAILY)) {
    if (await d.store.alerted(a.key)) continue
    await d.ops.sendAlert(a.subject, a.text)
    await d.store.markAlert(a.key, d.now())
    sent += 1
  }
  return sent
}

/** ★ Accounts re-read from Stripe per cron run (⚠️ bounded: one Stripe call each, run every hour) */
export const UPKEEP_SYNC_LIMIT = 50
/** ⚠️ No new Stripe read starts after this (a cron run may last 15 minutes; one re-read is at most a few Stripe calls of 10 s) */
export const UPKEEP_BUDGET_MS = 5 * 60 * 1000
/** ⚠️ The thanks page re-reads at most this often */
export const THANKS_REREAD_MS = 60_000
/** ★ A Checkout lasts 24 hours at Stripe ⇒ the cron re-reads hourly for a little longer after handing one out */
export const CHECKOUT_WATCH_MS = 25 * 60 * 60 * 1000
/** ★ Support marks only count the day's sends (UTC) ⇒ two days is enough */
export const SUPPORT_MARK_KEEP_MS = 2 * 24 * 60 * 60 * 1000

/**
 * ★★ Hourly upkeep (2026-11-26 / `scheduled` in `worker.ts`).
 *   ① review ACC-1: re-read from Stripe the accounts whose webhook never finished, whose paid period ended, or that are
 *      paid and were not re-read for `RECHECK_MS` (D1 changed the plan only inside a webhook, and a held lease made every
 *      webhook 503 ⇒ a cancelled plan stayed Plus).
 *      ⚠️ The same `syncAccount` as the webhook (lease, re-read until it settles). Every try is remembered (`markSyncTried`)
 *      and the least recently tried go first ⇒ accounts that stay busy or failing cannot hold the batch.
 *   ② review ACC-3: delete machines unused for `MACHINE_FORGET_MS` in **every** account (it used to run only when that
 *      account signed in or opened the page = accounts nobody uses kept their machines for good).
 *   ③ review ACC-2: drop support marks older than two days (they held the account id with no end).
 */
export async function runUpkeep(d: Deps): Promise<{ synced: number; busy: number; failed: number }> {
  const now = d.now()
  let synced = 0
  let busy = 0
  let failed = 0
  // ★ Deletions first: a slow Stripe must not keep them from running (codex: 50 slow reads outlast the cron's time)
  await d.store.pruneIdleMachines(now - MACHINE_FORGET_MS)
  await d.store.pruneSupportMarks(now - SUPPORT_MARK_KEEP_MS)
  for (const acct of await d.store.syncCandidates(now, now - RECHECK_MS, UPKEEP_SYNC_LIMIT)) {
    // ⚠️ Stop starting new reads after the budget (the rest stay due for the next hour; least recently tried go first)
    if (d.now() - now > UPKEEP_BUDGET_MS) break
    await d.store.markSyncTried(acct.id, now)
    try {
      if (await syncAccount(d, acct)) synced += 1
      else busy += 1
    } catch (err) {
      failed += 1
      console.error('[upkeep] sync failed', acct.id, err instanceof Error ? err.message : String(err))
    }
  }
  return { synced, busy, failed }
}

/** ⚠️ Limit on machine passphrases per account (do not let disposable ones pile up) */
export const MAX_MACHINE_CREDENTIALS = 50
/** ★ Passphrases of machines unused this long are deleted from the server (⚠️ longer than relay's 30-day ledger = the slot frees first) */
export const MACHINE_FORGET_MS = 90 * 24 * 60 * 60 * 1000
/**
 * ⚠️⚠️ Passphrases unused this long get no tickets even before being deleted (codex round 28, medium #4).
 *   Issuing a ticket at the same instant as deletion produced tickets escaping revocation ⇒ leave a one-day gap (passphrases deleted within it can no longer receive tickets).
 */
export const MACHINE_REFUSE_MS = MACHINE_FORGET_MS - 24 * 60 * 60 * 1000
/** ⚠️ Body size limit (counted while reading = never hold a huge body whole / codex round 26, medium #11) */
export const MAX_API_BODY = 4096
export const MAX_FORM_BODY = 4096
/** ★ Only the support form is larger (`SUPPORT_MAX_CHARS` characters × UTF-8) */
export const MAX_SUPPORT_BODY = 32 * 1024
export const SUPPORT_MAX_CHARS = 3000
/** ⚠️ This many per account per day (UTC) (do not let spam or accidental repeat clicks flood the operators' inbox) */
export const SUPPORT_PER_DAY = 5
const EMAIL_RE = /^[^\s@<>"',;:\\]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/
export const MAX_WEBHOOK_BODY = 256 * 1024
/** ★ Account lease duration (long enough to read Stripe / create a Checkout) */
export const LEASE_MS = 30_000
/** ⚠️ Limit on repeated re-reads (if it keeps changing even so, 503 = Stripe resends) */
const SYNC_ROUNDS = 5

/** ★ Header in which the agent states its own public key (the same value as relay's room key) */
export const AGENT_KEY_HEADER = 'x-nyan-agent-key'

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // ⚠️ Own pages only, no scripts, not embeddable elsewhere
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src https://app.nyan-team.app; form-action 'self' https://github.com https://checkout.stripe.com https://billing.stripe.com; frame-ancestors 'none'; base-uri 'none'",
      'x-content-type-options': 'nosniff',
      // ⚠️ Not `no-referrer` (then POSTs from our own pages carry `Origin: null` too, and every form is refused)
      'referrer-policy': 'same-origin',
      ...headers,
    },
  })
const redirect = (to: string, headers: Record<string, string> = {}) => new Response(null, { status: 303, headers: { location: to, ...headers } })

/** ★ Hash of the passphrase (the only thing stored in D1) */
export async function sha256b64(s: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s) as never)))
}


function bearer(req: Request): string | undefined {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.get('authorization') ?? '')
  return m?.[1]
}

/**
 * ⚠️ Page forms accept only what came from our own pages (other sites cannot trigger them).
 *   ★ `Origin` equal to ours ⇒ pass. With no `Origin` or `null`, look at `Sec-Fetch-Site: same-origin` set by the browser
 *     (cannot be forged from a page). ⚠️⚠️ With `Referrer-Policy: no-referrer` the browser adds `Origin: null` even to POSTs
 *     from our own page (on 2026-09-24 it turned into "forbidden" on a real device) ⇒ the policy is `same-origin`, and both are checked here.
 */
function sameOrigin(req: Request, origin: string): boolean {
  const o = req.headers.get('origin')
  if (o === origin) return true
  if (o !== null && o !== 'null') return false
  return req.headers.get('sec-fetch-site') === 'same-origin'
}

/**
 * ★★ Read the body up to `max` bytes (⚠️ stop reading and return undefined beyond it / codex round 26, medium #11).
 *   ⚠️ Checking the length after `text()` meant reading all 409,600 bytes before refusing.
 */
export async function readCapped(req: Request, max: number): Promise<string | undefined> {
  const len = Number(req.headers.get('content-length') ?? '0')
  if (!Number.isFinite(len) || len > max) return undefined
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => undefined)
      return undefined
    }
    chunks.push(value)
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

async function readJson(req: Request): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await readCapped(req, MAX_API_BODY)
    if (text === undefined) return undefined
    const v = JSON.parse(text) as unknown
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

const cleanLabel = (v: unknown): string =>
  typeof v === 'string' ? v.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 64) || 'machine' : 'machine'
const AGENT_KEY_RE = /^[A-Za-z0-9_-]{86,88}$/

/**
 * ★★ Remove a machine (passphrase) (`nyan logout`, "remove" on the page / codex rounds 26-27).
 *   ⚠️⚠️ Delete the passphrase **only after relay has been told** (the other way round, a relay failure left the ticket in the room
 *      while only the passphrase was deleted, and there was no way to remove it again). ⇒ `'failed'` on failure (the passphrase is kept).
 *   ★ relay records "tickets with this number are rejected" before removing it from the room, so tickets issued concurrently do not pass either (medium #5).
 *   ⚠️ If another passphrase of the same machine remains, the slot is not freed.
 */
async function removeMachine(d: Deps, acct: string, id: string): Promise<'ok' | 'missing' | 'failed'> {
  // ⚠️⚠️ Mark "being removed" first (codex round 28, medium #4). After this no key is bound and no ticket is issued ⇒
  //    the key read after marking is final (closes the gap where a key gets bound and a ticket issued after reading "no key")
  const m = await d.store.markDeleting(acct, id)
  if (!m) return 'missing'
  if (m.agentKey) {
    // ★ Our view (⚠️ relay's ledger also refuses to free the slot while a passphrase using it remains = not relying on our view alone)
    try {
      await d.releaseMachine(acct, m.agentKey, m.id)
    } catch (err) {
      console.error('[account] release', err instanceof Error ? err.message : String(err))
      await d.store.unmarkDeleting(acct, id).catch(() => undefined)
      return 'failed'
    }
  }
  await d.store.deleteMachine(acct, id)
  return 'ok'
}

/**
 * ★★ Process while holding the account lease (codex round 27, high #2 and #4). ⚠️ undefined if it cannot be acquired (someone else is processing).
 */
interface Lease {
  token: string
  /**
   * ★★ Extend the lease (before every Stripe call / codex round 28, medium #6). ⚠️ Throws if it is no longer ours (= stops there).
   *   ⚠️ One Stripe call is shorter than the lease (`STRIPE_TIMEOUT_MS`) ⇒ a call right after a successful extension ends within the lease.
   */
  renew(): Promise<void>
}

async function withLease<T>(d: Deps, acct: string, kind: LeaseKind, fn: (lease: Lease) => Promise<T>): Promise<T | undefined> {
  const token = toBase64Url(d.random(18))
  if (!(await d.store.acquireLease(acct, kind, token, d.now(), LEASE_MS))) return undefined
  const renew = async () => {
    if (!(await d.store.renewLease(acct, kind, token, d.now(), LEASE_MS))) throw new Error('lease lost')
  }
  try {
    return await fn({ token, renew })
  } finally {
    await d.store.releaseLease(acct, kind, token).catch(() => undefined)
  }
}

/**
 * ★★ Re-read the subscription list from Stripe and write it to the account (codex round 26, high #5, #6 and #8 → rebuilt in round 27, high #4).
 *   ⚠️⚠️ Never overwrite with event contents (they arrive out of order, two in the same second, processed concurrently).
 *   ⚠️⚠️ Never compare by time (with two started in the same millisecond the older one won / round 27, high #4) ⇒ **only the one lease holder** reads and writes,
 *      and if a notification arrived while reading (`syncWanted` went up), it **reads again**.
 *   @returns true = finished writing / false = someone else is processing or it will not settle (⚠️ the webhook gets 503 = Stripe resends)
 *   ⚠️ Failures throw (the webhook gets 500).
 */
async function syncAccount(d: Deps, acct: AccountRow): Promise<boolean> {
  const customer = acct.stripeCustomer
  if (!customer) return true
  await d.store.bumpSync(acct.id)
  // ⚠️ The `sync` lease (never the Checkout one: a loop of Checkouts must not keep the re-read busy / codex)
  const done = await withLease(d, acct.id, 'sync', async (lease) => {
    for (let round = 0; round < SYNC_ROUNDS; round++) {
      const before = (await d.store.accountById(acct.id))?.syncWanted
      const subs = await d.stripe.listSubscriptions(customer, lease.renew)
      await lease.renew()
      // ★ `before` is what this read reflects (`syncDone` / review ACC-1: a re-read asked after it stays pending for the cron)
      // ⚠️⚠️ Written only while `syncWanted` is still `before` (codex: a payment notified during a slow read was overwritten by
      //    the stale result for a moment = a Free ticket). Not written: a lost lease throws (`renew`), otherwise read again
      if (!(await d.store.writeSync(acct.id, lease.token, summarize(subs), d.now(), before ?? 0))) {
        await lease.renew()
        continue
      }
      if ((await d.store.accountById(acct.id))?.syncWanted === before) return true
    }
    return false
  })
  return done === true
}

/**
 * ★★ Create a Checkout (inside the lease / codex rounds 26-28). ⚠️ The rules are the order itself:
 *   ① if a half-made attempt exists, recover and close it (the previous holder whose lease expired may have created it / round 28, high #1):
 *      if the id is known, close by id. If not, call again with the same key and **exactly the values written down** (same values even if settings changed / round 29, medium #3).
 *      ⚠️ If the retry gets 409 (the previous holder is still creating it), stop (busy).
 *      ⚠️ Any other failure (Stripe remembering the earlier failure, etc.) moves on (round 29, medium #4): if the previous attempt created a Checkout,
 *      it is closed as an open one in ②, and if paid it shows in the list in ③ ⇒ moving on to the next attempt cannot produce a second subscription.
 *   ② close open Checkouts **first** (⚠️ before the subscription list: if an old Checkout got paid after looking at the list,
 *      the "no subscription" judgement went stale and a second one was created / round 28, high #2). Anything paid before closing shows in the next list
 *   ③ read the subscription list (if one exists, even unpaid in progress, go to billing management)
 *   ④ write the new attempt's idempotency key to D1 **first**, then create (if it cannot be written, the lease was lost = do not create)
 *   ⚠️ Extend the lease before every Stripe call (stop there if it cannot be extended).
 */
async function startCheckout(d: Deps, acct: AccountRow, choice: PriceChoice, lease: Lease): Promise<string> {
  const params = (customer: string, price: PriceChoice): CheckoutParams => ({
    customer,
    price: d.config.prices[price],
    accountId: acct.id,
    successUrl: `${d.config.origin}/?n=thanks`,
    cancelUrl: `${d.config.origin}/`,
  })
  let customer = acct.stripeCustomer
  if (!customer) {
    // ⚠️⚠️ One customer (idempotency key + bind only when absent + read again / codex round 26, high #7)
    await lease.renew()
    const made = await d.stripe.createCustomer({ accountId: acct.id, githubLogin: acct.githubLogin }, `customer-${acct.id}`)
    await d.store.setCustomerIfNone(acct.id, made)
  }
  const now = await d.store.accountById(acct.id)
  customer = now?.stripeCustomer ?? customer
  if (!now || !customer) throw new Error('no customer')
  // ①
  if (now.checkoutKey) {
    let prevId = now.checkoutSession
    if (!prevId) {
      const prev = parseAttempt(now.checkoutParams)
      if (prev) {
        await lease.renew()
        try {
          prevId = (await d.stripe.createCheckout(prev.params, now.checkoutKey)).id
        } catch (err) {
          // ⚠️⚠️ Moving on is allowed only for **failures with a settled outcome** (4xx) (codex round 30, high #1).
          //    Network cuts, 5xx and 429 mean "it may have been created" ⇒ keep the attempt and stop (the next one recovers with the same key).
          //    ⚠️ 409 means "the previous holder is still creating it".
          const unknown = !(err instanceof StripeError) || err.status >= 500 || err.status === 409 || err.status === 429
          // ★ If enough time has passed, the previous creation has finished ⇒ move on (Stripe keeps returning the earlier 500 for the same key,
          //   so just waiting could not get out for 24 hours / round 31, medium #1). ⚠️ A Checkout made by the previous attempt is closed in ②, and shows in ③ if paid
          if (unknown && d.now() - prev.at < ATTEMPT_SETTLE_MS) throw new Busy()
          console.error('[account] checkout replay', err instanceof Error ? err.message : String(err))
        }
      }
    }
    if (prevId) {
      await lease.renew()
      await d.stripe.expireCheckout(prevId)
    }
  }
  if (!(await d.store.setCheckoutAttempt(acct.id, lease.token, undefined, d.now()))) throw new Error('lease lost')
  // ②
  for (const id of await d.stripe.listOpenCheckouts(customer, lease.renew)) {
    await lease.renew()
    await d.stripe.expireCheckout(id)
  }
  // ③
  const subs = await d.stripe.listSubscriptions(customer, lease.renew)
  if (subs.some((x) => (OPEN_STATUSES as readonly string[]).includes(x.status))) {
    await lease.renew()
    return await d.stripe.createPortal({ customer, returnUrl: `${d.config.origin}/` })
  }
  // ④
  const key = `checkout-${acct.id}-${toBase64Url(d.random(12))}`
  const p = params(customer, choice)
  await lease.renew()
  const stored = JSON.stringify({ params: p, at: d.now() })
  if (!(await d.store.setCheckoutAttempt(acct.id, lease.token, { key, params: stored }, d.now()))) throw new Error('lease lost')
  // ★ Watch this account for a day (2026-11-26 / codex: a payment whose webhooks were lost, by a buyer who closed the tab
  //   before the thanks page, left a payer on Free with nothing for the cron to notice). Set before creating = covers every URL
  await d.store.watchSync(acct.id, d.now() + CHECKOUT_WATCH_MS)
  // ⚠️ Check the lease once more right before creating (if the response writing the attempt was late and the lease expired, the successor is recovering with the same key / round 30, high #1)
  await lease.renew()
  const made = await d.stripe.createCheckout(p, key)
  // ★ Write the created id (the next holder closes by id without calling again).
  // ⚠️ Could not write = the lease expired ⇒ the next holder recovers and closes this Checkout ⇒ do not hand out this URL
  if (!(await d.store.setCheckoutAttempt(acct.id, lease.token, { key, params: stored, session: made.id }, d.now()))) throw new Busy()
  return made.url
}

/** ★ The previous holder is still creating it (⚠️ the page says "wait a moment") */
class Busy extends Error {}

/** ⚠️ Even without knowing the outcome after creating, once this much time passes the previous creation has finished (Stripe calls are cut off at 10 s) */
export const ATTEMPT_SETTLE_MS = 10 * 60 * 1000

/** ⚠️ Values read from D1 (a wrong shape counts as absent = protected by ② and ③ without calling again) */
function parseAttempt(raw: string | undefined): { params: CheckoutParams; at: number } | undefined {
  try {
    const v = JSON.parse(raw ?? '') as { params?: Record<string, unknown>; at?: unknown }
    const p = v.params ?? {}
    const keys = ['customer', 'price', 'accountId', 'successUrl', 'cancelUrl'] as const
    return keys.every((k) => typeof p[k] === 'string') && typeof v.at === 'number' ? { params: p as unknown as CheckoutParams, at: v.at } : undefined
  } catch {
    return undefined
  }
}

/** ★ Look up our account from the GitHub account (create it if missing). ⚠️ Login names can change, so update every time */
async function upsertAccount(d: Deps, gh: { id: number; login: string }): Promise<AccountRow> {
  const found = await d.store.accountByGithub(gh.id)
  if (found) {
    if (found.githubLogin !== gh.login) await d.store.updateLogin(found.id, gh.login)
    return { ...found, githubLogin: gh.login }
  }
  const row: AccountRow = { id: `acct_${toBase64Url(d.random(12))}`, githubId: gh.id, githubLogin: gh.login, created: d.now() }
  await d.store.createAccount(row)
  return row
}

/**
 * ★ Rate-limit bucket for a client IP (2026-11-14).
 * ⚠️ IPv6 is bucketed by its /64: one home or VPS line usually holds a whole /64, so a per-address bucket
 *    could be bypassed by rotating 2^64 addresses. IPv4 stays per address.
 * ⚠️ Anything that does not parse as IPv6 keeps the raw value (still limited, never widened to a shared bucket).
 */
export function loginBucket(ip: string): string {
  if (!ip.includes(':')) return ip
  const addr = ip.split('%')[0]!.toLowerCase()
  const halves = addr.split('::')
  if (halves.length > 2) return ip
  const groups = (s: string): string[] | undefined => {
    if (s === '') return []
    const out: string[] = []
    const parts = s.split(':')
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!
      // An embedded IPv4 tail (e.g. ::ffff:192.0.2.1) counts as two groups; it never reaches the first four here
      if (i === parts.length - 1 && /^\d{1,3}(\.\d{1,3}){3}$/.test(p)) out.push('0', '0')
      else if (/^[0-9a-f]{1,4}$/.test(p)) out.push(p)
      else return undefined
    }
    return out
  }
  const head = groups(halves[0]!)
  const tail = halves.length === 2 ? groups(halves[1]!) : []
  if (!head || !tail) return ip
  const gap = 8 - head.length - tail.length
  if (halves.length === 2 ? gap < 1 : gap !== 0) return ip
  const full = [...head, ...Array<string>(gap).fill('0'), ...tail]
  return `${full.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`
}

/**
 * ★ A page opened on an old origin ⇒ the same page on the current one (301). Anything else ⇒ undefined (served here as is).
 *   ⚠️⚠️ Never the API or a POST: a 301/302 turns a POST into a GET, and agents keep calling the old origin for good.
 *   ⚠️ A form opened before the rename fails its Origin check once (403): opening the page again lands on the new origin.
 */
export function legacyRedirect(url: URL, method: string, config: Deps['config']): Response | undefined {
  if (!config.legacyOrigins?.includes(url.origin)) return undefined
  if (method !== 'GET' && method !== 'HEAD') return undefined
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return undefined
  return new Response(null, { status: 301, headers: { location: `${config.origin}${url.pathname}${url.search}`, 'cache-control': 'no-store' } })
}

export async function handle(req: Request, d: Deps): Promise<Response> {
  const url = new URL(req.url)
  const path = url.pathname
  const method = req.method
  const moved = legacyRedirect(url, method, d.config)
  if (moved) return moved
  try {
    // ── CLI and agent ───────────────────────────────────────────────────────
    if (method === 'POST' && path === '/api/login') {
      // Cloudflare overwrites this header at ingress. Never trust X-Forwarded-For
      // or a caller-selected token as the bucket (rotating tokens would bypass it).
      const ip = req.headers.get('cf-connecting-ip')
      if (!ip) return json({ error: 'login-unavailable' }, 503)
      let allowed: boolean
      try {
        allowed = (await d.loginRateLimit.limit({ key: `cli-login:${loginBucket(ip)}` })).success
      } catch {
        return json({ error: 'login-unavailable' }, 503)
      }
      if (!allowed) {
        const res = json({ error: 'rate-limited' }, 429)
        res.headers.set('retry-after', '60')
        return res
      }
      const body = await readJson(req)
      const token = typeof body?.['githubToken'] === 'string' ? body['githubToken'] : ''
      if (!token || token.length > 512) return json({ error: 'bad-request' }, 400)
      const gh = await d.github.checkToken(token)
      if (!gh) return json({ error: 'github' }, 401)
      await revokeGithubToken(d, token)
      const acct = await upsertAccount(d, gh)
      await d.store.pruneMachines(acct.id, d.now() - MACHINE_FORGET_MS)
      const credential = toBase64Url(d.random(32))
      // ★ The key may be unknown here (the agent was stopped) ⇒ bound on the first `/api/license`
      const agentKey = typeof body?.['agentKey'] === 'string' && AGENT_KEY_RE.test(body['agentKey']) ? body['agentKey'] : undefined
      const created = await d.store.createMachine(
        {
          id: `m_${toBase64Url(d.random(9))}`,
          accountId: acct.id,
          credHash: await sha256b64(credential),
          label: cleanLabel(body?.['label']),
          ...(agentKey ? { agentKey } : {}),
          created: d.now(),
          lastSeen: d.now(),
        },
        MAX_MACHINE_CREDENTIALS,
      )
      if (!created) return json({ error: 'too-many-machines' }, 409)
      // ⚠️ The passphrase is shown only this once
      return json({ credential, account: { id: acct.id, login: acct.githubLogin, plan: planOf(acct, d.now()) } })
    }
    if (method === 'GET' && path === '/api/license') {
      const cred = bearer(req)
      const m = cred ? await d.store.machineByCred(await sha256b64(cred)) : undefined
      // ⚠️⚠️ No tickets for passphrases being removed or about to be deleted (do not make tickets escaping revocation / codex round 28, medium #4)
      if (!m || m.deleting || d.now() - m.lastSeen > MACHINE_REFUSE_MS) return json({ error: 'unknown-machine' }, 401)
      const acct = await d.store.accountById(m.accountId)
      if (!acct) return json({ error: 'unknown-machine' }, 401)
      // ★★ The ticket is addressed to **this machine's key** (codex round 26, high #3). ⚠️ One passphrase, one key (the first bound key wins)
      const key = req.headers.get(AGENT_KEY_HEADER) ?? ''
      if (!AGENT_KEY_RE.test(key)) return json({ error: 'need-agent-key' }, 400)
      if (!m.agentKey) {
        await d.store.bindMachineKey(m.id, key)
        // ⚠️ Read again (could not bind = another key was bound first, or it is being removed)
        const again = await d.store.machineById(m.id)
        if (!again || again.deleting) return json({ error: 'unknown-machine' }, 401)
        if (again.agentKey !== key) return json({ error: 'key-mismatch' }, 409)
      } else if (m.agentKey !== key) return json({ error: 'key-mismatch' }, 409)
      await d.store.touchMachine(m.id, d.now())
      const plan = planOf(acct, d.now())
      const lic = licenseFor(acct.id, key, m.id, plan, Math.floor(d.now() / 1000))
      return json({ license: await d.signLicense(lic), plan, login: acct.githubLogin, ...PLAN_LIMITS[plan], exp: lic.exp })
    }
    if (method === 'POST' && path === '/api/logout') {
      const cred = bearer(req)
      const m = cred ? await d.store.machineByCred(await sha256b64(cred)) : undefined
      if (!m) return json({ ok: true })
      // ⚠️ 503 if relay could not be told (the CLI keeps the sign-in = running it again retries / codex round 27, high #3)
      if ((await removeMachine(d, m.accountId, m.id)) === 'failed') return json({ error: 'relay' }, 503)
      return json({ ok: true })
    }

    // ── Stripe ──────────────────────────────────────────────────────────
    if (method === 'POST' && path === '/stripe/webhook') return await onWebhook(req, d)

    // ── Web sign-in ───────────────────────────────────────────────────
    if (method === 'GET' && path === '/auth/github') {
      const state = toBase64Url(d.random(18))
      const to = new URL('https://github.com/login/oauth/authorize')
      to.searchParams.set('client_id', d.config.githubClientId)
      to.searchParams.set('redirect_uri', `${d.config.origin}/auth/github/callback`)
      to.searchParams.set('state', state)
      to.searchParams.set('allow_signup', 'true')
      return redirect(to.toString(), { 'set-cookie': setCookie(STATE_COOKIE, state, 600) })
    }
    if (method === 'GET' && path === '/auth/github/callback') {
      const state = url.searchParams.get('state') ?? ''
      const code = url.searchParams.get('code') ?? ''
      // ⚠️ Refuse if state does not match the cookie (nobody can push their sign-in onto someone else)
      if (!state || state !== cookieOf(req, STATE_COOKIE) || !code) return redirect('/?e=login')
      const token = await d.github.exchange(code)
      const gh = token ? await d.github.checkToken(token) : undefined
      if (!gh) return redirect('/?e=login')
      await revokeGithubToken(d, token!)
      const acct = await upsertAccount(d, gh)
      const session = await makeSession(d.config.sessionSecret, acct.id, Math.floor(d.now() / 1000))
      const h = new Headers({ location: '/' })
      h.append('set-cookie', setCookie(SESSION_COOKIE, session, SESSION_TTL_SEC))
      h.append('set-cookie', setCookie(STATE_COOKIE, '', 0))
      return new Response(null, { status: 303, headers: h })
    }

    // ── Pages ────────────────────────────────────────────────────────────
    const acctId = await readSession(d.config.sessionSecret, cookieOf(req, SESSION_COOKIE), Math.floor(d.now() / 1000))
    const acct = acctId ? await d.store.accountById(acctId) : undefined
    // ★★ Ops page (ops.ts). ⚠️ Only allowed GitHub ids; everyone else is told it "does not exist" (do not reveal that it exists)
    if (method === 'GET' && path === '/admin') {
      if (!acct || !(d.config.adminGithubIds ?? []).includes(acct.githubId)) return new Response('not found', { status: 404 })
      let usage: UsageDay[] | string
      try {
        // ★ This month (monthly projection) and the last two weeks (daily table)
        usage = d.ops ? await d.ops.usage(Math.max(14, new Date(d.now()).getUTCDate())) : 'not configured (no analytics token)'
      } catch (err) {
        usage = `could not read (${err instanceof Error ? err.message : String(err)})`
      }
      return html(
        adminPage({
          notice: url.searchParams.get('n') ?? undefined,
          stats: await d.store.stats(d.now()),
          usage,
          spikeDaily: d.config.spikeDailyRequests ?? DEFAULT_SPIKE_DAILY,
          now: d.now(),
          ...(d.config.alertTo ? { alertTo: d.config.alertTo } : {}),
        }),
      )
    }
    if (method === 'GET' && path === '/') {
      if (!acct) return html(landingPage(url.searchParams.get('e') === 'login', d.config.sellPlus === true))
      await d.store.pruneMachines(acct.id, d.now() - MACHINE_FORGET_MS)
      // ★ Back from a paid Checkout (`successUrl`): re-read now (2026-11-26 / codex: with the webhook endpoint down, a paying
      //   customer stayed Free and the cron had no reason to look). ⚠️ Best effort: a busy or failing read stays pending
      //   (`syncAccount` bumps first) and the cron picks it up.
      //   ⚠️ Only while a Checkout handed out in the last day is watched, and at most once a minute (codex: reloading the
      //   page must not spend the Stripe rate limit every customer shares)
      let shown = acct
      if (
        url.searchParams.get('n') === 'thanks' &&
        acct.stripeCustomer &&
        (acct.syncWatch ?? 0) >= d.now() &&
        (await d.store.claimSyncTry(acct.id, d.now(), THANKS_REREAD_MS))
      ) {
        await syncAccount(d, acct).catch((err) => console.error('[account] thanks re-read failed', err instanceof Error ? err.message : String(err)))
        shown = (await d.store.accountById(acct.id)) ?? acct
      }
      return html(
        accountPage({
          account: shown,
          plan: planOf(shown, d.now()),
          machines: await d.store.machinesOf(acct.id),
          notice: url.searchParams.get('n') ?? undefined,
          admin: (d.config.adminGithubIds ?? []).includes(acct.githubId),
          now: d.now(),
          sellPlus: d.config.sellPlus === true,
        }),
      )
    }
    if (method === 'POST') {
      if (!sameOrigin(req, d.config.origin)) return new Response('forbidden', { status: 403 })
      if (path === '/logout') return redirect('/', { 'set-cookie': setCookie(SESSION_COOKIE, '', 0) })
      // ★ Ops: send a test watcher email (⚠️ operators only, same-origin forms only = Origin is checked above)
      if (path === '/admin/test-alert') {
        if (!acct || !(d.config.adminGithubIds ?? []).includes(acct.githubId)) return new Response('not found', { status: 404 })
        if (!d.ops?.sendAlert) return redirect('/admin?n=no-mail')
        try {
          await d.ops.sendAlert('[nyan-team] Test alert', `This is a test from ${d.config.origin}/admin (${new Date(d.now()).toISOString()}).`)
          return redirect('/admin?n=sent')
        } catch (err) {
          console.error('[ops] test alert', err instanceof Error ? err.message : String(err))
          return redirect('/admin?n=failed')
        }
      }
      if (!acct) return redirect('/')
      const raw = await readCapped(req, path === '/support' ? MAX_SUPPORT_BODY : MAX_FORM_BODY)
      if (raw === undefined) return new Response('too large', { status: 413 })
      const form = new URLSearchParams(raw)
      if (path === '/billing/checkout') {
        // ★ Not on sale (2026-12-06): no Checkout at all (an old tab or a hand-made POST gets the notice, never a charge)
        if (d.config.sellPlus !== true) return redirect('/?n=not-sold')
        const choice = String(form.get('price') ?? '')
        if (!(PRICE_CHOICES as readonly string[]).includes(choice)) return redirect('/?n=bad-price')
        // ⚠️⚠️ **Only the one lease holder** checks "no subscription, no open Checkout" and creates one (codex round 27, high #2:
        //    two tabs could both read "none" and each create a Checkout). If the lease cannot be acquired, "wait a moment".
        const to = await withLease(d, acct.id, 'checkout', (lease) => startCheckout(d, acct, choice as PriceChoice, lease)).catch((err) => {
          if (err instanceof Busy) return undefined
          throw err
        })
        return redirect(to ?? '/?n=busy')
      }
      if (path === '/billing/portal') {
        if (!acct.stripeCustomer) return redirect('/')
        return redirect(await d.stripe.createPortal({ customer: acct.stripeCustomer, returnUrl: `${d.config.origin}/` }))
      }
      // ★★ Support (2026-09-25 / user decision: the channel for paying users is a form only for signed-in users = no spam)
      //   ⚠️ The operators' address is never shown on the page (the recipient is the ALERT_TO secret). ⚠️ Up to 5 a day.
      //   ⚠️ Reply-to is only the address the user wrote (its shape is checked = no newlines smuggled into mail headers)
      if (path === '/support') {
        const message = String(form.get('message') ?? '').trim().slice(0, SUPPORT_MAX_CHARS)
        const email = String(form.get('email') ?? '').trim()
        // ★ Optional name (2026-09-25). ⚠️ Control characters and newlines are flattened (it goes into the mail body as one line)
        const name = String(form.get('name') ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, SUPPORT_NAME_MAX)
        if (!message) return redirect('/?n=support-empty#support')
        if (email && !EMAIL_RE.test(email)) return redirect('/?n=support-email#support')
        if (!d.ops?.sendAlert) return redirect('/?n=support-failed#support')
        const date = new Date(d.now()).toISOString().slice(0, 10)
        const lines = [
          `From: ${acct.githubLogin} (GitHub id ${acct.githubId}, account ${acct.id}, plan ${planOf(acct, d.now())})`,
          `Name: ${name || '(not given)'}`,
          `Reply to: ${email || '(not given — reply through GitHub)'}`,
          `Machines: ${machineGroups(await d.store.machinesOf(acct.id)).length}`,
          '',
          message,
        ]
        // ⚠️⚠️ Reserve the slot **before** sending, in one statement (codex round 33: 8 parallel sends all went through)
        const slot = `support:${acct.id}:${date}:${toBase64Url(d.random(6))}`
        if (!(await d.store.reserveSupport(acct.id, date, slot, SUPPORT_PER_DAY, d.now()))) return redirect('/?n=support-limit#support')
        try {
          await d.ops.sendAlert(`[nyan-team support] ${acct.githubLogin}`, lines.join('\n'), email || undefined)
        } catch (err) {
          console.error('[support]', err instanceof Error ? err.message : String(err))
          await d.store.releaseAlert(slot).catch(() => undefined)
          return redirect('/?n=support-failed#support')
        }
        return redirect('/?n=support-sent#support')
      }
      if (path === '/machines/revoke') {
        // ★ "Remove" is per machine: the form names the machine's **key** (a sign-in id could be gone by the time a stale page is sent,
        //   and removing nothing while saying "removed" hid the machine that stayed / codex). A row without a key is named by its id.
        //   ⚠️ Only this account's rows; oldest first
        const key = String(form.get('key') ?? '')
        const id = String(form.get('id') ?? '')
        const mine = await d.store.machinesOf(acct.id)
        const byId = mine.find((m) => m.id === id)
        const targets = (key ? mine.filter((m) => m.agentKey === key) : byId ? (byId.agentKey ? mine.filter((m) => m.agentKey === byId.agentKey) : [byId]) : []).sort(
          (a, b) => a.created - b.created,
        )
        let failed = false
        for (const m of targets) if ((await removeMachine(d, acct.id, m.id)) === 'failed') failed = true
        return redirect(failed ? '/?n=revoke-failed' : '/?n=revoked')
      }
    }
    return new Response('not found', { status: 404 })
  } catch (err) {
    // ⚠️ Contents are never exposed (log only)
    console.error('[account]', err instanceof Error ? err.message : String(err))
    return new Response('error', { status: 500 })
  }
}

/**
 * ★★ Stripe events (2026-09-24 / rebuilt in codex round 26, high #5 and #6).
 *   ⚠️ Do not read the body without a signature header; read the body only up to the limit.
 *   ⚠️⚠️ Events are only used as a signal of "which customer changed", and **state is re-read from Stripe** (`syncAccount`):
 *      - do not set the "processed" mark first (a failure midway made resends get dropped as "processed" and never applied)
 *      - do not compare by event time (out of order, same second, processed concurrently ⇒ the old state won in each case)
 *   ⇒ However many times and in whatever order they arrive, the list whose read started last remains (idempotent).
 */
async function onWebhook(req: Request, d: Deps): Promise<Response> {
  const sigHeader = req.headers.get('stripe-signature')
  if (!sigHeader) return new Response('bad signature', { status: 400 })
  const body = await readCapped(req, MAX_WEBHOOK_BODY)
  if (body === undefined) return new Response('too large', { status: 413 })
  if (!(await verifyWebhook(d.config.webhookSecret, sigHeader, body, Math.floor(d.now() / 1000)))) {
    return new Response('bad signature', { status: 400 })
  }
  let ev: { id?: unknown; type?: unknown; data?: { object?: Record<string, unknown> } }
  try {
    ev = JSON.parse(body) as typeof ev
  } catch {
    return new Response('bad body', { status: 400 })
  }
  if (typeof ev.id !== 'string' || typeof ev.type !== 'string') return new Response('bad body', { status: 400 })
  if (ev.type !== 'checkout.session.completed' && !ev.type.startsWith('customer.subscription.')) return json({ ok: true })
  const o = ev.data?.object ?? {}
  const customer = typeof o['customer'] === 'string' ? o['customer'] : undefined
  if (!customer) return json({ ok: true })
  let acct = await d.store.accountByCustomer(customer)
  if (!acct) {
    // ★ Customer not bound yet (right after creating a Checkout) ⇒ look it up from the mark we attached (the account id)
    const meta = o['metadata'] as Record<string, unknown> | undefined
    const hint = [o['client_reference_id'], meta?.['account']].find((v): v is string => typeof v === 'string')
    const byHint = hint ? await d.store.accountById(hint) : undefined
    if (byHint && !byHint.stripeCustomer) {
      await d.store.setCustomerIfNone(byHint.id, customer)
      acct = await d.store.accountByCustomer(customer)
    }
    if (!acct) {
      // ⚠️ A customer that cannot be bound to any account (log only = investigate by hand)
      console.error('[account] webhook: customer not linked to an account', ev.type)
      return json({ ok: true })
    }
  }
  // ⚠️ Someone else is re-reading, or it will not settle ⇒ 503 (Stripe resends; if it gives up, the hourly `runUpkeep` re-reads)
  if (!(await syncAccount(d, acct))) return json({ error: 'busy' }, 503)
  return json({ ok: true })
}
