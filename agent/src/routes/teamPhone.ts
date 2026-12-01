// ★★ The phone's team controls (2026-11-29 / docs/TEAM.md §11 / user decision): the lead's team can be disbanded, and a
//    member can be taken out of its team — what the PC can do too (no phone-only action). Made from the phone; the team is
//    made on the PC (the phone sends the lead session a request to run /nyan-team — an ordinary message).
// ⚠️ Over the usual HTTP routes (a registered device, or the tailnet): `serve.ts` authenticates them like every other
//    session route. Never on the team socket (that one is the sessions' own). ⚠️ POST only (a link must not end a team).
// ⚠️ Each names a **session** (the row the user acted on), never a team id the screen made up: the agent finds the team.

import { t } from '../../../shared/i18n.ts'
import { actorOf } from '../auth.ts'
import { broadcast } from '../events.ts'
import { HttpError, readJsonBody, type Ctx } from '../router.ts'
import type { Team } from '../team.ts'
import { membershipOf, peerLed, removeMember, teamLeadBySession } from '../team.ts'
import { endTeam, keepLeadReports, tellLeader } from '../teamHooks.ts'
import { leaveHosted, wordsTaken } from '../teamPeerFlow.ts'

function sessionOf(ctx: Ctx): string {
  const id = ctx.params.id
  if (!id) throw new HttpError(400, t('セッションを指定してください', 'Name a session.'))
  return id
}

/**
 * ★ The team the screen showed must still be the one (codex review: a dialog left open over a team that ended and a new
 *   one made with the same session acted on the new one). Absent (an older screen) ⇒ not checked.
 */
async function shownTeam(ctx: Ctx): Promise<string> {
  const body = await readJsonBody<{ team?: unknown }>(ctx.req)
  // ⚠️ Required: an action without the team it was pressed on is not done (codex review)
  if (typeof body.team !== 'string' || body.team === '') throw new HttpError(400, t('チームを指定してください', 'Name the team.'))
  return body.team
}

/** ⚠️ Read before the team is looked up: from there to the change, nothing is awaited (codex review) */
function sameTeam(shown: string, team: Team): void {
  if (shown !== team.id) {
    throw new HttpError(409, t('チームが替わりました。画面を開き直してください', 'The team has changed. Open the screen again.'))
  }
}

function changed(): void {
  broadcast({ type: 'sessions-changed', at: new Date().toISOString() })
}

/** ★ `POST /sessions/:id/team/disband`: the team this session leads ends (its lead is told) */
export async function phoneTeamDisband(ctx: Ctx): Promise<unknown> {
  const shown = await shownTeam(ctx)
  const team = teamLeadBySession(sessionOf(ctx))
  if (!team) throw new HttpError(404, t('このセッションが率いるチームはありません', 'This session leads no team.'))
  sameTeam(shown, team)
  endTeam(team, `disbanded from the phone by=${actorOf(ctx.identity)}`)
  changed()
  // ★ Members on other PCs: "disbanded" once their PCs took it (no approval forwarded before lands after / codex review)
  const peersTold = await wordsTaken(team.id)
  // ★ Said back whether the lead heard (a Codex or agy lead: queued for its next idle moment)
  const told = await tellLeader(team, t('[nyan-team] チームは人の操作（スマホ）で解散されました', '[nyan-team] The team was disbanded by the human (from the phone).'), undefined, { final: true })
  // ★ Kept apart (codex review): "the lead was not told" is not "another PC has not confirmed" — the latter means its
  //   members' approvals are the person's to answer until that PC drops them
  return { ok: true, told, ...(peersTold ? {} : { peersUnconfirmed: true }) }
}

/** ★ `POST /sessions/:id/team/leave`: this member leaves its team (the lead is told; the last one ends the team) */
export async function phoneTeamLeave(ctx: Ctx): Promise<unknown> {
  const id = sessionOf(ctx)
  const shown = await shownTeam(ctx)
  const found = membershipOf(id)
  if (!found) throw new HttpError(404, t('このセッションはチームに入っていません', 'This session is in no team.'))
  sameTeam(shown, found.team)
  // ★ A lead on another PC: its PC is told first and its answer awaited — the phone says whether the lead heard
  if (peerLed(found.team)) {
    const team = found.team
    let gone = false
    const told = leaveHosted(team, id, () => {
      gone = removeMember(id) !== undefined
    })
    if (!gone) throw new HttpError(404, t('このセッションはチームに入っていません', 'This session is in no team.'))
    console.log(`[team] member left from the phone team=${team.id} ${found.member.name} (lead on ${team.leader.machine}) by=${actorOf(ctx.identity)}`)
    // ★ The list moves at once; the answer waits (bounded) for the lead's PC
    changed()
    return { ok: true, disbanded: false, told: await told }
  }
  const left = removeMember(id)
  if (!left) throw new HttpError(404, t('このセッションはチームに入っていません', 'This session is in no team.'))
  console.log(`[team] member left from the phone team=${left.team.id} ${left.member.name} by=${actorOf(ctx.identity)}${left.disbanded ? ' — team ended' : ''}`)
  if (left.disbanded) keepLeadReports(left.team)
  changed()
  const told = await tellLeader(
    left.team,
    left.disbanded
      ? t(`[nyan-team] 人がスマホから ${left.member.name} をチームから外しました。メンバーがいなくなったのでチームは解散しました`, `[nyan-team] The human took ${left.member.name} out of the team (from the phone); with no member left, the team was disbanded`)
      : t(`[nyan-team] 人がスマホから ${left.member.name} をチームから外しました。もう ${left.member.name} に頼まないでください`, `[nyan-team] The human took ${left.member.name} out of the team (from the phone). Do not send it more work`),
    undefined,
    { final: left.disbanded, waitForStopped: true },
  )
  return { ok: true, disbanded: left.disbanded, told }
}
