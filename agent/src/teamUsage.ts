// ★★ Usage limit lines in what a team's lead reads (2026-12-01 / user decision / docs/TEAM.md §13).
//
// A line (`usageLimits.ts`) is a reference the person drew on the phone. The lead learns of it where it decides what to
// give next: a member's report. One line is added when the member's profile is over its line, and one when the lead's
// own profile is. **Nothing is stopped here** — the line says what the person decided in advance (2026-12-02 / user):
// a member at its cap stops at a good point and hands over to a member on another profile; a lead at its cap has every
// member stop at a good point and hand over, then stops itself (the team stays). The lead picks who and when.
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
    `（nyan: ${member.name} のプロファイル ${toolLabel(member.tool)}・${member.account} は ${overText(over)} で、人が決めた使う上限に達しています。${member.name} には新しい仕事を渡さないでください。まだ仕事を持っていて、まだ伝えていなければ、きりのよいところで止まって引き継ぎ（済んだこと・残り・触っているファイル・確かめ方）を報告するよう1回だけ伝えてください。あなた（リーダー）のプロファイルが上限に達していなければ、受け取った引き継ぎをもとに指示を書いて、上限に達していない別のプロファイルのメンバーに渡し（誰に渡すかは、あなたが判断してください）、ユーザーに1行で伝えてください。達していれば、誰にも渡さずスキル §3a の5に従ってください（スキル §3a）。）`,
    `(nyan: ${member.name}'s profile ${toolLabel(member.tool)} · ${member.account} is at ${overText(over)}, at or over the cap the human set. Give ${member.name} no new work. If it still holds work and you have not yet, tell it once to stop at a good point and report a handover (what is done, what is left, the files it touches, how to check it). If your own profile as the lead is not at its cap, write a brief from that handover for a member on another profile under its cap (which member is your call) and tell the user in one line; if it is, give it to no one and follow skill §3a step 5 (skill §3a).)`,
  )
}

/** ★ The line about the lead's own profile over its line (or `undefined`) */
export function leadOverText(tool: ToolUsage['tool'], account: string, over: readonly OverLine[]): string | undefined {
  if (over.length === 0) return undefined
  return t(
    `（nyan: あなた（リーダー）のプロファイル ${toolLabel(tool)}・${account} は ${overText(over)} で、人が決めた使う上限に達しています。これはメンバーの行より優先です。誰にも新しい仕事も引き継ぎも渡さないでください。まだ伝えていなければ、働いているか仕事を持っているメンバー全員にきりのよいところで止まって引き継ぎを報告するよう1回だけ伝えてください。全員が報告したか、抜けたか、報告できないと分かったら、まとめをユーザーに渡してあなたも止まってください。チームは解散しません（スキル §3a の5）。）`,
    `(nyan: your own profile as the lead, ${toolLabel(tool)} · ${account}, is at ${overText(over)}, at or over the cap the human set. This comes before any member line. Give no one new work or handover. If you have not yet, tell every member that is working or holds work once to stop at a good point and report a handover. When each has reported, left or cannot report, give the user one summary and stop too. Do not disband the team (skill §3a step 5).)`,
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
