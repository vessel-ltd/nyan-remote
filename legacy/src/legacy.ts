// ★★ The names before the 2026-12-06 rename (nyan-remote → nyan-team / user decision): kept for good.
//
// This Worker answers on the old apex and the old PWA origin only:
// - `nyan-remote.app`      → 301 to the same path on `nyan-team.app` (308 for other methods, so a POST stays a POST).
// - `app.nyan-remote.app`  → ⚠️⚠️ **not a second PWA origin.**
//   - `install.sh`, `RELEASE` and the tarball are fetched from the new origin and handed out here as they are:
//     installed agents run `nyan update` against the old origin until they have updated once.
//   - Every other GET is a **"moved" page with status 200** (user decision 2026-12-06). An installed old app takes a
//     page it fetched while online in as its shell (`respondShell` in `web/public/sw.js` keeps any `res.ok` answer),
//     so opening it shows the way to the new app. ⚠️ A 404 would keep the old cached app running as if nothing had
//     moved, and a redirect does not work inside the old service worker (the 2026-09-21 lesson in CLAUDE.md §2).
//
// ⚠️ The account's old origin is not here: the account Worker answers there itself (its API stays in use / `legacyRedirect`).
// ⚠️ The old relay host is not here either: the relay answers on it as before (`relay/wrangler.jsonc`).

import { DISTRIBUTION_ORIGIN, LEGACY_DISTRIBUTION_ORIGIN } from '../../shared/distribution.ts'

/** ★ The landing page and its name before the rename */
export const LANDING_ORIGIN = 'https://nyan-team.app'
export const LEGACY_LANDING_HOST = 'nyan-remote.app'
const LEGACY_APP_HOST = new URL(LEGACY_DISTRIBUTION_ORIGIN).hostname

/** ★ What `nyan update` (and an old install line) fetch from the distribution origin (`scripts/site-stage.mjs`) */
export const FORWARDED_PATHS: readonly string[] = ['/install.sh', '/RELEASE', '/nyan-remote.tar.gz']

/** Only these response headers are passed on from the new origin */
const PASSED_HEADERS = ['content-type', 'content-length', 'etag', 'last-modified']

const PAGE_HEADERS: Record<string, string> = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-cache',
  'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src ${DISTRIBUTION_ORIGIN}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
}

/** ★ The page an old app shows from now on. ⚠️ No script: it must work as a cached shell, offline too */
export function movedPage(): string {
  const app = DISTRIBUTION_ORIGIN
  const host = new URL(app).host
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>nyan-remote is now nyan-team</title>
<style>
:root{color-scheme:light dark}body{margin:0;font:16px/1.6 system-ui,sans-serif;background:#0b0d10;color:#e8edf2}
@media (prefers-color-scheme:light){body{background:#f6f7f9;color:#15191e}}
main{max-width:520px;margin:0 auto;padding:40px 20px}h1{font-size:1.4rem;margin:16px 0 8px}
a.btn{display:inline-block;margin:12px 0;padding:12px 16px;border-radius:10px;background:#1f6fd1;color:#fff;text-decoration:none}
ol{padding-left:1.2em}hr{border:0;border-top:1px solid #8884;margin:28px 0}
</style></head><body><main>
<img src="${app}/icons/icon-any-192.png" alt="" width="64" height="64">
<h1>nyan-remote is now nyan-team</h1>
<p>The app has moved to <strong>${host}</strong>. This copy no longer gets updates.</p>
<p><a class="btn" href="${app}/">Open ${host}</a></p>
<ol>
<li>Open ${host} (on a phone, add it to the home screen).</li>
<li>On your PC run <code>nyan pair</code> and scan the QR code with the new app.</li>
<li>Turn notifications on again in the new app, then remove this old one.</li>
</ol>
<hr lang="ja">
<div lang="ja">
<h1>nyan-remote は nyan-team になりました</h1>
<p>アプリは <strong>${host}</strong> に移りました。この古いアプリは、もう更新されません。</p>
<p><a class="btn" href="${app}/">${host} を開く</a></p>
<ol>
<li>${host} を開きます（スマホではホーム画面に追加）。</li>
<li>PC で <code>nyan pair</code> を実行し、新しいアプリで QR を読みます。</li>
<li>新しいアプリで通知を入れ直したら、この古いアプリは消してください。</li>
</ol>
</div>
</main></body></html>
`
}

/**
 * ★ Answer one request on an old host.
 * @param fetchNew how to reach the new distribution origin (the Worker passes `fetch`; tests pass a fake)
 */
export async function respond(req: Request, fetchNew: (url: string, init: RequestInit) => Promise<Response>): Promise<Response> {
  const url = new URL(req.url)
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const method = req.method

  if (host === LEGACY_LANDING_HOST) {
    const status = method === 'GET' || method === 'HEAD' ? 301 : 308
    return new Response(null, { status, headers: { location: `${LANDING_ORIGIN}${url.pathname}${url.search}` } })
  }

  if (host === LEGACY_APP_HOST) {
    if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
    if (FORWARDED_PATHS.includes(url.pathname)) {
      let upstream: Response
      try {
        // ⚠️ The path only (never the query), and never follow a redirect off the new origin
        upstream = await fetchNew(`${DISTRIBUTION_ORIGIN}${url.pathname}`, { method, redirect: 'manual' })
      } catch {
        return new Response('upstream unavailable\n', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
      }
      if (upstream.status !== 200) {
        return new Response(`upstream ${upstream.status}\n`, { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
      }
      const headers = new Headers({ 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' })
      for (const k of PASSED_HEADERS) {
        const v = upstream.headers.get(k)
        if (v !== null) headers.set(k, v)
      }
      return new Response(method === 'HEAD' ? null : upstream.body, { status: 200, headers })
    }
    return new Response(method === 'HEAD' ? null : movedPage(), { status: 200, headers: PAGE_HEADERS })
  }

  return new Response('not found\n', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
}
