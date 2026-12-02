// ★ Plan limits on the settings screen (2026-11-17 / agent/src/usage.ts).
//
// Each machine reports its Claude profiles and Codex homes. ⚠️ Limits belong to the **account**: two profiles (even on
// two machines) logged in to one account are one set of numbers ⇒ grouped by `accountKey`, the freshest reading wins.
// ⚠️ Which windows exist depends on the plan (some have no 5-hour window): only what was reported is shown.

import type { ToolUsage, UsageLimit, UsageWindow } from '../../../shared/types.ts'
import { isLimitPercent, limitWindowOf, overLines } from '../../../shared/usageLimit.ts'
import { t } from '../../../shared/i18n.ts'
import { hhmm } from '../time.ts'

export interface UsageGroup {
  tool: ToolUsage['tool']
  /** `machine: profile` of every profile that is this account */
  names: string[]
  plan?: string
  /** Who is logged in (display only) */
  email?: string
  org?: string
  windows: UsageWindow[]
  at: string
  /** ★ Every profile in the group, with the machine it is on (`id` = the machine's `usageCacheKey`): lines are per profile */
  profiles: ProfileRef[]
}

/** ★ One profile on one machine */
export interface ProfileRef {
  /** The machine's `usageCacheKey` (absent = not known, e.g. in tests) */
  id?: string
  machine: string
  tool: ToolUsage['tool']
  account: string
}

/** Merge the machines' readings. A reading without an account is its own group */
export function groupUsage(
  byMachine: ReadonlyArray<{ machine: string; usage: readonly ToolUsage[]; id?: string }>,
  nowMs: number = Date.now(),
): UsageGroup[] {
  const groups = new Map<string, { names: string[]; profiles: ProfileRef[]; best: ToolUsage }>()
  for (const { machine, usage, id } of byMachine) {
    for (const u of usage) {
      // ★ Without a login key, a profile is its own group: by endpoint, so two PCs with one name stay two (codex · agy)
      const key = u.accountKey ? `${u.tool}:${u.accountKey}` : `${u.tool}:${id ?? machine}:${u.account}`
      const name = `${machine}: ${u.account}`
      const ref: ProfileRef = { ...(id !== undefined ? { id } : {}), machine, tool: u.tool, account: u.account }
      const g = groups.get(key)
      if (!g) {
        groups.set(key, { names: [name], profiles: [ref], best: u })
        continue
      }
      if (!g.names.includes(name)) g.names.push(name)
      // ★ A profile is its machine (endpoint) and label: two PCs with one name stay two (codex · agy review)
      if (!g.profiles.some((x) => (x.id ?? x.machine) === (ref.id ?? ref.machine) && x.account === ref.account)) g.profiles.push(ref)
      if (Date.parse(u.at) > Date.parse(g.best.at)) g.best = u
    }
  }
  const out: UsageGroup[] = []
  for (const { names, profiles, best } of groups.values()) {
    out.push({
      tool: best.tool,
      names: names.sort(),
      profiles: profiles.sort((a, b) => `${a.machine}: ${a.account}`.localeCompare(`${b.machine}: ${b.account}`)),
      ...(best.plan ? { plan: best.plan } : {}),
      ...(best.email ? { email: best.email } : {}),
      ...(best.org ? { org: best.org } : {}),
      // ⚠️ A reset that passed while the screen was open is no longer true
      windows: best.windows.filter((w) => Date.parse(w.resetsAt) > nowMs).sort((a, b) => b.minutes - a.minutes),
      at: best.at,
    })
  }
  // Claude, Codex, then agy; within a tool the fullest week first (the one to watch)
  const week = (g: UsageGroup): number => g.windows.find((w) => w.minutes >= 7 * 24 * 60)?.usedPercent ?? -1
  const order = (tool: UsageGroup['tool']): number => (tool === 'claude' ? 0 : tool === 'codex' ? 1 : 2)
  return out.sort((a, b) => (a.tool === b.tool ? week(b) - week(a) : order(a.tool) - order(b.tool)))
}

/**
 * The plan as each tool's `/status` names it. ⚠️ Only names that were seen there (codex-cli 0.169.0 shows `prolite` as
 * "Pro 100"; Claude Code 2.1.326 shows `claude_team` as "Claude Team account"); anything else is shown as the tool sent it.
 */
export function planLabel(tool: UsageGroup['tool'], plan: string): string {
  // agy names its plan in words already (`Google AI Pro`)
  if (tool === 'agy') return plan
  if (tool === 'codex') return plan === 'prolite' ? 'Pro 100' : plan
  const m = /^claude_([a-z0-9]+)$/.exec(plan)
  return m ? m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1) : plan
}

export function windowName(minutes: number): string {
  if (minutes === 10080) return t('週', 'Week')
  if (minutes % 1440 === 0) return t(`${minutes / 1440}日`, `${minutes / 1440}d`)
  if (minutes % 60 === 0) return t(`${minutes / 60}時間`, `${minutes / 60}h`)
  return t(`${minutes}分`, `${minutes}m`)
}

/** The tool's name as the usage list shows it */
export function toolName(tool: UsageGroup['tool']): string {
  return tool === 'claude' ? 'Claude' : tool === 'codex' ? 'Codex' : 'agy'
}

/** When it resets, in local time: the time today, else month/day and time */
export function resetText(iso: string, nowMs: number = Date.now()): string {
  const d = new Date(iso)
  const now = new Date(nowMs)
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  return sameDay ? hhmm(iso) : `${d.getMonth() + 1}/${d.getDate()} ${hhmm(iso)}`
}

export function windowText(w: UsageWindow, nowMs: number = Date.now()): string {
  const pct = Math.round(w.usedPercent)
  return t(`${windowName(w.minutes)} ${pct}%（${resetText(w.resetsAt, nowMs)} リセット）`, `${windowName(w.minutes)} ${pct}% (resets ${resetText(w.resetsAt, nowMs)})`)
}

// ── ★ The last readings, shown at once when the settings screen opens again (2026-12-01 / user request) ─────────
//
// ⚠️ A display convenience on this phone only (no server-side state / CLAUDE.md §2): unreadable or broken = start empty.
// ⚠️ The key stays `tmux-agent.` (browser-side keys / CLAUDE.md §0).

export const USAGE_CACHE_KEY = 'tmux-agent.usage-cache.v1'

export interface MachineUsage {
  machine: string
  usage: ToolUsage[]
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const isStr = (x: unknown): x is string => typeof x === 'string'
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
/** ⚠️ A time that does not parse would make `groupUsage`'s "freshest wins" compare NaN (codex) */
const isTime = (x: unknown): x is string => isStr(x) && Number.isFinite(Date.parse(x))

function isWindow(x: unknown): x is UsageWindow {
  return isObj(x) && isNum(x['minutes']) && isNum(x['usedPercent']) && isTime(x['resetsAt'])
}

function isToolUsage(x: unknown): x is ToolUsage {
  if (!isObj(x)) return false
  if (x['tool'] !== 'claude' && x['tool'] !== 'codex' && x['tool'] !== 'agy') return false
  if (!isStr(x['account']) || !isTime(x['at']) || !Array.isArray(x['windows']) || !x['windows'].every(isWindow)) return false
  return ['accountKey', 'plan', 'email', 'org'].every((k) => x[k] === undefined || isStr(x[k]))
}

/**
 * ★ Which agent a reading belongs to: the endpoint id **and** the agent behind it (its relay key, or its URL). ⚠️ An endpoint
 *   re-paired to another agent must not show the previous agent's account and numbers (codex).
 */
export function usageCacheKey(e: { id: string; url: string; relay?: { agentPublicKey: string } }): string {
  return `${e.id} ${e.relay?.agentPublicKey ?? e.url}`
}

/** ★ Readings by `usageCacheKey`. ⚠️ Anything that is not the right shape is dropped (it is rendered as-is) */
export function readUsageCache(raw: string | null): Record<string, MachineUsage> {
  if (!raw) return {}
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!isObj(v)) return {}
  const out: Record<string, MachineUsage> = {}
  for (const [id, m] of Object.entries(v)) {
    if (isObj(m) && isStr(m['machine']) && Array.isArray(m['usage']) && m['usage'].every(isToolUsage)) {
      out[id] = { machine: m['machine'], usage: m['usage'] }
    }
  }
  return out
}

/**
 * ★ The stored text after one machine's answer: `stored` (read **now**, so another tab's newer readings are not rolled back /
 *   codex) with `key` set or removed, keeping only the machines still on this phone (a removed one's numbers do not linger).
 */
export function usageCacheText(stored: string | null, key: string, reading: MachineUsage | undefined, keys: readonly string[]): string {
  const all = readUsageCache(stored)
  if (reading) all[key] = reading
  else delete all[key]
  const keep: Record<string, MachineUsage> = {}
  for (const k of keys) if (all[k]) keep[k] = all[k]
  return JSON.stringify(keep)
}

// ── ★ Usage limit lines (2026-12-01 / `agent/src/usageLimits.ts`) ─────────────────────────────────────────────
//
// Lines are held by each PC for its own profiles while they are in a team. ⚠️ Only from a live answer (never from this
// phone's cache): a line ends with its team, so a remembered one could show a line that no longer holds.

/** ★ One machine's lines, as its `GET /usage` answered (agents with `usage-limit`) */
export interface MachineLines {
  limits: UsageLimit[]
  drawable: Array<Pick<UsageLimit, 'tool' | 'account'>>
  /** ★ The PC's team-change mark with this answer (sent back with a cap or a clear) */
  mark?: string
}

/** ★ Accept an answer's lines. ⚠️ Anything not the right shape is dropped */
export function machineLines(res: { limits?: unknown; drawable?: unknown; mark?: unknown }): MachineLines {
  const isProfile = (x: unknown): x is Pick<UsageLimit, 'tool' | 'account'> =>
    isObj(x) && (x['tool'] === 'claude' || x['tool'] === 'codex' || x['tool'] === 'agy') && isStr(x['account'])
  const isPct = (x: unknown) => x === undefined || isLimitPercent(x)
  const limits = Array.isArray(res.limits)
    ? res.limits.filter((l): l is UsageLimit => {
        if (!isProfile(l)) return false
        const o = l as Record<string, unknown>
        return isPct(o['week']) && isPct(o['five']) && (o['week'] !== undefined || o['five'] !== undefined)
      })
    : []
  const drawable = Array.isArray(res.drawable) ? res.drawable.filter(isProfile).map((d) => ({ tool: d.tool, account: d.account })) : []
  const mark = typeof res.mark === 'string' && res.mark.length > 0 && res.mark.length <= 64 ? res.mark : undefined
  return { limits, drawable, ...(mark !== undefined ? { mark } : {}) }
}

/** ★ A profile's line on its machine (absent = none) */
export function lineOf(lines: MachineLines | undefined, p: ProfileRef): UsageLimit | undefined {
  return lines?.limits.find((l) => l.tool === p.tool && l.account === p.account)
}

/** ★ Whether a line can be drawn for this profile now (its machine says it is in a team) */
export function canDraw(lines: MachineLines | undefined, p: ProfileRef): boolean {
  return lines?.drawable.some((d) => d.tool === p.tool && d.account === p.account) ?? false
}

/**
 * ★ One window of a group against the lines of its profiles: the lines to mark on the bar, and whether it is over one.
 *   Without any line, the old warning stays (80 %).
 */
export function windowLines(w: UsageWindow, lines: ReadonlyArray<UsageLimit | undefined>): { marks: number[]; over: boolean } {
  const kind = limitWindowOf(w.minutes)
  const marks = kind ? [...new Set(lines.flatMap((l) => (l?.[kind] !== undefined ? [l[kind]!] : [])))].sort((a, b) => a - b) : []
  if (marks.length === 0) return { marks, over: w.usedPercent >= 80 }
  return { marks, over: lines.some((l) => overLines([w], l).length > 0) }
}

/** ★ A profile's cap in words (`週 80% · 5時間 60%`), or `undefined` */
export function lineText(l: UsageLimit | undefined): string | undefined {
  if (!l) return undefined
  const parts = [l.week !== undefined ? `${windowName(10080)} ${l.week}%` : undefined, l.five !== undefined ? `${windowName(300)} ${l.five}%` : undefined]
  return parts.filter(Boolean).join(' · ') || undefined
}

/** ★ The choices for a line (a select is easier than typing on a phone) */
export const LINE_CHOICES: readonly number[] = [10, 20, 30, 40, 50, 60, 70, 75, 80, 85, 90, 95, 100]
