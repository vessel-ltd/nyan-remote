import { useEffect, useRef, useState } from 'preact/hooks'
import { t } from '../../../shared/i18n.ts'
import type { Transport } from '../transport/index.ts'
import { relativeTime } from './SessionList.tsx'
import { limitWindowOf } from '../../../shared/usageLimit.ts'
import {
  canDraw,
  groupUsage,
  LINE_CHOICES,
  lineOf,
  lineText,
  machineLines,
  planLabel,
  readUsageCache,
  toolName,
  USAGE_CACHE_KEY,
  usageCacheKey,
  usageCacheText,
  windowLines,
  windowName,
  windowText,
  type MachineLines,
  type MachineUsage,
  type ProfileRef,
} from './usage.ts'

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
 * ★★ Usage caps (2026-12-01 / user decision; "lines" in the code): a bar per window with a tick at each profile's cap. A cap
 *   is set per profile, only while the profile is in a team on its PC; the PC holds it until the team ends.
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
  /** ★ Each machine's usage limit lines, from live answers only (`MachineLines`) */
  const [linesById, setLinesById] = useState<Record<string, MachineLines>>({})
  /** ★ The profile whose lines are being edited (`editKey`), and the draft */
  const [editing, setEditing] = useState<{ key: string; week: string; five: string; from: string; mark?: string } | undefined>()
  const [saving, setSaving] = useState(false)
  const [lineError, setLineError] = useState<{ key: string; text: string } | undefined>()
  /**
   * ★ A save's mark per machine: an answer asked before the latest save must not put the old lines back (codex · agy
   *   review: a slow refresh landed after a save and showed the previous line for a minute)
   */
  const saves = useRef(new Map<string, number>())
  /** ★ The panel is still shown (a save's late answer must not write into a closed panel) */
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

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
    /** ★ A read asked while one runs: done right after it (codex · agy r4: a refused save's read was dropped) */
    let wanted = false
    const read = (): void => {
      if (!alive) return
      // ⚠️ One round at a time, and not while the app is in the background (no reason to wake the agents)
      if (typeof document !== 'undefined' && document.hidden) return
      if (busy) {
        wanted = true
        return
      }
      wanted = false
      busy = true
      setAsking(new Set(keys))
      void Promise.allSettled(
        transports.map(async (tr) => {
          const id = usageCacheKey(tr.endpoint)
          const mark = saves.current.get(id) ?? 0
          try {
            const h = await tr.health()
            if (!h.features?.includes('usage')) return settle(id, 'none')
            const res = await tr.usage()
            const lines = h.features?.includes('usage-limit') ? machineLines(res) : undefined
            if (alive && (saves.current.get(id) ?? 0) === mark) {
              setLinesById((prev) => {
                const next = { ...prev }
                if (lines) next[id] = lines
                else delete next[id]
                return next
              })
            }
            settle(id, { machine: h.machine, usage: Array.isArray(res.usage) ? res.usage : [] })
          } catch {
            // ★ Lines only from a live answer: a machine that did not answer shows none (it may have restarted and
            //   ended its teams / codex · agy review)
            if (alive && (saves.current.get(id) ?? 0) === mark) {
              setLinesById((prev) => {
                if (!prev[id]) return prev
                const next = { ...prev }
                delete next[id]
                return next
              })
            }
            settle(id, 'failed')
          }
        }),
      ).finally(() => {
        busy = false
        if (wanted && alive) read()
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
  const groups = groupUsage(
    transports.flatMap((tr) => {
      const r = reading(tr)
      return r ? [{ ...r, id: usageCacheKey(tr.endpoint) }] : []
    }),
  )
  const linesOf = (p: ProfileRef): MachineLines | undefined => (p.id ? linesById[p.id] : undefined)
  const editKey = (p: ProfileRef): string => `${p.id ?? ''}\0${p.tool}\0${p.account}`
  // ⚠️ A draft opened on a line that changed is thrown away, not only hidden (codex r6: hidden, it came back when the same
  //    text was drawn again later, and could overwrite the newer line)
  //    And a draft whose row is no longer shown is thrown away too (codex · agy: left a team with an open draft, it came
  //    back on joining another team)
  //    And a cap that cannot be set now (codex: a second profile with the same name appeared) closes it.
  const shown = (p: ProfileRef): boolean => Boolean(linesOf(p)) && (canDraw(linesOf(p), p) || Boolean(lineOf(linesOf(p), p)))
  const stale =
    editing !== undefined &&
    !groups.some((g) =>
      g.profiles.some(
        (p) =>
          editKey(p) === editing.key &&
          shown(p) &&
          canDraw(linesOf(p), p) &&
          (lineText(lineOf(linesOf(p), p)) ?? '') === editing.from &&
          // ★ A team changed on that PC since the draft was opened: the draft is for a team that is gone (codex · agy r3)
          linesOf(p)?.mark === editing.mark,
      ),
    )
  useEffect(() => {
    if (stale) setEditing(undefined)
  }, [stale])
  // ⚠️ An error shown for a row that is gone now goes with it (agy: it came back on the row after rejoining a team)
  const errorGone = lineError !== undefined && !groups.some((g) => g.profiles.some((p) => editKey(p) === lineError.key && shown(p)))
  useEffect(() => {
    if (errorGone) setLineError(undefined)
  }, [errorGone])
  const saveLines = async (p: ProfileRef, week: number | null, five: number | null, since?: string): Promise<void> => {
    const tr = transports.find((x) => usageCacheKey(x.endpoint) === p.id)
    if (!tr || !p.id) return
    const key = editKey(p)
    const id = p.id
    // ★ The machine's lines as known now: a refresh failing while this save is on its way must not hide the result
    //   (codex · agy r3). And a refresh asked before or during the save must not put old lines back (the mark moves
    //   at both ends)
    const known = linesById[id]
    // ★ The cap shown now: the PC refuses if it is not that one any more (another phone changed it / codex r5)
    const shownCap = lineOf(known, p)
    const expect = known ? (shownCap ? { ...(shownCap.week !== undefined ? { week: shownCap.week } : {}), ...(shownCap.five !== undefined ? { five: shownCap.five } : {}) } : null) : undefined
    const bump = (): void => void saves.current.set(id, (saves.current.get(id) ?? 0) + 1)
    bump()
    setSaving(true)
    setLineError(undefined)
    try {
      const res = await tr.setUsageLimit(p.tool, p.account, week, five, since, expect)
      bump()
      const limits = machineLines({ limits: res.limits }).limits
      setLinesById((prev) => {
        const base = prev[id] ?? known
        return { ...prev, [id]: { drawable: base?.drawable ?? [], limits, ...(base?.mark !== undefined ? { mark: base.mark } : {}) } }
      })
      // ⚠️ Only this profile's editor closes (another may have been opened meanwhile)
      setEditing((cur) => (cur?.key === key ? undefined : cur))
    } catch (err) {
      setLineError({ key, text: err instanceof Error ? err.message : String(err) })
      // ★ Read this machine again before the buttons come back (codex · agy r3–r5: a refused draft kept its old mark,
      //   and a read queued behind a slow PC let the retry go out with it again)
      bump()
      try {
        // (not when the panel was closed meanwhile: no reason to wake the PC)
        if (!aliveRef.current) return
        const fresh = machineLines(await tr.usage())
        bump()
        if (aliveRef.current) setLinesById((prev) => ({ ...prev, [id]: fresh }))
      } catch {
        // ⚠️ Not read: the regular refresh will (the buttons come back; a retry may be refused again)
      }
    } finally {
      setSaving(false)
    }
  }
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
          <div key={`${g.tool}:${g.profiles.map((p) => `${p.id ?? p.machine}:${p.account}`).join(',')}`} class="pushrow usagerow">
            <span class="grow">
              <strong>{toolName(g.tool)}</strong>
              {/* ★ Who, as `/status` shows it: plan · organization, then the e-mail (text only: Preact escapes it) */}
              {[g.plan ? planLabel(g.tool, g.plan) : undefined, g.org].filter(Boolean).map((x) => ` · ${x}`).join('')}
              <br />
              <span class="dim">{[g.email, ...g.names].filter(Boolean).join(' · ')}</span>
              <br />
              {g.windows.length > 0 ? (
                g.windows.map((w) => {
                  const { marks, over } = windowLines(w, g.profiles.map((p) => lineOf(linesOf(p), p)))
                  return (
                    <span key={w.minutes} class="usagewin">
                      {/* ★ The bar, with a tick at each profile's line (user decision: the meter is the reference) */}
                      <span class={over ? 'ubar over' : 'ubar'} aria-hidden="true">
                        <span class="ufill" style={{ width: `${Math.min(100, Math.max(0, w.usedPercent))}%` }} />
                        {marks.map((m) => (
                          <span key={m} class="utick" style={{ left: `${m}%` }} />
                        ))}
                      </span>
                      <span class={over ? 'bad' : undefined}>{windowText(w)}</span>
                    </span>
                  )
                })
              ) : (
                <span class="dim">{t('リセットされた後はまだ読めていません', 'Not read since the last reset')}</span>
              )}
              {/* (the bars are blocks: a line break after them would leave an empty line) */}
              {g.windows.length > 0 ? null : <br />}
              <span class="dim">{t(`${relativeTime(g.at)}の値`, `as of ${relativeTime(g.at)}`)}</span>
              {/* ★ Caps, per profile (shown only where the machine knows caps / `usage-limit`). ★ A profile that cannot
                  have one now (in no team) and has none gets no row: one quiet line under the list instead (2026-12-01 / user:
                  three greyed rows per login made the list busy) */}
              {g.profiles
                .filter(shown)
                .map((p) => {
                  const key = editKey(p)
                  const line = lineOf(linesOf(p), p)
                  const drawable = canDraw(linesOf(p), p)
                  // ⚠️ An editor opened on another cap is not this one: closed when the PC's cap changed under it (codex r5:
                  //    after the team changed, saving an open draft wrote the previous team's cap back)
                  const open = editing?.key === key && editing.from === (lineText(line) ?? '') && drawable && linesOf(p)?.mark === editing.mark
                  return (
                    <span key={key} class="usageline">
                      <br />
                      {/* ★ The buttons come first so "Set a cap" stays put when a cap is added (codex) */}
                      {g.profiles.length > 1 ? <span class="dim">{`${p.machine}: ${p.account} — `}</span> : null}
                      {/* ★ One button, the same name and place with or without a cap (user decision); "Clear" only with one */}
                      {open ? null : (
                        <>
                          <button
                            type="button"
                            class="plain tiny"
                            disabled={saving || !drawable}
                            title={drawable ? undefined : t('いまは設定できません（チームに入っていないか、同じ名前のプロファイルがこの PC に2つあります）', 'Cannot be set now (not in a team, or two profiles on this PC have this name)')}
                            onClick={() => {
                              setLineError(undefined)
                              setEditing({
                                key,
                                week: line?.week !== undefined ? String(line.week) : '',
                                five: line?.five !== undefined ? String(line.five) : '',
                                from: lineText(line) ?? '',
                                ...(linesOf(p)?.mark !== undefined ? { mark: linesOf(p)!.mark } : {}),
                              })
                            }}
                          >
                            {t('上限設定', 'Set a cap')}
                          </button>
                          {line ? (
                            <>
                              {' '}
                              <button type="button" class="plain tiny" disabled={saving} onClick={() => void saveLines(p, null, null, linesOf(p)?.mark)}>
                                {t('解除', 'Clear')}
                              </button>
                            </>
                          ) : null}{' '}
                        </>
                      )}
                      <span class="dim">
                        {t('使う上限: ', 'Cap: ')}
                        {lineText(line) ?? t('なし', 'none')}
                      </span>{' '}
                      {open ? (
                        <span class="lineedit">
                          {/* ★ Only the windows this login has (a plan without a 5-hour window shows no 5-hour choice) */}
                          {(['week', 'five'] as const)
                            .filter((kind) => g.windows.length === 0 || g.windows.some((w) => limitWindowOf(w.minutes) === kind) || line?.[kind] !== undefined)
                            .map((kind) => (
                            <label key={kind}>
                              {windowName(kind === 'week' ? 10080 : 300)}{' '}
                              <select
                                value={editing[kind]}
                                disabled={saving}
                                onChange={(e) => setEditing({ ...editing, [kind]: (e.target as HTMLSelectElement).value })}
                              >
                                <option value="">{t('なし', 'none')}</option>
                                {[...new Set([...LINE_CHOICES, ...(editing[kind] ? [Number(editing[kind])] : [])])]
                                  .sort((a, b) => a - b)
                                  .map((n) => (
                                    <option key={n} value={String(n)}>
                                      {n}%
                                    </option>
                                  ))}
                              </select>{' '}
                            </label>
                          ))}
                          <button
                            type="button"
                            class="plain tiny"
                            disabled={saving || (!drawable && (editing.week !== '' || editing.five !== ''))}
                            onClick={() => void saveLines(p, editing.week ? Number(editing.week) : null, editing.five ? Number(editing.five) : null, editing.mark)}
                          >
                            {t('保存', 'Save')}
                          </button>
                          <button type="button" class="plain tiny" disabled={saving} onClick={() => setEditing(undefined)}>
                            {t('やめる', 'Cancel')}
                          </button>
                        </span>
                      ) : null}
                      {lineError?.key === key ? <span class="bad small"> {lineError.text}</span> : null}
                    </span>
                  )
                })}
            </span>
          </div>
        ))}
        {/* ★ Once, as the last row of the card (2026-12-02: one per login repeated the same sentence four times with no
            team; under the card it lost the card's quiet colour and size) */}
        {groups.some((g) => g.profiles.some((p) => linesOf(p) && !canDraw(linesOf(p), p) && !lineOf(linesOf(p), p))) ? (
          <div class="pushrow usagerow">
            {t(
              '使う上限は、チームに入っているプロファイルにだけ設定できます（同じ名前のプロファイルが PC に2つあるものは除く）',
              'A cap can be set only for a profile in a team (not when two profiles on its PC share its name)',
            )}
          </div>
        ) : null}
      </div>
    </section>
  )
}
