import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ToolUsage } from '../../../shared/types.ts'
import { canDraw, groupUsage, lineOf, lineText, machineLines, planLabel, readUsageCache, usageCacheKey, usageCacheText, windowLines, windowName } from './usage.ts'

const NOW = Date.parse('2026-11-17T02:00:00Z')
const week = (pct: number, resetsAt = '2026-11-22T02:00:00.000Z') => ({ minutes: 10080, usedPercent: pct, resetsAt })
const five = (pct: number) => ({ minutes: 300, usedPercent: pct, resetsAt: '2026-11-17T05:00:00.000Z' })

test('one account across profiles and machines is one group; the freshest reading wins', () => {
  const r: ToolUsage = { tool: 'claude', account: '.claude-r', accountKey: 'a1', windows: [week(9)], at: '2026-11-17T01:00:00.000Z' }
  const rs: ToolUsage = { tool: 'claude', account: '.claude-rs', accountKey: 'a1', windows: [week(12)], at: '2026-11-17T01:30:00.000Z' }
  const s: ToolUsage = { tool: 'claude', account: '.claude-s', accountKey: 'a2', windows: [five(20), week(80)], at: '2026-11-17T01:42:00.000Z' }
  const g = groupUsage([{ machine: 'pc-a', usage: [r, s] }, { machine: 'pc-b', usage: [rs] }], NOW)
  assert.deepEqual(
    g.map((x) => [x.names, x.windows.map((w) => [w.minutes, w.usedPercent])]),
    [
      // the fullest week first
      [['pc-a: .claude-s'], [[10080, 80], [300, 20]]],
      [['pc-a: .claude-r', 'pc-b: .claude-rs'], [[10080, 12]]],
    ],
  )
})

test('Claude before Codex; no account key is its own group; a passed reset is dropped', () => {
  const codex: ToolUsage = { tool: 'codex', account: '.codex', plan: 'prolite', windows: [week(54)], at: '2026-11-17T01:00:00.000Z' }
  const lone: ToolUsage = { tool: 'claude', account: '.claude', windows: [week(1, '2026-11-17T01:59:00.000Z')], at: '2026-11-10T00:00:00.000Z' }
  const g = groupUsage([{ machine: 'pc-a', usage: [codex, lone] }, { machine: 'pc-b', usage: [{ ...lone }] }], NOW)
  assert.deepEqual(g.map((x) => [x.tool, x.names.length, x.windows.length]), [['claude', 1, 0], ['claude', 1, 0], ['codex', 1, 1]])
  assert.equal(g[2]!.plan, 'prolite')
})

test('window names: a week, hours, days', () => {
  assert.match(windowName(10080), /週|Week/)
  assert.match(windowName(300), /5/)
  assert.match(windowName(2880), /2/)
})

test('who is logged in comes with the freshest reading; plan names as /status shows them', () => {
  const old: ToolUsage = { tool: 'claude', account: '.claude', accountKey: 'a1', email: 'old@example.com', windows: [week(9)], at: '2026-11-17T01:00:00.000Z' }
  const fresh: ToolUsage = { tool: 'claude', account: '.claude-r', accountKey: 'a1', plan: 'claude_team', org: 'Example Org', email: 'user@example.com', windows: [week(10)], at: '2026-11-17T01:30:00.000Z' }
  const [g] = groupUsage([{ machine: 'pc-a', usage: [old, fresh] }], NOW)
  assert.deepEqual([g!.email, g!.org, g!.plan], ['user@example.com', 'Example Org', 'claude_team'])
  assert.equal(planLabel('claude', 'claude_team'), 'Team')
  assert.equal(planLabel('claude', 'claude_max'), 'Max')
  assert.equal(planLabel('codex', 'prolite'), 'Pro 100')
  // Not seen in /status: shown as sent
  assert.equal(planLabel('codex', 'plus'), 'plus')
  assert.equal(planLabel('claude', 'something-else'), 'something-else')
})

test('★ the usage cache: per agent, broken shapes dropped, removed machines forgotten, other entries kept', () => {
  const good = { tool: 'codex', account: '.codex', windows: [{ minutes: 300, usedPercent: 12, resetsAt: '2026-12-01T10:00:00Z' }], at: '2026-12-01T06:00:00Z' }
  const a = { machine: 'pc-a', usage: [good as never] }
  const b = { machine: 'pc-b', usage: [] }
  // ★ Setting one keeps the others already stored (another tab), and drops machines no longer listed
  const stored = JSON.stringify({ kb: b, gone: b })
  assert.deepEqual(readUsageCache(usageCacheText(stored, 'ka', a, ['ka', 'kb'])), { ka: a, kb: b })
  assert.deepEqual(readUsageCache(usageCacheText(JSON.stringify({ ka: a, kb: b }), 'ka', undefined, ['ka', 'kb'])), { kb: b })
  // ★ Re-pairing the endpoint to another agent is another key
  const e = { id: 'e1', url: 'https://pc-a.example.ts.net' }
  assert.notEqual(usageCacheKey({ ...e, relay: { agentPublicKey: 'k1' } }), usageCacheKey({ ...e, relay: { agentPublicKey: 'k2' } }))
  assert.notEqual(usageCacheKey(e), usageCacheKey({ ...e, url: 'https://pc-b.example.ts.net' }))
  assert.deepEqual(readUsageCache(null), {})
  assert.deepEqual(readUsageCache('{'), {})
  assert.deepEqual(readUsageCache('[]'), {})
  // ⚠️ One broken reading drops that machine (it would be rendered as-is)
  const broken = (u: object) => readUsageCache(JSON.stringify({ ka: { machine: 'pc-a', usage: [{ ...good, ...u }] } }))
  assert.deepEqual(broken({ windows: [{ minutes: 'x' }] }), {})
  assert.deepEqual(broken({ tool: 'other' }), {})
  assert.deepEqual(broken({ email: 5 }), {})
  assert.deepEqual(broken({ at: 'yesterday' }), {}, '⚠️ an unparseable time would beat fresh readings (NaN)')
  assert.deepEqual(broken({ windows: [{ minutes: 300, usedPercent: 1, resetsAt: 'soon' }] }), {})
})

// ── ★ Usage limit lines (2026-12-01) ──────────────────────────────────────────────────────────────────────────

test('★ lines: each profile of a group keeps its machine; ticks and "over" follow the lines; no line keeps the 80 % warning', () => {
  const at = '2026-12-01T00:00:00.000Z'
  const wk = (p: number) => ({ minutes: 10080, usedPercent: p, resetsAt: '2099-01-01T00:00:00.000Z' })
  const groups = groupUsage(
    [
      { id: 'A', machine: 'pc-a', usage: [{ tool: 'claude', account: '.claude-r', accountKey: 'k1', windows: [wk(72)], at }] },
      { id: 'B', machine: 'pc-b', usage: [{ tool: 'claude', account: '.claude', accountKey: 'k1', windows: [wk(72)], at }] },
    ],
    Date.parse(at),
  )
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0]!.profiles, [
    { id: 'A', machine: 'pc-a', tool: 'claude', account: '.claude-r' },
    { id: 'B', machine: 'pc-b', tool: 'claude', account: '.claude' },
  ])
  const lines = { A: machineLines({ limits: [{ tool: 'claude', account: '.claude-r', week: 70 }], drawable: [{ tool: 'claude', account: '.claude-r' }] })!, B: machineLines({ limits: [], drawable: [] })! }
  const [pa, pb] = groups[0]!.profiles
  assert.deepEqual(lineOf(lines.A, pa!), { tool: 'claude', account: '.claude-r', week: 70 })
  assert.equal(lineOf(lines.B, pb!), undefined)
  assert.equal(canDraw(lines.A, pa!), true)
  assert.equal(canDraw(lines.B, pb!), false)
  // over the 70 % line of one profile
  assert.deepEqual(windowLines(wk(72), [lineOf(lines.A, pa!), undefined]), { marks: [70], over: true })
  assert.deepEqual(windowLines(wk(69), [lineOf(lines.A, pa!)]), { marks: [70], over: false })
  // no line: the old 80 % warning
  assert.deepEqual(windowLines(wk(85), [undefined]), { marks: [], over: true })
  assert.deepEqual(windowLines(wk(79), []), { marks: [], over: false })
  // a 5-hour line does not mark the week
  assert.deepEqual(windowLines(wk(79), [{ tool: 'claude', account: '.claude-r', five: 50 }]), { marks: [], over: false })
})

test('★ lines from an answer: wrong shapes are dropped; an older agent has none', () => {
  assert.deepEqual(
    machineLines({
      limits: [{ tool: 'codex', account: '.codex', week: 80 }, { tool: 'x', account: 'y', week: 80 }, { tool: 'agy', account: 'agy', week: 500 }, 'junk'],
      drawable: [{ tool: 'agy', account: 'agy' }, { tool: 'agy' }],
    }),
    { limits: [{ tool: 'codex', account: '.codex', week: 80 }], drawable: [{ tool: 'agy', account: 'agy' }] },
  )
  assert.deepEqual(machineLines({}), { limits: [], drawable: [] })
  // ★ The PC's mark is kept as is (opaque); anything else is dropped
  assert.equal(machineLines({ mark: 'a1b2c3d4e5f6.3' }).mark, 'a1b2c3d4e5f6.3')
  for (const bad of [3, '', null, 'x'.repeat(65)]) assert.equal(machineLines({ mark: bad }).mark, undefined, String(bad))
  assert.equal(lineText({ tool: 'codex', account: '.codex', week: 80, five: 60 }), '週 80% · 5時間 60%')
  assert.equal(lineText(undefined), undefined)
})

test('★ two PCs with one name and no login key stay two groups (their numbers are not mixed)', () => {
  const at = '2026-12-01T00:00:00.000Z'
  const wk = (p: number) => ({ minutes: 10080, usedPercent: p, resetsAt: '2099-01-01T00:00:00.000Z' })
  const groups = groupUsage(
    [
      { id: 'A', machine: 'ubuntu', usage: [{ tool: 'codex', account: '.codex', windows: [wk(98)], at }] },
      { id: 'B', machine: 'ubuntu', usage: [{ tool: 'codex', account: '.codex', windows: [wk(5)], at }] },
    ],
    Date.parse(at),
  )
  assert.equal(groups.length, 2)
  assert.deepEqual(groups.map((g) => g.profiles.map((p) => p.id)).sort(), [['A'], ['B']])
})
