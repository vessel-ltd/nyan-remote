// ★ The phone's team controls (2026-11-29 / docs/TEAM.md §11)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { looksLikeCommand, type AgentFeature, type SessionSummary } from '../../../shared/types.ts'
import { teamAnswerChip, teamChip, teamCreateText, teamMenu } from './team.ts'

const F: AgentFeature[] = ['team-controls', 'codex-send', 'agy-send']
const row = (over: Partial<SessionSummary> = {}): SessionSummary => ({ sessionId: 's1', live: true, sendRoute: 'keys', ...over }) as SessionSummary

test('★ no agent mark, no team item (fail-closed)', () => {
  assert.deepEqual(teamMenu(row(), []), [])
  assert.deepEqual(teamMenu(row(), undefined), [])
  assert.deepEqual(teamMenu(undefined, F), [])
})

test('★ the lead: disband (confirmed); a member: leave (confirmed) — only what the PC can do too', () => {
  const lead = teamMenu(row({ team: { id: '1f0f291e', role: 'lead' } }), F)
  assert.deepEqual(lead.map((i) => i.kind), ['disband'])
  assert.ok(lead[0]!.confirm?.danger)
  const mem = teamMenu(row({ team: { id: '1f0f291e', role: 'member', name: 'm2' } }), F)
  assert.deepEqual(mem.map((i) => i.kind), ['leave'])
  assert.ok(mem[0]!.confirm)
})

test('★ "make a team" only for a running session the box can send to, never for one in a team', () => {
  assert.deepEqual(teamMenu(row(), F).map((i) => i.kind), ['create'])
  assert.deepEqual(teamMenu(row({ live: false }), F), [])
  assert.deepEqual(teamMenu(row(), F, false), [], 'not on an approval-only placeholder row')
  assert.deepEqual(teamMenu(row({ tool: 'agy', sendRoute: undefined }), F), [], 'an agy row the relay did not announce')
  assert.deepEqual(teamMenu(row({ tool: 'codex' }), ['team-controls']), [], 'Codex without the agent’s send mark')
  assert.deepEqual(teamMenu(row({ tool: 'codex' }), F).map((i) => i.kind), ['create'])
})

test('★ the request never starts like a command (the agent refuses those), per tool', () => {
  for (const tool of [undefined, 'codex', 'agy'] as const) {
    const text = teamCreateText({ tool })
    assert.equal(looksLikeCommand(text), null, text)
    assert.match(text, /nyan-team/)
  }
  assert.match(teamCreateText({ tool: 'codex' }), /^\$nyan-team/, 'Codex is named its skill')
})

test('★ chips: the row’s place, and who answers a card', () => {
  assert.match(teamChip({ id: '1f0f291e', role: 'lead' })!, /1f0f/)
  assert.match(teamChip({ id: '1f0f291e', role: 'member', name: 'm1' })!, /m1 · 1f0f/)
  assert.equal(teamChip(undefined), undefined)
  assert.equal(teamAnswerChip({ teamAnswer: 'leader' })?.mine, false)
  assert.equal(teamAnswerChip({ teamAnswer: 'human' })?.mine, true)
  assert.equal(teamAnswerChip({}), undefined)
})
