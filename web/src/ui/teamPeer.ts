// ★★ Teams across PCs from the phone (2026-11-30 / docs/TEAM.md §12 / beta; open without Plus since 2026-12-06).
//
// A team is made on its lead's PC as always (§11). The phone then adds sessions **on another PC** to it: it is the one
// party both PCs already trust, so it introduces them — once — and they talk over the relay from then on, without it:
//   1. the member PC (B): `peerInvite` — "let the lead's PC (its key, from this phone's QR) reach these sessions"
//   2. the lead's PC (A): `teamAddPeers` — "these sessions on B join the team"; A dials B and claims the invite
//   ⚠️ If 2 fails, the invite is cancelled on B (it would expire by itself in 3 minutes anyway).
// ⚠️ Both PCs need the `team-peer` mark (a relay) and a relay this phone knows (from its QR): agents
//    meet only over relays in this beta. No mark ⇒ no menu item (fail-closed).

import type { AgentFeature, SessionSummary } from '../../../shared/types.ts'
import { t } from '../../../shared/i18n.ts'
import type { PeerPc, Transport } from '../transport/index.ts'

/** A PC the phone could add members from */
export interface PeerHost {
  endpointId: string
  machine: string
  pc: PeerPc
  transport: Pick<Transport, 'peerInvite' | 'peerInviteCancel'>
  /** Its running sessions that are in no team */
  sessions: SessionSummary[]
}

interface EndpointView {
  endpointId: string
  machine?: string
  relay?: { url: string; agentPublicKey: string }
  features?: readonly AgentFeature[]
  sessions: readonly SessionSummary[]
}

/** ★ This PC as another PC will know it (its relay and key from this phone's QR), or undefined when it cannot link */
export function peerPcOf(e: Pick<EndpointView, 'machine' | 'relay' | 'features'>): PeerPc | undefined {
  if (!e.relay || !(e.features?.includes('team-peer') ?? false)) return undefined
  return { key: e.relay.agentPublicKey, relay: e.relay.url, machine: e.machine ?? '' }
}

/**
 * ★ The other PCs whose sessions may join a team led on `here`: both PCs carry `team-peer` and have a relay; only
 *   running sessions in no team. A PC with no such session is not listed.
 */
export function peerHosts(
  here: Pick<EndpointView, 'endpointId' | 'relay' | 'features'>,
  others: readonly (EndpointView & { transport: PeerHost['transport'] })[],
): PeerHost[] {
  if (!peerPcOf({ ...here, machine: '' })) return []
  const out: PeerHost[] = []
  for (const e of others) {
    if (e.endpointId === here.endpointId) continue
    const pc = peerPcOf(e)
    // ⚠️ The same PC under two entries (old and new) is not "another PC"
    if (!pc || pc.key === here.relay!.agentPublicKey) continue
    const sessions = e.sessions.filter((s) => s.live && !s.team)
    if (sessions.length === 0) continue
    out.push({ endpointId: e.endpointId, machine: e.machine ?? '?', pc, transport: e.transport, sessions })
  }
  return out
}

export type AddPeersResult = { ok: true; members: string[]; told?: boolean } | { ok: false; reason: string }

/**
 * ★★ The introduction: invite on B, then add on A; on a failure at A the invite on B is cancelled (best effort).
 * ⚠️ Never retried (a second try would make a second invite; the user presses again).
 */
export async function addPeerMembers(o: {
  lead: { transport: Pick<Transport, 'teamAddPeers'>; sessionId: string; teamId: string; pc: PeerPc }
  host: PeerHost
  sessions: string[]
  /** ★ The person's choice in the picker (absent = the person answers their approvals) */
  approvals?: '3h' | '24h'
}): Promise<AddPeersResult> {
  if (o.sessions.length === 0) return { ok: false, reason: t('セッションを選んでください', 'Pick sessions.') }
  let invite: string
  try {
    invite = (await o.host.transport.peerInvite({ team: o.lead.teamId, lead: o.lead.pc, sessions: o.sessions, ...(o.approvals ? { approvals: o.approvals } : {}) })).invite
  } catch (err) {
    return { ok: false, reason: `${o.host.machine}: ${err instanceof Error ? err.message : String(err)}` }
  }
  try {
    const r = await o.lead.transport.teamAddPeers(o.lead.sessionId, { team: o.lead.teamId, peer: o.host.pc, invite, sessions: o.sessions })
    return { ok: true, members: r.members, ...(r.told === undefined ? {} : { told: r.told }) }
  } catch (err) {
    void o.host.transport.peerInviteCancel(invite).catch(() => undefined)
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

/** ★ The picker's explanation (what the user agrees to) */
export function addPeersExplain(machine: string): string {
  return t(
    `選んだ ${machine} のセッションが、このチームのリーダーから頼まれるようになります（チームが続く間だけ。PC どうしは relay で直接やりとりします）。ベータ機能です。`,
    `The sessions you pick on ${machine} will take work from this team’s lead (while the team lasts; the two PCs talk directly over the relay). This is a beta feature.`,
  )
}

/** ★ The approvals choice in the picker (the person decides here, for these members only) */
export function approvalsChoices(): { value: '' | '3h' | '24h'; label: string }[] {
  return [
    { value: '', label: t('承認は自分で答える', 'I answer their approvals') },
    { value: '3h', label: t('3時間 リーダーに任せる（Bash も含む・計画は人）', 'Let the lead answer for 3 hours (Bash too; plans stay mine)') },
    { value: '24h', label: t('24時間 リーダーに任せる（Bash も含む・計画は人）', 'Let the lead answer for 24 hours (Bash too; plans stay mine)') },
  ]
}
