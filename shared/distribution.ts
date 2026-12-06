// ★★ **There are two official entry points** (distribution origin = Y / relay = the wire in ③).
//
// ⚠️⚠️ **The agent and the PWA read this one file** (with two copies, fixing only one leads to
//    "shipped it but it does not connect". Same reason the E2E crypto lives in one file).
//
// ★★ **relay became the default on 2026-09-18** (user decision).
//   ⚠️ Before that, only people who hand-wrote `relayUrl` in `config.json` could use relay.
//      ⇒ **There was a category of "people without relay configured"**, and they
//        could not use step 7 of ③ (pairing via relay) = they were still tailnet-dependent.
//   ★ This just **aligned the implementation** with the policy (decided 2026-09-16: "the default route is relay").
//   ⚠️ Self-hosters (OSS) **can override** with `relayUrl` in `config.json`.
//      ★ **To turn it off, `"relayUrl": ""`** (wrong shape so it is not used; the reason shows in `relay` of `/health`).
//   ⬜ Whether to "connect to our relay by default" when shipping as OSS is **a separate discussion**
//      (decided to prioritise paying app users / 2026-09-18 user decision).

/**
 * ★ Distribution origin of the PWA (Y). ⚠️ Compared by exact match (no trailing slash, no path).
 *
 * ⚠️⚠️ **There is no automatic CORS allowance any more** (removed 2026-09-18 / codex round 7, high #2).
 *   ★ Why it could be removed: pairing moved onto relay (§14.1.4), so
 *     **the PWA on the public origin no longer talks HTTP to the agent**.
 *   ⚠️ The earlier reasoning ("it is the very app we ship, so no new trust is added") was wrong on two counts:
 *     1. `isAllowedOrigin()` also passes `rejectCrossOrigin()` = **writes got through too**
 *        (`tailscale serve` adds identity headers, so **it could operate without device registration**)
 *     2. It was attached unconditionally even to agents of **people who never open that origin**
 *        = for them it was **new trust, plain and simple**
 *   ⇒ General rule: **"we already trust the same thing" only holds when the blast radius is the same.**
 *   ⚠️ Self-hosters use `allowedOrigins` in `config.json` (that one is kept).
 *
 * ★★ **Moved to a custom domain on 2026-09-21** (`app.nyan-remote.app` / user decision).
 *   ⚠️⚠️ **The `app.` subdomain, not the apex (`nyan-remote.app`)**. Same reason we did not pick
 *      `<user>.github.io` (CLAUDE.md §1): on the apex, adding a single landing page
 *      would be enough to **read the device's private key in IndexedDB from the same origin**.
 *      ⇒ The apex is landing and billing, `app.` is only the PWA, `relay.` is WSS. **Do not mix.**
 *   ⚠️⚠️ **The origin changed, so every device installed before this needs re-pairing + notification setup again**
 *      (endpoints, the device private key and Web Push subscriptions are **per origin**). The agent is
 *      **left with dead registrations**, so clean up with `npm run devices -- --revoke …`.
 *   ★ So **this value does not move again** (moving it again pays the same price once more).
 *   ⚠️ The old `nyan-remote.nyan-remote-relay.workers.dev` was **stopped with `workers_dev: false`**
 *      (keeping it alive would give the PWA two origins / `site/wrangler.jsonc`).
 *
 * ★★ **Moved again on 2026-12-06: the product is renamed nyan-team** (user decision, before the relaunch, while the
 *    only installed devices are our own). The price above was paid once more, on purpose.
 *   ⚠️ The old origin (`LEGACY_DISTRIBUTION_ORIGIN`) is **not a second PWA origin**: `legacy/` answers there with a
 *      "moved" page (an installed old app takes it in as its shell and shows it), and still hands out `install.sh`,
 *      the tarball and `RELEASE` for agents whose `nyan update` asks the old origin.
 */
export const DISTRIBUTION_ORIGIN = 'https://app.nyan-team.app'

/** ★ The distribution origin before the rename (2026-09-21 → 2026-12-06). Served by `legacy/` only; kept for good. */
export const LEGACY_DISTRIBUTION_ORIGIN = 'https://app.nyan-remote.app'

/**
 * ★★ **Default relay entry point** (step 6 of ③ / `DEFAULTS` in `agent/src/config.ts`).
 *
 * ⚠️⚠️ **With this as the default, "an agent without relay configured" no longer exists.**
 *   ⇒ The QR always carries `r` = **every agent can pair via relay** (§14.1.4).
 * ⚠️ Override with `relayUrl` in `config.json`. ⚠️ The shape is judged by `isRelayBase` in `shared/relayFrame.ts`
 *    (`ws:` / `wss:` only, no query or fragment).
 * ⚠️⚠️ **`wss://`, not `https://`** (a WebSocket entry point). ⚠️ The host name differs from the distribution origin
 *    (`nyan-relay` vs `nyan-remote`), so do not copy one into the other.
 *
 * ★★ **Moved to `relay.nyan-remote.app` on 2026-09-21** (user decision).
 *   ★ **The old `nyan-relay.nyan-remote-relay.workers.dev` is kept alive**, so
 *     **QR codes already handed out (with the old entry point in `r`) keep connecting**.
 *     Why: a room (Durable Object) is **looked up by the agent's public key**, so
 *     **either host name lands in the same room** = agent and phone may mix old and new.
 *   ⚠️ This is a default, so **agents that already have `relayUrl` written in `config.json` do not change**
 *      (it is written out on first start). ⇒ To move them, edit it by hand and restart.
 */
export const DEFAULT_RELAY_URL = 'wss://relay.nyan-team.app'

/**
 * ★ Host names of **our** relay: the current one, and the old ones kept alive (QR codes and `config.json` files carry them).
 *   ⚠️⚠️ **Never drop an old one**: an agent whose `config.json` names it would get no ticket (Plus stops) — `relayUrl` is
 *      written out on first start, so installed agents keep `relay.nyan-remote.app` (the 2026-12-06 rename) until edited.
 *   ⚠️ Only ours: a self-hosted relay must never get a ticket (`licensingFor` in `agent/src/relayRun.ts`).
 *   ★ Our relay has plans (a free tier without sign-in, counted per phone; Plus with `nyan login`); a self-hosted relay has none.
 */
export const OUR_RELAY_HOSTS: readonly string[] = ['relay.nyan-team.app', 'relay.nyan-remote.app', 'nyan-relay.nyan-remote-relay.workers.dev']

/** ★ Is this relay entry point ours? (⚠️ never throws; an unreadable value is "not ours") */
export function isOurRelay(url: unknown): boolean {
  if (typeof url !== 'string') return false
  try {
    const u = new URL(url)
    // ⚠️ A terminal dot is the same DNS name (`relay.nyan-team.app.`): classify it as ours too (codex — otherwise no ticket ⇒ 402)
    const host = u.hostname.toLowerCase().replace(/\.$/, '')
    return (u.protocol === 'wss:' || u.protocol === 'ws:') && OUR_RELAY_HOSTS.includes(host)
  } catch {
    return false
  }
}

/**
 * ★ Entry point for accounts and billing (2026-09-24 / docs/BILLING.md). Used by `nyan login` and by the agent fetching tickets.
 * ⚠️ Only needed when using our relay (Tailscale or your own relay need no account).
 */
export const ACCOUNT_ORIGIN = 'https://account.nyan-team.app'

/**
 * ★ The account origin before the rename. ⚠️⚠️ Installed agents call it until they update (`nyan login`, tickets), so the
 *   account Worker keeps serving its API there for good; only browser page loads are sent on (`account/src/app.ts`).
 */
export const LEGACY_ACCOUNT_ORIGIN = 'https://account.nyan-remote.app'

/**
 * ★ Client ID of the GitHub OAuth App (Device Flow enabled). ⚠️ Fine to publish (the secret lives only in the account Worker).
 *   Used by `nyan login` for GitHub's Device Flow. ⚠️ Same value as `GITHUB_CLIENT_ID` in `account/wrangler.jsonc`.
 */
export const GITHUB_CLIENT_ID = 'Ov23liR5gPIqJCohxOey'

/**
 * ★★ Headers on every PWA response, wherever it is served from (security audit 2026-09-28, F5).
 *
 * ⚠️⚠️ **No framing**: the PWA has approve / send / stop buttons, so another site must not embed it (clickjacking).
 *    `frame-ancestors` works **only as a response header** (a `<meta>` CSP ignores it) ⇒ X (agent, `agent/src/static.ts`) sends
 *    these itself and Y (the distribution origin) gets them from the `_headers` file `scripts/site-stage.mjs` writes from this table.
 *    `X-Frame-Options` is for browsers without CSP level 2.
 * ★★ Full CSP since 2026-11-14 (`PWA_CSP`). What it is for: if a bug ever lets text from a transcript become markup,
 *    no script from anywhere but this origin runs (the transcript carries file contents and web pages).
 * ⚠️ Referrer: `web/index.html` already has `<meta name="referrer" content="no-referrer">`.
 */
/**
 * ★ The one inline script in `web/index.html` (applies the saved theme before the first paint).
 * ⚠️⚠️ **Editing that script changes this hash** ⇒ `distribution.test.ts` recomputes it from the file and fails until it matches.
 *    A stale hash does not blank the app (only the early theme is skipped; `theme.ts` applies it a moment later).
 *    Vite copies the script byte for byte (checked against `web/dist/index.html` on 2026-11-14).
 */
export const PWA_INLINE_SCRIPT_HASHES = ["'sha256-ea0Chc02AmlLRDFJGzibrjWxbARJY4B5iZSE5N7KnuA='"] as const

/**
 * ★★ Content-Security-Policy for the PWA (2026-11-14). ⚠️ A wrong CSP blanks the app on every phone ⇒ check on a real
 *    iPhone and Android after changing it.
 * - `script-src`: this origin and the hashed inline script only (no `unsafe-inline` / `unsafe-eval`). Service workers
 *   (`sw.js` / `push-sw.js` and their `importScripts('/push-core.js')`) are same-origin too.
 * - ⚠️⚠️ `connect-src` stays wide: the PWA talks to **agents on any tailnet name** (`https:`) and to **relays anyone can host**
 *   (`wss:`, and `ws:` for a local relay in development — pairing accepts both / `isRelayBase`). Narrowing it to our relay
 *   would cut off self-hosters (§1.95). The protection here is `script-src`, not where data may go.
 * - `style-src 'self'`: Preact writes styles through the CSSOM, which CSP does not block; there is no `<style>` or style
 *   attribute in the markup.
 * - `img-src` keeps `data:` / `blob:` for drawn QR codes and camera frames.
 * - `frame-ancestors` works only as a header (a `<meta>` CSP ignores it) — the reason this is a header at all.
 */
export const PWA_CSP = [
  "default-src 'self'",
  `script-src 'self' ${PWA_INLINE_SCRIPT_HASHES.join(' ')}`,
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' https: wss: ws:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

export const PWA_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': PWA_CSP,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
}

/** ★ Cloudflare's `_headers` file for the distribution origin (every path gets `PWA_HEADERS`) */
export function pwaHeadersFile(): string {
  return ['/*', ...Object.entries(PWA_HEADERS).map(([k, v]) => `  ${k}: ${v}`), ''].join('\n')
}
