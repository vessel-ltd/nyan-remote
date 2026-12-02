// ★★ Usage limit lines in what a team's lead reads (2026-12-01 / user decision / docs/TEAM.md §13).
//
// A line (`usageLimits.ts`) is a reference the person drew on the phone. The lead learns of it where it decides what to
// give next: a member's report. One line is added when the member's profile is over its line, and one when the lead's
// own profile is. **Nothing is decided here** — the lead hands the work to another member, or stops, as it judges.
// ★ No model, no polling: the reading is taken when a report goes out (a lead has no timer, and looking would cost it).
// ⚠️ Never throws into the report (a reading that fails only leaves the line out).

import { t } from '../../shared/i18n.ts'
import type { ToolUsage } from '../../shared/types.ts'
import { overLines, type OverLine } from '../../shared/usageLimit.ts'
import type { Team, TeamMember } from './team.ts'
import { usageLimitFor } from './usageLimits.ts'
import { limitsOf, withoutSharedLabels } from './routes/team.ts'
import { codexLabelShared } from './codex/run.ts'
import { oneProfile } from './routes/usage.ts'

export interface TeamUsageDeps {
  /** This PC's readings now, for these tools only (`usageRows`) */
  readings(tools: ReadonlySet<ToolUsage['tool']>): Promise<readonly ToolUsage[]>
}

function overText(over: readonly OverLine[]): string {
  return over
    .map((o) =>
      o.window === 'week'
        ? t(`週 ${Math.round(o.usedPercent)}%（使う上限 ${o.line}%）`, `week ${Math.round(o.usedPercent)}% (cap ${o.line}%)`)
        : t(`5時間 ${Math.round(o.usedPercent)}%（使う上限 ${o.line}%）`, `5 hours ${Math.round(o.usedPercent)}% (cap ${o.line}%)`),
    )
    .join(t('・', ', '))
}

const toolLabel = (tool: ToolUsage['tool']): string => (tool === 'claude' ? 'Claude' : tool === 'codex' ? 'Codex' : 'agy')

/**
 * ★ A profile's windows over its line, read the way `nyan team status` reads them (`limitsOf`: one profile per label,
 * the freshest reading of a login shared by two profiles — codex · agy review: a sibling profile's newer reading was
 * missed). Nothing when the label names two profiles here.
 */
function overOf(rows: readonly ToolUsage[], tool: ToolUsage['tool'], account: string): OverLine[] {
  const limit = usageLimitFor(tool, account)
  if (!limit || !oneProfile(rows, tool, account)) return []
  // ⚠️ The same readings as `nyan team status` (homes sharing a label left out before the freshest is chosen / codex r2)
  const read = limitsOf(withoutSharedLabels({ usage: [...rows] }, codexLabelShared), tool, account)
  return read ? overLines(read.windows, limit) : []
}

/** ★ The line about a member over its line (or `undefined`) */
export function memberOverText(member: Pick<TeamMember, 'name' | 'tool' | 'account'>, over: readonly OverLine[]): string | undefined {
  if (over.length === 0) return undefined
  return t(
    `（nyan: ${member.name} のプロファイル ${toolLabel(member.tool)}・${member.account} は ${overText(over)} で、人が決めた使う上限に達しています。次の仕事を別のメンバーに渡すかは、あなたが判断してください）`,
    `(nyan: ${member.name}'s profile ${toolLabel(member.tool)} · ${member.account} is at ${overText(over)}, at or over the cap the human set. Whether to give its next work to another member is your call.)`,
  )
}

/** ★ The line about the lead's own profile over its line (or `undefined`) */
export function leadOverText(tool: ToolUsage['tool'], account: string, over: readonly OverLine[]): string | undefined {
  if (over.length === 0) return undefined
  return t(
    `（nyan: あなた（リーダー）のプロファイル ${toolLabel(tool)}・${account} は ${overText(over)} で、人が決めた使う上限に達しています。区切りのよいところで止まるかは、あなたが判断してください）`,
    `(nyan: your own profile as the lead, ${toolLabel(tool)} · ${account}, is at ${overText(over)}, at or over the cap the human set. Whether to stop at a good point is your call.)`,
  )
}

/**
 * ★ The lines to add to a notice for the lead: about `member` (a member on this PC) and about the lead (when the lead is
 * on this PC). Empty when no line holds on this PC (no reading is taken then).
 */
export async function usageNotes(team: Team, member: TeamMember | undefined, deps: TeamUsageDeps): Promise<string[]> {
  try {
    const lead = team.leader
    const leadTool = lead.tool === 'peer' ? undefined : (lead.tool ?? 'claude')
    // ★ Read only when the member or the lead has a line (no line ⇒ no reading, no delay for the report)
    const tools = new Set<ToolUsage['tool']>()
    if (member && usageLimitFor(member.tool, member.account)) tools.add(member.tool)
    if (leadTool && usageLimitFor(leadTool, lead.account)) tools.add(leadTool)
    if (tools.size === 0) return []
    const rows = await deps.readings(tools)
    const out: string[] = []
    if (member && tools.has(member.tool)) {
      const m = memberOverText(member, overOf(rows, member.tool, member.account))
      if (m) out.push(m)
    }
    if (leadTool && tools.has(leadTool)) {
      const l = leadOverText(leadTool, lead.account, overOf(rows, leadTool, lead.account))
      if (l) out.push(l)
    }
    return out
  } catch (err) {
    console.log(`[team] usage lines not read: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}
