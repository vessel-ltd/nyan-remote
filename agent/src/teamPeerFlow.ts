// ★★ Teams across PCs — what each side does (2026-11-30 / docs/TEAM.md §12 / beta, Plus).
//
//   lead's PC (A)                                     member's PC (B)
//   team { members: [m1], remote: [m3 @B] }            team { leader: peer(A), members: [m3] }   ← an ordinary team
//
// ★ B runs every member-side rule itself (reports, quiet pushes, cards and delegation, `/` `!`), exactly as for a lead on
//   B; what goes to the lead is carried to A (`teamPeer.ts` `peerTell`). A runs every lead-side rule (its lead is the
//   instance that made the team) and forwards what concerns m3 to B.
// ★ Both ends hold the team in memory only. Each side checks the other every `PEER_CHECK_MS`:
//   - B asks A "is this team still yours, from the same run?" — no ⇒ B ends its half quietly (A restarted, the team
//     ended there); unreachable for `PEER_GONE_MS` ⇒ the same (delegated cards fall back to the human: B's own check).
//   - A asks B "which of these members do you still host?" — the ones B no longer hosts leave A's team, and A's lead is
//     told; B unreachable for `PEER_GONE_MS` ⇒ they all leave.
// ⚠️ Each side tells the other of its own changes at once (a member left on B; the team ended or a member was removed
//    on A). The checks above only catch what was missed (a restart, a line down at the time).

import { t } from '../../shared/i18n.ts'
import { broadcast } from './events.ts'
import {
  allTeams,
  membershipOf,
  peerLed,
  removeRemoteMember,
  removeMember,
  setTeamListener,
  teamById,
  type RemoteMember,
  type Team,
} from './team.ts'
import { endTeam, keepLeadReports, tellLeader } from './teamHooks.ts'
import { BOOT_ID, cancelInvitesBy, dropExpiredInvites, logText, PEER_GONE_MS, peerGrant, peerRequest, releasePeer, takeSetUpBy, type PeerGrant } from './teamPeer.ts'

/** How often each side checks the other */
export const PEER_CHECK_MS = 30_000

/** ★ While set, a change came **from** the peer: it is not told back (it already knows) */
let fromPeer = false
export function quietly<T>(f: () => T): T {
  const was = fromPeer
  fromPeer = true
  try {
    return f()
  } finally {
    fromPeer = was
  }
}

function changed(): void {
  broadcast({ type: 'sessions-changed', at: new Date().toISOString() })
}

/** ★ The peers a team led here has members on */
export function remotePeers(team: Team): string[] {
  return [...new Set((team.remote ?? []).map((m) => m.peer))]
}

/** Words to each peer still on their way (a grant is let go only after them: its line closes with it / codex review) */
const inflight = new Map<string, Set<Promise<unknown>>>()
/** ★ Words said about each team, so a caller can wait until the other PC took them (`wordsTaken`) */
const teamWords = new Map<string, Set<Promise<boolean>>>()
/** ★ `<team>/<peer>`: a word about that team to that PC did not get through (until that PC's check sets it right) */
const unconfirmed = new Set<string>()
function anyUnconfirmed(teamId: string): boolean {
  for (const k of unconfirmed) if (k.startsWith(`${teamId}/`)) return true
  return false
}

function track<T>(map: Map<string, Set<Promise<T>>>, key: string, p: Promise<T>): void {
  let set = map.get(key)
  if (!set) map.set(key, (set = new Set()))
  set.add(p)
  void p.finally(() => {
    set.delete(p)
    if (set.size === 0 && map.get(key) === set) map.delete(key)
  })
}

/**
 * One word to a peer about a team (logged when it cannot be said; the periodic check catches it later).
 * @returns whether the peer took it (2xx or 404 — 404: it already had nothing of it)
 */
function say(g: PeerGrant | undefined, path: string, body: Record<string, unknown>): Promise<boolean> {
  if (!g) return Promise.resolve(false)
  // ⚠️ Longer than any request it may queue behind on the other PC (a send waits up to 60 s there / codex · agy review)
  const p = peerRequest(g, { method: 'POST', path, body, timeoutMs: 75_000 }).then(
    (r) => r.status === 200 || r.status === 404,
    (err: unknown) => {
      console.log(`[team] could not tell ${g.machine} (${path}): ${logText(err)}`)
      return false
    },
  )
  track(inflight, g.fp, p)
  if (typeof body.team === 'string') {
    const id = body.team
    track(teamWords, id, p)
    // ★ A word about this team that did not get through: the next "confirmed" about it says so (codex review: an
    //   earlier removal had failed, and a later disband with nothing to send looked confirmed)
    void p.then((ok) => {
      if (!ok) unconfirmed.add(`${id}/${g.fp}`)
    })
  }
  return p
}

/**
 * ★★ Wait until the other PCs took what was just said about a team (an end, a removal): a reply of "disbanded" or
 *    "removed" then holds — the other PC handles one line's requests in order, so an approval forwarded before it has
 *    finished there, and none can land after (codex review: the phone confirmed a disband while an approval was still
 *    being answered). @returns false when a PC could not be told (it ends its half by its own check)
 */
export async function wordsTaken(teamId: string, waitMs = 20_000): Promise<boolean> {
  const set = teamWords.get(teamId)
  if (!set || set.size === 0) return !anyUnconfirmed(teamId)
  const all = Promise.all([...set]).then((r) => r.every(Boolean) && !anyUnconfirmed(teamId))
  return Promise.race([all, new Promise<boolean>((res) => setTimeout(() => res(false), waitMs).unref?.())])
}

/** ★ Adds in flight, per team and peer (the grant stays while an add is on its way / agy review) */
const adding = new Map<string, number>()
export function addingFor(teamId: string, fp: string, delta: 1 | -1): void {
  const k = `${teamId}/${fp}`
  const n = (adding.get(k) ?? 0) + delta
  if (n <= 0) adding.delete(k)
  else adding.set(k, n)
}

/**
 * ★ Whether a team still needs its use of a peer's grant: hosted here for that lead, led here with members there, or
 *   an add to it is on its way. Asked again at the delayed release (a team made again under the same id meanwhile
 *   keeps it / codex review).
 */
export function needsPeer(teamId: string, fp: string): boolean {
  if ((adding.get(`${teamId}/${fp}`) ?? 0) > 0) return true
  const tm = teamById(teamId)
  if (!tm) return false
  return peerLed(tm) ? tm.leader.peer === fp : (tm.remote ?? []).some((m) => m.peer === fp)
}

/** ★ Let go of a team's use once the words already said to that peer have gone out — unless it is needed again */
export function releaseAfterWords(fp: string, teamId: string): void {
  const release = (): void => {
    if (!needsPeer(teamId, fp)) releasePeer(fp, `team:${teamId}`)
  }
  const set = inflight.get(fp)
  if (!set || set.size === 0) return release()
  void Promise.allSettled([...set]).then(release)
}

/** ★ The grant a team holds on a peer ends once no member of that team is on it any more */
function releaseIfDone(team: Team, fp: string): void {
  releaseAfterWords(fp, team.id)
}

// ── Members that just joined a hosted team (B): the lead's PC may not list them yet ─────────────────────────────

/** How long a member just joined is spared by the roster check, and its team by the lead check */
export const JOIN_GRACE_MS = 90_000
const joined = new Map<string, number>()
/** ★ Each hosted team's last "live" from its lead's PC (B) */
const aliveOk = new Map<string, number>()
/** ★ Each team's last good `state` from each member PC (A): its own clock, not the PC's shared one (agy review) */
const stateOk = new Map<string, number>()
function stateClock(teamId: string, fp: string, now: number): number {
  const k = `${teamId}/${fp}`
  if (!stateOk.has(k)) stateOk.set(k, now)
  return stateOk.get(k)!
}

/**
 * ★ B: the lead's PC listed which of its members are here; one it no longer lists was taken out there (its word was
 *   lost) ⇒ taken out here too, quietly. Just joined ones are spared (the lead's PC may not list them yet).
 */
export function pruneToRoster(team: Team, roster: readonly unknown[]): void {
  if (!peerLed(team) || teamById(team.id) !== team) return
  const listed = roster.filter((x): x is string => typeof x === 'string')
  for (const m of [...team.members]) {
    if (listed.includes(m.name) || joinedLately(team.id, m.name)) continue
    // ⚠️ Only while the session is still this team's member (never take it out of a team it joined since)
    if (membershipOf(m.sessionId)?.member !== m) continue
    quietly(() => removeMember(m.sessionId))
    console.log(`[team] member no longer on the lead’s roster team=${team.id} ${m.name} — taken out`)
    changed()
  }
}
export function noteJoined(teamId: string, names: readonly string[], now = Date.now()): void {
  for (const n of names) joined.set(`${teamId}/${n}`, now)
  joined.set(teamId, now)
}
export function joinedLately(teamId: string, name?: string, now = Date.now()): boolean {
  const at = joined.get(name === undefined ? teamId : `${teamId}/${name}`)
  return at !== undefined && now - at < JOIN_GRACE_MS
}
export function resetJoinedForTest(): void {
  joined.clear()
  aliveOk.clear()
  stateOk.clear()
}

// ── Told by team.ts ───────────────────────────────────────────────────────────────────────────────────────────────

setTeamListener({
  ended(team) {
    if (peerLed(team)) {
      aliveOk.delete(team.id)
      // B: its half is over. Ended here (a person disbanded it on this PC) ⇒ the lead's PC takes its members out
      if (!fromPeer) for (const m of team.members) void say(peerGrant(team.leader.peer), '/peer/team/left', { team: team.id, boot: team.leader.boot, member: m.name })
      releaseAfterWords(team.leader.peer, team.id)
      return
    }
    // A: every PC hosting a member hears it, and lets go of the team
    for (const k of [...stateOk.keys()]) if (k.startsWith(`${team.id}/`)) stateOk.delete(k)
    // (a failed earlier word still counts against the disband's "confirmed": cleared a little later)
    setTimeout(() => {
      for (const k of [...unconfirmed]) if (k.startsWith(`${team.id}/`)) unconfirmed.delete(k)
    }, 60_000).unref?.()
    for (const fp of remotePeers(team)) {
      if (!fromPeer) void say(peerGrant(fp), '/peer/team/end', { team: team.id, boot: BOOT_ID })
      releaseAfterWords(fp, team.id)
    }
  },
  memberRemoved(team, member) {
    // B: a member left here (its session ended, it was taken out on this PC) ⇒ A takes it out of its team
    if (peerLed(team) && !fromPeer) void say(peerGrant(team.leader.peer), '/peer/team/left', { team: team.id, boot: team.leader.boot, member: member.name })
  },
  remoteRemoved(team, member) {
    // A: the lead removed a member on another PC ⇒ that PC lets it go
    if (!fromPeer) void say(peerGrant(member.peer), '/peer/team/remove', { team: team.id, boot: BOOT_ID, member: member.name })
    // ★ No member left there: its clock starts again with the next one (codex review: an old clock undid a re-add)
    if (!(team.remote ?? []).some((m) => m.peer === member.peer)) stateOk.delete(`${team.id}/${member.peer}`)
    releaseIfDone(team, member.peer)
  },
})

/**
 * ★ A: take a member on another PC out of a team led here.
 * @param why for the journal
 */
export function removeRemote(team: Team, member: RemoteMember, why: string): { disbanded: boolean } | undefined {
  const left = removeRemoteMember(team, member.name)
  if (!left) return undefined
  console.log(`[team] member left team=${team.id} ${member.name} @ ${member.machine} (${why})${left.disbanded ? ' — team ended' : ''}`)
  if (left.disbanded) {
    keepLeadReports(team)
    endTeam(team, 'last member removed')
  }
  changed()
  return { disbanded: left.disbanded }
}

/** ★ A: members on a PC left (that PC said so, or it is gone): taken out, and the lead is told once */
export function remoteLeft(team: Team, members: readonly RemoteMember[], ja: string, en: string, quiet = true): void {
  let disbanded = false
  for (const m of members) {
    // ⚠️ `quiet` = that PC already knows (it said so, or it is gone); a revocation here must tell it
    const r = quiet ? quietly(() => removeRemote(team, m, en)) : removeRemote(team, m, en)
    if (r?.disbanded) disbanded = true
  }
  if (members.length === 0) return
  const names = members.map((m) => m.name).join(' ')
  const where = members[0]!.machine
  void tellLeader(
    team,
    disbanded
      ? t(`[nyan-team] ${names}（${where}）がチームから外れました（${ja}）。メンバーがいなくなったのでチームは解散しました`, `[nyan-team] ${names} (on ${where}) left the team (${en}); with no member left, the team was disbanded`)
      : t(`[nyan-team] ${names}（${where}）がチームから外れました（${ja}）。もう頼まないでください`, `[nyan-team] ${names} (on ${where}) left the team (${en}). Do not send it more work`),
    undefined,
    { final: disbanded, waitForStopped: true },
  )
}

// ── The periodic check (both sides) ──────────────────────────────────────────────────────────────────────────────

let checking = false

export async function peerCheckNow(now = Date.now()): Promise<void> {
  if (checking) return
  checking = true
  try {
    dropExpiredInvites(now)
    await Promise.all([...allTeams().map((team) => (peerLed(team) ? checkHosted(team, now) : checkRemote(team, now)))])
  } finally {
    checking = false
  }
}

/** B: is the lead's PC still leading this team, from the same run? */
async function checkHosted(team: Team, now: number): Promise<void> {
  if (!peerLed(team)) return
  const g = peerGrant(team.leader.peer)
  const end = (why: string): void => {
    if (teamById(team.id) !== team) return
    quietly(() => endTeam(team, why))
  }
  if (!g) return end('the link with the lead’s PC ended')
  // ★ This team's own last good answer (the grant's is shared with the lead PC's other teams / codex review)
  const lastOk = aliveOk.get(team.id) ?? joined.get(team.id) ?? now
  if (!aliveOk.has(team.id)) aliveOk.set(team.id, lastOk)
  // ⚠️ Just joined: the lead's PC may not have taken the members in yet (its answer to the join is still on its way)
  if (joinedLately(team.id, undefined, now)) return
  try {
    const r = await peerRequest(g, { method: 'POST', path: '/peer/team/alive', body: { team: team.id, boot: team.leader.boot }, timeoutMs: 15_000 })
    // ⚠️ Only a definite answer ends it: "not live", or our link there has ended (403). A 5xx is a hiccup (agy review)
    const notLive = (r.status === 200 && typeof r.body === 'object' && r.body !== null && (r.body as { live?: unknown }).live === false) || r.status === 403
    // ⚠️ After the await: still this team (it may have ended, and its sessions joined others / codex · agy review)
    if (teamById(team.id) !== team) return
    if (!notLive) {
      if (r.status === 200) {
        aliveOk.set(team.id, now)
        const roster = (r.body as { roster?: unknown }).roster
        if (Array.isArray(roster)) pruneToRoster(team, roster)
      }
      else if (now - lastOk > PEER_GONE_MS) end(`the lead’s PC (${g.machine}) has not answered properly for ${Math.round(PEER_GONE_MS / 60_000)} minutes`)
      return
    }
    // ⚠️ A join may have come in while the answer was on its way (that answer predates it / codex review)
    if (!joinedLately(team.id)) end('the lead’s PC no longer leads it (it ended there, or that agent restarted)')
  } catch {
    if (now - lastOk > PEER_GONE_MS) end(`the lead’s PC (${g.machine}) has been unreachable for ${Math.round(PEER_GONE_MS / 60_000)} minutes`)
  }
}

/** A: which of a team's members on other PCs are still hosted there? */
async function checkRemote(team: Team, now: number): Promise<void> {
  for (const fp of remotePeers(team)) {
    const g = peerGrant(fp)
    const current = (): RemoteMember[] => (teamById(team.id) === team ? (team.remote ?? []).filter((m) => m.peer === fp) : [])
    // ★ The members this check is about, taken before it asks: an answer acts on these only (a member added while the
    //   check waited is not judged by an answer about the old ones / codex review)
    const asked = current()
    const still = (): RemoteMember[] => current().filter((m) => asked.includes(m))
    if (!g) {
      remoteLeft(team, still(), 'その PC との連携が終わった', 'the link with that PC ended')
      continue
    }
    try {
      // ★ With the roster: a member taken out here whose `remove` was lost is taken out there too (codex review)
      const r = await peerRequest(g, { method: 'POST', path: '/peer/team/state', body: { team: team.id, boot: BOOT_ID, roster: asked.map((m) => m.name) }, timeoutMs: 15_000 })
      // ★ 404: it does not host this team; 403: our link there has ended (codex review: a 403 read as an answer kept them)
      if (r.status === 404 || r.status === 403) {
        remoteLeft(team, still(), 'その PC がもうこのチームを預かっていない（agent が再起動した など）', 'that PC no longer hosts this team (its agent restarted, for example)')
        continue
      }
      const names = r.status === 200 ? (r.body as { members?: unknown }).members : undefined
      if (!Array.isArray(names)) {
        // ⚠️ A PC that keeps answering badly is given up like one that does not answer (agy review)
        if (now - stateClock(team.id, fp, now) > PEER_GONE_MS) {
          // ★ Given up without that PC hearing it: a later disband is not "confirmed" (codex review)
          unconfirmed.add(`${team.id}/${fp}`)
          remoteLeft(team, still(), `${Math.round(PEER_GONE_MS / 60_000)} 分間 その PC が正しく答えない`, `that PC has not answered properly for ${Math.round(PEER_GONE_MS / 60_000)} minutes`)
        }
        continue
      }
      stateOk.set(`${team.id}/${fp}`, now)
      // ★ That PC answered with our roster: what was lost to it before is set right — only when it now lists nothing we
      //   took out (a member it spares as just joined may still be there / codex review)
      const ours = new Set(asked.map((m) => m.name))
      if (names.every((n) => typeof n === 'string' && ours.has(n))) unconfirmed.delete(`${team.id}/${fp}`)
      const gone = still().filter((m) => !names.includes(m.name))
      remoteLeft(team, gone, 'その PC でセッションが終わった', 'its session ended on that PC')
    } catch {
      if (now - stateClock(team.id, fp, now) > PEER_GONE_MS) {
        unconfirmed.add(`${team.id}/${fp}`)
        remoteLeft(team, still(), `${Math.round(PEER_GONE_MS / 60_000)} 分間 その PC に繋がらない`, `that PC has been unreachable for ${Math.round(PEER_GONE_MS / 60_000)} minutes`)
      }
    }
  }
}

/**
 * ★ B: a member is taken out here by a person (the phone's "leave"): the lead's PC is told **first** and its answer
 *   awaited, so the phone can say whether the lead heard (codex review: it said so before anyone had).
 * @returns whether the lead's PC took it
 */
export async function leaveHosted(team: Team, sessionId: string, remove: () => unknown): Promise<boolean> {
  if (!peerLed(team)) return false
  const m = team.members.find((x) => x.sessionId === sessionId)
  if (!m) return false
  const told = say(peerGrant(team.leader.peer), '/peer/team/left', { team: team.id, boot: team.leader.boot, member: m.name })
  quietly(remove)
  // ⚠️ Bounded: the phone is answered within its own wait (the word goes on in the background / agy review)
  return Promise.race([told, new Promise<boolean>((res) => setTimeout(() => res(false), 20_000).unref?.())])
}

let timers = false
/** ★ The periodic checks, started once with the agent (not with the team socket: a PC may host without one / agy) */
export function startPeerTimers(): void {
  if (timers) return
  timers = true
  setInterval(() => void peerCheckNow().catch(() => undefined), PEER_CHECK_MS).unref()
}

/**
 * ★★ A phone was revoked: end every cross-PC member it set up (2026-12-08 security review).
 *   B: its invites are cancelled and the members hosted through them leave (the lead's PC is told and loses its way in).
 *   A: the members it added from another PC are taken out (that PC is told to let them go and loses its way in).
 * ⚠️ Only what this phone set up (round 1: members another phone added to the same team stay).
 * ⚠️ Never throws (the revocation itself stands whatever happens here).
 * @returns how many invites were cancelled and how many members ended
 */
export function endPeerLinksSetUpBy(device: string): { invites: number; members: number } {
  let members = 0
  const invites = cancelInvitesBy(device)
  const remoteByTeam = new Map<Team, RemoteMember[]>()
  for (const what of takeSetUpBy(device)) {
    try {
      const m = /^(hosted|remote):([^/]+)\/(.+)$/.exec(what)
      if (!m) continue
      const team = teamById(m[2]!)
      if (!team) continue
      if (m[1] === 'hosted') {
        if (!peerLed(team)) continue
        const member = team.members.find((x) => x.name === m[3])
        if (!member) continue
        // ★ Not quietly: the lead's PC hears that this member left (`memberRemoved`)
        removeMember(member.sessionId)
        console.log(`[team] member removed team=${team.id} ${member.name} (the phone that invited it was revoked)`)
        members++
        continue
      }
      if (peerLed(team)) continue
      const member = (team.remote ?? []).find((x) => x.name === m[3])
      if (member) remoteByTeam.set(team, [...(remoteByTeam.get(team) ?? []), member])
    } catch (err) {
      console.log(`[team] could not end a link set up by a revoked phone (${what}): ${logText(err)}`)
    }
  }
  for (const [team, list] of remoteByTeam) {
    try {
      // ★ Not quietly: the member's PC is told to let them go (`remoteRemoved`); the lead is told once
      remoteLeft(team, list, 'それを足したスマホが失効した', 'the phone that added them was revoked', false)
      members += list.length
    } catch (err) {
      console.log(`[team] could not end a link set up by a revoked phone (team ${team.id}): ${logText(err)}`)
    }
  }
  if (members > 0) changed()
  return { invites, members }
}
