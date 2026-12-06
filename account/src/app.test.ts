// ★★ Hit the account and billing decisions (`app.ts`) with fake GitHub / Stripe / storage (2026-09-24).
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { importLicensePublicKey, PLAN_LIMITS, signLicense, verifyLicense, type License } from '../../shared/license.ts'
import { AGENT_KEY_HEADER, ATTEMPT_SETTLE_MS, handle, loginBucket, MACHINE_FORGET_MS, MACHINE_REFUSE_MS, MAX_MACHINE_CREDENTIALS, runUpkeep, sha256b64, SUPPORT_MARK_KEEP_MS, UPKEEP_SYNC_LIMIT, CHECKOUT_WATCH_MS, THANKS_REREAD_MS, UPKEEP_BUDGET_MS, type Deps } from './app.ts'
import { makeSession, SESSION_COOKIE } from './session.ts'
import { memoryStore, PLAN_GRACE_MS, planOf, RECHECK_MS, summarize } from './store.ts'
import { StripeError } from './stripe.ts'

const ORIGIN = 'https://account.nyan-team.app'
/** ★ The name before the 2026-12-06 rename (installed agents keep calling it) */
const LEGACY = 'https://account.nyan-remote.app'
const T = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000

async function rig() {
  const keys = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as unknown as {
    publicKey: Parameters<typeof crypto.subtle.exportKey>[1]
    privateKey: Parameters<typeof crypto.subtle.sign>[1]
  }
  const pub = await importLicensePublicKey(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)))
  const store = memoryStore()
  const calls: string[] = []
  const released: string[] = []
  let n = 0
  let clock = T
  // ★ Fake Stripe: one customer per idempotency key, subscriptions in a per-customer table (tests rewrite it)
  const customers = new Map<string, string>()
  const subs = new Map<string, { id: string; status: string; periodEnd?: number; cancelling?: boolean; cancelAt?: number }[]>()
  // ★ Checkout: one per idempotency key (⚠️ like the real one, a retry with the same key returns the same Checkout), with state
  const sessions = new Map<string, { customer: string; status: 'open' | 'expired' | 'complete'; key?: string; params?: string }>()
  const stripeHooks: {
    beforeList?: (customer: string) => Promise<void>
    sameKeyNewCustomer?: boolean
    /** Right before creating (⚠️ reproduces a Stripe slow enough for the lease to expire) */
    beforeCreate?: () => Promise<void>
    /** When trying to close, it had been paid just before (reproduces round 28, high #2) */
    paidBeforeExpire?: string
    /** A retry with the same key fails (⚠️ Stripe remembers and returns the earlier failure, 409 means still creating / round 29, medium #4) */
    replayStatus?: number
  } = {}
  const relay: { down?: boolean } = {}
  /** GitHub tokens we asked GitHub to revoke (#34) */
  const revoked: string[] = []
  const github: { revokeFails?: boolean } = {}
  const d: Deps = {
    store,
    loginRateLimit: { limit: async () => ({ success: true }) },
    stripe: {
      createCustomer: async (_o, key) => {
        calls.push('customer')
        // ⚠️ `sameKeyNewCustomer` = Stripe when the idempotency key had no effect (expired after 24 hours etc.)
        if (stripeHooks.sameKeyNewCustomer || !customers.has(key)) customers.set(key, `cus_${customers.size + 1}`)
        return customers.get(key)!
      },
      createCheckout: async (o, key) => {
        await stripeHooks.beforeCreate?.()
        const found = [...sessions].find(([, v]) => v.key === key)
        if (found && stripeHooks.replayStatus) throw new StripeError('replay', stripeHooks.replayStatus)
        // ⚠️ Same as the real one: a different value with the same key is refused
        if (found && found[1].params !== JSON.stringify(o)) {
          calls.push('replay-mismatch')
          throw new StripeError('idempotency mismatch', 400)
        }
        if (found) return { id: found[0], url: `https://checkout.stripe.com/c/${found[0]}` }
        calls.push(`checkout:${o.price}:${o.customer}:${o.accountId}`)
        const id = `cs_test_${sessions.size + 1}`
        sessions.set(id, { customer: o.customer, status: 'open', key, params: JSON.stringify(o) })
        return { id, url: `https://checkout.stripe.com/c/${id}` }
      },
      createPortal: async () => 'https://billing.stripe.com/p/1',
      listSubscriptions: async (customer) => {
        const snapshot = [...(subs.get(customer) ?? [])]
        await stripeHooks.beforeList?.(customer)
        return snapshot
      },
      listOpenCheckouts: async (customer) => [...sessions].filter(([, v]) => v.customer === customer && v.status === 'open').map(([id]) => id),
      expireCheckout: async (id) => {
        calls.push(`expire:${id}`)
        const x = sessions.get(id)
        if (!x) throw new Error('no such session')
        if (stripeHooks.paidBeforeExpire === id) {
          x.status = 'complete'
          subs.set(x.customer, [...(subs.get(x.customer) ?? []), { id: 'sub_paid', status: 'active' }])
        }
        if (x.status === 'open') x.status = 'expired'
        return x.status
      },
    },
    github: {
      // ★ Only tokens of our app reveal their owner (`gho_elsewhere` = a real token another app holds)
      checkToken: async (tok) => (tok === 'gho_good' ? { id: 42, login: 'nyan' } : tok === 'gho_other' ? { id: 7, login: 'other' } : undefined),
      exchange: async (code) => (code === 'good-code' ? 'gho_good' : code === 'elsewhere' ? 'gho_elsewhere' : undefined),
      revokeToken: async (tok) => {
        revoked.push(tok)
        if (github.revokeFails) throw new Error('GitHub answered 500')
      },
    },
    signLicense: (l: License) => signLicense(l, keys.privateKey),
    releaseMachine: async (acct, key, mid) => {
      if (relay.down) throw new Error('relay down')
      released.push(`${acct}:${key}:${mid}`)
    },
    now: () => clock,
    // ★ Deterministic randomness (a different value each time = ids never collide)
    random: (len) => Uint8Array.from({ length: len }, (_, i) => (n++ * 31 + i * 7) & 255),
    config: {
      origin: ORIGIN,
      legacyOrigins: [LEGACY],
      githubClientId: 'Ov23liR5gPIqJCohxOey',
      sessionSecret: 'test-session-secret-0123456789',
      webhookSecret: 'whsec_test',
      prices: { 'usd-month': 'price_um', 'usd-year': 'price_uy' },
      // ★ The billing tests below run with Plus on sale (the dormant base keeps working); off is tested on its own
      sellPlus: true as boolean,
    },
  }
  const callAt = (origin: string, path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set('cf-connecting-ip', '192.0.2.1')
    return handle(new Request(`${origin}${path}`, { ...init, headers }), d)
  }
  const call = (path: string, init: RequestInit = {}) => callAt(ORIGIN, path, init)
  return {
    d,
    callAt,
    store,
    calls,
    released,
    pub,
    call,
    subs,
    sessions,
    /** An open Checkout created in another tab or before this version */
    addOpenCheckout: (customer: string, id: string) => void sessions.set(id, { customer, status: 'open' }),
    openCount: () => [...sessions.values()].filter((v) => v.status === 'open').length,
    stripeHooks,
    relay,
    revoked,
    github,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

const KEY = 'A'.repeat(87)
const KEY2 = 'B'.repeat(87)

async function login(r: Awaited<ReturnType<typeof rig>>, token = 'gho_good', agentKey: string | null = KEY) {
  const res = await r.call('/api/login', { method: 'POST', body: JSON.stringify({ githubToken: token, label: 'PC-B', ...(agentKey ? { agentKey } : {}) }) })
  return { res, body: (await res.json()) as { credential: string; account: { id: string; plan: string } } }
}

const license = (r: Awaited<ReturnType<typeof rig>>, cred: string, key: string | null = KEY) =>
  r.call('/api/license', { headers: { authorization: `Bearer ${cred}`, ...(key ? { [AGENT_KEY_HEADER]: key } : {}) } })

test('login throttling stops rotated tokens and malformed bodies before GitHub or storage', async () => {
  const r = await rig()
  const buckets: string[] = []
  r.d.loginRateLimit.limit = async ({ key }) => {
    buckets.push(key)
    return { success: false }
  }
  r.d.github.checkToken = async () => assert.fail('throttled login reached GitHub')
  for (const body of ['{"githubToken":"first"}', '{"githubToken":"second"}', '{']) {
    const res = await r.call('/api/login', { method: 'POST', body, headers: { 'x-forwarded-for': crypto.randomUUID() } })
    assert.equal(res.status, 429)
    assert.equal(res.headers.get('retry-after'), '60')
    assert.deepEqual(await res.json(), { error: 'rate-limited' })
  }
  assert.deepEqual(buckets, Array(3).fill('cli-login:192.0.2.1'))
  assert.equal(r.store.machines.size, 0)
})

test('login limit failures and missing trusted IP fail closed without affecting other routes', async () => {
  const r = await rig()
  r.d.github.checkToken = async () => assert.fail('unavailable limiter reached GitHub')
  r.d.loginRateLimit.limit = async () => { throw new Error('unavailable') }
  assert.equal((await login(r)).res.status, 503)
  assert.equal((await r.call('/')).status, 200)
  assert.equal((await r.call('/api/license')).status, 401)
  const req = new Request(`${ORIGIN}/api/login`, {
    method: 'POST', headers: { 'x-forwarded-for': '192.0.2.2' }, body: '{"githubToken":"gho_good"}',
  })
  assert.equal((await handle(req, r.d)).status, 503)
  assert.equal(r.store.machines.size, 0)
})

test('login buckets separate trusted client IPs and successful attempts still consume a check', async () => {
  const r = await rig()
  const buckets: string[] = []
  r.d.loginRateLimit.limit = async ({ key }) => { buckets.push(key); return { success: true } }
  assert.equal((await login(r)).res.status, 200)
  const res = await handle(new Request(`${ORIGIN}/api/login`, {
    method: 'POST', headers: { 'cf-connecting-ip': '192.0.2.2' }, body: '{"githubToken":"gho_bad"}',
  }), r.d)
  assert.equal(res.status, 401)
  assert.deepEqual(buckets, ['cli-login:192.0.2.1', 'cli-login:192.0.2.2'])
})

test('login buckets group IPv6 by /64 (rotating addresses inside one line does not bypass the limit)', async () => {
  const same = ['2001:db8:1:2::1', '2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:0DB8:0001:0002:0:0:0:abcd', '2001:db8:1:2::ffff:192.0.2.1', '2001:db8:1:2::1%eth0']
  for (const ip of same) assert.equal(loginBucket(ip), '2001:db8:1:2::/64', ip)
  assert.equal(loginBucket('2001:db8:1:3::1'), '2001:db8:1:3::/64')
  assert.equal(loginBucket('::1'), '0:0:0:0::/64')
  assert.equal(loginBucket('2001:db8::'), '2001:db8:0:0::/64')
  assert.equal(loginBucket('1:2:3:4:5:6:7::'), '1:2:3:4::/64')
  assert.equal(loginBucket('192.0.2.1'), '192.0.2.1', 'IPv4 stays per address')
  for (const bad of ['1::2::3', '1:2:3:4:5:6:7:8:9', 'xyz::1', '1:2:3:4:5:6:7:8::']) assert.equal(loginBucket(bad), bad, bad)
  const r = await rig()
  const buckets: string[] = []
  r.d.loginRateLimit.limit = async ({ key }) => { buckets.push(key); return { success: true } }
  for (const ip of ['2001:db8:1:2::a', '2001:db8:1:2::b']) {
    await handle(new Request(`${ORIGIN}/api/login`, { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: '{"githubToken":"gho_bad"}' }), r.d)
  }
  assert.deepEqual(buckets, ['cli-login:2001:db8:1:2::/64', 'cli-login:2001:db8:1:2::/64'])
})

test('★★ nyan login → passphrase → ticket (Free, signature verifies)', async () => {
  const r = await rig()
  const { res, body } = await login(r)
  assert.equal(res.status, 200)
  assert.equal(body.account.plan, 'free')
  // ⚠️⚠️ The passphrase itself is never stored (hash only)
  const saved = [...r.store.machines.values()][0]!
  assert.notEqual(saved.credHash, body.credential)
  assert.equal(saved.credHash, await sha256b64(body.credential))
  const lic = await license(r, body.credential)
  const got = (await lic.json()) as { license: string; plan: string; maxMachines: number }
  assert.equal(got.plan, 'free')
  assert.equal(got.maxMachines, PLAN_LIMITS.free.maxMachines)
  const v = await verifyLicense(got.license, r.pub, T / 1000)
  assert.ok(v.ok && v.license.acct === body.account.id)
  assert.ok(v.ok && v.license.key === KEY, '⚠️⚠️ the ticket is not addressed to the key of this machine')
  assert.ok(v.ok && v.license.mid === saved.id, '⚠️⚠️ the ticket has no passphrase number (relay could not tell it apart after removal)')
})

test('★★ unknown GitHub tokens and unknown passphrases are refused', async () => {
  const r = await rig()
  assert.equal((await login(r, 'gho_bad')).res.status, 401)
  const lic = await license(r, 'x'.repeat(43))
  assert.equal(lic.status, 401)
  assert.equal((await r.call('/api/license')).status, 401)
})

test('★★ a GitHub token given to another app cannot sign in (codex round 26, high #1)', async () => {
  const r = await rig()
  assert.equal((await login(r, 'gho_elsewhere')).res.status, 401, '⚠️⚠️ impersonated with a token of another app')
  const start = await r.call('/auth/github')
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!
  const cb = await r.call(`/auth/github/callback?code=elsewhere&state=${state}`, { headers: { cookie: `nr_oauth_state=${state}` } })
  assert.equal(cb.headers.get('location'), '/?e=login')
  assert.equal(r.store.accounts.size, 0)
})

test('★★ a passphrase binds only to the key it first stated (cannot be reused on another machine / codex round 26, high #3 and medium #9)', async () => {
  const r = await rig()
  // The agent was stopped = the key is unknown at sign-in
  const { body } = await login(r, 'gho_good', null)
  assert.equal((await license(r, body.credential, null)).status, 400, '⚠️ issued a ticket without the key being stated')
  assert.equal((await license(r, body.credential, KEY)).status, 200)
  assert.equal([...r.store.machines.values()][0]!.agentKey, KEY, '⚠️⚠️ the key could not be bound later (removing would not free the relay slot)')
  assert.equal((await license(r, body.credential, KEY2)).status, 409, '⚠️⚠️ issued a ticket for another machine with the same passphrase')
  assert.equal((await license(r, body.credential, KEY)).status, 200)
})

test('★★ the same GitHub account means the same account (a second machine joins the same account)', async () => {
  const r = await rig()
  const a = await login(r)
  const b = await login(r)
  assert.equal(a.body.account.id, b.body.account.id)
  assert.equal(r.store.machines.size, 2)
  assert.notEqual(a.body.credential, b.body.credential)
})

test('★★ machine passphrases up to the limit (no piling up disposable ones, not exceeded by concurrent calls / codex round 26, medium #10)', async () => {
  const r = await rig()
  for (let i = 0; i < MAX_MACHINE_CREDENTIALS - 1; i++) assert.equal((await login(r)).res.status, 200)
  const burst = await Promise.all(Array.from({ length: 10 }, () => login(r)))
  assert.equal(burst.filter((x) => x.res.status === 200).length, 1)
  assert.equal(r.store.machines.size, MAX_MACHINE_CREDENTIALS)
})

test('★★ passphrases unused for a long time disappear from the server (codex round 26, medium #12)', async () => {
  const r = await rig()
  const old = await login(r)
  r.advance(MACHINE_FORGET_MS + 1)
  await login(r)
  assert.equal((await license(r, old.body.credential)).status, 401)
  assert.equal(r.store.machines.size, 1)
})

test('★★ the body is counted while reading (never hold a huge body whole / codex round 26, medium #11)', async () => {
  const r = await rig()
  let pulled = 0
  const huge = () =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        pulled += 1
        c.enqueue(new Uint8Array(1024).fill(65))
        if (pulled > 1000) c.close()
      },
    }, { highWaterMark: 0 })
  const res = await r.call('/api/login', { method: 'POST', body: huge(), duplex: 'half' } as RequestInit)
  assert.equal(res.status, 400)
  assert.ok(pulled < 10, `⚠️⚠️ kept reading past the limit (${pulled} KB)`)
  pulled = 0
  const hook = await r.call('/stripe/webhook', { method: 'POST', body: huge(), duplex: 'half' } as RequestInit)
  assert.equal(hook.status, 400)
  assert.equal(pulled, 0, '⚠️ read the body without a signature header')
})

test('★★ logout discards the passphrase and also removes it from the relay ledger', async () => {
  const r = await rig()
  const { body } = await login(r)
  await r.call('/api/logout', { method: 'POST', headers: { authorization: `Bearer ${body.credential}` } })
  assert.equal(r.store.machines.size, 0)
  const mid = [...r.released][0]!.split(':')[2]
  assert.deepEqual(r.released, [`${body.account.id}:${KEY}:${mid}`])
  assert.equal((await license(r, body.credential)).status, 401)
})

test('★★ if relay cannot be reached, the passphrase is not deleted, 503 is returned, and it can be retried (codex round 27, high #3)', async () => {
  const r = await rig()
  const { body } = await login(r)
  r.relay.down = true
  const res = await r.call('/api/logout', { method: 'POST', headers: { authorization: `Bearer ${body.credential}` } })
  assert.equal(res.status, 503, '⚠️⚠️ answered "removed" although relay was not told')
  assert.equal(r.store.machines.size, 1, '⚠️⚠️ deleted the passphrase before relay was told (no way to retry)')
  // Same when removing from the page
  const cookie = await sessionCookie(r, body.account.id)
  const id = [...r.store.machines.values()][0]!.id
  const page = await r.call('/machines/revoke', { method: 'POST', body: new URLSearchParams({ id }), headers: { cookie, origin: ORIGIN } })
  assert.equal(page.headers.get('location'), '/?n=revoke-failed')
  assert.equal(r.store.machines.size, 1)
  assert.equal((await license(r, body.credential)).status, 200, '⚠️ tickets stopped although removal failed (contradicts "your sign-in is kept")')
  r.relay.down = false
  assert.equal((await r.call('/api/logout', { method: 'POST', headers: { authorization: `Bearer ${body.credential}` } })).status, 200)
  assert.equal(r.store.machines.size, 0)
})

test('★★ if a passphrase of the same machine remains, the relay ledger is not cleared', async () => {
  const r = await rig()
  const a = await login(r)
  await login(r)
  await r.call('/api/logout', { method: 'POST', headers: { authorization: `Bearer ${a.body.credential}` } })
  assert.equal(r.released.length, 1, '⚠️ the passphrase number was not sent to relay (that ticket keeps passing)')
  // ★ Whether to free the slot is decided by relay's ledger (not freed while a number in use remains / relay/src/ledger.test.ts)
})

// ── Web ──────────────────────────────────────────────────────────────────

async function sessionCookie(r: Awaited<ReturnType<typeof rig>>, acct: string) {
  return `${SESSION_COOKIE}=${await makeSession(r.d.config.sessionSecret, acct, T / 1000)}`
}

test('★★ Sign in with GitHub: refused if state does not match the cookie (nobody can push their sign-in onto someone else)', async () => {
  const r = await rig()
  const start = await r.call('/auth/github')
  assert.equal(start.status, 303)
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!
  const bad = await r.call(`/auth/github/callback?code=good-code&state=${state}`, { headers: { cookie: 'nr_oauth_state=other' } })
  assert.equal(bad.headers.get('location'), '/?e=login')
  const ok = await r.call(`/auth/github/callback?code=good-code&state=${state}`, { headers: { cookie: `nr_oauth_state=${state}` } })
  assert.equal(ok.headers.get('location'), '/')
  assert.match(ok.headers.get('set-cookie') ?? '', /nr_session=.+HttpOnly; Secure; SameSite=Lax/)
})

test('★★ page forms check Origin (other sites cannot trigger them)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  const form = new URLSearchParams({ price: 'usd-year' })
  const evil = await r.call('/billing/checkout', { method: 'POST', body: form, headers: { cookie, origin: 'https://evil.example' } })
  assert.equal(evil.status, 403)
  const none = await r.call('/billing/checkout', { method: 'POST', body: form, headers: { cookie } })
  assert.equal(none.status, 403, '⚠️ passed without Origin')
  // ⚠️ Origin: null (depending on browser policy, attached even from our own page) is told apart by Sec-Fetch-Site
  const nullCross = await r.call('/billing/checkout', { method: 'POST', body: form, headers: { cookie, origin: 'null', 'sec-fetch-site': 'cross-site' } })
  assert.equal(nullCross.status, 403, '⚠️⚠️ triggered from elsewhere with Origin: null')
  const nullSame = await r.call('/billing/checkout', { method: 'POST', body: form, headers: { cookie, origin: 'null', 'sec-fetch-site': 'same-origin' } })
  assert.equal(nullSame.status, 303, '⚠️ refused Origin: null from our own page (the shape that became forbidden on a real device)')
  r.calls.length = 0
  const ok = await r.call('/billing/checkout', { method: 'POST', body: form, headers: { cookie, origin: ORIGIN } })
  assert.match(ok.headers.get('location') ?? '', /^https:\/\/checkout\.stripe\.com\/c\/cs_test_/)
  assert.deepEqual(r.calls.filter((c) => !c.startsWith('expire:')), [`checkout:price_uy:cus_1:${body.account.id}`], '⚠️ the second time does not recreate the customer')
  assert.equal(r.openCount(), 1, '★ the previous attempt is closed (only the last one can be paid)')
})

test('★★ Plus not on sale (2026-12-06, the default): no offer, no Checkout, no customer; an account that pays keeps "Manage billing"', async () => {
  const r = await rig()
  r.d.config.sellPlus = false
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  const page = await (await r.call('/', { headers: { cookie } })).text()
  assert.doesNotMatch(page, /billing\/checkout|\$2\.99|\$24/, '⚠️⚠️ the page still sells Plus')
  assert.doesNotMatch(await (await r.call('/')).text(), /\(Plus\)|nyan login/, '⚠️ the signed-out page still points to Plus')
  r.calls.length = 0
  const res = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-year' }), headers: { cookie, origin: ORIGIN } })
  assert.equal(res.headers.get('location'), '/?n=not-sold')
  assert.deepEqual(r.calls, [], '⚠️⚠️ a hand-made POST reached Stripe while Plus is not sold')
  assert.equal(r.store.accounts.get(body.account.id)!.stripeCustomer ?? null, null)
  assert.match(await (await r.call('/?n=not-sold', { headers: { cookie } })).text(), /There is no paid plan right now/)
  // ★ Someone who already pays still reaches the portal (dormant, not deleted)
  r.store.accounts.get(body.account.id)!.stripeCustomer = 'cus_paid'
  r.store.accounts.get(body.account.id)!.subscriptionCount = 1
  assert.match(await (await r.call('/', { headers: { cookie } })).text(), /action="\/billing\/portal"/, '⚠️⚠️ a paying account lost "Manage billing"')
})

test('★★ starting a first purchase in two tabs at once still gives one customer (codex round 26, high #7)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  const go = () => r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  await Promise.all([go(), go()])
  const used = r.calls.filter((c) => c.startsWith('checkout:')).map((c) => c.split(':')[2])
  assert.deepEqual([...new Set(used)], ['cus_1'], '⚠️⚠️ created Checkouts with different customers (the paid one detaches from the account)')
  assert.equal(r.store.accounts.get(body.account.id)!.stripeCustomer, 'cus_1')
})

test('★★ even if the idempotency key has no effect, the customer bound first is used (D1 binds only when absent + reads again)', async () => {
  const r = await rig()
  const { body } = await login(r)
  await r.store.setCustomerIfNone(body.account.id, 'cus_first')
  r.store.accounts.set(body.account.id, { ...r.store.accounts.get(body.account.id)!, stripeCustomer: undefined })
  r.stripeHooks.sameKeyNewCustomer = true
  // Another tab bound first (here the bound state is created first, then this tab creates)
  const orig = r.d.stripe.createCustomer
  r.d.stripe.createCustomer = async (o, k) => {
    await r.store.setCustomerIfNone(body.account.id, 'cus_first')
    return await orig(o, k)
  }
  const cookie = await sessionCookie(r, body.account.id)
  await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.equal(r.store.accounts.get(body.account.id)!.stripeCustomer, 'cus_first', '⚠️⚠️ overwrote the customer bound first')
  assert.deepEqual(r.calls.filter((c) => c.startsWith('checkout:')).map((c) => c.split(':')[2]), ['cus_first'])
})

test('★★ starting Checkout in two tabs at once creates only one (lease / codex round 27, high #2)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  const go = () => r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  let release!: () => void
  let entered!: () => void
  const inside = new Promise<void>((ok) => (entered = ok))
  const gate = new Promise<void>((ok) => (release = ok))
  r.stripeHooks.beforeList = () => (entered(), gate)
  const first = go()
  await inside
  const second = await go()
  assert.equal(second.headers.get('location'), '/?n=busy', '⚠️⚠️ the second went to create a Checkout while the first was still checking')
  release()
  await first
  r.stripeHooks.beforeList = undefined
  assert.equal(r.calls.filter((c) => c.startsWith('checkout:')).length, 1)
  // ★ The lease is returned (the next one can create)
  assert.match((await go()).headers.get('location') ?? '', /^https:\/\/checkout\.stripe\.com\/c\//)
})

test('★★ no second purchase while a subscription exists, and open Checkouts are closed (codex round 26, high #8)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  const go = () => r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  r.addOpenCheckout('cus_1', 'cs_test_a')
  await go()
  assert.ok(r.calls.includes('expire:cs_test_a'), '⚠️ did not close the Checkout of the old tab')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'incomplete' }])
  r.calls.length = 0
  const again = await go()
  assert.equal(again.headers.get('location'), 'https://billing.stripe.com/p/1', '⚠️⚠️ created a second Checkout although a subscription exists')
  assert.deepEqual(r.calls.filter((c) => c.startsWith('checkout:')), [])
})

test('★★ unknown prices cannot be chosen, and a machine of someone else cannot be removed', async () => {
  const r = await rig()
  const me = await login(r)
  const other = await login(r, 'gho_other')
  const cookie = await sessionCookie(r, me.body.account.id)
  const bad = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'free-forever' }), headers: { cookie, origin: ORIGIN } })
  assert.equal(bad.headers.get('location'), '/?n=bad-price')
  const theirs = [...r.store.machines.values()].find((m) => m.accountId === other.body.account.id)!
  await r.call('/machines/revoke', { method: 'POST', body: new URLSearchParams({ id: theirs.id }), headers: { cookie, origin: ORIGIN } })
  assert.ok(r.store.machines.has(theirs.id), '⚠️⚠️ removed a machine belonging to someone else')
})

test('★★ account page: text from outside is escaped', async () => {
  const r = await rig()
  const { body } = await login(r)
  const m = [...r.store.machines.values()][0]!
  r.store.machines.set(m.id, { ...m, label: '<img src=x onerror=alert(1)>' })
  await r.store.updateLogin(body.account.id, '<b>x</b>')
  const page = await (await r.call('/', { headers: { cookie: await sessionCookie(r, body.account.id) } })).text()
  assert.doesNotMatch(page, /<img src=x/)
  assert.doesNotMatch(page, /<b>x<\/b>/)
  assert.match(page, /&lt;img/)
})

// ── Stripe webhooks ────────────────────────────────────────────────────

function signed(body: string, secret = 'whsec_test', t = T / 1000) {
  const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')
  return { 'stripe-signature': `t=${t},v1=${sig}` }
}

const hook = (r: Awaited<ReturnType<typeof rig>>, id: string, type = 'customer.subscription.updated', customer = 'cus_1') => {
  const e = JSON.stringify({ id, type, data: { object: { id: 'sub_x', customer, status: 'ignored' } } })
  return r.call('/stripe/webhook', { method: 'POST', body: e, headers: signed(e) })
}
const planNow = async (r: Awaited<ReturnType<typeof rig>>, cred: string) => ((await (await license(r, cred)).json()) as { plan: string }).plan

test('★★ webhook: with a valid signature, re-read subscriptions from Stripe and decide the plan; otherwise do nothing', async () => {
  const r = await rig()
  const { body } = await login(r)
  await r.store.setCustomerIfNone(body.account.id, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active' }])
  const e1 = JSON.stringify({ id: 'evt_1', type: 'customer.subscription.created', data: { object: { customer: 'cus_1' } } })
  assert.equal((await r.call('/stripe/webhook', { method: 'POST', body: e1, headers: signed(e1, 'wrong') })).status, 400)
  assert.equal(r.store.accounts.get(body.account.id)!.subscriptionStatus, undefined, '⚠️⚠️ changed the plan despite a bad signature')
  assert.equal((await r.call('/stripe/webhook', { method: 'POST', body: e1, headers: signed(e1) })).status, 200)
  const lic = (await (await license(r, body.credential)).json()) as { plan: string; maxMachines: number }
  assert.equal(lic.plan, 'plus')
  assert.equal(lic.maxMachines, 5)
  // Cancellation (⚠️ event contents are not looked at = the list is authoritative)
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'canceled' }])
  r.advance(1)
  await hook(r, 'evt_2', 'customer.subscription.deleted')
  assert.equal(await planNow(r, body.credential), 'free')
  // ★ Even if the same event is resent, the result is the same while the list is unchanged (idempotent)
  r.advance(1)
  await hook(r, 'evt_1', 'customer.subscription.created')
  assert.equal(await planNow(r, body.credential), 'free')
})

test('★★ webhook: old signatures (over 5 minutes) are refused, and payment retrying stays Plus', async () => {
  const r = await rig()
  const { body } = await login(r)
  await r.store.setCustomerIfNone(body.account.id, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'past_due' }])
  const e = JSON.stringify({ id: 'evt_9', type: 'customer.subscription.updated', data: { object: { customer: 'cus_1' } } })
  assert.equal((await r.call('/stripe/webhook', { method: 'POST', body: e, headers: signed(e, 'whsec_test', T / 1000 - 301) })).status, 400)
  await r.call('/stripe/webhook', { method: 'POST', body: e, headers: signed(e) })
  assert.equal(await planNow(r, body.credential), 'plus')
})

test('★★ webhook: a failure midway returns 500 and is applied on resend (codex round 26, high #5)', async () => {
  const r = await rig()
  const { body } = await login(r)
  await r.store.setCustomerIfNone(body.account.id, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active' }])
  r.stripeHooks.beforeList = async () => {
    throw new Error('stripe down')
  }
  assert.equal((await hook(r, 'evt_1')).status, 500)
  r.stripeHooks.beforeList = undefined
  r.advance(1)
  assert.equal((await hook(r, 'evt_1')).status, 200)
  assert.equal(await planNow(r, body.credential), 'plus', '⚠️⚠️ the resend was dropped as "processed"')
})

test('★★ webhook: even when processed concurrently, the list whose read started later remains (codex round 26, high #6)', async () => {
  const r = await rig()
  const { body } = await login(r)
  await r.store.setCustomerIfNone(body.account.id, 'cus_1')
  // The first stops right after reading "active"
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active' }])
  let release!: () => void
  let entered!: () => void
  const inside = new Promise<void>((ok) => (entered = ok))
  const gate = new Promise<void>((ok) => (release = ok))
  r.stripeHooks.beforeList = () => (entered(), gate)
  const slow = hook(r, 'evt_old')
  await inside
  // Meanwhile it is cancelled, and the second reads "canceled" and writes first
  r.stripeHooks.beforeList = undefined
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'canceled' }])
  // ⚠️ The same millisecond (the clock does not advance = reproduces round 27, high #4)
  const second = await hook(r, 'evt_new', 'customer.subscription.deleted')
  assert.equal(second.status, 503, '★ a notification arriving during a re-read gets 503 (Stripe resends)')
  release()
  assert.equal((await slow).status, 200)
  assert.equal(await planNow(r, body.credential), 'free', '⚠️⚠️ a stale active written late undid the cancellation')
})

test('★★ webhook: with two subscriptions, cancelling one does not lose Plus, and the page reports double billing (codex round 26, high #8)', async () => {
  const r = await rig()
  const { body } = await login(r)
  await r.store.setCustomerIfNone(body.account.id, 'cus_1')
  r.subs.set('cus_1', [
    { id: 'sub_m', status: 'active' },
    { id: 'sub_y', status: 'active' },
  ])
  await hook(r, 'evt_1')
  const page = await (await r.call('/', { headers: { cookie: await sessionCookie(r, body.account.id), 'accept-language': 'en' } })).text()
  assert.match(page, /2 subscriptions/)
  r.subs.set('cus_1', [
    { id: 'sub_m', status: 'canceled' },
    { id: 'sub_y', status: 'active' },
  ])
  r.advance(1)
  await hook(r, 'evt_2', 'customer.subscription.deleted')
  assert.equal(await planNow(r, body.credential), 'plus', '⚠️⚠️ cancelling one also removed the Plus of the other one still being paid')
  assert.equal(r.store.accounts.get(body.account.id)!.subscriptionCount, 1)
})

test('★★ webhook: an account with no bound customer yet is looked up from the mark we attached', async () => {
  const r = await rig()
  const { body } = await login(r)
  r.subs.set('cus_9', [{ id: 'sub_1', status: 'active' }])
  const e = JSON.stringify({ id: 'evt_c', type: 'checkout.session.completed', data: { object: { customer: 'cus_9', client_reference_id: body.account.id } } })
  await r.call('/stripe/webhook', { method: 'POST', body: e, headers: signed(e) })
  assert.equal(r.store.accounts.get(body.account.id)!.stripeCustomer, 'cus_9')
  assert.equal(await planNow(r, body.credential), 'plus')
})

test('★★ the Stripe list follows continuations (sync does not stop beyond 100 items / codex round 27, medium #8)', async () => {
  const { stripeApi } = await import('./stripe.ts')
  const pages = [
    { object: 'list', data: Array.from({ length: 100 }, (_, i) => ({ id: `sub_${i}`, status: 'canceled' })), has_more: true },
    { object: 'list', data: [{ id: 'sub_live', status: 'active' }], has_more: false },
  ]
  const seen: string[] = []
  const api = stripeApi('rk_test', async (url) => {
    seen.push(url)
    return new Response(JSON.stringify(pages.shift()))
  })
  const subs = await api.listSubscriptions('cus_1')
  assert.equal(subs.length, 101)
  assert.match(seen[1]!, /starting_after=sub_99/)
})

test('★★ a Stripe list that did not read (cut body, not a list, a broken item) throws instead of reading as "no subscription" (2026-11-26 / codex)', async () => {
  const { stripeApi } = await import('./stripe.ts')
  for (const body of ['{"object":"list","da', '{}', JSON.stringify({ data: [], has_more: false }), JSON.stringify({ object: 'list', data: [{ id: 'sub_1' }], has_more: false })]) {
    const api = stripeApi('rk_test', async () => new Response(body))
    await assert.rejects(api.listSubscriptions('cus_1'), Error, `⚠️⚠️ read ${body} as a list`)
  }
  // The rig: a cut reply during the hourly re-read keeps the stored Plus and stays due
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  await r.store.setCustomerIfNone(acct, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: T + DAY }])
  await hook(r, 'evt_1')
  r.advance(DAY + 1)
  r.stripeHooks.beforeList = async () => {
    throw new Error('stripe list: not a list')
  }
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 0, failed: 1 })
  assert.equal(r.store.accounts.get(acct)!.subscriptionStatus, 'active')
})

test('★★ a Checkout half-made by a previous holder whose lease expired is recovered with the same key and closed by the successor (codex round 28, high #1)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  const go = () => r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  // A stops right before creating (Stripe is slow) ⇒ the lease expires meanwhile
  let release!: () => void
  let entered!: () => void
  const inside = new Promise<void>((ok) => (entered = ok))
  const gate = new Promise<void>((ok) => (release = ok))
  r.stripeHooks.beforeCreate = () => (entered(), gate)
  const a = go()
  await inside
  r.stripeHooks.beforeCreate = undefined
  r.advance(31_000)
  const b = await go()
  assert.match(b.headers.get('location') ?? '', /cs_test_/)
  release()
  await a
  assert.equal(r.openCount(), 1, '⚠️⚠️ two payable Checkouts exist (double subscription)')
})

test('★★ if the old Checkout being closed had been paid, go to billing management without creating a second (codex round 28, high #2)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  await r.store.setCustomerIfNone(body.account.id, 'cus_1')
  r.addOpenCheckout('cus_1', 'cs_test_old')
  r.stripeHooks.paidBeforeExpire = 'cs_test_old'
  r.calls.length = 0
  const res = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.equal(res.headers.get('location'), 'https://billing.stripe.com/p/1', '⚠️⚠️ created a second although the old Checkout was paid')
  assert.deepEqual(r.calls.filter((c) => c.startsWith('checkout:')), [])
})

test('★★ a long list is read to the end while extending the lease (codex round 28, medium #6)', async () => {
  const r = await rig()
  const { body } = await login(r)
  await r.store.setCustomerIfNone(body.account.id, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active' }])
  const orig = r.d.stripe.listSubscriptions
  r.d.stripe.listSubscriptions = async (c, onPage) => {
    // 3 pages, 20 seconds per page (60 in total, over the 30-second lease)
    for (let i = 0; i < 3; i++) {
      await onPage?.()
      r.advance(20_000)
    }
    return await orig(c)
  }
  assert.equal((await hook(r, 'evt_long')).status, 200, '⚠️⚠️ with a list longer than the lease, sync fails forever')
  assert.equal(await planNow(r, body.credential), 'plus')
})

test('★★ a passphrase being removed gets no ticket and no key is bound (codex round 28, medium #4)', async () => {
  const r = await rig()
  const { body } = await login(r, 'gho_good', null)
  const m = [...r.store.machines.values()][0]!
  await r.store.markDeleting(body.account.id, m.id)
  assert.equal((await license(r, body.credential)).status, 401, '⚠️⚠️ issued a ticket although it is being removed')
  assert.equal(r.store.machines.get(m.id)!.agentKey, undefined, '⚠️ bound a key while it was being removed')
})

test('★★ a passphrase about to be deleted (unused for 89 days) gets no ticket (codex round 28, medium #4)', async () => {
  const r = await rig()
  const { body } = await login(r)
  r.advance(MACHINE_REFUSE_MS + 1)
  assert.equal((await license(r, body.credential)).status, 401)
})

test('★★ a Checkout that could not be closed returns its current state (paid ⇒ complete)', async () => {
  const { stripeApi } = await import('./stripe.ts')
  const api = stripeApi('rk_test', async (url, init) =>
    init.method === 'POST' ? new Response('{}', { status: 400 }) : new Response(JSON.stringify({ id: 'cs_x', status: url.endsWith('cs_paid') ? 'complete' : 'open' })),
  )
  assert.equal(await api.expireCheckout('cs_paid'), 'complete')
  await assert.rejects(api.expireCheckout('cs_open'), '⚠️ claimed it was closed although it is still open')
})

test('★★ if removal starts while a ticket is being issued, refuse without binding the key (codex round 28, medium #4)', async () => {
  const r = await rig()
  const { body } = await login(r, 'gho_good', null)
  const m = [...r.store.machines.values()][0]!
  const bind = r.store.bindMachineKey
  // After the ticket side read the row and before binding the key, the remover set the mark
  r.store.bindMachineKey = async (id, key) => {
    await r.store.markDeleting(body.account.id, m.id)
    await bind(id, key)
  }
  assert.equal((await license(r, body.credential)).status, 401, '⚠️⚠️ issued a ticket although removal had started')
  assert.equal(r.store.machines.get(m.id)!.agentKey, undefined, '⚠️⚠️ bound a key after removal started (disagrees with the "no key" the remover read)')
})

/** ★ Build an attempt whose lease expired and whose created id could not be written (only key and values remain in D1) */
async function strandedAttempt(r: Awaited<ReturnType<typeof rig>>, acct: string) {
  const cookie = await sessionCookie(r, acct)
  await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  const a = r.store.accounts.get(acct)!
  const { checkoutSession: _s, ...rest } = a
  r.store.accounts.set(acct, rest)
  return cookie
}

test('★★ even if price settings change, the previous attempt is recovered with the values written down (codex round 29, medium #3)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await strandedAttempt(r, body.account.id)
  r.d.config.prices['usd-month'] = 'price_changed'
  const res = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.match(res.headers.get('location') ?? '', /cs_test_/, '⚠️⚠️ purchasing broke after changing settings')
  assert.ok(!r.calls.includes('replay-mismatch'), '⚠️ used current settings for the retry (Stripe refuses it)')
  assert.equal(r.openCount(), 1)
})

test('★★ if the retry is "a settled failure" (4xx), move on and close the previous Checkout (codex round 29, medium #4)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await strandedAttempt(r, body.account.id)
  r.stripeHooks.replayStatus = 400
  const res = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.match(res.headers.get('location') ?? '', /cs_test_/, '⚠️⚠️ the earlier failure keeps coming back and purchase is impossible')
  assert.equal(r.openCount(), 1, '⚠️⚠️ the Checkout of the previous attempt is still open (double subscription)')
})

test('★★ if the retry is 409 (the previous holder is still creating it), do not create and say "wait a moment"', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await strandedAttempt(r, body.account.id)
  r.stripeHooks.replayStatus = 409
  const res = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.equal(res.headers.get('location'), '/?n=busy')
  assert.equal(r.openCount(), 1)
})

test('★★ if the retry outcome is unknown (5xx, network cut), keep the attempt and stop (codex round 30, high #1)', async () => {
  for (const status of [500, 0]) {
    const r = await rig()
    const { body } = await login(r)
    const cookie = await strandedAttempt(r, body.account.id)
    const key = r.store.accounts.get(body.account.id)!.checkoutKey
    if (status) r.stripeHooks.replayStatus = status
    else {
      const orig = r.d.stripe.createCheckout
      r.d.stripe.createCheckout = async (o, k) => {
        if (k === key) throw new TypeError('network')
        return await orig(o, k)
      }
    }
    const res = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
    assert.equal(res.headers.get('location'), '/?n=busy', `⚠️⚠️ moved on after a failure with unknown outcome (${status || 'network'}) (double subscription)`)
    assert.equal(r.store.accounts.get(body.account.id)!.checkoutKey, key, '⚠️ deleted the attempt (cannot be recovered next time)')
  }
})

test('★★ if the lease was lost right before creating, do not create; if the id cannot be written after creating, do not hand out the URL (codex round 30, high #1)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  const renew = r.store.renewLease
  let n = 0
  // The lease is lost at the extension after writing the attempt (right before creating)
  r.store.renewLease = async (...a) => ((n += 1), r.stripeHooks.beforeCreate ? false : renew(...a))
  const setAttempt = r.store.setCheckoutAttempt
  r.store.setCheckoutAttempt = async (id, token, attempt, now) => {
    const ok = await setAttempt(id, token, attempt, now)
    if (attempt && !attempt.session) r.stripeHooks.beforeCreate = async () => {}
    return ok
  }
  const res = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.doesNotMatch(res.headers.get('location') ?? '', /cs_test_/, '⚠️⚠️ created a Checkout despite losing the lease')
  assert.equal(r.openCount(), 0)
})

test('★★ if the id cannot be written after creating (lease expired), that URL is not handed out (the next holder recovers and closes it)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  const setAttempt = r.store.setCheckoutAttempt
  r.store.setCheckoutAttempt = async (id, token, attempt, now) => (attempt?.session ? false : setAttempt(id, token, attempt, now))
  const res = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.equal(res.headers.get('location'), '/?n=busy', '⚠️⚠️ handed out the URL of a Checkout the next holder will close')
})

test('★★ even if Stripe keeps returning the earlier 500, move on once enough time has passed (the previous Checkout is closed / codex round 31, medium #1)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await strandedAttempt(r, body.account.id)
  r.stripeHooks.replayStatus = 500
  const go = () => r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.equal((await go()).headers.get('location'), '/?n=busy', '★ does not move on right away (the previous creation may still be in progress)')
  r.advance(ATTEMPT_SETTLE_MS + 1)
  assert.match((await go()).headers.get('location') ?? '', /cs_test_/, '⚠️⚠️ purchase never comes back because of the earlier 500')
  assert.equal(r.openCount(), 1, '⚠️⚠️ the Checkout of the previous attempt was not closed (double subscription)')
})

// ── Ops watcher (ops.ts / 2026-09-25) ──────────────────────────────────

// ★ Most relay traffic is WebSocket messages (billed 20:1); `http` (1:1) is a small share, like production
const usageDay = (date: string, requests: number, http = 0) => ({ date, workers: { 'nyan-relay': 1000 }, errors: 0, durableObjects: requests - 1000, doMessages: requests - 1000 - http, activeSec: 60 })

test('★★ /admin: only allowed GitHub ids can view it (others and signed-out users get "does not exist")', async () => {
  const r = await rig()
  const me = await login(r)
  const other = await login(r, 'gho_other')
  assert.equal((await r.call('/admin')).status, 404)
  r.d.config.adminGithubIds = [42]
  assert.equal((await r.call('/admin', { headers: { cookie: await sessionCookie(r, other.body.account.id) } })).status, 404, '⚠️⚠️ showed it to a non-operator')
  r.d.ops = { usage: async () => [usageDay('2026-09-24', 350_000)] }
  const page = await (await r.call('/admin', { headers: { cookie: await sessionCookie(r, me.body.account.id) } })).text()
  assert.match(page, /Accounts<\/div><div class="big">2</)
  assert.match(page, /Machines<\/div><div class="big">2</)
  assert.match(page, /class="hot"/, '★ spike days are highlighted')
  assert.match(page, /This month/)
  assert.doesNotMatch(page, /nyan<|other</, '⚠️ showed personal names on the ops page')
  // ★ Reachable from the account page, and can go back to the landing site
  const acct = await (await r.call('/', { headers: { cookie: await sessionCookie(r, me.body.account.id) } })).text()
  assert.match(acct, /href="\/admin"/)
  assert.match(acct, /href="https:\/\/nyan-team.app\/"/)
  const theirs = await (await r.call('/', { headers: { cookie: await sessionCookie(r, other.body.account.id) } })).text()
  assert.doesNotMatch(theirs, /href="\/admin"/)
})

test('★★ usage watcher (paid plan): kinds whose monthly projection exceeds the included amount, and daily spikes, each reported once', async () => {
  const { runOps } = await import('./app.ts')
  const r = await rig()
  const sent: string[] = []
  let fail = false
  // T is 2027-01-15. This month (15 days) the DO gets 70k per day ⇒ projection 2.17M > included 1M
  const date = new Date(T).toISOString().slice(0, 10)
  const month = date.slice(0, 7)
  let perDay = 20_000
  // ⚠️ Plain (1:1) Durable Object requests here — WebSocket messages would bill at 20:1 and stay under the included amount
  const days = () => Array.from({ length: Number(date.slice(8, 10)) }, (_, i) => usageDay(`${month}-${String(i + 1).padStart(2, '0')}`, perDay, perDay - 1000))
  r.d.ops = {
    usage: async () => days(),
    sendAlert: async (subject) => {
      if (fail) throw new Error('mail down')
      sent.push(subject)
    },
  }
  assert.equal(await runOps(r.d), 0, '★ stays silent while the projection fits the included amount')
  perDay = 70_000
  fail = true
  await assert.rejects(runOps(r.d))
  fail = false
  assert.equal(await runOps(r.d), 1, '⚠️⚠️ remembered "alerted" although sending failed')
  assert.match(sent[0]!, /Durable Object requests \(billed\) projected over the included amount/)
  assert.equal(await runOps(r.d), 0, '⚠️ sent several times in the same month')
  // ★ Spikes are reported separately
  perDay = 400_000
  assert.ok(Number(await runOps(r.d)) >= 1)
  assert.ok(sent.some((x) => /Unusual Cloudflare traffic today/.test(x)))
  r.d.ops = { usage: async () => [] }
  assert.equal(await runOps(r.d), 'off', '★ does nothing if there is no way to send')
})

test('★★ monthly projection and overage cost (a copy of public pricing)', async () => {
  const { monthUsage, PAID_INCLUDED } = await import('./ops.ts')
  const now = Date.UTC(2026, 8, 10, 12)
  // ★ WebSocket messages bill 20:1 (codex round 33): 100k messages a day = 5k billed requests a day
  const ws = monthUsage(Array.from({ length: 10 }, (_, i) => usageDay(`2026-09-${String(i + 1).padStart(2, '0')}`, 101_000)), now)
  assert.equal(ws.used.doRequests, 50_000, '⚠️⚠️ WebSocket messages counted as full requests')
  assert.equal(ws.projectedOverageUsd, 0)
  // plain requests bill 1:1
  const days = Array.from({ length: 10 }, (_, i) => usageDay(`2026-09-${String(i + 1).padStart(2, '0')}`, 101_000, 100_000))
  const m = monthUsage(days, now)
  assert.equal(m.days, 10)
  assert.equal(m.daysInMonth, 30)
  assert.equal(m.used.doRequests, 1_000_000)
  assert.equal(m.projected.doRequests, 3_000_000)
  assert.ok(m.projected.doRequests > PAID_INCLUDED.doRequests)
  // DO requests exceed by 2M × $0.15 = $0.30 (the rest fits the included amounts)
  assert.equal(m.projectedOverageUsd.toFixed(2), '0.30')
  assert.equal(monthUsage(days, Date.UTC(2026, 9, 1)).used.doRequests, 0, '⚠️ counted last month into this month')
})

test('★ group the Cloudflare answer by day, and throw on a wrong shape', async () => {
  const { parseUsage } = await import('./ops.ts')
  const days = parseUsage({
    data: {
      viewer: {
        accounts: [
          {
            w: [
              { sum: { requests: 5, errors: 1 }, dimensions: { date: '2026-09-24', scriptName: 'nyan-relay' } },
              { sum: { requests: 3, errors: 0 }, dimensions: { date: '2026-09-24', scriptName: 'nyan-account' } },
            ],
            d: [
              { sum: { requests: 100 }, dimensions: { date: '2026-09-24', type: 'hibernation' } },
              { sum: { requests: 7 }, dimensions: { date: '2026-09-24', type: 'http' } },
            ],
            p: [{ sum: { activeTime: 2_500_000 }, dimensions: { date: '2026-09-24' } }],
          },
        ],
      },
    },
  })
  assert.deepEqual(days, [{ date: '2026-09-24', workers: { 'nyan-relay': 5, 'nyan-account': 3 }, errors: 1, durableObjects: 107, doMessages: 100, activeSec: 3 }])
  assert.throws(() => parseUsage({ errors: [{}] }))
})

test('★★ the busiest relay room per day comes from Cloudflare\'s count, and one far above the rest alerts once that day (2026-12-06)', async () => {
  const { parseRooms, parseUsage, usageAlerts, withRooms, DEFAULT_ROOM_SPIKE_DAILY } = await import('./ops.ts')
  const row = (m: unknown, date: string, id: string) => ({ sum: { outboundWebsocketMsgCount: m }, dimensions: { date, objectId: id, namespaceId: 'n'.repeat(32) } })
  // ★ Today and yesterday each come in their own list; the winner is not first and broken rows are skipped
  const rooms = parseRooms({
    data: {
      viewer: {
        accounts: [
          {
            t: [row('x', '2026-12-06', 'c'.repeat(64)), null, row(90_000, '2026-12-06', 'b'.repeat(64)), row(3_500_000, '2026-12-06', 'a'.repeat(64))],
            y: [row(3_200_000, '2026-12-05', 'd'.repeat(64)), { sum: {}, dimensions: {} }],
          },
        ],
      },
    },
  })
  assert.deepEqual(
    rooms.sort((x, y) => (x.date < y.date ? -1 : 1)).map((r) => [r.date, r.id[0], r.messages]),
    [['2026-12-05', 'd', 3_200_000], ['2026-12-06', 'a', 3_500_000]],
  )
  // ⚠️ A broken or refused answer gives no rooms and never throws (the usage alerts must still run)
  for (const bad of [null, {}, { data: null, errors: [{}] }, { data: { viewer: { accounts: [{ t: 'x' }] } } }]) assert.deepEqual(parseRooms(bad), [])
  const base = { w: [], d: [], p: ['2026-12-04', '2026-12-05', '2026-12-06'].map((date) => ({ sum: { activeTime: 0 }, dimensions: { date } })) }
  const usage = parseUsage({ data: { viewer: { accounts: [base] } } })
  // ⚠️ A room on a day outside the usage is not invented as a new day
  const days = withRooms(usage, [...rooms, { date: '2026-12-07', id: 'e'.repeat(64), ns: '', messages: 9e9 }])
  assert.deepEqual(days.map((d) => d.date), ['2026-12-04', '2026-12-05', '2026-12-06'])
  const now = Date.UTC(2026, 11, 6, 12)
  const alerts = usageAlerts(days, now, Number.MAX_SAFE_INTEGER)
  // ★ Yesterday too (a room that passed the line after the last run of the day)
  assert.deepEqual(alerts.map((a) => a.key), ['room:2026-12-05', 'room:2026-12-06'])
  assert.match(alerts[1]!.text, /Cloudflare’s own count; the relay stores nothing/)
  assert.match(alerts[1]!.text, /aaaaaaaaaaaaaaaa… \(namespace nnnnnnnn…\)/)
  assert.doesNotMatch(alerts[1]!.text, /a{20}/, '⚠️ the whole object id in the mail (a short prefix is enough to find it)')
  // ⚠️ Older days are not looked at (the busiest of the day before yesterday does not alert)
  const old = withRooms(usage, [{ date: '2026-12-04', id: 'f'.repeat(64), ns: '', messages: 9e9 }])
  assert.deepEqual(usageAlerts(old, now, Number.MAX_SAFE_INTEGER), [])
  // ★ Under the threshold: nothing; the default is far above our own busiest room (163k a day)
  assert.deepEqual(usageAlerts(days, now, Number.MAX_SAFE_INTEGER, 4_000_000), [])
  assert.deepEqual(usageAlerts(days, now, Number.MAX_SAFE_INTEGER, 3_300_000).map((a) => a.key), ['room:2026-12-06'])
  assert.ok(DEFAULT_ROOM_SPIKE_DAILY >= 10 * 163_331)
  // ⚠️ A broken setting falls back to the default (NaN let a 42k room alert and used up the day's key / codex round 2)
  const quiet = withRooms(usage, [{ date: '2026-12-06', id: 'a'.repeat(64), ns: '', messages: 42_000 }])
  for (const bad of [NaN, 0, -1, Infinity]) assert.deepEqual(usageAlerts(quiet, now, bad, bad), [], String(bad))

  // ★ Through the hourly run: asks for yesterday too, and sends each day's room alert once
  const { runOps } = await import('./app.ts')
  const r = await rig()
  r.d.now = () => now
  r.d.config.spikeDailyRequests = Number.MAX_SAFE_INTEGER
  let asked = 0
  const sent: string[] = []
  r.d.ops = { usage: async (n) => ((asked = n), days), sendAlert: async (s) => void sent.push(s) }
  assert.equal(await runOps(r.d), 2)
  assert.equal(asked, 7, '⚠️ yesterday must be in the days asked for')
  assert.equal(await runOps(r.d), 0, '⚠️ the same room alert sent twice')
  assert.equal(sent.length, 2)
})

test('★★ /admin test email: operators only, sent on success, failed on failure', async () => {
  const r = await rig()
  const me = await login(r)
  const other = await login(r, 'gho_other')
  r.d.config.adminGithubIds = [42]
  const sent: string[] = []
  let fail = false
  r.d.ops = { usage: async () => [], sendAlert: async (s) => { if (fail) throw new Error('x'); sent.push(s) } }
  const post = async (acct: string) => r.call('/admin/test-alert', { method: 'POST', headers: { cookie: await sessionCookie(r, acct), origin: ORIGIN } })
  assert.equal((await post(other.body.account.id)).status, 404)
  assert.equal((await post(me.body.account.id)).headers.get('location'), '/admin?n=sent')
  fail = true
  assert.equal((await post(me.body.account.id)).headers.get('location'), '/admin?n=failed')
  assert.equal(sent.length, 1)
  const evil = await r.call('/admin/test-alert', { method: 'POST', headers: { cookie: await sessionCookie(r, me.body.account.id), origin: 'https://evil.example' } })
  assert.equal(evil.status, 403)
})

test('★★ support: signed-in users only, operator address hidden, reply-to shape checked, up to 5 a day', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  const sent: { subject: string; text: string; replyTo?: string }[] = []
  r.d.config.alertTo = 'operator@example.com'
  r.d.ops = { usage: async () => [], sendAlert: async (subject, text, replyTo) => void sent.push({ subject, text, ...(replyTo ? { replyTo } : {}) }) }
  const post = (f: Record<string, string>, c = cookie) => r.call('/support', { method: 'POST', body: new URLSearchParams(f), headers: { cookie: c, origin: ORIGIN } })
  // Not signed in ⇒ cannot send
  assert.equal((await r.call('/support', { method: 'POST', body: new URLSearchParams({ message: 'hi' }), headers: { origin: ORIGIN } })).headers.get('location'), '/')
  assert.equal((await post({ message: '  ' })).headers.get('location'), '/?n=support-empty#support')
  assert.equal((await post({ message: 'hi', email: 'a@b.c\r\nBcc: x@y.z' })).headers.get('location'), '/?n=support-email#support', '⚠️⚠️ accepted a reply-to that smuggles newlines into headers')
  assert.equal((await post({ message: 'Help with billing', email: 'user@example.com' })).headers.get('location'), '/?n=support-sent#support')
  assert.equal(sent[0]!.replyTo, 'user@example.com')
  assert.match(sent[0]!.text, /GitHub id 42/)
  assert.match(sent[0]!.text, /Help with billing/)
  assert.match(sent[0]!.text, /^Name: \(not given\)$/m, '★ the name is optional')
  // ★ An optional name goes into the body as one line (newlines and control characters flattened)
  await post({ message: 'with a name', name: 'Taro\r\nBcc: x@y.z' })
  assert.match(sent[1]!.text, /^Name: Taro Bcc: x@y\.z$/m)
  for (let i = 0; i < 3; i++) await post({ message: `m${i}` })
  assert.equal((await post({ message: 'sixth' })).headers.get('location'), '/?n=support-limit#support', '⚠️ sent beyond the daily limit')
  assert.equal(sent.length, 5)
  r.advance(86400e3)
  assert.equal((await post({ message: 'next day' })).headers.get('location'), '/?n=support-sent#support')
  // ★ The page has the form, and the operator address is not shown
  const page = await (await r.call('/', { headers: { cookie } })).text()
  assert.match(page, /action="\/support"/)
  assert.doesNotMatch(page, /operator@example\.com/, '⚠️⚠️ the operator address reached the page')
  // ★ Folded by default; an error opens it with the message inside; "sent" stays folded and says so below it
  assert.match(page, /<details id="support">/)
  assert.match(page, /name="name"(?![^>]*required)/, '★ the name field is optional')
  const err = await (await r.call('/?n=support-empty', { headers: { cookie } })).text()
  assert.match(err, /<details id="support" open>[\s\S]*The message is empty\.[\s\S]*<\/details>/)
  // ⚠️ Inherited properties are not notices (`constructor` printed the Object function / codex)
  for (const n of ['constructor', '__proto__', 'toString']) {
    const pg = await (await r.call(`/?n=${n}`, { headers: { cookie } })).text()
    assert.doesNotMatch(pg, /native code|\[object Object\]|<p class="card">undefined/, `n=${n}`)
  }
  const ok = await (await r.call('/?n=support-sent', { headers: { cookie } })).text()
  assert.match(ok, /<details id="support">[\s\S]*<\/details>\s*<p class="card">Sent\./)
  assert.equal(ok.match(/Sent\./g)?.length, 1, 'the sent notice shows once')
})

test('★★★ contact form: parallel sends cannot exceed 5 a day, and a failed send gives its slot back (codex round 33)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const cookie = await sessionCookie(r, body.account.id)
  let sent = 0
  let fail = false
  r.d.ops = { usage: async () => [], sendAlert: async () => { if (fail) throw new Error('x'); await new Promise((ok) => setTimeout(ok, 5)); sent++ } }
  const post = (m: string) => r.call('/support', { method: 'POST', body: new URLSearchParams({ message: m }), headers: { cookie, origin: ORIGIN } })
  fail = true
  assert.equal((await post('fails')).headers.get('location'), '/?n=support-failed#support')
  fail = false
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => post(`m${i}`)))
  assert.equal(all.filter((x) => x.headers.get('location') === '/?n=support-sent#support').length, 5, '⚠️⚠️ parallel sends went over the daily limit (or a failed send used up a slot)')
  assert.equal(sent, 5)
})

test('★ the account pages are English only, with the cat and the favicon from the PWA origin (2026-09-25)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const ja = { 'accept-language': 'ja-JP,ja;q=0.9' }
  for (const res of [await r.call('/', { headers: ja }), await r.call('/', { headers: { ...ja, cookie: await sessionCookie(r, body.account.id) } })]) {
    const page = await res.text()
    assert.match(page, /<html lang="en">/)
    assert.doesNotMatch(page, /[぀-ヿ一-鿿]/, '⚠️ Japanese text on the account page')
    assert.match(page, /<link rel="icon" href="https:\/\/app\.nyan-team\.app\/icons\/favicon-64\.png">/)
    assert.match(page, /<img src="https:\/\/app\.nyan-team\.app\/icons\/icon-any-192\.png"/)
    // ⚠️ The images must stay inside what the CSP allows
    assert.match(res.headers.get('content-security-policy') ?? '', /img-src https:\/\/app\.nyan-team\.app[;\s]/)
  }
})

// ─── ★★ One machine signed in several times (2026-09-27 / user report "Machines 6/5") ─────────

test('★★ the page counts machines, not sign-ins: three sign-ins of one PC are one row, and "Remove" removes all of them', async () => {
  const r = await rig()
  const a = await login(r)
  await login(r)
  await login(r)
  await login(r, 'gho_good', KEY2)
  const cookie = await sessionCookie(r, a.body.account.id)
  const page = await (await r.call('/', { headers: { cookie } })).text()
  assert.match(page, new RegExp(`2 machines signed in · ${PLAN_LIMITS.free.maxMachines} can connect`), '⚠️⚠️ the page counts sign-ins as machines')
  assert.equal((page.match(/action="\/machines\/revoke"/g) ?? []).length, 2, 'one row per machine')
  assert.match(page, new RegExp(`name="key" value="${KEY}"`), 'the form names the machine by its key')
  // ⚠️ A stale page: the newest sign-in it showed may be gone by now; the key still names the machine (codex)
  const newest = [...r.store.machines.values()].filter((m) => m.agentKey === KEY).sort((a, b) => b.created - a.created)[0]!
  r.store.machines.delete(newest.id)
  const res = await r.call('/machines/revoke', { method: 'POST', body: new URLSearchParams({ key: KEY }), headers: { cookie, origin: ORIGIN } })
  assert.equal(res.headers.get('location'), '/?n=revoked')
  assert.deepEqual([...r.store.machines.values()].map((m) => m.agentKey), [KEY2], '⚠️⚠️ "Remove" left sign-ins of the same machine')
  assert.equal(r.released.length, 2, 'each remaining sign-in was released to relay')
  // ⚠️ Another account's key cannot be removed by naming it
  const other = await login(r, 'gho_other', KEY)
  await r.call('/machines/revoke', { method: 'POST', body: new URLSearchParams({ key: KEY }), headers: { cookie, origin: ORIGIN } })
  assert.ok([...r.store.machines.values()].some((m) => m.accountId === other.body.account.id), '⚠️⚠️ removed a machine of another account')
})

// ─── ★★ Next renewal / Plus until (2026-09-27 / user request) ───────────────────────────────

test('★★ the page says when Plus renews, until when a cancelled Plus lasts, and when payment is failing', async () => {
  const r = await rig()
  const { body } = await login(r)
  await r.store.setCustomerIfNone(body.account.id, 'cus_1')
  const cookie = await sessionCookie(r, body.account.id)
  // ⚠️ The rig's clock is T (2027-01-15): dates must be after it (past dates are not shown)
  const END = Date.UTC(2027, 9, 27)
  const show = async (subs: { id: string; status: string; periodEnd?: number; cancelling?: boolean; cancelAt?: number }[], evt: string) => {
    r.subs.set('cus_1', subs)
    r.advance(1)
    await hook(r, evt)
    return await (await r.call('/', { headers: { cookie } })).text()
  }
  const renewing = await show([{ id: 'sub_1', status: 'active', periodEnd: END }], 'evt_a')
  assert.match(renewing, /Next renewal 2027-10-27/)
  assert.doesNotMatch(renewing, /not renewing/)
  // ★ Cancelled in the portal (at period end): still Plus, until the end of the period
  const cancelled = await show([{ id: 'sub_1', status: 'active', periodEnd: END, cancelling: true }], 'evt_b')
  assert.match(cancelled, /<strong>Plus<\/strong>/, '⚠️⚠️ lost Plus before the paid period ended')
  assert.match(cancelled, /Plus until 2027-10-27 \(not renewing\)/)
  assert.doesNotMatch(cancelled, /Next renewal/)
  assert.equal(await planNow(r, body.credential), 'plus', '⚠️⚠️ tickets stopped before the paid period ended')
  // A cancellation dated within this period ends it then
  const dated = await show([{ id: 'sub_1', status: 'active', periodEnd: END, cancelling: true, cancelAt: Date.UTC(2027, 9, 20) }], 'evt_c')
  assert.match(dated, /Plus until 2027-10-20/)
  // ⚠️ A cancellation dated after this period: it still renews until then (codex)
  const later = await show([{ id: 'sub_1', status: 'active', periodEnd: END, cancelling: true, cancelAt: Date.UTC(2027, 11, 27) }], 'evt_c2')
  assert.match(later, /Next renewal 2027-10-27 · cancellation scheduled for 2027-12-27/)
  assert.doesNotMatch(later, /not renewing/)
  // ⚠️ Cancelling but no readable date: no invented end (codex)
  const undated = await show([{ id: 'sub_1', status: 'active', cancelling: true }], 'evt_c3')
  assert.match(undated, /Cancellation scheduled \(not renewing\)/)
  assert.doesNotMatch(undated, /end of this period/)
  // ⚠️ A trial's period end is the trial end, not a renewal (codex)
  const trial = await show([{ id: 'sub_1', status: 'trialing', periodEnd: END }], 'evt_c4')
  assert.match(trial, /Trial ends 2027-10-27/)
  // ⚠️ A date already past is not shown
  const past = await show([{ id: 'sub_1', status: 'active', periodEnd: T - 1000 }], 'evt_c5')
  assert.doesNotMatch(past, /Next renewal/)
  const failing = await show([{ id: 'sub_1', status: 'past_due', periodEnd: END }], 'evt_d')
  assert.match(failing, /Payment failed/)
  // ⚠️ No date from Stripe ⇒ none shown (never guessed)
  const nodate = await show([{ id: 'sub_1', status: 'active' }], 'evt_e')
  assert.doesNotMatch(nodate, /Next renewal|until 20/)
  // Ended ⇒ Free, no billing line
  const ended = await show([{ id: 'sub_1', status: 'canceled', periodEnd: END, cancelling: true }], 'evt_f')
  assert.match(ended, /<strong>Free<\/strong>/)
  assert.doesNotMatch(ended, /Plus until 20|Next renewal/)
})

test('★★ with two subscriptions, the renewing one decides the line (one cancelled + one active must not say "until")', () => {
  const END = Date.UTC(2026, 9, 27)
  const sum = summarize([
    { id: 'sub_old', status: 'active', periodEnd: END, cancelling: true },
    { id: 'sub_new', status: 'active', periodEnd: END + 1 },
  ])
  assert.equal(sum.subscriptionId, 'sub_new')
  assert.equal(sum.subscriptionCancelling, undefined)
  assert.equal(sum.subscriptionPeriodEnd, END + 1)
  // ★ Both dates are kept (the page decides the wording)
  const both = summarize([{ id: 's', status: 'active', periodEnd: END, cancelling: true, cancelAt: END + 5 }])
  assert.deepEqual([both.subscriptionPeriodEnd, both.subscriptionCancelling, both.subscriptionCancelAt], [END, true, END + 5])
})

test('★★ Stripe shapes: the period end is read from the subscription (older API) or its items (newer API); cancellation from either flag', async () => {
  const { subscriptionDates } = await import('./stripe.ts')
  assert.deepEqual(subscriptionDates({ current_period_end: 1_800_000_000 }), { periodEnd: 1_800_000_000_000 })
  // ⚠️ Items with different periods: the earliest end is the next renewal (codex)
  assert.deepEqual(subscriptionDates({ items: { data: [{ current_period_end: 1_800_000_100 }, { current_period_end: 1_800_000_000 }] } }), { periodEnd: 1_800_000_000_000 })
  assert.deepEqual(subscriptionDates({ cancel_at_period_end: true, current_period_end: 1_800_000_000 }), { periodEnd: 1_800_000_000_000, cancelling: true })
  assert.deepEqual(subscriptionDates({ cancel_at: 1_800_000_000 }), { cancelling: true, cancelAt: 1_800_000_000_000 })
  // ⚠️ Unknown shapes give nothing (never throw, never guess)
  assert.deepEqual(subscriptionDates({ current_period_end: 'soon', items: { data: [null, { current_period_end: -1 }] } }), {})
})

test('★★ billing line: the wording follows the stored dates; the clock only hides past dates (codex round 2)', async () => {
  const { billingLine } = await import('./pages.ts')
  const OCT = Date.UTC(2027, 9, 27)
  const DEC = Date.UTC(2027, 11, 27)
  const base = { id: 'a', githubId: 1, githubLogin: 'x', created: 0, subscriptionStatus: 'active' } as const
  // Renews Oct 27, cancels Dec 27; after Oct 27 (before the next sync): still "scheduled", never "not renewing"
  const later = { ...base, subscriptionCancelling: true, subscriptionPeriodEnd: OCT, subscriptionCancelAt: DEC }
  assert.match(billingLine(later, OCT - 1), /Next renewal 2027-10-27 · cancellation scheduled for 2027-12-27/)
  assert.equal(billingLine(later, OCT + 1), '<p class="dim">Cancellation scheduled for 2027-12-27.</p>', '⚠️⚠️ turned into "not renewing" once the renewal date passed')
  // An explicit cancel_at within this period that has passed: no later date is invented from the period end
  const within = { ...base, subscriptionCancelling: true, subscriptionPeriodEnd: DEC, subscriptionCancelAt: OCT }
  assert.match(billingLine(within, OCT - 1), /Plus until 2027-10-27 \(not renewing\)/)
  assert.equal(billingLine(within, OCT + 1), '<p>Cancellation scheduled (not renewing).</p>', '⚠️⚠️ fell back to the period end')
  // cancel_at with no known period: no "not renewing" claim
  assert.equal(billingLine({ ...base, subscriptionCancelling: true, subscriptionCancelAt: DEC }, OCT), '<p class="dim">Cancellation scheduled for 2027-12-27.</p>')
})

// ── Hourly upkeep (2026-11-26 / review ACC-1 and ACC-3) ─────────────────────────────────────────────

/** A webhook signed at the rig's current time (`hook` signs at `T`, which is too old once the clock moved on) */
const hookNow = (r: Awaited<ReturnType<typeof rig>>, id: string, type = 'customer.subscription.updated') => {
  const e = JSON.stringify({ id, type, data: { object: { id: 'sub_x', customer: 'cus_1', status: 'ignored' } } })
  return r.call('/stripe/webhook', { method: 'POST', body: e, headers: signed(e, 'whsec_test', Math.floor(r.d.now() / 1000)) })
}

test('★★ ACC-1: holding the lease made every webhook 503 and a cancelled plan stayed Plus — now Free after the grace, and the cron re-reads it', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  await r.store.setCustomerIfNone(acct, 'cus_1')
  const end = T + 10 * DAY
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: end, cancelling: true }])
  assert.equal((await hook(r, 'evt_1')).status, 200)
  assert.equal(await planNow(r, body.credential), 'plus')
  // The period ends; Stripe now says cancelled. ★ The owner keeps the Checkout lease (Checkout in a loop): no longer blocks the re-read
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'canceled', periodEnd: end }])
  r.advance(10 * DAY + 1)
  assert.ok(await r.store.acquireLease(acct, 'checkout', 'hog', r.d.now(), 100 * DAY))
  assert.equal((await hookNow(r, 'evt_2', 'customer.subscription.deleted')).status, 200, '⚠️⚠️ a held Checkout lease made the webhook busy')
  assert.equal(await planNow(r, body.credential), 'free')
  // Even if the re-read itself stays busy (a stuck holder of the sync lease), Plus does not outlive the grace
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: end }])
  await hookNow(r, 'evt_3')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'canceled', periodEnd: end }])
  assert.ok(await r.store.acquireLease(acct, 'sync', 'hog', r.d.now(), 100 * DAY))
  assert.equal((await hookNow(r, 'evt_4', 'customer.subscription.deleted')).status, 503)
  assert.equal(await planNow(r, body.credential), 'plus', '★ within the grace a stale status is still believed (a late renewal webhook must not drop Plus)')
  // ★ The cron cannot take the lease either: counted as busy, tried again next hour
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 1, failed: 0 })
  r.advance(PLAN_GRACE_MS)
  assert.equal(await planNow(r, body.credential), 'free', '⚠️⚠️ a paid status long past its period end still gave Plus tickets')
  // The lease is let go ⇒ the cron re-reads from Stripe
  await r.store.releaseLease(acct, 'sync', 'hog')
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 })
  assert.equal(r.store.accounts.get(acct)!.subscriptionStatus, 'canceled')
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 0, failed: 0 }, '⚠️ re-read a settled account again')
})

test('★★ ACC-1: a webhook that could not finish (503) is re-read by the next cron run, once', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  await r.store.setCustomerIfNone(acct, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: T + 30 * DAY }])
  assert.ok(await r.store.acquireLease(acct, 'sync', 'other', r.d.now(), 1000))
  assert.equal((await hook(r, 'evt_1', 'customer.subscription.created')).status, 503)
  assert.equal(await planNow(r, body.credential), 'free')
  r.advance(1001)
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 }, '⚠️⚠️ a 503 webhook was never re-read (sync_wanted had no reader)')
  assert.equal(await planNow(r, body.credential), 'plus')
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 0, failed: 0 })
})

test('★★ ACC-1: a re-read that never settles stays pending (syncDone is what the read reflects, not the count at the end)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  await r.store.setCustomerIfNone(acct, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: T + 30 * DAY }])
  // Another notification arrives during every read ⇒ the loop gives up (503)
  r.stripeHooks.beforeList = async () => r.store.bumpSync(acct)
  assert.equal((await hook(r, 'evt_1')).status, 503)
  const a = r.store.accounts.get(acct)!
  assert.ok((a.syncWanted ?? 0) > (a.syncDone ?? 0), '⚠️⚠️ marked done although notifications arrived after the last read')
  r.stripeHooks.beforeList = undefined
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 })
})

test('★★ ACC-1: a paid period that ended is re-read even without a pending webhook (a renewal moves the period on and it stops)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  await r.store.setCustomerIfNone(acct, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: T + DAY }])
  await hook(r, 'evt_1')
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 0, failed: 0 }, '⚠️ re-read a current paid period')
  // The renewal webhook is lost; Stripe moved the period on
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: T + 31 * DAY }])
  r.advance(DAY + 1)
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 })
  assert.equal(r.store.accounts.get(acct)!.subscriptionPeriodEnd, T + 31 * DAY)
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 0, failed: 0 })
  // A failing Stripe is counted and tried again (never thrown out of the cron)
  r.advance(30 * DAY)
  r.stripeHooks.beforeList = async () => {
    throw new Error('stripe down')
  }
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 0, failed: 1 })
})

test('★★ planOf: paid statuses are Plus until paidThrough + grace (exactly at the edge still Plus); a row not re-read yet = Plus', () => {
  const a = { id: 'a', githubId: 1, githubLogin: 'x', created: 0, subscriptionStatus: 'active', subscriptionPeriodEnd: T, paidThrough: T }
  assert.equal(planOf(a, T + PLAN_GRACE_MS), 'plus')
  assert.equal(planOf(a, T + PLAN_GRACE_MS + 1), 'free')
  assert.equal(planOf({ ...a, subscriptionStatus: 'past_due' }, T), 'plus')
  assert.equal(planOf({ ...a, subscriptionStatus: 'canceled' }, T), 'free')
  // ⚠️ A row from before this version (no paidThrough): no cut-off until it is re-read (its single date may be the shorter subscription)
  const { paidThrough: _p, ...legacy } = a
  assert.equal(planOf(legacy, T + 100 * DAY), 'plus')
})

test('★★ ACC-3: the cron deletes idle machines of accounts nobody opens; ACC-2: support marks older than two days go', async () => {
  const r = await rig()
  const idle = await login(r)
  const otherAcct = await login(r, 'gho_other', KEY2)
  r.advance(MACHINE_FORGET_MS - DAY)
  // Only the second account's machine is used again
  await license(r, otherAcct.body.credential, KEY2)
  assert.ok(await r.store.reserveSupport(idle.body.account.id, '2027-01-01', 'support:a:2027-01-01:x', 5, r.d.now()))
  assert.ok(await r.store.markAlert('usage:2027-01', r.d.now()))
  r.advance(DAY + 1)
  await runUpkeep(r.d)
  assert.equal(r.store.machines.size, 1, '⚠️⚠️ a machine unused for 90 days stayed because its account never signed in again')
  assert.ok([...r.store.machines.values()].every((m) => m.accountId === otherAcct.body.account.id))
  assert.equal(await r.store.alerted('support:a:2027-01-01:x'), true, '⚠️ dropped a support mark of today')
  r.advance(SUPPORT_MARK_KEEP_MS)
  await runUpkeep(r.d)
  assert.equal(await r.store.alerted('support:a:2027-01-01:x'), false, '⚠️ kept the support mark (it holds the account id) forever')
  assert.equal(await r.store.alerted('usage:2027-01'), true, '⚠️⚠️ dropped a usage alert mark (it would be sent again)')
})

test('★★ ACC-1: paid accounts are re-checked weekly (a lost cancellation after past_due retries, a row without a period end)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  await r.store.setCustomerIfNone(acct, 'cus_1')
  // Annual Plus, payment failing: the period already moved on a year
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'past_due', periodEnd: T + 365 * DAY }])
  await hook(r, 'evt_1')
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 0, failed: 0 })
  // Stripe gives up and cancels; the webhook is lost
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'canceled', periodEnd: T + 365 * DAY }])
  r.advance(RECHECK_MS - 1)
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 0, failed: 0 }, '⚠️ re-read before the week was over')
  r.advance(2)
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 }, '⚠️⚠️ a lost cancellation kept an annual Plus until the next period end')
  assert.equal(await planNow(r, body.credential), 'free')
  // A paid row without any end date (never re-read since) is due too
  const { subscriptionPeriodEnd: _e, syncChecked: _c, ...rest } = r.store.accounts.get(acct)!
  r.store.accounts.set(acct, { ...rest, subscriptionStatus: 'active' })
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: r.d.now() + 30 * DAY }])
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 })
})

test('★★ ACC-1: a scheduled cancel_at before the period end counts as the end (plan and re-read)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  await r.store.setCustomerIfNone(acct, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: T + 300 * DAY, cancelling: true, cancelAt: T + 10 * DAY }])
  await hook(r, 'evt_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'canceled', periodEnd: T + 300 * DAY }])
  r.advance(10 * DAY + 1)
  assert.ok(await r.store.acquireLease(acct, 'sync', 'hog', r.d.now(), 100 * DAY))
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 1, failed: 0 }, '⚠️ a passed cancel_at did not make the account due')
  r.advance(PLAN_GRACE_MS)
  assert.equal(await planNow(r, body.credential), 'free', '⚠️⚠️ Plus outlived its cancel_at')
})

test('★★ ACC-1: accounts that stay busy cannot hold the batch (the least recently tried go first)', async () => {
  const r = await rig()
  const ids: string[] = []
  for (let i = 0; i <= UPKEEP_SYNC_LIMIT; i++) {
    const id = `acct_${String(i).padStart(3, '0')}`
    await r.store.createAccount({ id, githubId: 1000 + i, githubLogin: `u${i}`, created: T })
    await r.store.setCustomerIfNone(id, `cus_x${i}`)
    await r.store.bumpSync(id)
    ids.push(id)
  }
  // All but the last stay busy forever
  for (const id of ids.slice(0, -1)) assert.ok(await r.store.acquireLease(id, 'sync', 'hog', r.d.now(), 100 * DAY))
  const first = await runUpkeep(r.d)
  assert.equal(first.synced + first.busy, UPKEEP_SYNC_LIMIT)
  r.advance(60 * 60 * 1000)
  const second = await runUpkeep(r.d)
  assert.equal(second.synced, 1, '⚠️⚠️ the same stuck accounts were picked again and the last one never ran')
})

test('★★ back from a paid Checkout (?n=thanks), the page re-reads Stripe (a webhook that never came cannot leave a payer on Free)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  const cookie = await sessionCookie(r, acct)
  const reads: string[] = []
  r.stripeHooks.beforeList = async (c) => void reads.push(c)
  // ⚠️ Without a Checkout handed out, the thanks page reads nothing (it must not spend the shared Stripe rate limit)
  await r.store.setCustomerIfNone(acct, 'cus_1')
  await r.call('/?n=thanks', { headers: { cookie } })
  assert.equal(reads.length, 0, '⚠️⚠️ the thanks page read Stripe without a Checkout')
  const go = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.match(go.headers.get('location') ?? '', /^https:\/\/checkout\.stripe\.com\/c\//)
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: T + 30 * DAY }])
  r.advance(THANKS_REREAD_MS + 1)
  reads.length = 0
  assert.equal((await r.call('/', { headers: { cookie } })).status, 200)
  assert.equal(reads.length, 0, '⚠️ the plain page read Stripe')
  await r.call('/?n=thanks', { headers: { cookie } })
  assert.equal(r.store.accounts.get(acct)!.subscriptionStatus, 'active', '⚠️⚠️ the thanks page did not re-read')
  assert.equal(await planNow(r, body.credential), 'plus')
  // ⚠️ Reloading within a minute does not read again
  await r.call('/?n=thanks', { headers: { cookie } })
  assert.equal(reads.length, 1, '⚠️ a reload read Stripe again within a minute')
  // A failing read still shows the page (and stays pending for the cron)
  r.advance(THANKS_REREAD_MS + 1)
  r.stripeHooks.beforeList = async () => {
    throw new Error('stripe down')
  }
  assert.equal((await r.call('/?n=thanks', { headers: { cookie } })).status, 200)
  const a = r.store.accounts.get(acct)!
  assert.ok((a.syncWanted ?? 0) > (a.syncDone ?? 0))
  // ⚠️ A failed read still holds the minute (reloads during a Stripe 429 must not keep calling it)
  let calls = 0
  r.stripeHooks.beforeList = async () => {
    calls += 1
    throw new Error('stripe 429')
  }
  await r.call('/?n=thanks', { headers: { cookie } })
  assert.equal(calls, 0, '⚠️⚠️ a reload right after a failed read called Stripe again')
})

test('★★ after a Checkout is handed out, the cron re-reads hourly for a day (paid with every webhook lost and no thanks page)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  const cookie = await sessionCookie(r, acct)
  const res = await r.call('/billing/checkout', { method: 'POST', body: new URLSearchParams({ price: 'usd-month' }), headers: { cookie, origin: ORIGIN } })
  assert.match(res.headers.get('location') ?? '', /^https:\/\/checkout\.stripe\.com\/c\//)
  const customer = r.store.accounts.get(acct)!.stripeCustomer!
  // Not paid yet: re-read, nothing to write but still watched
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 })
  // Paid later; every webhook lost, the buyer closed the tab
  r.subs.set(customer, [{ id: 'sub_1', status: 'active', periodEnd: T + 31 * DAY }])
  r.advance(60 * 60 * 1000)
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 }, '⚠️⚠️ a paid Checkout was never looked at')
  assert.equal(await planNow(r, body.credential), 'plus')
  // After the watch, a Free account with nothing pending is left alone
  r.subs.set(customer, [])
  const fresh = await login(r, 'gho_other', KEY2)
  await r.store.setCustomerIfNone(fresh.body.account.id, 'cus_quiet')
  await r.store.watchSync(fresh.body.account.id, r.d.now() + 1000)
  r.advance(CHECKOUT_WATCH_MS)
  const seen: string[] = []
  r.stripeHooks.beforeList = async (c) => void seen.push(c)
  await runUpkeep(r.d)
  assert.ok(!seen.includes('cus_quiet'), '⚠️ kept re-reading after the watch ended')
})

test('★★ open but unpaid statuses (incomplete / unpaid) are re-checked weekly too', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  await r.store.setCustomerIfNone(acct, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'incomplete' }])
  await hook(r, 'evt_1')
  assert.deepEqual(await runUpkeep(r.d), { synced: 0, busy: 0, failed: 0 })
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: T + 40 * DAY }])
  r.advance(RECHECK_MS + 1)
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 }, '⚠️⚠️ an incomplete payment that went through was never seen')
  assert.equal(await planNow(r, body.credential), 'plus')
})

test('★★ a slow Stripe cannot keep the deletions from running, and stops new reads after the budget (the rest wait for the next hour)', async () => {
  const r = await rig()
  await login(r)
  for (let i = 0; i < 20; i++) {
    const id = `acct_slow${String(i).padStart(2, '0')}`
    await r.store.createAccount({ id, githubId: 2000 + i, githubLogin: `s${i}`, created: T })
    await r.store.setCustomerIfNone(id, `cus_s${i}`)
    await r.store.bumpSync(id)
  }
  r.advance(MACHINE_FORGET_MS + 1)
  // Each read takes 20 s (within the lease): 16 reads pass the 5-minute budget
  const step = 20_000
  assert.equal(UPKEEP_BUDGET_MS / step, 15)
  r.stripeHooks.beforeList = async () => r.advance(step)
  assert.deepEqual(await runUpkeep(r.d), { synced: 16, busy: 0, failed: 0 }, '⚠️ kept starting reads after the budget')
  assert.equal(r.store.machines.size, 0, '⚠️⚠️ the deletion waited behind the Stripe reads')
  r.stripeHooks.beforeList = undefined
  assert.deepEqual(await runUpkeep(r.d), { synced: 4, busy: 0, failed: 0 }, '⚠️ the rest were not picked up next time')
})

test('★★ two cancelling subscriptions: the one paid for longer decides (a monthly one listed first must not hide an annual one)', () => {
  const s = summarize([
    { id: 'sub_m', status: 'active', periodEnd: T + 5 * DAY, cancelling: true },
    { id: 'sub_y', status: 'active', periodEnd: T + 300 * DAY, cancelling: true },
  ])
  assert.equal(s.subscriptionId, 'sub_y')
  assert.equal(planOf({ id: 'a', githubId: 1, githubLogin: 'x', created: 0, ...s }, T + 10 * DAY), 'plus')
  // A renewing one still wins over a longer cancelling one (the page must not say "until")
  assert.equal(summarize([{ id: 'sub_y', status: 'active', periodEnd: T + 300 * DAY, cancelling: true }, { id: 'sub_m', status: 'active', periodEnd: T + 5 * DAY }]).subscriptionId, 'sub_m')
})

test('★★ plan: every paid subscription counts (a renewing monthly one shown on the page cannot cut off a paid annual one)', () => {
  const s = summarize([
    { id: 'sub_y', status: 'active', periodEnd: T + 300 * DAY, cancelling: true },
    { id: 'sub_m', status: 'active', periodEnd: T + 5 * DAY },
  ])
  assert.equal(s.subscriptionId, 'sub_m')
  assert.equal(s.paidThrough, T + 300 * DAY)
  const row = { id: 'a', githubId: 1, githubLogin: 'x', created: 0, ...s }
  assert.equal(planOf(row, T + 100 * DAY), 'plus', '⚠️⚠️ a late monthly renewal cut off the annual term')
  assert.equal(planOf(row, T + 300 * DAY + PLAN_GRACE_MS + 1), 'free')
  // A paid subscription whose end cannot be read: no cut-off by date (another subscription's date must not end Plus)
  const unknown = summarize([{ id: 'm', status: 'active', periodEnd: T }, { id: 'y', status: 'past_due' }])
  assert.equal(planOf({ id: 'a', githubId: 1, githubLogin: 'x', created: 0, ...unknown }, T + 100 * DAY), 'plus')
  // Unpaid subscriptions do not extend it
  assert.equal(summarize([{ id: 'a', status: 'active', periodEnd: T }, { id: 'b', status: 'incomplete', periodEnd: T + 99 * DAY }]).paidThrough, T)
})

test('★★ a notification during a slow read stops the stale result from being written even for a moment (codex)', async () => {
  const r = await rig()
  const { body } = await login(r)
  const acct = body.account.id
  await r.store.setCustomerIfNone(acct, 'cus_1')
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'past_due', periodEnd: T + 30 * DAY }])
  await hook(r, 'evt_1')
  const written: string[] = []
  const write = r.store.writeSync
  r.store.writeSync = async (...a) => {
    const ok = await write(...a)
    if (ok) written.push(a[2].subscriptionStatus ?? '')
    return ok
  }
  // The read sees `unpaid`; the customer pays meanwhile and the webhook asks for a re-read
  r.subs.set('cus_1', [{ id: 'sub_1', status: 'unpaid', periodEnd: T + 30 * DAY }])
  let once = true
  r.stripeHooks.beforeList = async () => {
    if (!once) return
    once = false
    r.subs.set('cus_1', [{ id: 'sub_1', status: 'active', periodEnd: T + 30 * DAY }])
    await r.store.bumpSync(acct)
  }
  r.advance(RECHECK_MS + 1)
  assert.deepEqual(await runUpkeep(r.d), { synced: 1, busy: 0, failed: 0 })
  assert.deepEqual(written, ['active'], '⚠️⚠️ the stale `unpaid` was written before the re-read')
})

test('★★ a GitHub token is revoked once its owner is known, on both sign-ins; a failed revocation does not block (#34)', async () => {
  const r = await rig()
  const warn = console.warn
  const warned: string[] = []
  console.warn = (m: string) => void warned.push(m)
  try {
    assert.equal((await login(r)).res.status, 200)
    assert.deepEqual(r.revoked, ['gho_good'], 'the CLI sign-in revokes its token')
    assert.equal((await login(r, 'gho_elsewhere')).res.status, 401)
    assert.deepEqual(r.revoked, ['gho_good'], 'a token that is not ours is not sent back to GitHub')

    const start = await r.call('/auth/github')
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    const cb = await r.call(`/auth/github/callback?code=good-code&state=${state}`, { headers: { cookie: `nr_oauth_state=${state}` } })
    assert.equal(cb.status, 303)
    assert.deepEqual(r.revoked, ['gho_good', 'gho_good'], 'the web sign-in revokes its token')

    r.github.revokeFails = true
    const again = await login(r)
    assert.equal(again.res.status, 200, 'GitHub refusing the revocation does not fail the sign-in')
    assert.equal(typeof again.body.credential, 'string')
    assert.equal(warned.length, 1)
    assert.equal(warned[0]!.includes('gho_good'), false, 'the log does not carry the token')
  } finally {
    console.warn = warn
  }
})

test('★★ the old account origin: pages are sent on to the new one; the API and every POST are served there as they are (2026-12-06)', async () => {
  const r = await rig()
  // ★ A browser opening a page on the old name lands on the same page under the new one
  for (const [method, path] of [['GET', '/'], ['GET', '/admin?x=1'], ['HEAD', '/'], ['GET', '/auth/github']] as const) {
    const res = await r.callAt(LEGACY, path, { method })
    assert.equal(res.status, 301, `${method} ${path}`)
    assert.equal(res.headers.get('location'), `${ORIGIN}${path}`)
  }
  // ⚠️⚠️ Installed agents call the old name until they update: never redirected (a 301 turns a POST into a GET)
  for (const [path, init] of [
    ['/api/license', {}],
    ['/api/login', { method: 'POST', body: '{}' }],
    ['/api/logout', { method: 'POST' }],
    ['/stripe/webhook', { method: 'POST', body: '{}' }],
    ['/billing/checkout', { method: 'POST', body: '' }],
  ] as [string, RequestInit][]) {
    const old = await r.callAt(LEGACY, path, init)
    const now = await r.call(path, init)
    assert.notEqual(old.status, 301, path)
    assert.equal(old.status, now.status, `${path}: the old name answers as the new one does`)
  }
  // ⚠️ Only the listed origins: the current one serves its pages, and an unknown host is never sent anywhere
  assert.equal((await r.call('/')).status, 200)
  assert.notEqual((await r.callAt('https://account.example.com', '/')).status, 301)
})
