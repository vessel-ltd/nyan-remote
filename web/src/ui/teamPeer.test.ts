// ★★ Teams across PCs from the phone (2026-11-30 / docs/TEAM.md §12 / beta)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentFeature, SessionSummary } from '../../../shared/types.ts'
import type { PeerInviteBody, TeamAddPeersBody } from '../transport/index.ts'
import { teamChip, teamMenu } from './team.ts'
import { addPeerMembers, peerHosts, peerPcOf, type PeerHost } from './teamPeer.ts'

const F: AgentFeature[] = ['team-controls', 'team-peer']
const relay = (k: string) => ({ url: 'wss://relay.example.com', agentPublicKey: k })
const row = (over: Partial<SessionSummary> = {}): SessionSummary => ({ sessionId: 's1', live: true, title: 't', account: '.claude', project: 'p', ...over }) as SessionSummary
const noTransport = { peerInvite: async () => ({ invite: 'x' }), peerInviteCancel: async () => ({ ok: true }) }

test('★ a PC links only with the `team-peer` mark and a relay this phone knows (fail-closed)', () => {
  assert.deepEqual(peerPcOf({ machine: 'pc-a', relay: relay('KA'), features: F }), { key: 'KA', relay: 'wss://relay.example.com', machine: 'pc-a' })
  assert.equal(peerPcOf({ machine: 'pc-a', relay: relay('KA'), features: ['team-controls'] }), undefined, 'no mark (not Plus, or an old agent)')
  assert.equal(peerPcOf({ machine: 'pc-a', features: F }), undefined, 'Tailscale only')
  assert.equal(peerPcOf({ machine: 'pc-a', relay: relay('KA'), features: undefined }), undefined)
})

test('★ hosts: other PCs with the mark, their running sessions in no team; never this PC under another entry', () => {
  const here = { endpointId: 'a', relay: relay('KA'), features: F }
  const others = [
    { endpointId: 'a', machine: 'pc-a', relay: relay('KA'), features: F, sessions: [row()], transport: noTransport },
    { endpointId: 'a-old', machine: 'pc-a', relay: relay('KA'), features: F, sessions: [row()], transport: noTransport },
    { endpointId: 'b', machine: 'pc-b', relay: relay('KB'), features: F, sessions: [row({ sessionId: 'b1' }), row({ sessionId: 'b2', live: false }), row({ sessionId: 'b3', team: { id: 'x', role: 'member' } })], transport: noTransport },
    { endpointId: 'c', machine: 'pc-c', relay: relay('KC'), features: ['team-controls'] as AgentFeature[], sessions: [row()], transport: noTransport },
    { endpointId: 'd', machine: 'pc-d', relay: relay('KD'), features: F, sessions: [row({ live: false })], transport: noTransport },
  ]
  const hosts = peerHosts(here, others)
  assert.deepEqual(hosts.map((h) => [h.machine, h.sessions.map((s) => s.sessionId)]), [['pc-b', ['b1']]])
  assert.deepEqual(peerHosts({ ...here, features: ['team-controls'] }, others), [], 'this PC cannot link ⇒ nothing')
})

test('★ the menu offers it to a lead only when a host was found', () => {
  const lead = row({ team: { id: '1f0f291e', role: 'lead' } })
  assert.deepEqual(teamMenu(lead, F, true, true).map((i) => i.kind), ['add-peer', 'disband'])
  assert.deepEqual(teamMenu(lead, F, true, false).map((i) => i.kind), ['disband'])
  assert.deepEqual(teamMenu(row({ team: { id: '1f0f291e', role: 'member', name: 'm2' } }), F, true, true).map((i) => i.kind), ['leave'])
})

test('★ chips name the other PC', () => {
  assert.match(teamChip({ id: '1f0f291e', role: 'lead', remoteOn: ['pc-b'] }) ?? '', /pc-b/)
  assert.match(teamChip({ id: '1f0f291e', role: 'member', name: 'm3', leadOn: 'pc-a' }) ?? '', /m3.*pc-a/)
})

test('★★ the introduction: invite on the member PC, then add on the lead’s PC; a refusal there cancels the invite', async () => {
  const calls: string[] = []
  const host: PeerHost = {
    endpointId: 'b',
    machine: 'pc-b',
    pc: { key: 'KB', relay: 'wss://relay.example.com', machine: 'pc-b' },
    sessions: [row({ sessionId: 'b1' })],
    transport: {
      peerInvite: async (b: PeerInviteBody) => {
        calls.push(`invite ${b.team} ${b.lead.key} ${b.sessions.join(',')}${b.approvals ? ` ${b.approvals}` : ''}`)
        return { invite: 'inv1' }
      },
      peerInviteCancel: async (id: string) => {
        calls.push(`cancel ${id}`)
        return { ok: true }
      },
    },
  }
  const lead = (fail: boolean) => ({
    sessionId: 'L',
    teamId: '1f0f291e',
    pc: { key: 'KA', relay: 'wss://relay.example.com', machine: 'pc-a' },
    transport: {
      teamAddPeers: async (sid: string, b: TeamAddPeersBody) => {
        calls.push(`add ${sid} ${b.team} ${b.peer.key} ${b.invite}`)
        if (fail) throw new Error('refused')
        return { ok: true, members: ['m3'], told: true }
      },
    },
  })
  assert.deepEqual(await addPeerMembers({ lead: lead(false), host, sessions: ['b1'] }), { ok: true, members: ['m3'], told: true })
  assert.deepEqual(calls, ['invite 1f0f291e KA b1', 'add L 1f0f291e KB inv1'])
  calls.length = 0
  const r = await addPeerMembers({ lead: lead(true), host, sessions: ['b1'] })
  assert.equal(r.ok, false)
  await new Promise((res) => setImmediate(res))
  assert.deepEqual(calls, ['invite 1f0f291e KA b1', 'add L 1f0f291e KB inv1', 'cancel inv1'])
  assert.equal((await addPeerMembers({ lead: lead(false), host, sessions: [] })).ok, false, 'nothing picked')
  calls.length = 0
  await addPeerMembers({ lead: lead(false), host, sessions: ['b1'], approvals: '3h' })
  assert.equal(calls[0], 'invite 1f0f291e KA b1 3h', '★ the person’s choice goes to the member PC (never via the lead’s PC)')
})
