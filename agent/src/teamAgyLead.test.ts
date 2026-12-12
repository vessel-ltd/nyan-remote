// ★ An agy lead (2026-11-29 / docs/TEAM.md §10.7): bound to its agy process (pid + start time) and that process still
//   showing the conversation; told through the same queue as a Codex lead, typed into its prompt only when it is idle.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createTeam, leaderLive, resetTeamsForTest, sweepTeams, teamLedBy, type Team, type TeamDeps } from './team.ts'
import { agyLeadSendOutcome, codexLeadQueued, flushAgyLeads, resetCodexLeadQueuesForTest, setAgyLeadDepsForTest, tellLeader } from './teamHooks.ts'

const LEAD = 'agy-4f0fce22-4ad0-4cc8-bf85-01366cf0933c'
const MEMBER = 'agy-40530270-93d5-44c4-9b15-fa58da07a301'
const PID = 4242
const settle = (): Promise<void> => new Promise((r) => setImmediate(r))

afterEach(() => {
  resetTeamsForTest()
  resetCodexLeadQueuesForTest()
  setAgyLeadDepsForTest(undefined)
})

function agyTeam(): Team {
  const r = createTeam({ tool: 'agy', sessionId: LEAD, account: 'agy', pid: PID, procStart: 'S1' }, [{ sessionId: MEMBER, tool: 'agy', account: 'agy', pid: 77, procStart: 'M1' }], undefined)
  assert.ok(r.ok)
  return r.team
}

function deps(start: string | null, shows: boolean): TeamDeps {
  return { procStart: (pid) => (pid === PID ? start : 'M1'), sameProcStart: (a, b) => a === b, agyShows: (pid, id) => shows && pid === PID && id === LEAD }
}

test('★ an agy lead lives while its very process still shows the conversation', () => {
  const team = agyTeam()
  assert.equal(leaderLive(team, deps('S1', true)), true)
  const ok = teamLedBy(LEAD, PID, deps('S1', true))
  assert.ok(ok.ok && ok.team === team)
  // moved on to another conversation (`/new`, `/resume`): refused now (the sweep ends the team)
  assert.equal(leaderLive(team, deps('S1', false)), false)
  const moved = teamLedBy(LEAD, PID, deps('S1', false))
  assert.ok(!moved.ok && moved.reason === 'not-this-leader')
  // ⚠️ The CLI must name its agy process: none, or another one, is not the lead
  const noPid = teamLedBy(LEAD, undefined, deps('S1', true))
  assert.ok(!noPid.ok && noPid.reason === 'not-this-leader')
  const other = teamLedBy(LEAD, PID + 1, deps('S1', true))
  assert.ok(!other.ok && other.reason === 'not-this-leader')
  // a restarted agy (same pid, another start) or an exited one: gone, the team ends
  const gone = teamLedBy(LEAD, PID, deps('S2', true))
  assert.ok(!gone.ok && gone.reason === 'leader-gone' && gone.ended === team)
  assert.deepEqual(sweepTeams(deps(null, true), undefined).deadLeaders, [team])
  assert.equal(leaderLive(team, { procStart: () => 'S1', sameProcStart: (a, b) => a === b }), false, 'no agy check ⇒ not alive (fail closed)')
})

test('★★ notices wait while the agy lead works or its box holds text, and are typed in as one when it is idle', async () => {
  const team = agyTeam()
  const sent: string[] = []
  let refuse: string | undefined = 'busy'
  // tellLeader checks the lead's life with the real `teamDeps` (the process table): give the lead this live process
  const real = team.leader
  assert.equal(real.tool, 'agy')
  if (real.tool === 'agy') {
    real.pid = process.pid
    const { aliveProcStartFreshSync } = await import('./claude/sessionIndex.ts')
    real.procStart = String(aliveProcStartFreshSync(process.pid))
  }
  setAgyLeadDepsForTest({
    shows: (pid, id) => pid === process.pid && id === LEAD,
    send: async (leader, text, guard) => {
      assert.deepEqual(leader, { pid: process.pid, sessionId: LEAD })
      if (refuse) return { ok: false, ...agyLeadSendOutcome(refuse as never) }
      assert.equal(guard(), true)
      sent.push(text)
      return { ok: true }
    },
  })
  assert.equal(await tellLeader(team, '[nyan-team] m1 first'), true, 'queued = told')
  assert.equal(await tellLeader(team, '[nyan-team] m1 second'), true)
  await settle()
  assert.deepEqual(sent, [])
  assert.deepEqual(codexLeadQueued(team), ['[nyan-team] m1 first', '[nyan-team] m1 second'])
  // the user's draft in the agy's box: still waiting
  refuse = 'not-empty'
  await flushAgyLeads()
  await settle()
  assert.deepEqual(sent, [])
  refuse = undefined
  await flushAgyLeads()
  await settle()
  assert.deepEqual(sent, ['[nyan-team] m1 first\n\n[nyan-team] m1 second'], 'both, in order, typed in once')
  assert.deepEqual(codexLeadQueued(team), [])
})

test('★ an agy send written in part is not typed again (its rest may sit in the box); a refusal is held as busy', () => {
  assert.deepEqual(agyLeadSendOutcome('partial'), { reason: 'partial', detail: 'closed-unknown' })
  for (const r of ['busy', 'waiting', 'asking', 'not-empty', 'draft', 'no-box', 'survey', 'too-soon'] as const) assert.deepEqual(agyLeadSendOutcome(r), { reason: 'busy' })
  assert.deepEqual(agyLeadSendOutcome('not-open'), { reason: 'not-open' })
  assert.deepEqual(agyLeadSendOutcome('box-unchecked'), { reason: 'box-unchecked' }, 'an old relay is said in the log, not hidden as busy')
})

test('★ an agy lead stopped on an error is not told (the phone rings instead)', async () => {
  const team = agyTeam()
  if (team.leader.tool === 'agy') {
    team.leader.pid = process.pid
    const { aliveProcStartFreshSync } = await import('./claude/sessionIndex.ts')
    team.leader.procStart = String(aliveProcStartFreshSync(process.pid))
  }
  const sent: string[] = []
  let stopped = true
  setAgyLeadDepsForTest({
    shows: () => true,
    stopped: () => stopped,
    send: async (_l, text) => {
      sent.push(text)
      return { ok: true }
    },
  })
  assert.equal(await tellLeader(team, '[nyan-team] m1 done'), false)
  assert.equal(await tellLeader(team, '[nyan-team] m1 left', undefined, { waitForStopped: true }), true, 'no phone fallback ⇒ it waits')
  await settle()
  // ⚠️ never typed into a stopped agy (agy review: it started a turn that failed, and the notice was gone)
  assert.deepEqual(sent, [])
  assert.deepEqual(codexLeadQueued(team), ['[nyan-team] m1 left'])
  stopped = false
  await flushAgyLeads()
  await settle()
  assert.deepEqual(sent, ['[nyan-team] m1 left'])
})

test('★★ the agy socket: a conversation proves itself by a code only its own folder holds; create, list and disband <id> are not there', async () => {
  const { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { request } = await import('node:http')
  const { startTeamSocket, agyTeamDir, teamSocketPath } = await import('./teamSocket.ts')
  const { resetAgyProofsForTest, setAgyProofTargetForTest, setSoleAgyForTest } = await import('./routes/team.ts')
  let sole = true
  setSoleAgyForTest(() => sole)
  // the one agy holding the conversation: this process (a second agy on it ⇒ 'shared')
  let shared = false
  setAgyProofTargetForTest(async () => (shared ? 'shared' : { pid: process.pid }))
  const root = mkdtempSync(join(tmpdir(), 'nr-agysock-'))
  const prevHome = process.env.HOME
  const state = join(root, 'state')
  mkdirSync(state, { mode: 0o700 })
  const conv = '4f0fce22-4ad0-4cc8-bf85-01366cf0933c'
  const other = '40530270-93d5-44c4-9b15-fa58da07a301'
  const brain = join(root, '.gemini', 'antigravity-cli', 'brain')
  mkdirSync(join(brain, conv), { recursive: true })
  mkdirSync(join(root, 'elsewhere'))
  symlinkSync(join(root, 'elsewhere'), join(brain, other))
  process.env.HOME = root
  const server = await startTeamSocket(agyTeamDir(state), 'agy')
  assert.ok(server, 'the agy socket opens in a private folder')
  const sock = teamSocketPath(agyTeamDir(state))
  const call = (method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body)
      const req = request({ socketPath: sock, method, path, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown> }))
      })
      req.on('error', reject)
      if (data) req.write(data)
      req.end()
    })
  try {
    const proof = await call('POST', '/team/agy-proof', { agyConversation: conv })
    assert.equal(proof.status, 200)
    const file = String(proof.json.file)
    assert.ok(file.startsWith(join(brain, conv) + '/'), 'written into that conversation’s own folder')
    const code = readFileSync(file, 'utf8')
    // proven: it is that conversation (it leads no team here)
    const st = await call('GET', `/team/status?agyConversation=${conv}&agyProof=${encodeURIComponent(code)}`)
    assert.equal(st.status, 404)
    // ⚠️ read once: its file is gone at first use (a second agy on the conversation cannot read it later / agy review ③ r4)
    assert.equal(existsSync(file), false)
    assert.equal((await call('GET', `/team/status?agyConversation=${conv}&agyProof=${encodeURIComponent(code)}`)).status, 404, 'still valid for the rest of the run')
    // ⚠️ a code for another conversation, a wrong code, or another identity: refused
    assert.equal((await call('GET', `/team/status?agyConversation=${other}&agyProof=${encodeURIComponent(code)}`)).status, 403)
    assert.equal((await call('GET', `/team/status?agyConversation=${conv}&agyProof=nope`)).status, 403)
    assert.equal((await call('GET', `/team/status?leader=x&pid=${process.pid}`)).status, 403, 'no Claude identity on the agy socket')
    assert.equal((await call('GET', `/team/status?codexThread=${conv}`)).status, 403, 'no Codex identity on the agy socket')
    // ⚠️ never a team made, every team listed, or another team ended from a sandbox
    assert.equal((await call('POST', '/team/create', { agyConversation: conv, agyProof: code, members: ['agy-1'] })).status, 404)
    assert.equal((await call('GET', '/team/list')).status, 404)
    assert.equal((await call('POST', '/team/disband', { agyConversation: conv, agyProof: code, team: 'abcd1234' })).status, 403)
    // ⚠️ a conversation folder behind a link: no code written there
    assert.equal((await call('POST', '/team/agy-proof', { agyConversation: other })).status, 409)
    assert.equal(existsSync(join(root, 'elsewhere', '.nyan-team-proof')), false)
    // ⚠️ a second agy shows the conversation when a code is used: refused (codex review ③ r5)
    {
      const p2 = await call('POST', '/team/agy-proof', { agyConversation: conv })
      const c2 = readFileSync(String(p2.json.file), 'utf8')
      sole = false
      assert.equal((await call('GET', `/team/status?agyConversation=${conv}&agyProof=${encodeURIComponent(c2)}`)).status, 403)
      sole = true
    }
    // ⚠️ the same conversation open in a second agy: no code (codex review ③ r4: its sandbox could act as the lead)
    resetAgyProofsForTest()
    shared = true
    assert.equal((await call('POST', '/team/agy-proof', { agyConversation: conv })).status, 409)
    shared = false
    // a code expires with its file
    resetAgyProofsForTest()
    assert.equal(existsSync(file), false)
    assert.equal((await call('GET', `/team/status?agyConversation=${conv}&agyProof=${encodeURIComponent(code)}`)).status, 403)
  } finally {
    setAgyProofTargetForTest(undefined)
    setSoleAgyForTest(undefined)
    server?.close()
    process.env.HOME = prevHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('★★ a card that runs nyan team (any launcher, the script) is the human’s, never a leader’s (codex review ③ r2: an agy member’s create)', async () => {
  const { runsNyanTeam } = await import('./team.ts')
  for (const c of [
    '/home/u/.gemini/antigravity-cli/nyan-remote/nyan team create --pick ab12cd 1',
    'nyan team disband',
    "'/home/u/.nyan-remote/agy-team/cli/nyan' team approve m1 r0123456789 allow",
    'env LD_PRELOAD=./x.so /h/.gemini/antigravity-cli/nyan-remote/nyan team create a',
    'node scripts/team.mjs create a b',
    'nyan-remote team status',
  ]) assert.equal(runsNyanTeam(c), true, c)
  for (const c of ['ls skills/nyan-team', 'git commit -m teamwork', 'npm test']) assert.equal(runsNyanTeam(c), false, c)
})

test('★ an agy lead that moved to another conversation (its lock gone) is not told — the phone rings — and its team ends on the next look (agy review ③ r2)', async () => {
  const { teamById } = await import('./team.ts')
  const team = agyTeam()
  if (team.leader.tool === 'agy') {
    team.leader.pid = process.pid
    const { aliveProcStartFreshSync } = await import('./claude/sessionIndex.ts')
    team.leader.procStart = String(aliveProcStartFreshSync(process.pid))
  }
  let holds: boolean | undefined = true
  const sent: string[] = []
  setAgyLeadDepsForTest({
    shows: () => true,
    holds: async () => holds,
    send: async (_l, text) => {
      sent.push(text)
      return { ok: false, reason: 'busy' }
    },
  })
  assert.equal(await tellLeader(team, '[nyan-team] m1 first'), true)
  holds = false
  assert.equal(await tellLeader(team, '[nyan-team] m1 second'), false, 'not queued for nobody: the caller rings the phone')
  await flushAgyLeads()
  assert.equal(teamById(team.id), undefined, 'the team ends')
  assert.deepEqual(codexLeadQueued(team), [], 'and nothing waits for a lead that is gone')
})

test('★★ an agy lead: a notice it can never take is not queued, and a permanent refusal drops the head instead of holding the queue (2026-12-08 security review)', async () => {
  const team = agyTeam()
  const sent: string[] = []
  let refuse: string | undefined
  const real = team.leader
  if (real.tool === 'agy') {
    real.pid = process.pid
    const { aliveProcStartFreshSync } = await import('./claude/sessionIndex.ts')
    real.procStart = String(aliveProcStartFreshSync(process.pid))
  }
  setAgyLeadDepsForTest({
    shows: (pid, id) => pid === process.pid && id === LEAD,
    send: async (_leader, text) => {
      if (refuse) {
        const r = refuse
        refuse = undefined
        return { ok: false, ...agyLeadSendOutcome(r as never) }
      }
      sent.push(text)
      return { ok: true }
    },
  })
  for (const bad of ['/exit', '!rm -rf x', '?', '​/compact']) {
    assert.equal(await tellLeader(team, bad), false, `queued ${JSON.stringify(bad)} (it would wedge the queue)`)
  }
  assert.deepEqual(codexLeadQueued(team), [])
  // A refusal no later send can change (here: too long) drops that notice; the next one still goes
  refuse = 'too-long'
  assert.equal(await tellLeader(team, '[nyan-team] huge'), true)
  await settle()
  await settle()
  assert.equal(await tellLeader(team, '[nyan-team] next'), true)
  await flushAgyLeads()
  await settle()
  assert.deepEqual(sent, ['[nyan-team] next'], 'the refused head held every later notice')
})
