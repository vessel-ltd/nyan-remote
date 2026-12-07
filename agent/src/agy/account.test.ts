// ★ agy's signed-in account, from the sign-in line of its own log (2026-11-29)
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { agyAccount, resetAgyAccountForTest, signInForReading, signInInLog } from './account.ts'

const line = (md: string, hms: string, email: string): string => `I${md} ${hms}.375235     419 server_oauth.go:221] applyAuthResult: email=${email}, authMethod=consumer, quotaProject=\n`

test('★ the sign-in line gives the e-mail and its time; anything else gives nothing', () => {
  const s = signInInLog('x\n' + line('1129', '08:10:12', 'user@example.com'), 2026, 11)
  assert.equal(s?.email, 'user@example.com')
  assert.equal(s?.atMs, new Date(2026, 10, 29, 8, 10, 12).getTime() + 375.235, 'with the fraction of the second')
  // ★ the latest sign-in of the log wins; ⚠️ a line without the fraction of the second is not read
  assert.equal(signInInLog(line('1129', '08:10:12', 'first@example.com') + line('1129', '09:00:00', 'second@example.com'), 2026, 11)?.email, 'second@example.com')
  assert.equal(signInInLog('I1129 08:10:12 x] applyAuthResult: email=user@example.com, authMethod=consumer', 2026, 11), undefined)
  // ⚠️ a head cut inside the address is not an address
  assert.equal(signInInLog('I1129 08:10:12.1 x] applyAuthResult: email=user@example.co', 2026, 11), undefined)
  assert.equal(signInInLog(line('1129', '08:10:12', ''), 2026, 11), undefined)
  assert.equal(signInInLog(line('1129', '08:10:12', 'not-an-address'), 2026, 11), undefined)
  assert.equal(signInInLog('someone wrote user@example.com in a prompt', 2026, 11), undefined, 'only the sign-in line')
  // a log started on Dec 31, signed in on Jan 1
  assert.equal(signInInLog(line("0101", "00:00:05", "user@example.com"), 2026, 12)?.atMs, new Date(2027, 0, 1, 0, 0, 5).getTime() + 375.235)
})

test('★ the latest sign-in wins (by its own time); links and other files are not read; an unreadable newer log gives none', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nr-agyacct-'))
  const dir = join(home, '.gemini', 'antigravity-cli', 'log')
  mkdirSync(dir, { recursive: true })
  try {
    resetAgyAccountForTest()
    assert.equal(await agyAccount(home, 1), undefined, 'no logs: unknown')
    // the agy started first signed in last (codex review)
    writeFileSync(join(dir, 'cli-20261128_100000.log'), line('1128', '10:00:30', 'late@example.com'))
    writeFileSync(join(dir, 'cli-20261128_100010.log'), line('1128', '10:00:12', 'early@example.com'))
    writeFileSync(join(dir, 'other.log'), line('1130', '10:00:00', 'other@example.com'))
    writeFileSync(join(home, 'elsewhere.log'), line('1130', '10:00:00', 'linked@example.com'))
    symlinkSync(join(home, 'elsewhere.log'), join(dir, 'cli-20261130_100000.log'))
    resetAgyAccountForTest()
    assert.equal((await agyAccount(home, 1))?.email, 'late@example.com')
    writeFileSync(join(dir, 'cli-20261129_100000.log'), line('1129', '10:00:05', 'new@example.com'))
    assert.equal((await agyAccount(home, 2))?.email, 'new@example.com', 'a new sign-in shows at once (the logs changed)')
    // ⚠️ an unreadable log may hide a later sign-in: no account rather than an old one (codex review)
    const { chmodSync } = await import('node:fs')
    writeFileSync(join(dir, 'cli-20261129_200000.log'), line('1129', '20:00:00', 'hidden@example.com'))
    chmodSync(join(dir, 'cli-20261129_200000.log'), 0o000)
    if (process.getuid?.() !== 0) assert.equal(await agyAccount(home, 3), undefined)
  } finally {
    resetAgyAccountForTest()
    rmSync(home, { recursive: true, force: true })
  }
})

test('★ a reading belongs to the sign-in before it while no later sign-in names another account (2026-12-07 / codex · agy review)', () => {
  const at = (h: number, m = 0, sec = 0, ms = 0) => new Date(2026, 11, 7, h, m, sec, ms).getTime()
  const A = (t: number) => ({ email: 'a@example.com', atMs: t })
  const B = (t: number) => ({ email: 'b@example.com', atMs: t })
  // agy writes a sign-in at every start: later starts of the same account keep the reading's account
  assert.equal(signInForReading([A(at(9)), A(at(10)), A(at(11))], at(9, 30))?.email, 'a@example.com')
  // the address is compared without case
  assert.equal(signInForReading([A(at(9)), { email: 'A@Example.com', atMs: at(10) }], at(9, 30))?.email, 'a@example.com')
  // a switch after the reading (or a restart as another login): none, never the old or the new one
  assert.equal(signInForReading([A(at(9)), B(at(10))], at(9, 30)), undefined)
  assert.equal(signInForReading([A(at(9)), B(at(10)), A(at(11))], at(9, 30)), undefined)
  // a switch just before the reading (inside the second): none
  assert.equal(signInForReading([A(at(9)), B(at(10, 0, 0, 100))], at(10, 0, 0, 500)), undefined)
  // a switch well before the reading: the new account
  assert.equal(signInForReading([A(at(9)), B(at(10))], at(10, 30))?.email, 'b@example.com')
  // nothing before the reading (or a time that does not parse): cannot tell
  assert.equal(signInForReading([A(at(10))], at(9, 30)), undefined)
  assert.equal(signInForReading([A(at(9))], NaN), undefined)
})

test('★ twenty logs are looked at (review runs do not push the reading\'s sign-in out)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nr-agyacct-'))
  const dir = join(home, '.gemini', 'antigravity-cli', 'log')
  mkdirSync(dir, { recursive: true })
  try {
    // the reading's sign-in at 08:00, then 12 later starts of the same account (each a log of its own)
    writeFileSync(join(dir, 'cli-20261207_080000.log'), line('1207', '08:00:00', 'same@example.com'))
    for (let h = 0; h < 12; h++) writeFileSync(join(dir, `cli-20261207_${String(9 + h).padStart(2, '0')}0000.log`), line('1207', `${String(9 + h).padStart(2, '0')}:00:00`, 'same@example.com'))
    resetAgyAccountForTest()
    const reading = new Date(2026, 11, 7, 8, 30).getTime()
    assert.equal((await agyAccount(home, 1, reading))?.email, 'same@example.com')
  } finally {
    resetAgyAccountForTest()
    rmSync(home, { recursive: true, force: true })
  }
})
