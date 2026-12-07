// ★★ The update-notice banner (2026-09-24). The decision is `planUpdates` in `updates.ts`; this only renders it.
//   - App is old ⇒ "Reload" (the Service Worker fetches the page first, so reloading gives the new shell)
//   - Machine is old ⇒ "nyan update on that PC" (⚠️ not updated from the phone = a restart kills pending approvals / CLAUDE.md §3)
// ⚠️ The distribution origin is asked only on open and on returning to the foreground (at most every 30 min).
// ★ ✕ means "not today" (24 hours / `isSnoozed` in `updates.ts`).

import { useEffect, useState } from 'preact/hooks'
import type { BuildInfo } from '../../../shared/release.ts'
import { t } from '../../../shared/i18n.ts'
import { fetchLatestRelease } from '../transport/index.ts'
import { whileVisible } from '../visibility.ts'
import { dismissRecord, isSnoozed, planUpdates, releaseChecker, UPDATE_DISMISSED_KEY, type MachineBuild } from './updates.ts'
import { afterUnlinks, unlinksPending } from './Endpoints.tsx'
import { afterSends, sendsPending } from './Composer.tsx'
import { isTwoPanes } from './layout.ts'
import { afterPairs, pairsPending } from './Pairing.tsx'

const CHECK_EVERY_MS = 30 * 60 * 1000

/** ★ One for the whole app lifetime (⚠️ kept inside the component, it re-asks every time you return to the list / codex round 23, low #5) */
const checker = releaseChecker(fetchLatestRelease, CHECK_EVERY_MS)

function readDismissed(): string | null {
  try {
    return localStorage.getItem(UPDATE_DISMISSED_KEY)
  } catch {
    return null
  }
}

export function UpdateBanner({ machines }: { machines: readonly MachineBuild[] }) {
  const [latest, setLatest] = useState<BuildInfo | undefined>(checker.latest)
  const [dismissed, setDismissed] = useState<string | null>(readDismissed)
  // ★ "Now" for re-checking whether 24 hours have passed (advanced on every check, even if left open)
  const [now, setNow] = useState(Date.now)
  /** ★ Reload held back while a send or an unlink is on its way (both are cut by a reload) */
  const [holding, setHolding] = useState(false)
  const reload = async () => {
    // Still waiting (the button stays focusable, `aria-disabled`, so the keyboard is not dropped to the page)
    if (holding) return
    // ⚠️ Two panes only: the phone reloads at once, as before (a send there is cut by a reload too, as it always was)
    if (!isTwoPanes() || (!sendsPending() && !unlinksPending() && !pairsPending())) {
      location.reload()
      return
    }
    // ⚠️ Wait, then leave the reload to one more click: the outcome (a send error, how to clean up after a failed
    //    revocation) must stay on screen, not be wiped by a reload right after it
    setHolding(true)
    while (sendsPending() || unlinksPending() || pairsPending()) {
      await afterSends()
      await afterUnlinks()
      await afterPairs()
    }
    setHolding(false)
  }
  useEffect(() => {
    let alive = true
    const check = () =>
      void checker.check().then((r) => {
        if (!alive) return
        if (r) setLatest(r)
        setNow(Date.now())
      })
    check()
    const stop = whileVisible(check, CHECK_EVERY_MS, typeof document === 'undefined' ? undefined : document)
    return () => {
      alive = false
      stop()
    }
  }, [])

  const plan = planUpdates({ self: __BUILD_INFO__, latest, machines })
  if (!plan || isSnoozed(dismissed, plan.key, now)) return null
  // ★ The new release number when the distribution says it (2026-12-07)
  const v = latest?.version
  const close = () => {
    const rec = dismissRecord(plan.key, Date.now())
    try {
      localStorage.setItem(UPDATE_DISMISSED_KEY, rec)
    } catch {
      // ⚠️ Even if it cannot be remembered, close it for this screen
    }
    setNow(Date.now())
    setDismissed(rec)
  }
  return (
    <div class="pushline update">
      <span class="lines">
        {plan.app ? (
          <span class="body">
            {t(`⬆ アプリの新しい版があります${v ? `（${v}）` : ''}`, `⬆ A new version of the app is available${v ? ` (${v})` : ''}`)}{' '}
            <button class="plain tiny" onClick={() => void reload()} aria-disabled={holding ? 'true' : undefined}>
              {holding ? t('送信・解除・登録の完了を待っています…', 'Waiting for a send, unlink or pairing to finish…') : t('再読み込み', 'Reload')}
            </button>
          </span>
        ) : null}
        {plan.machines.length > 0 ? (
          <span class="body">
            {t(
              `⬆ ${plan.machines.join('・')} が古い版です${v ? `（最新は ${v}）` : ''}。その PC で `,
              `⬆ ${plan.machines.join(', ')} ${plan.machines.length === 1 ? 'is' : 'are'} on an older version${v ? ` (latest: ${v})` : ''}. On that PC, run `,
            )}
            <code>nyan update</code>
            {t(' を打ってください', '')}
          </span>
        ) : null}
      </span>
      <button class="plain tiny" title={t('今日は出さない（24時間）', 'Hide for today (24 hours)')} onClick={close}>
        ✕
      </button>
    </div>
  )
}
