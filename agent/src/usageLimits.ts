// ★★ Usage limit lines, per profile, while it is in a team (2026-12-01 / user decisions / docs/TEAM.md §13).
//
// The person draws a line on the phone's usage list ("week 80 %", "5 hours 60 %") for one profile: a Claude profile
// (`.claude-r`), a Codex home (`.codex`) or agy. The line is held by the PC that has the profile, so that the phone and
// the team's lead see the same line, and so that it holds while the phone is closed.
//
// What a line does: nothing by itself. It is a reference: the phone shows the bar against it, and nyan tells a team's
// lead when a member's profile (or its own) is over its line. **The lead decides** what to do (hand the work to another
// member quietly, or stop). Nothing is interrupted mechanically (user decision).
//
// ★★ Only while the profile is in a team on this PC (as its lead or a member / user decision): alone, a line would only
//    colour a bar, and a line that outlives its team would be applied silently to a later team ("why does the lead avoid
//    this member?"). ⇒ A line is drawn only for a profile in a live team, and it is dropped **the moment the profile is
//    in no team on this PC** (`onTeamsShrunk`, at once — never on a later lookup: a lazy check let a line come back when
//    the profile rejoined before anyone looked / codex · agy review). While the profile stays in some team without a gap
//    (another team made before the first ended), the line goes on: one line per profile.
// ★★ Memory only (user decision): a restart of the agent ends every team, so a file would only keep lines with nothing to
//    apply them to. ⇒ No state file, no exception to CLAUDE.md §2.
// ⚠️ A profile is named by its label (`.codex`, `.claude-r`). Two watched homes or profiles with one label on a PC cannot
//    be told apart ⇒ no line is drawn for such a label (`routes/usage.ts` / codex · agy review).

import { randomBytes } from 'node:crypto'
import { t } from '../../shared/i18n.ts'
import type { ToolUsage, UsageLimit } from '../../shared/types.ts'
import { allTeams, onTeamsShrunk, type Team } from './team.ts'

type Tool = ToolUsage['tool']

/** ★ The teams on this PC that hold this profile (as a local lead or a local member). Injected in tests */
export type TeamsOfProfile = (tool: Tool, account: string) => readonly object[]

export const teamsOfProfile: TeamsOfProfile = (tool, account) =>
  allTeams().filter((team: Team) => {
    const lead = team.leader
    // ⚠️ A lead on another PC is not a profile of this PC (its own PC holds that line)
    const leads = lead.tool !== 'peer' && (lead.tool ?? 'claude') === tool && lead.account === account
    return leads || team.members.some((m) => m.tool === tool && m.account === account)
  })

const held = new Map<string, UsageLimit>()
let teamsOf: TeamsOfProfile = teamsOfProfile

const keyOf = (tool: string, account: string) => `${tool}\0${account}`

/**
 * ★ How many times a team ended or lost a member: a line asked for before a change and drawn after it is refused
 *   (`setUsageLimit`'s `since` / codex r2–r3: a team that ended, or a profile that left and came back to the same team,
 *   while the route read the usage got a line nobody drew for it). Asking again is all it costs.
 */
let shrinks = 0
/** ★ This agent run (a restart starts the count again: a mark from before it must never match / codex · agy r3) */
const RUN = randomBytes(6).toString('hex')

/** ★ Drop the lines of profiles in no team now (called whenever a team ends or loses a member) */
export function pruneUsageLimits(): void {
  shrinks++
  for (const [k, l] of held) if (teamsOf(l.tool, l.account).length === 0) held.delete(k)
}
onTeamsShrunk(pruneUsageLimits)

/** ★ The mark to pass to `setUsageLimit` as `since`: this run and its count of team changes */
export function limitMark(): string {
  return `${RUN}.${shrinks}`
}

function current(tool: Tool, account: string): UsageLimit | undefined {
  return held.get(keyOf(tool, account))
}

/** Every line that holds now (`GET /usage`) */
export function usageLimits(): UsageLimit[] {
  return [...held.values()]
}

/** The line of one profile (absent = none) */
export function usageLimitFor(tool: Tool, account: string): UsageLimit | undefined {
  return current(tool, account)
}

/** ★ Whether a line can be drawn for this profile now (it is in a team on this PC) */
export function mayDrawLimit(tool: Tool, account: string): boolean {
  return teamsOf(tool, account).length > 0
}

export type SetLimitResult = { ok: true; limit?: UsageLimit } | { ok: false; reason: 'not-in-team' | 'changed' }

/**
 * ★ Set (or clear) one profile's lines: the whole entry is replaced (`week` / `five` absent = no line for that window;
 * both absent = the line is removed). ⚠️ Refused for a profile in no team (clearing is always allowed).
 */
export function setUsageLimit(
  tool: Tool,
  account: string,
  lines: { week?: number; five?: number },
  /**
   * ★ `limitMark()` when the phone read what it edits: refused if a team ended or lost a member since — for a clear
   *   too (codex r3: a stale phone's Clear removed the cap another phone had set for the new team)
   */
  since?: string,
  /**
   * ★ The cap the phone showed (`null` = none): refused if the cap is not that one now (codex r5: a stale phone's Clear
   *   removed the cap another phone had just changed on the same team). Absent (an older phone) = not checked
   */
  expect?: { week?: number; five?: number } | null,
): SetLimitResult {
  const k = keyOf(tool, account)
  if (since !== undefined && since !== limitMark()) return { ok: false, reason: 'changed' }
  if (expect !== undefined) {
    const now = held.get(k)
    const same = expect === null ? now === undefined : now !== undefined && now.week === expect.week && now.five === expect.five
    if (!same) return { ok: false, reason: 'changed' }
  }
  if (lines.week === undefined && lines.five === undefined) {
    held.delete(k)
    return { ok: true }
  }
  if (teamsOf(tool, account).length === 0) return { ok: false, reason: 'not-in-team' }
  const limit: UsageLimit = { tool, account, ...(lines.week !== undefined ? { week: lines.week } : {}), ...(lines.five !== undefined ? { five: lines.five } : {}) }
  held.set(k, limit)
  return { ok: true, limit }
}

/** The refusal shown on the phone */
export function notInTeamText(): string {
  return t('使う上限は、チームに入っているプロファイルにだけ設定できます。', 'A cap can be set only for a profile in a team.')
}

/** The refusal when a team or the cap changed since the phone read it */
export function teamChangedText(): string {
  return t('いま使う上限かチームが変わりました。表示を確かめて、もう一度操作してください。', 'The cap or a team changed just now. Check what is shown and try once more.')
}

/** Back to nothing (tests). `teams` replaces where the teams come from */
export function resetUsageLimits(teams: TeamsOfProfile = teamsOfProfile): void {
  held.clear()
  teamsOf = teams
}
