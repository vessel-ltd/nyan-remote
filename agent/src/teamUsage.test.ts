// The usage lines a team's lead reads (`teamUsage.ts`).
//
// ★ Mutations targeted by name:
//   (1) a note with no line drawn, or under it
//   (2) the lead's note for a lead on another PC (its own PC says it)
//   (3) a reading taken when no line holds (a needless read on every report)
//   (4) a failed reading breaking the report

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { ToolUsage } from '../../shared/types.ts'
import type { Team, TeamMember } from './team.ts'
import { leadOverText, memberOverText, usageNotes } from './teamUsage.ts'
import { resetUsageLimits, setUsageLimit } from './usageLimits.ts'

const wk = (p: number) => ({ minutes: 10080, usedPercent: p, resetsAt: '2099-01-01T00:00:00.000Z' })
const row = (tool: ToolUsage['tool'], account: string, p: number): ToolUsage => ({ tool, account, windows: [wk(p)], at: '2026-12-01T00:00:00.000Z' })

const member: TeamMember = { name: 'm1', sessionId: 's1', tool: 'codex', account: '.codex' }
const team = (leader: Team['leader']): Team => ({ id: 't1', leader, members: [member], createdAtMs: 0 })
const localLead = team({ tool: 'claude', sessionId: 'l', account: '.claude-r', pid: 1, procStart: 'x' })
const peerLead = team({ tool: 'peer', sessionId: 'peer:a:x', account: 'Claude · .claude-r', peer: 'a', machine: 'pc-a', short: 'x', boot: 'b' })

function setup(t: { after: (fn: () => void) => void }) {
  const live = {}
  resetUsageLimits(() => [live])
  t.after(() => resetUsageLimits())
}

test('★ (1) a note only for a profile over its own line', async (t) => {
  setup(t)
  setUsageLimit('codex', '.codex', { week: 80 })
  const reads = { n: 0 }
  const deps = (rows: ToolUsage[]) => ({ readings: async (_tools: ReadonlySet<ToolUsage['tool']>) => (reads.n++, rows) })
  assert.deepEqual(await usageNotes(localLead, member, deps([row('codex', '.codex', 79)])), [])
  const notes = await usageNotes(localLead, member, deps([row('codex', '.codex', 80), row('claude', '.claude-r', 99)]))
  // the lead has no line: no note for it, however full
  assert.equal(notes.length, 1)
  // ★ The shown percent counts: 79.6 is "80%" on screen, so it is over an 80 % line (the phone and status agree)
  assert.equal((await usageNotes(localLead, member, deps([row('codex', '.codex', 79.6)]))).length, 1)
  // ★ Two homes with one label: no note (which login it is cannot be told)
  assert.deepEqual(await usageNotes(localLead, member, deps([row('codex', '.codex', 90), row('codex', '.codex', 10)])), [])
  assert.match(notes[0]!, /m1/)
  assert.match(notes[0]!, /80%/)
})

test('★ (2) the note on the lead itself: a lead on this PC only', async (t) => {
  setup(t)
  setUsageLimit('claude', '.claude-r', { week: 70 })
  const rows = [row('claude', '.claude-r', 75), row('codex', '.codex', 10)]
  const local = await usageNotes(localLead, undefined, { readings: async () => rows })
  // ★ Two profiles of one login: the freshest reading counts (the lead's own file can be an hour old)
  const lead = { ...row('claude', '.claude-r', 50), accountKey: 'k', at: '2026-12-01T00:00:00.000Z' }
  const sibling = { ...row('claude', '.claude-rs', 90), accountKey: 'k', at: '2026-12-01T01:00:00.000Z' }
  assert.equal((await usageNotes(localLead, undefined, { readings: async () => [lead, sibling] })).length, 1)
  assert.equal(local.length, 1)
  assert.equal(local[0], leadOverText('claude', '.claude-r', [{ window: 'week', usedPercent: 75, line: 70 }]))
  assert.deepEqual(await usageNotes(peerLead, undefined, { readings: async () => rows }), [])
})

test('★ (3)(4) no line on the member or the lead: no reading; only the tools needed; a failed reading leaves the notes out', async (t) => {
  setup(t)
  let read = false
  assert.deepEqual(await usageNotes(localLead, member, { readings: async () => ((read = true), []) }), [])
  assert.equal(read, false)
  // ★ A line on another profile only: still no reading (codex · agy review: any line on the PC made every report wait)
  setUsageLimit('agy', 'agy', { week: 50 })
  assert.deepEqual(await usageNotes(localLead, member, { readings: async () => ((read = true), []) }), [])
  assert.equal(read, false)
  let asked: string[] = []
  setUsageLimit('claude', '.claude-r', { week: 50 })
  await usageNotes(localLead, member, { readings: async (tools) => ((asked = [...tools]), []) })
  assert.deepEqual(asked, ['claude'])
  setUsageLimit('codex', '.codex', { week: 80 })
  const logs: string[] = []
  const orig = console.log
  console.log = (...a: unknown[]) => void logs.push(a.join(' '))
  try {
    assert.deepEqual(await usageNotes(localLead, member, { readings: async () => Promise.reject(new Error('boom')) }), [])
  } finally {
    console.log = orig
  }
  assert.ok(logs.some((l) => l.includes('boom')))
})

test('the wording names the member, its profile and both numbers', () => {
  const text = memberOverText(member, [
    { window: 'week', usedPercent: 82.4, line: 80 },
    { window: 'five', usedPercent: 61, line: 60 },
  ])!
  assert.match(text, /m1/)
  assert.match(text, /\.codex/)
  assert.match(text, /82%/)
  assert.match(text, /61%/)
  assert.equal(memberOverText(member, []), undefined)
  // the user's cap, said as "reached" (at the cap counts), never as the plan's limit
  assert.match(text, /使う上限 80%|cap 80%/)
  assert.match(text, /使う上限に達しています|at or over the cap the human set/)
})

// ★ The wiring (codex · agy review: the notes were tested, the callers were not — dropping `about` stayed green).
//   Code lines only (comments carry the same words / CLAUDE.md "a mutation hits a comment").
const code = (rel: string): string =>
  readFileSync(new URL(rel, import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n')

test('★ every member turn report passes the member; reports cross PCs as reports; the lead side adds its line only to those', () => {
  const hooks = code('./teamHooks.ts')
  // Codex turn end, agy turn end: `{ about: member }` right after the guard
  assert.equal((hooks.match(/stillMember,\n\s*\{ about: member \},/g) ?? []).length, 2)
  // Claude: every report but the plan-limit one
  assert.match(hooks, /ours, kind === 'limit' \? \{\} : \{ about: member \}\)/)
  // agy's safety net: a finished turn
  assert.match(hooks, /stillSo, ended\.kind === 'finished' \? \{ about: m \} : \{\}\)/)
  // the notes themselves, before any branch
  assert.match(hooks, /if \(opts\.about \|\| opts\.usage\) \{\n\s*const notes = await usageNotes\(team, opts\.about,/)
  // to a lead on another PC: marked as a report, by the member's name
  assert.match(hooks, /\.\.\.\(opts\.about \? \{ report: opts\.about\.name \} : \{\}\)/)
  const peer = code('./teamPeer.ts')
  assert.match(peer, /\.\.\.\(opts\.report \? \{ report: opts\.report \} : \{\}\)/)
  const route = code('./routes/teamPeer.ts')
  assert.match(route, /tellLeader\(team, text, still, \{ waitForStopped: body\.waitForStopped === true, usage: report !== undefined \}\)/)
  // the guard: this team, and for a report, that member of the asking PC is still in it (codex r5)
  assert.match(route, /teamById\(team\.id\) === team && \(report === undefined \|\| \(team\.remote \?\? \[\]\)\.some\(\(m\) => m\.name === report && m\.peer === fp\)\)/)
  // Codex / agy reports: the same membership, not only the same team (codex r4)
  assert.equal((hooks.match(/const stillMember = \(\): boolean => \{\n\s*const now = membershipOf\(row\.sessionId\)\n\s*return now\?\.team === team && now\.member === member\n/g) ?? []).length, 2)
})
