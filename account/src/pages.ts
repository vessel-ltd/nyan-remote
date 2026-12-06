// ★ The account pages (2026-09-24). ⚠️ No scripts (forms only = CSP can refuse all scripts).
// ⚠️ Text from outside (GitHub login names, machine names) **always goes through `esc`**.
// ★ English only (2026-09-25 / user decision: same as the landing site; the only Japanese page is the legal notice there).

import { PLAN_LIMITS, type Plan } from '../../shared/license.ts'
import { machineGroups, type AccountRow, type MachineRow } from './store.ts'

/** ★ The optional name on the contact form (characters) */
export const SUPPORT_NAME_MAX = 100

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** ★ The cat and the favicon come from the PWA's origin (the only image source the CSP allows / `app.ts`) */
const ICONS = 'https://app.nyan-team.app/icons'
const HOME = `<a class="home" href="https://nyan-team.app/"><img src="${ICONS}/icon-any-192.png" alt="" width="32" height="32">nyan-team</a>`

function page(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>nyan-team account</title>
<link rel="icon" href="${ICONS}/favicon-64.png">
<style>
:root{color-scheme:light dark;--bg:#0b0d10;--fg:#e8edf2;--dim:#9aa4af;--card:#151a20;--line:#27303a;--acc:#7ab8ff}
@media (prefers-color-scheme:light){:root{--bg:#f6f7f9;--fg:#15191e;--dim:#5b6570;--card:#fff;--line:#dfe3e8;--acc:#1f6fd1}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,sans-serif}
main{max-width:560px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:1.4rem;margin:0 0 4px}h2{font-size:1.05rem;margin:28px 0 8px}
.dim{color:var(--dim);font-size:.9rem}.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:10px 0}
button,.btn{font:inherit;padding:10px 14px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer;text-decoration:none;display:inline-block}
.primary{background:var(--acc);border-color:var(--acc);color:#fff}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.grow{flex:1;min-width:0}
ul{list-style:none;padding:0;margin:0}li{display:flex;gap:8px;align-items:center;padding:8px 0;border-top:1px solid var(--line)}li:first-child{border-top:0}
.name{overflow-wrap:anywhere}
h1 a.home{color:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:10px}h1 a.home img{border-radius:8px}
footer{margin-top:40px;color:var(--dim);font-size:.85rem}footer a{color:inherit}
.field{box-sizing:border-box;width:100%;font:inherit;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}
details>summary{cursor:pointer;font-weight:600;font-size:1.05rem;margin:28px 0 8px}
</style></head><body><main>${body}
<footer><a href="https://nyan-team.app/">nyan-team.app</a> · <a href="/#support">Support</a> · <a href="https://nyan-team.app/legal/terms/">Terms</a> · <a href="https://nyan-team.app/legal/privacy/">Privacy</a> · <a href="https://nyan-team.app/legal/law/">Legal notice</a></footer>
</main></body></html>`
}

export function landingPage(loginFailed: boolean, sellPlus = false): string {
  return page(
    `<h1>${HOME}</h1>
<p class="dim">Account and plan</p>
${loginFailed ? `<p class="card">Sign-in failed. Please try again.</p>` : ''}
<p><a class="btn primary" href="/auth/github">Sign in with GitHub</a></p>
<p class="dim">To contact support, sign in and use the form on your account page.</p>
${
  sellPlus
    ? `<p class="dim">No account is needed for the free tier (${PLAN_LIMITS.free.maxMachines} machines per phone on our relay), nor with Tailscale or your own relay. For more (Plus), sign in here and on each PC with <code>nyan login</code>.</p>`
    : `<p class="dim">No account is needed: our relay is free (${PLAN_LIMITS.free.maxMachines} machines per phone), and so are Tailscale and your own relay. There is no paid plan right now.</p>`
}`,
  )
}

const NOTICE: Record<string, string> = {
  thanks: 'Thank you! Your plan is now Plus. Run nyan account on your PC to apply it now (otherwise it applies within an hour).',
  revoked: 'The machine was removed.',
  'bad-price': 'That price is not available.',
  'not-sold': 'There is no paid plan right now. Nothing was charged.',
  'support-sent': 'Sent. We will reply to the email address you gave (or on GitHub if you left none).',
  'support-empty': 'The message is empty.',
  'support-email': 'That email address does not look right.',
  'support-limit': 'You have reached today’s limit (5 messages). Please try again tomorrow.',
  'support-failed': 'Could not send. Please try again in a moment.',
  busy: 'Another request is in progress. Wait a moment and try again.',
  'revoke-failed': 'Could not remove the machine (the relay did not respond). Wait a moment and try again.',
}

/**
 * ★ The subscription's next step, stated positively (2026-09-27 / user request: "is it renewing, or until when?").
 *   - renewing ⇒ "Next renewal <date>" (in a trial ⇒ "Trial ends <date>")
 *   - cancellation at the end of this period (or a `cancel_at` within it) ⇒ "Plus until <date> (not renewing)"
 *   - a `cancel_at` after this period ⇒ "Next renewal <date> · cancellation scheduled for <date>" (it still renews until then / codex)
 *   - payment failing ⇒ say so
 *   ⚠️ No date is shown when Stripe did not give one, or when it has already passed (never guessed, never a date in the past).
 */
export function billingLine(a: AccountRow, now: number): string {
  const s = a.subscriptionStatus
  if (s !== 'active' && s !== 'trialing' && s !== 'past_due') return ''
  if (s === 'past_due') return `<p>Payment failed — Stripe is retrying. Check your card under “Manage billing”.</p>`
  const day = (ms: number | undefined) => (ms !== undefined && ms > now ? new Date(ms).toISOString().slice(0, 10) : undefined)
  const periodEnd = day(a.subscriptionPeriodEnd)
  const cancelAt = day(a.subscriptionCancelAt)
  if (a.subscriptionCancelling) {
    // ⚠️⚠️ Which wording is decided from the **stored** dates; the clock only hides dates already past (codex round 2: filtering first
    //    turned "renews Oct 27, cancels Dec 27" into "until Dec 27 (not renewing)" once Oct 27 had passed before the next sync)
    const ca = a.subscriptionCancelAt
    const pe = a.subscriptionPeriodEnd
    if (ca !== undefined && (pe === undefined || ca > pe)) {
      // A cancellation dated after this period (or with no known period): renewals may still happen ⇒ never "not renewing"
      const next = pe !== undefined && ca > pe && periodEnd ? `Next ${s === 'trialing' ? 'period starts' : 'renewal'} ${periodEnd} · ` : ''
      return `<p class="dim">${next}${next ? 'c' : 'C'}ancellation scheduled${cancelAt ? ` for ${cancelAt}` : ''}.</p>`
    }
    // Cancellation at the end of this period (or dated within it)
    const until = ca !== undefined ? cancelAt : periodEnd
    return until ? `<p>Plus until ${until} (not renewing).</p>` : `<p>Cancellation scheduled (not renewing).</p>`
  }
  if (!periodEnd) return ''
  return s === 'trialing' ? `<p class="dim">Trial ends ${periodEnd}.</p>` : `<p class="dim">Next renewal ${periodEnd}.</p>`
}

export function accountPage(
  o: { account: AccountRow; plan: Plan; machines: MachineRow[]; notice?: string; admin?: boolean; now?: number; sellPlus?: boolean },
): string {
  const lim = PLAN_LIMITS[o.plan]
  // ⚠️ Own keys only (`n=constructor` would otherwise print `function Object() …` / codex)
  const n = o.notice && Object.hasOwn(NOTICE, o.notice) ? NOTICE[o.notice] : undefined
  // ★ Contact-form notices are shown by the form (not at the top), and an error opens the form again
  const forSupport = o.notice?.startsWith('support-') === true
  const top = n && !forSupport ? `<p class="card">${n}</p>` : ''
  const supportNote = n && forSupport ? `<p class="card">${n}</p>` : ''
  const supportOpen = forSupport && o.notice !== 'support-sent' ? ' open' : ''
  const date = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  // ★ One row per machine (sign-ins with the same key are one machine / `machineGroups`). "Remove" removes all its sign-ins
  const groups = machineGroups(o.machines)
  const machines = groups.length
    ? `<ul>${groups
        .map(
          (g) => `<li><span class="grow name">${esc(g.label)}<br><span class="dim">Last used ${date(g.lastSeen)}</span></span>
<form method="post" action="/machines/revoke">${g.rows[0]!.agentKey ? `<input type="hidden" name="key" value="${esc(g.rows[0]!.agentKey)}">` : `<input type="hidden" name="id" value="${esc(g.rows[0]!.id)}">`}<button>Remove</button></form></li>`,
        )
        .join('')}</ul>`
    : `<p class="dim">None yet. Run nyan login on your PC.</p>`
  // ⚠️⚠️ Two or more subscriptions = paying twice (bought from an old tab etc. / codex round 26, high #8) ⇒ always tell the user
  const dup =
    (o.account.subscriptionCount ?? 0) > 1
      ? `<p class="card">${`You have ${o.account.subscriptionCount} subscriptions (you are being charged twice). Cancel one under “Manage billing”.`}</p>`
      : ''
  const upgrade =
    o.plan === 'plus' || (o.account.subscriptionCount ?? 0) > 0
      ? `${dup}<form method="post" action="/billing/portal"><button>Manage billing / cancel</button></form>`
      : o.sellPlus !== true
        ? '' // ★ 2026-12-06: not on sale ⇒ no offer (accounts that pay still get "Manage billing" above)
        : `<p>Plus: ${PLAN_LIMITS.plus.maxMachines} machines and ${PLAN_LIMITS.plus.maxDevices} phones</p>
<div class="row">
${[
  // ★ Yearly first, shown per month with the yearly charge right beside it (2026-09-27 / user decision; never hide the $24)
  ['usd-year', '$2 / month · billed $24 yearly'],
  ['usd-month', '$2.99 month-to-month'],
]
  .map(([v, label], i) => `<form method="post" action="/billing/checkout"><input type="hidden" name="price" value="${v}"><button class="${i === 0 ? 'primary' : ''}">${label}</button></form>`)
  .join('')}
</div>
<p class="dim">Cancel anytime; you keep Plus until the end of the period you paid for.</p>`
  return page(
    `<div class="row"><h1 class="grow">${HOME}</h1>${o.admin ? '<a class="btn" href="/admin">Admin</a>' : ''}<form method="post" action="/logout"><button>Sign out</button></form></div>
<p class="dim">GitHub: ${esc(o.account.githubLogin)}</p>
${top}
<h2>Plan</h2>
<div class="card"><strong>${o.plan === 'plus' ? 'Plus' : 'Free'}</strong> · ${`${groups.length} ${groups.length === 1 ? 'machine' : 'machines'} signed in · ${lim.maxMachines} can connect · up to ${lim.maxDevices} phones each`}
${billingLine(o.account, o.now ?? Date.now())}
${upgrade}</div>
<h2>Machines</h2>
<div class="card">${machines}</div>
<p class="dim">Remove machines you no longer use to free a slot. A machine not connected for 30 days stops taking a slot; a sign-in unused for 90 days is deleted.</p>
<details id="support"${supportOpen}><summary>Contact support</summary>
${supportOpen ? supportNote : ''}
<form class="card" method="post" action="/support">
<p class="dim">Questions about billing, your account or a problem. Leave an email address for our reply (otherwise we will reach you on GitHub).</p>
<p><input class="field" name="name" maxlength="${SUPPORT_NAME_MAX}" autocomplete="name" placeholder="Name (optional)"></p>
<p><input class="field" name="email" type="email" maxlength="254" autocomplete="email" placeholder="Email address"></p>
<p><textarea class="field" name="message" required maxlength="3000" rows="6" placeholder="How can we help?"></textarea></p>
<p><button class="primary">Send</button></p>
</form>
</details>
${forSupport && !supportOpen ? supportNote : ''}`,
  )
}
