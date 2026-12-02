// Usage limit lines (`usageLimits.ts`): memory only, while the profile is in a team; the one decision (`overLines`);
// the phone's endpoint.
//
// ★ Mutations targeted by name:
//   (1) a line drawn for a profile in no team
//   (2) a line that outlives its team (a later team inherits it)
//   (3) a percent rounded or clamped instead of refused (`80.5`, `0`, `150`, `'80'`)
//   (4) `>` instead of `>=` (exactly on the line is "reached")
//   (5) a lead on another PC counted as this PC's profile

import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import type { ToolUsage, UsageWindow } from '../../shared/types.ts'
import { isLimitPercent, limitWindowOf, overLines } from '../../shared/usageLimit.ts'
import type { Identity } from './auth.ts'
import type { Ctx } from './router.ts'
import { HttpError } from './router.ts'
import { usageLimitRoute } from './routes/usage.ts'
import { addHostedMembers, createTeam, disbandTeam, removeMember, resetTeamsForTest } from './team.ts'
import { limitMark, mayDrawLimit, pruneUsageLimits, resetUsageLimits, setUsageLimit, teamsOfProfile, usageLimitFor, usageLimits, type TeamsOfProfile } from './usageLimits.ts'

const week = (p: number): UsageWindow => ({ minutes: 10080, usedPercent: p, resetsAt: '2026-12-08T00:00:00.000Z' })
const five = (p: number): UsageWindow => ({ minutes: 300, usedPercent: p, resetsAt: '2026-12-01T20:00:00.000Z' })

/** Teams as plain objects: which profiles each holds */
function fakeTeams(t: { after: (fn: () => void) => void }) {
  const live = new Map<object, Array<[ToolUsage['tool'], string]>>()
  const of: TeamsOfProfile = (tool, account) => [...live].filter(([, ps]) => ps.some(([a, b]) => a === tool && b === account)).map(([team]) => team)
  resetUsageLimits(of)
  t.after(() => resetUsageLimits())
  return {
    make(...profiles: Array<[ToolUsage['tool'], string]>): object {
      const team = {}
      live.set(team, profiles)
      return team
    },
    /** A team ends (team.ts tells `pruneUsageLimits` at once) */
    end(team: object) {
      live.delete(team)
      pruneUsageLimits()
    },
  }
}

test('the two windows every tool reports; nothing else gets a line', () => {
  assert.equal(limitWindowOf(10080), 'week')
  assert.equal(limitWindowOf(300), 'five')
  assert.equal(limitWindowOf(1440), undefined)
})

test('★ (3) a percent is a whole number 1–100, never rounded or clamped', () => {
  for (const ok of [1, 50, 80, 100]) assert.equal(isLimitPercent(ok), true, String(ok))
  for (const bad of [0, -1, 101, 80.5, Number.NaN, Infinity, '80', null, undefined]) assert.equal(isLimitPercent(bad), false, String(bad))
})

test('★ (4) at or over the line is "reached"; each window against its own line', () => {
  const limit = { tool: 'claude' as const, account: '.claude-r', week: 80 }
  assert.deepEqual(overLines([week(80), five(99)], limit), [{ window: 'week', usedPercent: 80, line: 80 }])
  // ★ The shown (rounded) percent: 79.4 shows 79% (under), 79.5 shows 80% (over)
  assert.deepEqual(overLines([week(79.4)], limit), [])
  assert.equal(overLines([week(79.5)], limit).length, 1)
  assert.deepEqual(overLines([week(90)], undefined), [])
  assert.deepEqual(overLines([week(10), five(61)], { five: 60 }), [{ window: 'five', usedPercent: 61, line: 60 }])
})

test('★ (1) a line is drawn only for a profile in a team; clearing is always allowed', (t) => {
  const teams = fakeTeams(t)
  assert.equal(mayDrawLimit('codex', '.codex'), false)
  assert.deepEqual(setUsageLimit('codex', '.codex', { week: 80 }), { ok: false, reason: 'not-in-team' })
  assert.deepEqual(usageLimits(), [])
  teams.make(['claude', '.claude-r'], ['codex', '.codex'])
  assert.equal(mayDrawLimit('codex', '.codex'), true)
  assert.deepEqual(setUsageLimit('codex', '.codex', { week: 80 }), { ok: true, limit: { tool: 'codex', account: '.codex', week: 80 } })
  assert.deepEqual(usageLimitFor('codex', '.codex'), { tool: 'codex', account: '.codex', week: 80 })
  // The whole entry is replaced
  setUsageLimit('codex', '.codex', { five: 50 })
  assert.deepEqual(usageLimitFor('codex', '.codex'), { tool: 'codex', account: '.codex', five: 50 })
  assert.deepEqual(setUsageLimit('codex', '.codex', {}), { ok: true })
  assert.equal(usageLimitFor('codex', '.codex'), undefined)
})

test('★ (2) a line ends the moment its profile is in no team; a later team never inherits it', (t) => {
  const teams = fakeTeams(t)
  const a = teams.make(['claude', '.claude-r'])
  setUsageLimit('claude', '.claude-r', { week: 80 })
  // ★ A second team holding the profile before the first ends carries the line on — even when nobody looked meanwhile
  const b = teams.make(['claude', '.claude-r'])
  teams.end(a)
  assert.deepEqual(usageLimitFor('claude', '.claude-r'), { tool: 'claude', account: '.claude-r', week: 80 })
  teams.end(b)
  assert.equal(usageLimitFor('claude', '.claude-r'), undefined)
  // ★ A gap ends it, even when nobody looked in between
  const c = teams.make(['claude', '.claude-r'])
  setUsageLimit('claude', '.claude-r', { week: 70 })
  teams.end(c)
  teams.make(['claude', '.claude-r'])
  assert.equal(usageLimitFor('claude', '.claude-r'), undefined)
  assert.deepEqual(usageLimits(), [])
})

test('★ a line asked for before a team changed is refused; asked again, it is drawn (codex r2–r3)', (t) => {
  const teams = fakeTeams(t)
  const a = teams.make(['codex', '.codex'])
  // the route reads the usage here; meanwhile A ends and the profile joins B
  let since = limitMark()
  teams.end(a)
  const b = teams.make(['codex', '.codex'])
  assert.deepEqual(setUsageLimit('codex', '.codex', { week: 80 }, since), { ok: false, reason: 'changed' })
  assert.equal(usageLimitFor('codex', '.codex'), undefined)
  assert.match(limitMark(), /^[0-9a-f]{12}\.\d+$/)
  // a profile that leaves and comes back to the same team meanwhile: refused too
  since = limitMark()
  pruneUsageLimits()
  assert.deepEqual(setUsageLimit('codex', '.codex', { week: 80 }, since), { ok: false, reason: 'changed' })
  // without a change meanwhile it is drawn
  assert.equal(setUsageLimit('codex', '.codex', { week: 80 }, limitMark()).ok, true)
  teams.end(b)
})

test('★ (5) the real teams: a local lead and local members count; a lead on another PC does not', (t) => {
  resetTeamsForTest()
  resetUsageLimits()
  t.after(() => {
    resetTeamsForTest()
    resetUsageLimits()
  })
  const made = createTeam(
    { tool: 'codex', sessionId: 'codex-h-1', account: '.codex' },
    [{ sessionId: 'c2', tool: 'claude', account: '.claude-r', pid: 1, procStart: 'x' }],
    undefined,
  )
  assert.ok(made.ok)
  assert.equal(teamsOfProfile('codex', '.codex').length, 1)
  assert.equal(teamsOfProfile('claude', '.claude-r').length, 1)
  assert.equal(teamsOfProfile('agy', 'agy').length, 0)
  const hosted = createTeam(
    { tool: 'peer', sessionId: 'peer:ab:x', account: 'Claude · .claude-s', peer: 'ab', machine: 'pc-b', short: 'x', boot: 'b' },
    [{ sessionId: 'g1', tool: 'agy', account: 'agy', pid: 2, procStart: 'y' }],
    undefined,
    Date.now(),
    [],
    [],
    [],
    { id: 'feedbeef', names: ['m1'] },
  )
  assert.ok(hosted.ok)
  assert.equal(teamsOfProfile('agy', 'agy').length, 1)
  assert.equal(teamsOfProfile('claude', 'Claude · .claude-s').length, 0)
  setUsageLimit('claude', '.claude-r', { week: 80 })
  disbandTeam(made.team.id)
  assert.equal(usageLimitFor('claude', '.claude-r'), undefined)
  // ★ A member leaving a team that goes on (and coming back) does not bring its line back (agy review)
  assert.ok(hosted.ok)
  const second = addHostedMembers(hosted.team, [{ sessionId: 'g2', tool: 'codex', account: '.codex' }], ['m2'], { waiting: [], waitingNow: [], cardless: [] })
  assert.ok(second.ok)
  setUsageLimit('agy', 'agy', { week: 70 })
  removeMember('g1')
  assert.equal(usageLimitFor('agy', 'agy'), undefined)
  addHostedMembers(hosted.team, [{ sessionId: 'g3', tool: 'agy', account: 'agy', pid: 3, procStart: 'z' }], ['m3'], { waiting: [], waitingNow: [], cardless: [] })
  assert.equal(usageLimitFor('agy', 'agy'), undefined)
})

const PHONE: Identity = { login: 'a@example.com', deviceId: '5mrRnXP20fRrDRbpzeVE2O21n1M9yPCbc24GQvl-rNQ', via: 'device' }

function bodyCtx(body: unknown): Ctx {
  const req = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')]) as unknown as IncomingMessage
  Object.assign(req, { headers: { 'content-type': 'application/json' } })
  return { req, res: {} as ServerResponse, url: new URL('http://agent/usage/limit'), params: {}, identity: PHONE }
}

const reported: ToolUsage[] = [
  { tool: 'codex', account: '.codex', windows: [week(10)], at: '2026-12-01T00:00:00.000Z' },
  { tool: 'agy', account: 'agy', windows: [week(10)], at: '2026-12-01T00:00:00.000Z' },
]
const profiles = async () => reported

async function status(p: Promise<unknown>): Promise<number> {
  try {
    await p
    return 200
  } catch (err) {
    if (err instanceof HttpError) return err.status
    throw err
  }
}

test('the endpoint: a reported profile in a team, valid lines only', async (t) => {
  const teams = fakeTeams(t)
  teams.make(['codex', '.codex'], ['claude', '.claude-x'])
  // in a team, but this PC reports no such profile
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'claude', account: '.claude-x', week: 80 }), profiles)), 404)
  // in no team: refused before anything is read
  let read = false
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'claude', account: '.claude-y', week: 80 }), async () => ((read = true), reported))), 409)
  assert.equal(read, false)
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'agy', account: 'agy', week: 80 }), profiles)), 409)
  // ★ Two profiles with one label on this PC: no line (which one it is for cannot be told)
  const twice = async () => [...reported, reported[0]!]
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 80 }), twice)), 409)
  for (const bad of [{ tool: 'codex', account: '.codex', week: 0 }, { tool: 'codex', account: '.codex', week: '80' }, { tool: 'codex', account: '.codex', five: 80.5 }, { tool: 'x', account: '.codex', week: 80 }, { tool: 'codex', week: 80 }]) {
    assert.equal(await status(usageLimitRoute(bodyCtx(bad), profiles)), 400, JSON.stringify(bad))
  }
  assert.deepEqual(await usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 80, five: null }), profiles), {
    ok: true,
    limits: [{ tool: 'codex', account: '.codex', week: 80 }],
  })
  // ★ The phone's mark: a cap edited on a reading from before a team changed is refused (codex)
  const before = limitMark()
  pruneUsageLimits()
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 70, since: before }), profiles)), 409)
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 70, since: limitMark() }), profiles)), 200)
  // ★ Any other mark is refused: one from before a restart (another run) or made up; a non-string is a bad request
  // (another run with the same count: only the run differs)
  const sameCount = `000000000000.${limitMark().split('.')[1]}`
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 70, since: sameCount }), profiles)), 409)
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 70, since: '' }), profiles)), 400)
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 70, since: 5 }), profiles)), 400)
  // ★ A clear with an old mark is refused too (it would remove a cap set for the new team)
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: null, since: before }), profiles)), 409)
  assert.deepEqual(usageLimitFor('codex', '.codex'), { tool: 'codex', account: '.codex', week: 70 })
  // ★ The cap the phone showed must be the cap now (another phone changed it meanwhile / codex r5)
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: null, expect: { week: 80 } }), profiles)), 409)
  assert.deepEqual(usageLimitFor('codex', '.codex'), { tool: 'codex', account: '.codex', week: 70 })
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 60, expect: null }), profiles)), 409)
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 60, expect: { week: 70 } }), profiles)), 200)
  assert.equal(await status(usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: 60, expect: 'x' }), profiles)), 400)
  // ★ Clearing needs neither a report nor a team
  assert.deepEqual(await usageLimitRoute(bodyCtx({ tool: 'codex', account: '.codex', week: null }), async () => []), { ok: true, limits: [] })
})
