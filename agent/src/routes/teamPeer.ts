// ★★ Teams across PCs — the endpoints (2026-11-30 / docs/TEAM.md §12 / beta, Plus).
//
// From the phone (a registered device or the tailnet, like every session route):
//   POST /peer-invite              the member PC (B): "let this agent key reach these sessions of mine, for this team"
//   POST /peer-invite/cancel       B: the phone gave up (the lead's PC refused)
//   POST /sessions/:id/team/peers  the lead's PC (A): "these sessions on that PC join the team this session leads"
//
// Between the two agents (`via:'peer'` only — `auth.ts` `isPeerPath`; each names the team, checked against the grant):
//   on B (asked by A): join · send · read · pending · approve · remove · end · state
//   on A (asked by B): tell · left · alive
//
// ⚠️⚠️ Whoever asks, every member-side rule runs on B (the PC the member lives on) and every lead-side rule on A:
//    nothing a peer says widens what a lead may do (B re-checks `/` `!`, the delegation, the card's owner, …).

import { t } from '../../../shared/i18n.ts'
import { actorOf, requestStillAuthorized } from '../auth.ts'
import { discoverConfigDirs } from '../claude/configDirs.ts'
import { config } from '../config.ts'
import { broadcast } from '../events.ts'
import { machineName } from '../machine.ts'
import { HttpError, readJsonBody, type Ctx } from '../router.ts'
import {
  addHostedMembers,
  addRemoteMembers,
  approvalsActive,
  createTeam,
  leaderLive,
  MAX_TEAM_MEMBERS,
  membershipOf,
  memberNames,
  nextMemberNames,
  peerLed,
  removeMember,
  TEAM_APPROVAL_DURATIONS,
  teamActor,
  teamById,
  teamLeadBySession,
  type PeerLeader,
  type RemoteMember,
  type Team,
  type TeamTool,
} from '../team.ts'
import { endTeam, fromPeerPC, leaderSessionNow, teamDeps, tellLeader, toolTag } from '../teamHooks.ts'
import {
  addInvite,
  BOOT_ID,
  cancelInvite,
  claimInvite,
  grantPeer,
  logText,
  peerGrant,
  peerOf,
  peerPlan,
  peerRequest,
  peerSeen,
  noteSetUpBy,
  releasePeer,
  renamePeerUse,
  type PeerGrant,
} from '../teamPeer.ts'
import { addingFor, noteJoined, pruneToRoster, releaseAfterWords, remoteLeft, remotePeers, quietly } from '../teamPeerFlow.ts'
import { sameProcStart } from '../claude/sessionIndex.ts'
import { approveOn, bindMember, CREATE_TEXT, grantBaseline, liveRows, pendingOf, readMember, refOf, sendToMember, statusOf, type ApproveBody, type MemberIn } from './team.ts'

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

function changed(): void {
  broadcast({ type: 'sessions-changed', at: new Date().toISOString() })
}

/** ★ Shown words for a peer's labels (a name, a profile): printable, short */
function label(v: unknown, max = 40): string {
  return typeof v === 'string' ? v.replace(/[^\p{L}\p{N}._@·:() -]/gu, '').slice(0, max) : ''
}

const PLAN_TEXT = {
  'no-relay': () => t('この PC は relay を使っていないので、ほかの PC とチームを組めません（ベータ: relay だけ）', 'This PC does not use a relay, so it cannot team up with other PCs (beta: relay only).'),
} as const

function planOk(): void {
  const p = peerPlan()
  if (p !== 'ok') throw new HttpError(402, PLAN_TEXT[p]())
}

function sessionList(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_TEAM_MEMBERS) throw new HttpError(400, t('セッションを選んでください', 'Pick sessions.'))
  const out = v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 300)
  if (out.length !== v.length || new Set(out).size !== out.length) throw new HttpError(400, t('セッションの指定が正しくありません', 'The sessions are not valid.'))
  return out
}

// ── From the phone ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * ★ `POST /peer-invite` on the member PC (B): the phone introduces the lead's PC for some of this PC's sessions.
 *   body: `{ team, lead: { key, relay, machine }, sessions: [ids] }` ⇒ `{ invite }` (claimed by A within 3 minutes)
 */
export async function peerInvite(ctx: Ctx): Promise<unknown> {
  planOk()
  const body = await readJsonBody<{ team?: unknown; lead?: unknown; sessions?: unknown; approvals?: unknown }>(ctx.req)
  const team = str(body.team)
  if (!team || !/^[0-9a-f]{8}$/.test(team)) throw new HttpError(400, t('チームを指定してください', 'Name the team.'))
  const lead = typeof body.lead === 'object' && body.lead !== null ? (body.lead as Record<string, unknown>) : {}
  const p = await peerOf(lead)
  if (!p) throw new HttpError(400, t('リーダーの PC が分かりません（スマホでその PC を relay で登録してください）', 'The lead’s PC is unknown (register it on the phone over a relay).'))
  const sessions = sessionList(body.sessions)
  // ★ Each a live session here, in no team, bound to its process instance now (the join must find the same instance)
  const rows = await liveRows()
  const dirs = await discoverConfigDirs(config().configDirs)
  const procs: { sessionId: string; pid?: number; procStart?: string }[] = []
  for (const id of sessions) {
    const row = rows.find((r) => r.sessionId === id)
    if (!row) throw new HttpError(404, t('選んだセッションの1つが、いま動いていません', 'One of the picked sessions is not running now.'))
    if (membershipOf(id) || teamLeadBySession(id)) throw new HttpError(409, t('選んだセッションの1つは、もうチームに入っています', 'One of the picked sessions is already in a team.'))
    const m = await bindMember(row, refOf(row), dirs)
    procs.push({ sessionId: id, ...(m.pid !== undefined && m.procStart !== undefined ? { pid: m.pid, procStart: m.procStart } : {}) })
  }
  // ★ The person's choice on the phone (a name; the lengths are this PC's table). Unknown ⇒ refused, never "none"
  if (body.approvals !== undefined && body.approvals !== null && !(body.approvals === '3h' || body.approvals === '24h')) throw new HttpError(400, t('承認の任せの長さが分かりません', 'Unknown approvals duration.'))
  const approvals = body.approvals === '3h' || body.approvals === '24h' ? body.approvals : undefined
  const device = ctx.identity.via === 'device' ? ctx.identity.deviceId : undefined
  // ★ Revoked while the sessions were looked up: nothing is granted (round 2: a grant for a known PC takes the newest
  //   relay address, and would cut another phone's working link to it)
  if (!requestStillAuthorized(ctx.req)) throw new HttpError(403, t('この端末は失効しています', 'This phone has been revoked.'))
  const inv = addInvite({ fp: p.fp, team, sessions, procs, ...(approvals ? { approvals } : {}), by: actorOf(ctx.identity), ...(device ? { device, stillAllowed: () => requestStillAuthorized(ctx.req) } : {}) })
  grantPeer(p, `invite:${inv.id}`)
  console.log(`[team] invite ${inv.id} for team=${team} lead=${p.machine} sessions=${sessions.length} by=${actorOf(ctx.identity)}`)
  return { invite: inv.id }
}

/** ★ `POST /peer-invite/cancel` on B: the phone gave up on an invite (A refused, or the phone was closed) */
export async function peerInviteCancel(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<{ invite?: unknown }>(ctx.req)
  const id = str(body.invite)
  if (id) cancelInvite(id)
  return { ok: true }
}

/** One add at a time per team (two phones adding at once would reserve the same names) */
const adding = new Map<string, Promise<unknown>>()

/**
 * ★ `POST /sessions/:id/team/peers` on the lead's PC (A): sessions on another PC join the team this session leads.
 *   body: `{ team, peer: { key, relay, machine }, invite, sessions: [ids] }` (the invite the phone just got from B)
 */
export async function phoneTeamPeers(ctx: Ctx): Promise<unknown> {
  planOk()
  const id = ctx.params.id
  if (!id) throw new HttpError(400, t('セッションを指定してください', 'Name a session.'))
  const body = await readJsonBody<{ team?: unknown; peer?: unknown; invite?: unknown; sessions?: unknown }>(ctx.req)
  const shown = str(body.team)
  const invite = str(body.invite)
  if (!shown || !invite) throw new HttpError(400, t('チームと招待を指定してください', 'Name the team and the invite.'))
  const sessions = sessionList(body.sessions)
  const p = await peerOf(typeof body.peer === 'object' && body.peer !== null ? (body.peer as Record<string, unknown>) : {})
  if (!p) throw new HttpError(400, t('メンバーの PC が分かりません（スマホでその PC を relay で登録してください）', 'The members’ PC is unknown (register it on the phone over a relay).'))
  const prev = adding.get(shown) ?? Promise.resolve()
  const run = prev.catch(() => undefined).then(() => addPeers(ctx, id, shown, invite, sessions, p))
  adding.set(shown, run)
  try {
    return await run
  } finally {
    if (adding.get(shown) === run) adding.delete(shown)
  }
}

async function addPeers(ctx: Ctx, sessionId: string, shown: string, invite: string, sessions: string[], p: NonNullable<Awaited<ReturnType<typeof peerOf>>>): Promise<unknown> {
  const team = teamLeadBySession(sessionId)
  if (!team || peerLed(team)) throw new HttpError(404, t('このセッションが率いるチームはありません', 'This session leads no team.'))
  if (team.id !== shown) throw new HttpError(409, t('チームが替わりました。画面を開き直してください', 'The team has changed. Open the screen again.'))
  if (!leaderLive(team, teamDeps()) || !leaderSessionNow(team)) throw new HttpError(409, t('リーダーのセッションをいま確かめられません', 'Cannot verify the lead session now.'))
  if (memberNames(team).length + sessions.length > MAX_TEAM_MEMBERS) throw new HttpError(409, t(`メンバーは ${MAX_TEAM_MEMBERS} 人までです`, `A team has at most ${MAX_TEAM_MEMBERS} members.`))
  const names = nextMemberNames(team, sessions.length)
  // ★ Reserved now, whatever happens next: a join whose answer is lost may still hold them there (codex review: the next
  //   add, to another PC, got the same names)
  team.nextName = Math.max(team.nextName ?? 0, ...names.map((n) => Number(n.slice(1))))
  // ★ B may call back for this team from now on (its reports, its checks). The add holds the grant until it is over
  //   (a member on B leaving meanwhile must not let it go mid-join / agy review)
  // ★ Revoked meanwhile: nothing is granted (round 2: see `peerInvite`)
  if (!requestStillAuthorized(ctx.req)) throw new HttpError(403, t('この端末は失効しています', 'This phone has been revoked.'))
  addingFor(team.id, p.fp, 1)
  const g = grantPeer(p, `team:${team.id}`)
  try {
    return await joinOn(ctx, team, g, p, invite, names)
  } finally {
    addingFor(team.id, p.fp, -1)
    releaseAfterWords(p.fp, team.id)
  }
}

async function joinOn(ctx: Ctx, team: Team, g: PeerGrant, p: { fp: string; machine: string }, invite: string, names: string[]): Promise<unknown> {
  // ⚠️ On failure: the names B may have taken in are taken out again (its answer may be lost after it did); B's roster
  //    check backs this up
  const rollback = async (): Promise<void> => {
    await Promise.all(names.map((n) => peerRequest(g, { method: 'POST', path: '/peer/team/remove', body: { team: team.id, boot: BOOT_ID, member: n }, timeoutMs: 10_000 }).catch(() => undefined)))
  }
  const l = team.leader
  let res: Awaited<ReturnType<typeof peerRequest>>
  try {
    res = await peerRequest(g, {
      method: 'POST',
      path: '/peer/team/join',
      timeoutMs: 20_000,
      body: {
        invite,
        team: team.id,
        boot: BOOT_ID,
        names,
        leader: {
          short: refOf({ sessionId: l.sessionId }),
          tool: l.tool ?? 'claude',
          account: `${toolTag({ tool: (l.tool ?? 'claude') as TeamTool })} · ${l.account}`,
          machine: machineName(),
        },
      },
    })
  } catch (err) {
    await rollback()
    console.log(`[team] add failed team=${team.id} @ ${p.machine}: ${logText(err)} by=${actorOf(ctx.identity)}`)
    throw new HttpError(503, t(`${p.machine} に繋がりません（${err instanceof Error ? err.message : String(err)}）`, `Cannot reach ${p.machine} (${err instanceof Error ? err.message : String(err)}).`))
  }
  const said = typeof res.body === 'object' && res.body !== null ? (res.body as { error?: unknown; members?: unknown; approvalsUntil?: unknown }) : {}
  // ★★ Never echo B's string into the lead's notice (2026-12-08 security review: newlines in it spoke as nyan-team).
  //    Parsed, then written by this PC. ⚠️ Re-serialising is the point (`Date.parse` accepts trailing text in brackets).
  const untilMs = typeof said.approvalsUntil === 'string' && said.approvalsUntil.length <= 40 ? Date.parse(said.approvalsUntil) : NaN
  const delegated = Number.isFinite(untilMs) ? new Date(untilMs).toISOString() : undefined
  if (res.status !== 200 || !Array.isArray(said.members)) {
    console.log(`[team] add ${res.status === 200 ? 'failed (bad answer)' : res.status >= 500 ? 'failed' : 'refused'} team=${team.id} @ ${p.machine}: HTTP ${res.status}${typeof said.error === 'string' ? ` ${logText(said.error)}` : ''} by=${actorOf(ctx.identity)}`)
    throw new HttpError(res.status >= 400 && res.status < 600 ? res.status : 502, typeof said.error === 'string' ? `${p.machine}: ${said.error}` : `${p.machine}: HTTP ${res.status}`)
  }
  const members: RemoteMember[] = []
  for (const x of said.members as unknown[]) {
    const o = typeof x === 'object' && x !== null ? (x as Record<string, unknown>) : {}
    const name = str(o.name)
    const sid = str(o.sessionId)
    const tool = o.tool === 'codex' || o.tool === 'agy' ? o.tool : 'claude'
    if (!name || !names.includes(name) || !sid) continue
    members.push({ name, sessionId: sid, tool, account: label(o.account), peer: p.fp, machine: p.machine })
  }
  // ⚠️ The team may have ended meanwhile, or B answered something else: B lets **these** names go (never the team:
  //    earlier members there stay / agy review)
  // ★★ The phone asking was revoked while B answered (round 1): nothing is added, and B lets the names go
  if (!requestStillAuthorized(ctx.req)) {
    await rollback()
    console.log(`[team] add dropped team=${team.id} @ ${p.machine}: the phone was revoked meanwhile by=${actorOf(ctx.identity)}`)
    throw new HttpError(403, t('この端末は失効しています', 'This phone has been revoked.'))
  }
  if (members.length !== names.length || teamById(team.id) !== team || !addRemoteMembers(team, members)) {
    await rollback()
    console.log(`[team] add dropped team=${team.id} @ ${p.machine}: the team changed or the answer did not match by=${actorOf(ctx.identity)}`)
    throw new HttpError(409, t('チームが変わったので、追加をやめました。画面を開き直してください', 'The team changed, so nothing was added. Open the screen again.'))
  }
  for (const m of members) noteSetUpBy(`remote:${team.id}/${m.name}`, ctx.identity.via === 'device' ? ctx.identity.deviceId : undefined)
  console.log(`[team] added team=${team.id} ${members.map((m) => `${m.name}:${m.tool}`).join(',')} @ ${p.machine} by=${actorOf(ctx.identity)}`)
  changed()
  // ★★ Session titles come from B: data, in a fence made here, never beside nyan-team's own words (2026-12-08 security review)
  const titles = said.members as { name?: unknown; title?: unknown }[]
  const lines = members.map((m) => `${m.name}（${toolTag(m)} · ${m.account} @ ${m.machine}）`)
  const titleLines = members.flatMap((m) => {
    const title = titles.find((x) => x.name === m.name)?.title
    return typeof title === 'string' && title ? [`${m.name}: ${title.replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, 120)}`] : []
  })
  if (titleLines.length > 0) lines.push(fromPeerPC(p.machine, titleLines.join('\n')))
  const told = await tellLeader(
    team,
    t(
      `[nyan-team] 人がスマホから、ほかの PC（${p.machine}）のメンバーをチームに足しました:\n${lines.join('\n')}\n頼み方はほかのメンバーと同じです（nyan team send ${members[0]!.name} --file <file>・nyan team status）。${delegated ? `その PC によると、人はこれらのメンバーの承認をあなたが答えてよいと決めました（${delegated} まで・その PC の時計。答えてよいかはその PC が決めます）。` : 'これらのメンバーの承認は人が答えます。'}`,
      `[nyan-team] The human added members on another PC (${p.machine}) from the phone:\n${lines.join('\n')}\nReach them like the others (nyan team send ${members[0]!.name} --file <file>, nyan team status).${delegated ? ` That PC says the human let you answer these members’ approvals (until ${delegated}, that PC’s clock; that PC decides which answers it takes).` : ' The human answers these members’ approvals.'}`,
    ),
    undefined,
    { waitForStopped: true },
  )
  return { ok: true, members: members.map((m) => m.name), told }
}

// ── Between agents: the member PC's side (asked by the lead's PC) ────────────────────────────────────────────────

interface PeerBody {
  team?: unknown
  boot?: unknown
  member?: unknown
  [k: string]: unknown
}

/** ★ The team this PC hosts for the asking peer (same lead PC, same run) — or 404 */
function hosted(ctx: Ctx, body: PeerBody): Team & { leader: PeerLeader } {
  const fp = ctx.identity.deviceId
  peerSeen(fp)
  const id = str(body.team)
  const team = id ? teamById(id) : undefined
  if (!team || !peerLed(team) || team.leader.peer !== fp || team.leader.boot !== body.boot) {
    throw new HttpError(404, t('この PC はそのチームを預かっていません', 'This PC does not host that team.'))
  }
  return team
}

function hostedMember(team: Team, ref: unknown) {
  const name = str(ref)
  const m = name ? team.members.find((x) => x.name === name) : undefined
  if (!m) throw new HttpError(404, t(`メンバー「${name ?? ''}」はこの PC にいません`, `No member "${name ?? ''}" on this PC.`))
  return m
}

/** ★ `join`: the lead's PC claims the phone's invite; the sessions become members of a team hosted here */
export async function peerJoin(ctx: Ctx): Promise<unknown> {
  planOk()
  const fp = ctx.identity.deviceId
  // ★ It asked just now (a grant made earlier for an invite carries an old time / agy review)
  peerSeen(fp)
  const body = await readJsonBody<PeerBody & { invite?: unknown; names?: unknown; leader?: unknown }>(ctx.req)
  const teamId = str(body.team)
  const boot = str(body.boot)
  if (!teamId || !boot || !/^[0-9a-f]{16}$/.test(boot)) throw new HttpError(400, t('チームが分かりません', 'The team is unknown.'))
  const inv = claimInvite(str(body.invite) ?? '', fp, teamId)
  if (!inv) throw new HttpError(403, t('招待が見つかりません（期限が切れたか、もう使われました）。スマホからもう一度足してください', 'No such invite (it expired or was used). Add them again from the phone.'))
  // ⚠️ From here the invite is used up: whatever fails, its grant goes too (nothing else would ever release it)
  try {
    return await joinWith(inv, fp, teamId, boot, body)
  } catch (err) {
    releasePeer(fp, `invite:${inv.id}`)
    throw err instanceof HttpError ? err : new HttpError(409, err instanceof Error ? err.message : String(err))
  }
}

async function joinWith(
  inv: { id: string; sessions: string[]; procs: { sessionId: string; pid?: number; procStart?: string }[]; approvals?: '3h' | '24h'; by: string; device?: string; stillAllowed?: () => boolean },
  fp: string,
  teamId: string,
  boot: string,
  body: { names?: unknown; leader?: unknown },
): Promise<unknown> {
  const names = Array.isArray(body.names) ? body.names.filter((x): x is string => typeof x === 'string' && /^m\d{1,3}$/.test(x)) : []
  if (names.length !== inv.sessions.length || new Set(names).size !== names.length) throw new HttpError(400, t('名前が合いません', 'The names do not match.'))
  const lead = typeof body.leader === 'object' && body.leader !== null ? (body.leader as Record<string, unknown>) : {}
  // ★★ The delegation is the person's choice on the phone, carried by the invite; whatever the lead's PC says is ignored
  const approvals = inv.approvals
  const rows = await liveRows()
  const dirs = await discoverConfigDirs(config().configDirs)
  const members: MemberIn[] = []
  for (const id of inv.sessions) {
    const row = rows.find((r) => r.sessionId === id)
    if (!row) throw new HttpError(409, t('選んだセッションの1つが、もう動いていません', 'One of the picked sessions is no longer running.'))
    const m = await bindMember(row, refOf(row), dirs)
    // ⚠️ The very instance the phone picked (a resume in between is another session's process / codex review)
    const was = inv.procs.find((x) => x.sessionId === id)
    if (was?.pid !== undefined && (m.pid !== was.pid || m.procStart === undefined || !sameProcStart(m.procStart, was.procStart!))) {
      throw new HttpError(409, t('選んだセッションの1つが、選んだあとで替わりました。スマホから選び直してください', 'One of the picked sessions was replaced after it was picked. Pick again on the phone.'))
    }
    members.push(m)
  }
  // ★★ The phone that invited was revoked while the sessions were looked up (round 1): a claimed invite is not in
  //    `invites` any more, so the revocation could not cancel it
  if (inv.stillAllowed && !inv.stillAllowed()) throw new HttpError(403, t('招待したスマホは失効しています', 'The phone that invited has been revoked.'))
  // ⚠️⚠️ No await from here to `createTeam` (the grant's baseline is this moment, as for a team made here)
  // ★ A second add: only the new members' cards stay the person's (the others' are already judged by the grant)
  const baseline = grantBaseline(members, approvals, teamById(teamId) !== undefined)
  const g = peerGrant(fp)
  if (!g) throw new HttpError(409, t('この PC との連携は終わっています', 'The link with this PC has ended.'))
  const leader: PeerLeader = {
    tool: 'peer',
    sessionId: `peer:${fp.slice(0, 12)}:${teamId}`,
    account: label(lead.account),
    peer: fp,
    machine: g.machine || label(lead.machine),
    short: label(lead.short, 16) || '?',
    boot,
  }
  const now = Date.now()
  // ★ A second add from the same lead (same PC, same run): the members join the team already hosted here
  const already = teamById(teamId)
  if (already) {
    if (!peerLed(already) || already.leader.peer !== fp || already.leader.boot !== boot) throw new HttpError(409, t('そのチームはこの PC の別のチームと重なります', 'That team clashes with another team on this PC.'))
    // ⚠️ One delegation per hosted team: a second add carries the same choice, or is refused (a new member never
    //    inherits a grant the person did not give it / codex review)
    const activeNow = approvalsActive(already) ? already.approvals!.duration : undefined
    if (activeNow !== approvals) {
      throw new HttpError(
        409,
        activeNow
          ? t(`${already.leader.machine} のリーダーには、この PC のメンバーの承認を任せています（${activeNow}）。同じ設定で足してください`, `This PC’s members already let the lead answer their approvals (${activeNow}). Add with the same setting.`)
          : t('この PC のメンバーの承認は任せていないので、任せずに足してください（任せるならチームを作り直す）', 'This PC’s members do not delegate their approvals: add without it (or make the team again).'),
      )
    }
    const added = addHostedMembers(already, members, names, baseline, now)
    if (!added.ok) throw new HttpError(409, CREATE_TEXT[added.reason]())
    renamePeerUse(fp, `invite:${inv.id}`, `team:${teamId}`)
    for (const n of names) noteSetUpBy(`hosted:${teamId}/${n}`, inv.device)
    noteJoined(teamId, names)
    console.log(`[team] hosting more for team=${teamId} members=${names.join(',')} invited-by=${inv.by}`)
    changed()
    return {
      members: already.members.filter((m) => names.includes(m.name)).map((m) => ({ name: m.name, sessionId: m.sessionId, tool: m.tool, account: m.account, title: rows.find((x) => x.sessionId === m.sessionId)?.title ?? '' })),
      ...(activeNow ? { approvalsUntil: new Date(already.approvals!.untilMs).toISOString() } : {}),
    }
  }
  const r = createTeam(leader, members, approvals, now, baseline.waiting, baseline.waitingNow, baseline.cardless, { id: teamId, names })
  if (!r.ok) throw new HttpError(409, CREATE_TEXT[r.reason]())
  renamePeerUse(fp, `invite:${inv.id}`, `team:${teamId}`)
  for (const n of names) noteSetUpBy(`hosted:${teamId}/${n}`, inv.device)
  noteJoined(teamId, names)
  console.log(
    `[team] hosting team=${teamId} for the lead on ${leader.machine} members=${r.team.members.map((m) => `${m.name}:${m.sessionId.slice(0, 8)}`).join(',')}` +
      `${r.team.approvals ? ` approvals=${r.team.approvals.duration}` : ''} invited-by=${inv.by}`,
  )
  changed()
  return {
    members: r.team.members.map((m) => ({ name: m.name, sessionId: m.sessionId, tool: m.tool, account: m.account, title: rows.find((x) => x.sessionId === m.sessionId)?.title ?? '' })),
    ...(r.team.approvals ? { approvalsUntil: new Date(r.team.approvals.untilMs).toISOString() } : {}),
  }
}

export async function peerSend(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody & { text?: unknown }>(ctx.req)
  const team = hosted(ctx, body)
  return sendToMember(team, hostedMember(team, body.member), typeof body.text === 'string' ? body.text : '')
}

/** Under the tunnel's frame (256 KB) with room for the envelope and JSON escapes: counted in UTF-8 bytes */
const READ_MAX_BYTES = 100_000
const PENDING_MAX_BYTES = 150_000

export async function peerRead(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody & { last?: unknown }>(ctx.req)
  const team = hosted(ctx, body)
  const member = hostedMember(team, body.member)
  const n = Math.min(40, Math.max(1, Number(body.last ?? 10) || 10))
  // ★ Bounded before it is fenced (cutting a fenced text drops its opening marker / codex · agy review)
  const r = await readMember(team, member, n, READ_MAX_BYTES)
  // ⚠️ Still that team's member after the read (taken out meanwhile ⇒ its words are not the lead's any more / codex)
  stillHosted(ctx, team, member)
  return r
}

export async function peerPending(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody>(ctx.req)
  const team = hosted(ctx, body)
  const r = await pendingOf(team)
  stillHosted(ctx, team)
  // ⚠️ Only cards of members still here (one taken out during the reads is not the lead's to see / codex review)
  const names = new Set(team.members.map((m) => m.name))
  const mine = r.pending.filter((p) => typeof p === 'object' && p !== null && names.has(String((p as { member?: unknown }).member)))
  // ⚠️ Within one tunnel frame: the rest is counted, never dropped silently (a list too big for a frame hid them all / codex)
  const out: unknown[] = []
  let bytes = 0
  for (const p of mine) {
    const b = Buffer.byteLength(JSON.stringify(p), 'utf8')
    if (bytes + b > PENDING_MAX_BYTES) break
    bytes += b
    out.push(p)
  }
  return { pending: out, ...(out.length < mine.length ? { more: mine.length - out.length } : {}) }
}

/** ★ After an await: the team is still hosted for this peer (and the member still in it) */
function stillHosted(ctx: Ctx, team: Team, member?: { sessionId: string }): void {
  if (teamById(team.id) !== team || !peerLed(team) || team.leader.peer !== ctx.identity.deviceId || (member && !team.members.some((m) => m.sessionId === member.sessionId))) {
    throw new HttpError(409, t('この PC はもうそのメンバーを預かっていません', 'This PC no longer hosts that member.'))
  }
}

export async function peerApprove(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody & ApproveBody>(ctx.req)
  const team = hosted(ctx, body)
  const member = hostedMember(team, body.member)
  // ★ Only that member's cards (the lead named it; another member's card with the same ref is not this one)
  const answer: ApproveBody = { ref: body.ref, behavior: body.behavior, choices: body.choices, feedback: body.feedback }
  return approveOn(team, answer, teamActor(team), member.sessionId)
}

export async function peerRemove(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody>(ctx.req)
  const team = hosted(ctx, body)
  const member = hostedMember(team, body.member)
  quietly(() => removeMember(member.sessionId))
  console.log(`[team] member removed by the lead on ${team.leader.machine} team=${team.id} ${member.name}`)
  changed()
  return { ok: true }
}

export async function peerEnd(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody>(ctx.req)
  const team = hosted(ctx, body)
  quietly(() => endTeam(team, `ended on the lead’s PC (${team.leader.machine})`))
  return { ok: true }
}

/** ★ `state`: the members still hosted here (and, for `status`, how each is) */
export async function peerState(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody & { detail?: unknown; roster?: unknown }>(ctx.req)
  const team = hosted(ctx, body)
  // ★ The lead's PC says which of its members are here: one it no longer lists has been taken out there (its `remove`
  //   was lost) ⇒ taken out here too, quietly (codex review). Just joined ones are spared (the lead's PC may not list
  //   them yet).
  if (Array.isArray(body.roster)) {
    pruneToRoster(team, body.roster)
    if (teamById(team.id) !== team) throw new HttpError(404, t('この PC はそのチームを預かっていません', 'This PC does not host that team.'))
  }
  if (body.detail !== true) return { members: team.members.map((m) => m.name) }
  const rows = ((await statusOf(team)) as { members: { name?: unknown }[] }).members
  // ⚠️ After the reads: still hosted, and only members still here (agy review)
  stillHosted(ctx, team)
  const names = team.members.map((m) => m.name)
  return { members: names, rows: rows.filter((r) => names.includes(String(r.name))) }
}

// ── Between agents: the lead's PC's side (asked by a member PC) ──────────────────────────────────────────────────

/** ★ The team led here that has members on the asking peer, from this run — or 404 */
function leading(ctx: Ctx, body: PeerBody): Team {
  const fp = ctx.identity.deviceId
  peerSeen(fp)
  const id = str(body.team)
  const team = id ? teamById(id) : undefined
  if (!team || peerLed(team) || body.boot !== BOOT_ID || !remotePeers(team).includes(fp)) {
    throw new HttpError(404, t('この PC はそのチームを率いていません', 'This PC does not lead that team.'))
  }
  return team
}

/** ★ `tell`: news for the lead from its members on the asking PC (a report, a card, a limit) */
export async function peerTellRoute(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody & { text?: unknown; waitForStopped?: unknown; report?: unknown }>(ctx.req)
  const team = leading(ctx, body)
  const text = typeof body.text === 'string' ? body.text : ''
  if (!text || text.length > 200_000) throw new HttpError(400, t('本文がありません', 'No text.'))
  // ★ A member's report names its member (`report`): told only while that member of the asking PC is still in this team,
  //   checked again right before the write (the lead's usage line may be read first / codex · agy r1–r5: a report from a
  //   member removed meanwhile reached the lead). Not told ⇒ that PC rings its phone. Other notices: this team only.
  const fp = ctx.identity.deviceId
  const report = typeof body.report === 'string' && body.report.length <= 64 ? body.report : undefined
  const still = (): boolean =>
    teamById(team.id) === team && (report === undefined || (team.remote ?? []).some((m) => m.name === report && m.peer === fp))
  // ★ Only a member's report gets the lead's own usage line (never a card or a limit stop / docs/TEAM.md §13)
  // ★★ Never in the other PC's own voice: fenced as data under a header written here (2026-12-08 security review)
  const machine = (team.remote ?? []).find((m) => m.peer === fp)?.machine ?? '?'
  const ok = await tellLeader(team, fromPeerPC(machine, text), still, { waitForStopped: body.waitForStopped === true, usage: report !== undefined })
  return { ok }
}

/** ★ `left`: a member on the asking PC left there (its session ended, it was taken out on that PC) */
export async function peerLeft(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody>(ctx.req)
  const team = leading(ctx, body)
  const name = str(body.member)
  const m = (team.remote ?? []).find((x) => x.name === name && x.peer === ctx.identity.deviceId)
  if (m) remoteLeft(team, [m], 'その PC で外れた（セッションが終わった・その PC で外された）', 'it left on that PC (its session ended, or it was taken out there)')
  return { ok: true }
}

/** ★ `alive`: is this team still led here, by this run, with members on the asking PC? */
export async function peerAliveRoute(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<PeerBody>(ctx.req)
  try {
    const team = leading(ctx, body)
    // ★ With the roster of its members on the asking PC: B drops those taken out here even when our own words to it
    //   cannot get through (a one-way outage / codex review)
    return { live: true, roster: (team.remote ?? []).filter((m) => m.peer === ctx.identity.deviceId).map((m) => m.name) }
  } catch {
    return { live: false }
  }
}
