// ★ The Worker on the names before the 2026-12-06 rename (`legacy.ts`). Runs in Node with a fake upstream.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DISTRIBUTION_ORIGIN, LEGACY_DISTRIBUTION_ORIGIN } from '../../shared/distribution.ts'
import { FORWARDED_PATHS, LANDING_ORIGIN, movedPage, respond } from './legacy.ts'

type Call = { url: string; init: RequestInit }
function upstream(answer: (url: string) => Response | Promise<Response> = () => new Response('#!/bin/sh\n', { status: 200, headers: { 'content-type': 'text/x-shellscript', etag: '"e1"', 'set-cookie': 'x=1' } })) {
  const calls: Call[] = []
  const f = async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return answer(url)
  }
  return { calls, f }
}

test('★★ the old apex sends every path on to the same path of the new one (301; 308 keeps a POST a POST)', async () => {
  const up = upstream()
  for (const path of ['/', '/legal/terms/', '/ja/legal/law/?x=1']) {
    const res = await respond(new Request(`https://nyan-remote.app${path}`), up.f)
    assert.equal(res.status, 301)
    assert.equal(res.headers.get('location'), `${LANDING_ORIGIN}${path}`)
  }
  const post = await respond(new Request('https://nyan-remote.app/x', { method: 'POST', body: 'a' }), up.f)
  assert.equal(post.status, 308)
  // ⚠️ A path that starts with // stays a path on the new host (never a protocol-relative jump elsewhere)
  const odd = await respond(new Request('https://nyan-remote.app//evil.example/'), up.f)
  assert.equal(new URL(odd.headers.get('location')!).host, new URL(LANDING_ORIGIN).host)
  assert.equal(up.calls.length, 0)
})

test('★★ the old app origin hands out install.sh, RELEASE and the tarball from the new origin (nyan update on installed agents)', async () => {
  for (const path of FORWARDED_PATHS) {
    const up = upstream()
    const res = await respond(new Request(`${LEGACY_DISTRIBUTION_ORIGIN}${path}?cache=1`), up.f)
    assert.equal(res.status, 200, path)
    assert.equal(await res.text(), '#!/bin/sh\n')
    // ⚠️ The same path on the new origin, without the query, never following a redirect
    assert.deepEqual(up.calls.map((c) => c.url), [`${DISTRIBUTION_ORIGIN}${path}`])
    assert.equal(up.calls[0]!.init.redirect, 'manual')
    assert.equal(res.headers.get('content-type'), 'text/x-shellscript')
    assert.equal(res.headers.get('etag'), '"e1"')
    assert.equal(res.headers.get('set-cookie'), null, '⚠️ only the listed headers are passed on')
  }
  const head = await respond(new Request(`${LEGACY_DISTRIBUTION_ORIGIN}/RELEASE`, { method: 'HEAD' }), upstream().f)
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
})

test('★ a failing new origin is a 502, never a page an installer would run', async () => {
  const down = await respond(new Request(`${LEGACY_DISTRIBUTION_ORIGIN}/install.sh`), upstream(() => Promise.reject(new Error('down'))).f)
  assert.equal(down.status, 502)
  for (const status of [404, 302, 500]) {
    const res = await respond(new Request(`${LEGACY_DISTRIBUTION_ORIGIN}/install.sh`), upstream(() => new Response('<html>', { status, headers: { location: 'https://evil.example/' } })).f)
    assert.equal(res.status, 502, String(status))
    assert.equal(res.headers.get('location'), null)
  }
})

test('★★ every other page on the old app origin is the "moved" page with status 200 (an installed old app takes it in as its shell)', async () => {
  const up = upstream()
  for (const path of ['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/#/s/x']) {
    const res = await respond(new Request(`${LEGACY_DISTRIBUTION_ORIGIN}${path}`), up.f)
    assert.equal(res.status, 200, path)
    // ⚠️ HTML: `respondShell` keeps a navigation's answer only when it is HTML (`isHtml`)
    assert.match(res.headers.get('content-type') ?? '', /^text\/html/)
    const body = await res.text()
    assert.ok(body.includes(`href="${DISTRIBUTION_ORIGIN}/"`), path)
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/)
    assert.equal(res.headers.get('x-frame-options'), 'DENY')
  }
  assert.equal(up.calls.length, 0)
  // ⚠️ Not a second PWA: nothing on it runs (it must also work as a cached shell offline)
  assert.doesNotMatch(movedPage(), /<script|<link|manifest|serviceWorker/i)
  // ★ Both languages (the PWA follows the phone's language; this page cannot)
  assert.match(movedPage(), /nyan-remote is now nyan-team/)
  assert.match(movedPage(), /nyan-team になりました/)
  // Writes are refused
  assert.equal((await respond(new Request(`${LEGACY_DISTRIBUTION_ORIGIN}/`, { method: 'POST', body: 'x' }), up.f)).status, 405)
})

test('★ any other host gets nothing (this Worker serves the old names only)', async () => {
  for (const origin of [DISTRIBUTION_ORIGIN, LANDING_ORIGIN, 'https://account.nyan-remote.app', 'https://relay.nyan-remote.app']) {
    assert.equal((await respond(new Request(`${origin}/`), upstream().f)).status, 404, origin)
  }
})
