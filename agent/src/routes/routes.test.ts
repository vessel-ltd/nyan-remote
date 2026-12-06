// ★ Pin the route registrations themselves (external review 2026-08-14, low).
//   Getting a path wrong or removing a registration left every existing test green.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../config.ts'
import { forWire, isStale } from './sessions.ts'
import { testPayload } from './push.ts'
import { test } from 'node:test'
import { buildRouter } from './index.ts'
import { usageHistoryRoute } from './usage.ts'
import { sessionClear, sessionInterrupt } from './interrupt.ts'
import { sessionCommand } from './command.ts'
import { sessionAutoApprove } from './autoApprove.ts'
import { AGENT_FEATURES, health } from './health.ts'

test('★ POST /sessions/:id/message is registered and the id is decoded', () => {
  const r = buildRouter()
  const m = r.match('POST', '/sessions/S%201%2F2/message')
  assert.ok(m, 'no route (sending from the phone would 404)')
  assert.equal(m?.params['id'], 'S 1/2')
})

test('★ sending is POST only (if GET could send, it would bypass the CSRF check)', () => {
  // ⚠️ The CSRF check in auth.ts only looks at "unsafe methods". A GET with side effects slips straight through
  assert.equal(buildRouter().match('GET', '/sessions/x/message'), null)
})

test('existing main routes are still there', () => {
  const r = buildRouter()
  for (const [method, path] of [
    ['GET', '/health'],
    ['GET', '/sessions'],
    ['GET', '/sessions/x/log'],
    ['POST', '/hook'],
    ['POST', '/permission'],
    ['GET', '/permissions'],
    ['POST', '/permission/answer'],
    ['GET', '/push/status'],
    ['POST', '/push/subscribe'],
  ] as const) {
    assert.ok(r.match(method, path), `${method} ${path} is missing`)
  }
})

test('★★ testPayload: the connectivity-check notification also carries at (without it cleanup does not work)', () => {
  // ⚠️⚠️ codex 2026-08-20, high #3. A push without `at` makes the sw fall back to the device clock, so
  //    there was a risk of **an old, late-delivered list removing live notifications**.
  const payload = testPayload(new Date('2026-08-20T12:34:56.000Z'))
  assert.equal(payload.at, '2026-08-20T12:34:56.000Z')
  assert.equal(payload.tag, 'tmux-agent-test')
  // ★ No conversation content is included (§6.2)
  assert.deepEqual(Object.keys(payload).sort(), ['at', 'body', 'event', 'tag', 'title', 'url'])
})

test('★★ testPayload: with-sound / silent use different tags (the same tag shows only one, leading to misdiagnosis)', () => {
  const now = new Date('2026-08-21T12:34:56.000Z')
  const loud = testPayload(now)
  const quiet = testPayload(now, true)

  // ★ The default is with sound. The `silent` key itself is not added (the sw checks `=== true`)
  assert.equal(loud.silent, undefined)
  assert.equal(quiet.silent, true)

  // ⚠️ With the same tag the later one replaces the earlier and **only one is visible**
  assert.notEqual(loud.tag, quiet.tag)

  // ★ Which one arrived must be clear from the notification text alone (prevents mix-ups when measuring)
  assert.ok(loud.body.includes('音あり'), `cannot tell it is with sound: ${loud.body}`)
  assert.ok(quiet.body.includes('無音'), `cannot tell it is silent: ${quiet.body}`)

  // ★ No conversation content is included (§6.2)
  assert.deepEqual(Object.keys(quiet).sort(), [
    'at',
    'body',
    'event',
    'silent',
    'tag',
    'title',
    'url',
  ])
})

test('★★ forWire: the transcript path is not passed to the UI', () => {
  // ⚠️ `/code-review` 2026-08-21, low #4. It was returned as is, so **the host's absolute path
  //    was sent to the PWA every time** (`InflightMessage` does not declare it, so the type check passed too).
  const wire = forWire({
    text: '本文',
    final: true,
    at: '2026-08-21T00:00:00.000Z',
    clipped: true,
    transcriptPath: '/home/user/.claude-r/projects/-home-user-x/abc.jsonl',
  })
  assert.deepEqual(Object.keys(wire).sort(), ['at', 'clipped', 'final', 'text'])
  assert.ok(!JSON.stringify(wire).includes('/home/'))
})

test('★★ isStale: not shown when the record is newer (old text after the hook stopped)', () => {
  // ⚠️ `/code-review` 2026-08-21, medium #1. When the hook stops (escape hatch, version change, disk full),
  //    **the previous message's file remains**, and after a few messages it also drops out of matching, so
  //    **an old explanation shows above a new approval card**.
  const inflight = { text: '古い説明です。これは前のメッセージ', final: true, at: '2026-08-21T01:00:00.000Z' }
  const newer = [{ kind: 'assistant', text: 'まったく別の新しい本文', at: '2026-08-21T02:00:00.000Z' }]
  assert.equal(isStale(inflight, newer), true, 'not shown when the record is newer')
  const older = [{ kind: 'assistant', text: 'まったく別の古い本文', at: '2026-08-21T00:30:00.000Z' }]
  assert.equal(isStale(inflight, older), false, 'shown when the record is older (the intended use)')
  // Not shown if the record already contains the same thing
  assert.equal(
    isStale(inflight, [{ kind: 'assistant', text: inflight.text, at: '2026-08-21T00:30:00.000Z' }]),
    true,
  )
  // Not shown if the time cannot be parsed (fail-closed)
  assert.equal(isStale({ ...inflight, at: 'こわれている' }, older), true)
  // Shown if the record is empty (a session without a transcript)
  assert.equal(isStale(inflight, []), false)
})

test('★★★ pin the endpoint ↔ handler mapping (detect swapped wiring)', () => {
  // ⚠️⚠️ codex round 7 (2026-08-25), medium #1. Only the **existence** of paths was checked, so
  //    **a mutation swapping in** `router.post('/sessions/:id/clear', sessionInterrupt)` stayed green
  //    (= when the user presses "clear input", **ESC is sent and the response stops**).
  const r = buildRouter()
  for (const [path, handler, name] of [
    ['/sessions/x/interrupt', sessionInterrupt, 'sessionInterrupt'],
    ['/sessions/x/clear', sessionClear, 'sessionClear'],
    ['/sessions/x/command', sessionCommand, 'sessionCommand'],
    ['/sessions/x/auto-approve', sessionAutoApprove, 'sessionAutoApprove'],
  ] as const) {
    const m = r.match('POST', path)
    assert.ok(m, `${path} is missing`)
    assert.equal(m?.handler, handler, `${path} is not wired to ${name} (swapped wiring)`)
  }
  // ★ The four are **different handlers** (wiring them to the same one would be meaningless)
  assert.equal(new Set([sessionInterrupt, sessionClear, sessionCommand, sessionAutoApprove]).size, 4)
})

test('★★★ feature flags correspond to the endpoints actually registered', () => {
  // ⚠️⚠️ codex round 7 (2026-08-25), medium #3: without flags, **while updating several machines one by one**,
  //    buttons appear for agents that do not yet have the endpoint and 404 (`sendRoute` cannot serve as a flag).
  //    ⇒ Map **endpoint ↔ flag** mechanically (catch both forgetting to add and forgetting to remove).
  const r = buildRouter()
  const NEEDS: Record<string, string> = {
    'slash-commands': '/sessions/x/command',
    'clear-input': '/sessions/x/clear',
    'auto-approve': '/sessions/x/auto-approve',
    // ★ A flag for adding the duration name (`duration: '24h'`) to the same endpoint (2026-09-24 / acceptance is tested in autoApproveRoute.test.ts)
    'auto-approve-24h': '/sessions/x/auto-approve',
    // ★ The device key for ③. `/pair` is checked as the representative (the existence and methods of `/devices`, `/devices/revoke`
    //   and `/pair/token` are pinned by `routes/devicesRoute.test.ts`)
    'device-pairing': '/pair',
    'device-handshake': '/handshake',
    // ★ A GET endpoint (⚠️ the method is in the METHOD table below)
    'log-follow': '/sessions/x/follow',
    usage: '/usage',
    'usage-history': '/usage/history',
    // ★ A longer limit on the existing message endpoint (2026-11-17)
    'long-send': '/sessions/x/message',
    // ★ Files from the phone (2026-11-17)
    uploads: '/uploads',
    // ★ The phone's team controls (2026-11-29 / the other two are pinned by teamPhone.test.ts)
    'team-controls': '/sessions/x/team/disband',
    // ★ Usage limit lines (2026-12-01): drawn with POST; read in `GET /usage`
    'usage-limit': '/usage/limit',
  }
  const METHOD: Record<string, string> = { 'log-follow': 'GET', usage: 'GET', 'usage-history': 'GET' }
  for (const feature of AGENT_FEATURES) {
    const path = NEEDS[feature]
    assert.ok(path, `no endpoint in the table for flag ${feature} (fix this table too)`)
    assert.ok(r.match(METHOD[feature] ?? 'POST', path!), `flag ${feature} is returned but endpoint ${path} is missing`)
  }
  for (const [feature, path] of Object.entries(NEEDS)) {
    assert.ok(
      !r.match(METHOD[feature] ?? 'POST', path) || AGENT_FEATURES.includes(feature as never),
      `endpoint ${path} exists but flag ${feature} is not returned (no button appears)`,
    )
  }
})

test('★★★ /health actually returns the feature flags (checking only the constant lets the wiring be killed)', async (t) => {
  // ⚠️⚠️ codex round 8 (2026-08-25), medium #2 / mutation ①: the test above only looks at the `AGENT_FEATURES` **constant**,
  //    so a mutation where `health()` returns `features: []` stayed green (= every button disappears).
  const state = await mkdtemp(join(tmpdir(), 'nyan-remote-health-'))
  const account = await mkdtemp(join(tmpdir(), 'nyan-remote-hacct-'))
  const prev = process.env['NYAN_REMOTE_STATE_DIR']
  process.env['NYAN_REMOTE_STATE_DIR'] = state
  await mkdir(join(account, 'projects'), { recursive: true })
  await mkdir(join(account, 'sessions'), { recursive: true })
  // ⚠️ Without `hookToken` it goes into refuse mode and **looks at the real `~/.claude*`**
  await writeFile(
    join(state, 'config.json'),
    JSON.stringify({ allowedLogins: ['t@example.com'], configDirs: [account], hookToken: 'x'.repeat(40) }),
  )
  await loadConfig()
  t.after(async () => {
    if (prev === undefined) delete process.env['NYAN_REMOTE_STATE_DIR']
    else process.env['NYAN_REMOTE_STATE_DIR'] = prev
    await rm(state, { recursive: true, force: true })
    await rm(account, { recursive: true, force: true })
  })
  const h = await health()
  // ★ plus the agy mark, always on (2026-11-19 / docs/AGY.md); Codex's only while Codex support is on (off here)
  // ★ and `team-peer`: the default config uses our relay, and teams across PCs need no Plus since 2026-12-06
  assert.deepEqual(h.features, [...AGENT_FEATURES, 'agy-log-follow', 'agy-send', 'agy-interrupt', 'agy-question', 'agy-question-answer', 'agy-child-approve', 'agy-compact', 'agy-clear', 'agy-files', 'agy-approve', 'agy-auto-approve', 'team-peer'], '/health does not return the flags (no buttons appear)')
  assert.ok((h.features?.length ?? 0) > 0, 'flags are empty (the trap where 0 items is still green)')
})

// ─────────────────────────────────────────────────────────────────────────────
// ★★ `match` also returns the matched **pattern** (2026-08-31 / used for traffic measurement)
//
// ⚠️⚠️ When measurement records a path, writing `/sessions/<uuid>/log` as is
//    **leaves the session ID in the record** (against §6.2 "identifiers and state only").
//    ⇒ Normalize it to `/sessions/:id/log` before writing.
// ⚠️⚠️ **Do not hand-roll that normalization on the measurement side.** It would create the same path table in two places,
//    and they would disagree the moment an endpoint is added (CLAUDE.md "writing it in two places always diverges").
//    ⇒ **Use the pattern the router decided, as is.**
// ─────────────────────────────────────────────────────────────────────────────

test('★★ match returns the pattern (so measurement does not keep a second path table)', () => {
  const r = buildRouter()
  const m = r.match('GET', '/sessions/9f8e7d6c-1234-5678-9abc-def012345678/log')
  assert.ok(m, 'did not match')
  // ★ Look at the value the implementation returns (not a test comparing against a hand-built pattern)
  assert.equal(m.pattern, '/sessions/:id/log')
  // ⚠️ The pattern must not contain the real ID (this is the whole point)
  assert.ok(!m.pattern.includes('9f8e7d6c'), `the ID remains in the pattern: ${m.pattern}`)
})

test('★ the pattern is identical to the registered one (not rebuilt from segments)', () => {
  const r = buildRouter()
  // ⚠️ Rebuilding with `split`→`join` can differ from the original on leading or repeated slashes.
  //    ⇒ Keep the string from registration as is
  for (const [method, path, want] of [
    ['GET', '/health', '/health'],
    ['GET', '/sessions', '/sessions'],
    ['POST', '/sessions/abc/command', '/sessions/:id/command'],
    ['POST', '/sessions/abc/interrupt', '/sessions/:id/interrupt'],
    ['POST', '/permission/answer', '/permission/answer'],
  ] as const) {
    const m = r.match(method, path)
    assert.ok(m, `${method} ${path} does not match`)
    assert.equal(m.pattern, want, `${method} ${path}`)
  }
})

test('★★ agy clear: only `agy-` ids, a malformed one is "not open" (never the Claude route), reasons mapped', async () => {
  const { agyClear } = await import('./interrupt.ts')
  const id = 'agy-062a8f25-9451-42f3-ae93-34a208e99365'
  const calls: string[] = []
  const clear = async (cid: string) => (calls.push(cid), { ok: true })
  assert.equal(await agyClear('062a8f25-9451-42f3-ae93-34a208e99365', clear as never), undefined)
  await assert.rejects(agyClear('agy-nope', clear as never), (e: unknown) => (e as { status?: number }).status === 409)
  assert.equal(calls.length, 0)
  assert.equal((await agyClear(id, clear as never))?.ok, true)
  assert.deepEqual(calls, ['062a8f25-9451-42f3-ae93-34a208e99365'])
  // ⚠️ a clear that throws: the route refuses, and nothing is left unhandled (it would end the agent / codex review)
  let unhandled = 0
  const count = (): void => void unhandled++
  process.on('unhandledRejection', count)
  await assert.rejects(agyClear(id, (async () => { throw new Error('socket') }) as never))
  await new Promise((r) => setTimeout(r, 20))
  process.off('unhandledRejection', count)
  assert.equal(unhandled, 0)
  for (const [reason, status] of [['waiting', 409], ['not-cleared', 409], ['no-box', 409], ['unreachable', 502]] as const) {
    await assert.rejects(agyClear(id, (async () => ({ ok: false, reason })) as never), (e: unknown) => (e as { status?: number }).status === status, reason)
  }
})

test('★ agy operations answer the phone in time (a slow one is told as such; the work itself is bounded by its own deadline)', async () => {
  const { agyInTime } = await import('./interrupt.ts')
  assert.equal(await agyInTime(Promise.resolve(7), 50), 7)
  const slow = new Promise((r) => setTimeout(() => r('late'), 200))
  await assert.rejects(agyInTime(slow, 20), (e: unknown) => (e as { status?: number }).status === 504)
})

test('★★ agy message / stop: only `agy-` ids, a malformed one is "not open" (never the Claude routes), files named by path, reasons mapped', async () => {
  const { agyMessage } = await import('./message.ts')
  const { agyInterrupt } = await import('./interrupt.ts')
  const id = 'agy-062a8f25-9451-42f3-ae93-34a208e99365'
  const calls: string[] = []
  const send = async (cid: string, text: unknown) => {
    calls.push(`${cid}|${String(text)}`)
    return { ok: true }
  }
  // not an agy id ⇒ undefined (the next route decides)
  assert.equal(await agyMessage('062a8f25-9451-42f3-ae93-34a208e99365', 'hi', [], send as never), undefined)
  assert.equal(await agyInterrupt('062a8f25-9451-42f3-ae93-34a208e99365', send as never), undefined)
  // ⚠️ an `agy-` id that is not one of ours stops here
  await assert.rejects(agyMessage('agy-nope', 'hi', [], send as never), (e: unknown) => (e as { status?: number }).status === 409)
  await assert.rejects(agyInterrupt('agy-nope', send as never), (e: unknown) => (e as { status?: number }).status === 409)
  assert.equal(calls.length, 0)
  const ok = await agyMessage(id, 'hi', [], send as never)
  assert.equal(ok?.route, 'keys')
  assert.equal(ok?.delivered, undefined)
  assert.deepEqual(calls, ['062a8f25-9451-42f3-ae93-34a208e99365|hi'])
  calls.length = 0
  // ★★ Files (2026-11-22): named by their agent-side path before the person's text, the same lines as for Claude
  const { attachmentLines } = await import('../uploads.ts')
  const files = [
    { kind: 'image', path: '/home/user/.local/share/nyan-remote/uploads/a.png', size: 2048 },
    { kind: 'pdf', path: '/home/user/.local/share/nyan-remote/uploads/b.pdf', size: 4096 },
  ] as const
  const recorded = async (_c: string, text: unknown) => {
    calls.push(String(text))
    return { ok: true, recorded: String(text).trim() }
  }
  const withFiles = await agyMessage(id, 'what is in these?', [...files], recorded as never)
  assert.deepEqual(calls, [`${attachmentLines([...files])}what is in these?`])
  assert.match(calls[0]!, /uploads\/a\.png[\s\S]*uploads\/b\.pdf[\s\S]*what is in these\?$/)
  // the phone is told what agy recorded (the file lines with it), so its "sending" line clears
  assert.equal(withFiles?.delivered, calls[0]!.trim())
  // files alone: a short request of ours, never an empty send
  calls.length = 0
  await agyMessage(id, '  ', [files[0]], recorded as never)
  assert.ok(calls[0]!.startsWith(attachmentLines([files[0]])) && calls[0]!.trim().length > attachmentLines([files[0]]).trim().length)
  // ⚠️ the person's own text is judged on its own: `/` `!` `?` at its start stay refused behind the file lines
  calls.length = 0
  for (const bad of ['/exit', '!rm x', '?', '  ?help']) {
    await assert.rejects(agyMessage(id, bad, [files[0]], recorded as never), (e: unknown) => (e as { status?: number }).status === 400, bad)
  }
  assert.equal(calls.length, 0, 'nothing typed for a refused text')
  // ★ typed part-way: the paths are in the PC's box ⇒ a PartialSendError (its files are taken, not released)
  const { PartialSendError, withReserved } = await import('./message.ts')
  const partial = async () => ({ ok: false, reason: 'partial' })
  await assert.rejects(agyMessage(id, 'hi', [files[0]], partial as never), (e: unknown) => e instanceof PartialSendError && (e as { status?: number }).status === 500)
  await assert.rejects(agyMessage(id, 'hi', [files[0]], (async () => ({ ok: false, reason: 'busy' })) as never), (e: unknown) => !(e instanceof PartialSendError))
  // ★ withReserved: taken on success and on a part-way send; released on any other failure
  const seen: string[] = []
  const reserved = () => {
    let settled = false
    return {
      files: [files[0]],
      consume: () => { if (!settled) { settled = true; seen.push('consume') } },
      release: () => { if (!settled) { settled = true; seen.push('release') } },
    }
  }
  assert.equal(await withReserved(reserved() as never, async (f) => f.length), 1)
  await assert.rejects(withReserved(reserved() as never, async () => { throw new PartialSendError(500, 'x') }))
  const { HttpError } = await import('../router.ts')
  await assert.rejects(withReserved(reserved() as never, async () => { throw new HttpError(409, 'x') }))
  await assert.rejects(withReserved(reserved() as never, async () => { throw new Error('boom') }))
  assert.deepEqual(seen, ['consume', 'consume', 'release', 'release'])
  // ★ agy records the request trimmed ⇒ the phone is told that form (codex review: a leading space never cleared)
  const trimmed = async () => ({ ok: true, recorded: 'hi' })
  assert.equal((await agyMessage(id, '  hi', [], trimmed as never))?.delivered, 'hi')
  // a refusal keeps its own status and words
  const busy = async () => ({ ok: false, reason: 'busy' })
  await assert.rejects(agyMessage(id, 'hi', [], busy as never), (e: unknown) => (e as { status?: number }).status === 409)
  const shortcut = async () => ({ ok: false, reason: 'shortcut-like' })
  await assert.rejects(agyMessage(id, '?x', [], shortcut as never), (e: unknown) => (e as { status?: number }).status === 400)
  const soon = async () => ({ ok: false, reason: 'too-soon' })
  await assert.rejects(agyInterrupt(id, soon as never), (e: unknown) => (e as { status?: number }).status === 429)
  const stopped = await agyInterrupt(id, (async () => ({ ok: true })) as never)
  assert.equal(stopped?.ok, true)
})

test('★★ the registered POST handlers hand `agy-` ids to agy (its own refusal comes back, never a Claude route)', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { Readable } = await import('node:stream')
  const root = mkdtempSync(join(tmpdir(), 'nyan-agy-route-'))
  const prev = process.env.NYAN_REMOTE_STATE_DIR
  process.env.NYAN_REMOTE_STATE_DIR = root
  t.after(() => {
    if (prev === undefined) delete process.env.NYAN_REMOTE_STATE_DIR
    else process.env.NYAN_REMOTE_STATE_DIR = prev
    rmSync(root, { recursive: true, force: true })
  })
  const r = buildRouter()
  // ⚠️ upper case: the same conversation as lower case
  const id = 'agy-062A8F25-9451-42F3-AE93-34A208E99365'
  for (const action of ['message', 'interrupt', 'clear']) {
    const m = r.match('POST', `/sessions/${id}/${action}`)
    assert.ok(m, action)
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ text: 'hello' }), 'utf8')]), { headers: { 'content-type': 'application/json' } })
    await assert.rejects(
      async () => m.handler({ req, res: {}, url: new URL(`http://agent/sessions/${id}/${action}`), params: m.params, identity: { login: 'test@example.com', deviceId: '100.0.0.1', via: 'dev' } } as never),
      (err: unknown) => (err as { status?: number }).status === 409 && /agy/.test(String((err as Error).message)),
      action,
    )
  }
})

test('★★ a log page is cut to fit one relay frame (long messages / codex review)', async () => {
  const { fitPage, PAGE_BUDGET_BYTES } = await import('./sessions.ts')
  const { MAX_PAYLOAD_BYTES } = await import('../../../shared/tunnel.ts')
  const entry = { kind: 'assistant', text: 'あ'.repeat(8000) }
  const asked: number[] = []
  const page = await fitPage(60, async (n) => {
    asked.push(n)
    return { entries: Array.from({ length: n }, () => entry), cursor: 1 }
  })
  assert.ok(Buffer.byteLength(JSON.stringify(page.entries)) <= PAGE_BUDGET_BYTES)
  assert.ok(PAGE_BUDGET_BYTES + 64 * 1024 < MAX_PAYLOAD_BYTES, 'room for inflight and the envelope')
  assert.deepEqual(asked, [60, 30, 15, 7, 3])
  // a single entry is always returned, and a page that is not there passes through
  assert.equal((await fitPage(1, async () => ({ entries: [entry, entry, entry, entry, entry, entry, entry, entry] }))).entries.length, 8)
  assert.equal(await fitPage(5, async () => undefined), undefined)
})

test('★★ an agy row’s table command: only compact, through `compactAgy`; never the Claude route; refusals said why', async () => {
  const { agyCommand } = await import('./command.ts')
  const id = 'agy-2c5dbbb6-1916-4f9e-b55c-c2d286a3a63e'
  const asked: string[] = []
  const ok = async (conv: string) => (asked.push(conv), { ok: true })
  assert.equal(await agyCommand('d0c5a2b1-0000-4000-8000-000000000000', 'compact', ok), undefined, 'not an agy row: the Claude route follows')
  assert.deepEqual(await agyCommand(id, 'compact', ok).then((r) => r && { ok: r.ok, id: r.id }), { ok: true, id: 'compact' })
  assert.deepEqual(asked, ['2c5dbbb6-1916-4f9e-b55c-c2d286a3a63e'])
  await assert.rejects(agyCommand(id, 'exit', ok), (e: { status?: number }) => e.status === 400)
  const draft = async () => ({ ok: false, reason: 'draft' as const })
  await assert.rejects(agyCommand(id, 'compact', draft), (e: { status?: number; message?: string }) => e.status === 409 && /draft|打ちかけ|unsent/i.test(e.message ?? ''))
})

test('GET /usage/history is answered by the history summary (not another handler)', () => {
  assert.equal(buildRouter().match('GET', '/usage/history')?.handler, usageHistoryRoute)
})
