// ★★ The usage limit line decision, shared by the agent (a lead's note) and the phone (the bar's colour) — one copy
// (2026-12-01 / `agent/src/usageLimits.ts` keeps the lines).

import type { UsageLimit, UsageLimitWindow, UsageWindow } from './types.ts'

/** ★ Which window a line is for: the two every tool reports (Claude / Codex / agy name them differently) */
export function limitWindowOf(minutes: number): UsageLimitWindow | undefined {
  if (minutes === 7 * 24 * 60) return 'week'
  if (minutes === 5 * 60) return 'five'
  return undefined
}

/** ★ A line's percent: a whole number 1–100. ⚠️ Anything else is refused, never rounded or clamped */
export function isLimitPercent(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 100
}

/** ★ A window at or over its line */
export interface OverLine {
  window: UsageLimitWindow
  usedPercent: number
  line: number
}

/**
 * ★★ Which of a reading's windows are at or over the profile's lines (at the line counts as reached). ⚠️ Compared as
 * the **shown** (rounded) percent: "80%" on screen against an 80% line is over everywhere — the phone, `nyan team
 * status` and the lead's note agree (codex · agy review: 79.6 was "over" in one and not in another).
 */
export function overLines(windows: readonly UsageWindow[], limit: Partial<UsageLimit> | undefined): OverLine[] {
  if (!limit) return []
  const out: OverLine[] = []
  for (const w of windows) {
    const kind = limitWindowOf(w.minutes)
    if (!kind) continue
    const line = limit[kind]
    if (line === undefined) continue
    if (Math.round(w.usedPercent) >= line) out.push({ window: kind, usedPercent: w.usedPercent, line })
  }
  return out
}
