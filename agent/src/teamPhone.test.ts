// ★ The phone's team controls (2026-11-29 / docs/TEAM.md §11): disband, stop the delegation, leave; row and card marks;
//   a member's push without sound when its lead will answer.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { SessionSummary } from '../../shared/types.ts'
import { createTeam, resetTeamsForTest, teamById } from './team.ts'
import { phoneTeamDisband, phoneTeamLeave } from './routes/teamPhone.ts'
import { markTeam } from './routes/sessions.ts'
import { Readable } from 'node:stream'
import { HttpError, type Ctx } from './router.ts'
import { buildRouter } from './routes/index.ts'

afterEach(() => resetTeamsForTest())

const CX = 'codex-0123456789abcdef-'
const LEAD = `${CX}01a21b76-a407-7fb2-ad45-77ed7bf38329`
const M1 = `${CX}01a21b76-b0fc-7933-b930-80923d808092`
const M2 = `${CX}01a21b76-b0fc-7933-b930-80923d808093`

function team(approvals?: '3h' | '24h') {
  const r = createTeam({ tool: 'codex', sessionId: LEAD, account: '.codex' }, [
    { sessionId: M1, tool: 'codex', account: '.codex' },
    { sessionId: M2, tool: 'codex', account: '.codex' },
  ], approvals)
  assert.ok(r.ok)
  return r.team
}

const ctx = (id: string, body: Record<string, unknown> = {}): Ctx => {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } })
  return { params: { id }, req, identity: { login: 'device:test', deviceId: 'abcd1234', via: 'device' } } as unknown as Ctx
}

async function status(p: Promise<unknown>): Promise<number> {
  try {
    await p
    return 200
  } catch (e) {
    return e instanceof HttpError ? e.status : 500
  }
}

test('★ the routes exist, POST only', () => {
  const r = buildRouter()
  for (const a of ['disband', 'leave']) {
    assert.ok(r.match('POST', `/sessions/x/team/${a}`), a)
    assert.ok(!r.match("GET", `/sessions/x/team/${a}`), `${a}: never GET (a link must not end a team)`)
  }
})

test('★ the lead’s session disbands its team; a member’s session leaves; anything else is 404', async () => {
  const tm = team('3h')
  assert.equal(await status(phoneTeamDisband(ctx(M1, { team: tm.id }))), 404, 'a member cannot disband')
  assert.equal(await status(phoneTeamLeave(ctx(LEAD, { team: tm.id }))), 404, 'the lead is not a member')
  assert.equal(await status(phoneTeamLeave(ctx('nobody', { team: tm.id }))), 404)
  assert.equal(buildRouter().match('POST', '/sessions/x/team/approvals-off') ? 'there' : 'gone', 'gone', 'no phone-only action (user decision)')
  assert.equal(((await phoneTeamLeave(ctx(M1, { team: tm.id }))) as { disbanded: boolean }).disbanded, false)
  assert.deepEqual(tm.members.map((m) => m.sessionId), [M2])
  assert.equal(((await phoneTeamLeave(ctx(M2, { team: tm.id }))) as { disbanded: boolean }).disbanded, true, 'the last member ends the team')
  assert.equal(teamById(tm.id), undefined)
  const t2 = team()
  assert.equal(await status(phoneTeamDisband(ctx(LEAD))), 400, 'the team it was pressed on is required')
  assert.equal(await status(phoneTeamDisband(ctx(LEAD, { team: t2.id }))), 200)
  assert.equal(teamById(t2.id), undefined)
})

test('★ rows say their place in a team', () => {
  const tm = team('24h')
  const row = (sessionId: string): SessionSummary => ({ sessionId }) as SessionSummary
  const [lead, m1, other] = markTeam([row(LEAD), row(M1), row('other')])
  assert.equal(lead!.team?.role, 'lead')
  assert.equal(lead!.team?.id, tm.id)
  assert.deepEqual(m1!.team, { id: tm.id, role: 'member', name: 'm1' })
  assert.equal(other!.team, undefined)
})

test('★ an action names the team it was pressed on: another team now under the same session is refused (409)', async () => {
  const tm = team('3h')
  assert.equal(await status(phoneTeamDisband(ctx(LEAD, { team: 'deadbeef' }))), 409)
  assert.equal(await status(phoneTeamLeave(ctx(M1, { team: 'deadbeef' }))), 409)
  assert.ok(teamById(tm.id) && tm.members.length === 2, 'nothing changed')
  assert.equal(await status(phoneTeamDisband(ctx(LEAD, { team: tm.id }))), 200)
})
