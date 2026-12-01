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

/** ★ Drop the lines of profiles in no team now (called whenever a team ends or loses a member) */
export function pruneUsageLimits(): void {
  shrinks++
  for (const [k, l] of held) if (teamsOf(l.tool, l.account).length === 0) held.delete(k)
}
onTeamsShrunk(pruneUsageLimits)

/** ★ The mark to pass to `setUsageLimit` as `since` (taken when the phone's request comes) */
export function limitMark(): number {
  return shrinks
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
  /** ★ `limitMark()` when the phone's request came: refused if a team ended or lost a member since */
  since?: number,
): SetLimitResult {
  const k = keyOf(tool, account)
  if (lines.week === undefined && lines.five === undefined) {
    held.delete(k)
    return { ok: true }
  }
  if (since !== undefined && since !== shrinks) return { ok: false, reason: 'changed' }
  if (teamsOf(tool, account).length === 0) return { ok: false, reason: 'not-in-team' }
  const limit: UsageLimit = { tool, account, ...(lines.week !== undefined ? { week: lines.week } : {}), ...(lines.five !== undefined ? { five: lines.five } : {}) }
  held.set(k, limit)
  return { ok: true, limit }
}

/** The refusal shown on the phone */
export function notInTeamText(): string {
  return t('線はチームに入っているプロファイルにだけ引けます。', 'A line can be drawn only for a profile in a team.')
}

/** The refusal when a team changed while the line was being drawn */
export function teamChangedText(): string {
  return t('いまチームが変わりました。もう一度引いてください。', 'A team changed just now. Draw the line again.')
}

/** Back to nothing (tests). `teams` replaces where the teams come from */
export function resetUsageLimits(teams: TeamsOfProfile = teamsOfProfile): void {
  held.clear()
  teamsOf = teams
}
