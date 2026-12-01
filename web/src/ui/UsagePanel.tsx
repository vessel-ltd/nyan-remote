import { useEffect, useState } from 'preact/hooks'
import { t } from '../../../shared/i18n.ts'
import type { Transport } from '../transport/index.ts'
import { relativeTime } from './SessionList.tsx'
import { groupUsage, planLabel, readUsageCache, toolName, USAGE_CACHE_KEY, usageCacheKey, usageCacheText, windowText, type MachineUsage } from './usage.ts'

/** How often the open settings screen reads the limits again (the agent asks Codex at most once a minute) */
const USAGE_REFRESH_MS = 60_000

function loadCache(): Record<string, MachineUsage> {
  try {
    return readUsageCache(localStorage.getItem(USAGE_CACHE_KEY))
  } catch {
    return {}
  }
}

/**
 * ★ Plan limits per account, Claude and Codex (2026-11-17 / `ui/usage.ts`).
 * ⚠️ Asked only of agents with the `usage` feature (an older one would answer 404 / fail-closed).
 * ⚠️ Shows nothing when no machine has a reading (a profile without a status line has none for Claude).
 * ★★ Each machine is shown as soon as it answers (2026-12-01 / user request): one asleep machine used to hold the whole panel
 *   for up to the relay timeout. A machine still being asked with nothing to show is a "checking" line with a spinner.
 * ★ The last readings (this phone's cache) are shown at once and replaced when fresh ones come. ⚠️ A machine that fails keeps
 *   its last reading (its "as of" time says how old); one without the `usage` feature is dropped.
 */
export function UsagePanel({ transports }: { transports: Transport[] }) {
  /** ★ Readings by `usageCacheKey` (the endpoint and the agent behind it) */
  const [byId, setById] = useState<Record<string, MachineUsage>>(loadCache)
  const [asking, setAsking] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    let alive = true
    let busy = false
    const keys = transports.map((tr) => usageCacheKey(tr.endpoint))
    const save = (key: string, reading: MachineUsage | undefined): void => {
      try {
        localStorage.setItem(USAGE_CACHE_KEY, usageCacheText(localStorage.getItem(USAGE_CACHE_KEY), key, reading, keys))
      } catch {
        // ⚠️ No storage (private mode / full): just not remembered
      }
    }
    // ★ Forget machines no longer on this phone right away (an unlinked machine's account must not linger until another answers)
    try {
      const stored = localStorage.getItem(USAGE_CACHE_KEY)
      if (stored) localStorage.setItem(USAGE_CACHE_KEY, usageCacheText(stored, '', undefined, keys))
    } catch {
      // ⚠️ No storage: nothing to forget
    }
    const settle = (id: string, result: MachineUsage | 'none' | 'failed'): void => {
      if (!alive) return
      setAsking((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      if (result === 'failed') return
      save(id, result === 'none' ? undefined : result)
      setById((prev) => {
        const next = { ...prev }
        if (result === 'none') delete next[id]
        else next[id] = result
        return next
      })
    }
    const read = (): void => {
      // ⚠️ One round at a time, and not while the app is in the background (no reason to wake the agents)
      if (busy || (typeof document !== 'undefined' && document.hidden)) return
      busy = true
      setAsking(new Set(keys))
      void Promise.allSettled(
        transports.map(async (tr) => {
          const id = usageCacheKey(tr.endpoint)
          try {
            const h = await tr.health()
            if (!h.features?.includes('usage')) return settle(id, 'none')
            const res = await tr.usage()
            settle(id, { machine: h.machine, usage: Array.isArray(res.usage) ? res.usage : [] })
          } catch {
            settle(id, 'failed')
          }
        }),
      ).finally(() => {
        busy = false
      })
    }
    read()
    // ★ Kept fresh while the settings screen stays open (codex review: it was read once)
    const timer = setInterval(read, USAGE_REFRESH_MS)
    const onShow = (): void => {
      if (!document.hidden) read()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => {
      alive = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [transports])

  const reading = (tr: Transport): MachineUsage | undefined => byId[usageCacheKey(tr.endpoint)]
  const groups = groupUsage(transports.flatMap((tr) => reading(tr) ?? []))
  // ★ Machines still being asked with nothing to show yet (the slow ones). ⚠️ An empty reading is nothing to show (codex)
  const checking = transports.filter((tr) => asking.has(usageCacheKey(tr.endpoint)) && !reading(tr)?.usage.length)
  if (groups.length === 0 && checking.length === 0) return null
  return (
    <section class="group">
      <h2>
        {t('使用量', 'Usage')}
        {asking.size > 0 && <span class="spin" role="status" aria-label={t('確認中', 'Checking')} />}
      </h2>
      <div class="notice">
        {checking.map((tr) => (
          <div key={`checking:${usageCacheKey(tr.endpoint)}`} class="pushrow usagerow dim">
            <span class="spin" aria-hidden="true" />
            {t(`${tr.endpoint.label} を確認中…`, `Checking ${tr.endpoint.label}…`)}
          </div>
        ))}
        {groups.map((g) => (
          <div key={`${g.tool}:${g.names.join(',')}`} class="pushrow usagerow">
            <span class="grow">
              <strong>{toolName(g.tool)}</strong>
              {/* ★ Who, as `/status` shows it: plan · organization, then the e-mail (text only: Preact escapes it) */}
              {[g.plan ? planLabel(g.tool, g.plan) : undefined, g.org].filter(Boolean).map((x) => ` · ${x}`).join('')}
              <br />
              <span class="dim">{[g.email, ...g.names].filter(Boolean).join(' · ')}</span>
              <br />
              {g.windows.length > 0 ? (
                g.windows.map((w) => (
                  <span key={w.minutes} class={w.usedPercent >= 80 ? 'bad' : undefined}>
                    {windowText(w)}{' '}
                  </span>
                ))
              ) : (
                <span class="dim">{t('リセットされた後はまだ読めていません', 'Not read since the last reset')}</span>
              )}
              <br />
              <span class="dim">{t(`${relativeTime(g.at)}の値`, `as of ${relativeTime(g.at)}`)}</span>
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}
