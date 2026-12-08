// ★★ The `nyan` / `nyan-remote` commands (2026-09-24).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cliShim, commandElsewhere, installCli, isOurs, removeCli } from './lib/cli.mjs'
import { ACCOUNT_COMMANDS, afterPullArgv, cliLang, codexStatusLines, DISTRIBUTION_ORIGIN, helpDetail, helpText, main, PASSTHROUGH, pendingDecision, ROOT, restartArgv, updatePlan, updateStateDir, versionOf, wantsHelp } from './nyan.mjs'
import { setLang } from '../shared/i18n.ts'

test('★★ update: installer machines always pass "the install location" to install.sh (machine C), starting from home', () => {
  const [step] = updatePlan({ root: '/home/u/nyan-remote-app', isGit: false, kind: 'systemd', home: '/home/u' })
  assert.equal(step.env.NYAN_REMOTE_UPDATE, '1')
  assert.equal(step.env.NYAN_REMOTE_HOME, '/home/u/nyan-remote-app', '⚠️⚠️ without the location it reinstalls into ~/nyan-remote')
  assert.equal(step.cwd, '/home/u', '⚠️ starting inside the tree leaves it stranded in a place removed by the swap')
  assert.ok(step.argv.join(' ').includes(`curl -fsSL ${DISTRIBUTION_ORIGIN}/install.sh -o`), '⚠️ does not download before running')
})

test('★★ if fetching the installer fails, never report success (codex round 20, medium #2 / actually run with a fake curl)', () => {
  const d = mkdtempSync(join(tmpdir(), 'nyan-curl-'))
  const [step] = updatePlan({ root: '/r', isGit: false, kind: 'systemd', home: d })
  const run = (curlBody) => {
    writeFileSync(join(d, 'curl'), `#!/bin/sh\n${curlBody}\n`)
    chmodSync(join(d, 'curl'), 0o755)
    try {
      execFileSync(step.argv[0], step.argv.slice(1), { cwd: d, env: { ...process.env, PATH: `${d}:${process.env.PATH}` }, stdio: 'pipe' })
      return 0
    } catch (e) {
      return e.status
    }
  }
  // ⚠️⚠️ Fetch failed (prints nothing on an HTTP error) ⇒ must not exit 0
  assert.notEqual(run('exit 22'), 0, '⚠️⚠️ reports success although fetching failed')
  // ★ If fetched, run that script (and return its exit code)
  assert.equal(run('while [ "$1" != "-o" ]; do shift; done; printf "exit 0\\n" > "$2"'), 0)
  assert.equal(run('while [ "$1" != "-o" ]; do shift; done; printf "exit 7\\n" > "$2"'), 7)
})

test('★★ update: git machines do pull → pending check → build → restart (same order as the old one-liner)', () => {
  setLang('ja') // ⚠️ step names change with the language (the order must not depend on `main()` having decided the language)
  const plan = updatePlan({ root: '/r', isGit: true, kind: 'systemd', home: '/h' })
  assert.deepEqual(plan.map((s) => s.label), [
    'git pull',
    '依存の入れ直し',
    '承認待ちの確認',
    'ビルド',
    '再起動',
    '起動の確認',
    // ★★ Same setup as the installer's update (⚠️ without it, changes to `nyan`, the shim, notify.sh and hooks never reach git machines)
    'notify.sh を置き直す',
    'フックの設置',
    '打鍵の経路と nyan の設置',
    // ★ The /nyan-team skill (docs/TEAM.md §5)
    '/nyan-team の skill を置く',
    // ★ agy's status line relay (docs/AGY.md)
    'agy の設定',
  ])
  assert.equal(plan[1].onlyIfLockChanged, true, '⚠️ reinstalls dependencies every time (slow) / no condition')
  assert.equal(plan[2].pendingCheck, true, '⚠️⚠️ does not stop on pending approvals (the restart would lose them)')
  assert.deepEqual(plan[4].argv, ['systemctl', '--user', 'restart', 'nyan-remote'])
  assert.equal(plan[5].waitAlive, true, '⚠️ does not check that it came back up after restarting (medium #3)')
  assert.deepEqual(restartArgv('launchd', 501), ['launchctl', 'kickstart', '-k', 'gui/501/app.nyan-remote.agent'])
  // ⚠️ Machines without a service are not restarted (never print steps that cannot run)
  assert.equal(updatePlan({ root: '/r', isGit: true, kind: 'none', home: '/h' }).some((s) => s.label === '再起動' || s.waitAlive), false)
})

test('★★★ the distribution origin matches shared/distribution.ts', () => {
  const src = readFileSync(join(ROOT, 'shared', 'distribution.ts'), 'utf8')
  assert.ok(src.includes(`DISTRIBUTION_ORIGIN = '${DISTRIBUTION_ORIGIN}'`))
})

test('★★★ calls the existing steps as they are (never write a step in two places)', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  for (const [name, script] of Object.entries(PASSTHROUGH)) {
    const npmName = name === 'keys' ? 'keys' : name
    assert.ok(pkg.scripts[npmName]?.includes(script), `⚠️ npm run ${npmName} and ${script} disagree`)
  }
  assert.equal(main(['nosuch']), 2)
})

test('★★ placing commands: places both, leaves identical ones alone, skips nyan if another nyan exists, never overwrites foreign files', async () => {
  const d = mkdtempSync(join(tmpdir(), 'nyan-cli-'))
  const bin = join(d, 'bin')
  const other = join(d, 'other')
  mkdirSync(bin)
  mkdirSync(other)
  const r1 = await installCli({ binDir: bin, root: '/opt/nr', pathEnv: `${bin}:${other}` })
  assert.deepEqual(r1.map((r) => r.result), ['placed', 'placed'])
  assert.ok(isOurs(readFileSync(join(bin, 'nyan'), 'utf8')))
  assert.deepEqual((await installCli({ binDir: bin, root: '/opt/nr', pathEnv: bin })).map((r) => r.result), ['kept', 'kept'])
  // ⚠️ Another tool's nyan is on PATH ⇒ do not place it (do not shadow it)
  writeFileSync(join(other, 'nyan'), '#!/bin/sh\necho other\n')
  chmodSync(join(other, 'nyan'), 0o755)
  assert.equal(commandElsewhere('nyan', `${bin}:${other}`, bin), join(other, 'nyan'))
  const r2 = await installCli({ binDir: bin, root: '/opt/nr2', pathEnv: `${bin}:${other}` })
  assert.equal(r2.find((r) => r.name === 'nyan').result, 'skipped')
  assert.equal(r2.find((r) => r.name === 'nyan-remote').result, 'placed')
  // ⚠️ Never overwrite or remove foreign files
  writeFileSync(join(bin, 'nyan-remote'), '#!/bin/sh\necho mine\n')
  const r3 = await installCli({ binDir: bin, root: '/opt/nr', pathEnv: bin })
  assert.equal(r3.find((r) => r.name === 'nyan-remote').result, 'skipped')
  await removeCli(bin)
  assert.equal(readFileSync(join(bin, 'nyan-remote'), 'utf8'), '#!/bin/sh\necho mine\n', '⚠️⚠️ removed a foreign file')
})

test('★★ running a placed command runs nyan.mjs in the install location (even with spaces and quotes in the path)', () => {
  const d = mkdtempSync(join(tmpdir(), "nyan cli '"))
  const shim = join(d, 'nyan')
  writeFileSync(shim, cliShim(ROOT))
  chmodSync(shim, 0o755)
  execFileSync('sh', ['-n', shim])
  const out = execFileSync(shim, ['help'], { encoding: 'utf8', env: { ...process.env, NYAN_LANG: 'ja' } })
  assert.match(out, /nyan pair/)
  assert.ok(out.includes(ROOT), '⚠️ does not mention the install location')
})

test('★★★ even with spaces or quotes in the install location, the placed command points there (sh quoting)', () => {
  const root = mkdtempSync(join(tmpdir(), "nyan root 'q' "))
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', 'nyan.mjs'), "process.stdout.write('ROOT-OK ' + process.argv.slice(2).join(','))\n")
  const shim = join(root, 'nyan')
  writeFileSync(shim, cliShim(root))
  chmodSync(shim, 0o755)
  assert.equal(execFileSync(shim, ['a b', "c'd"], { encoding: 'utf8' }), "ROOT-OK a b,c'd")
})

test('★★★ help: the list and detailed descriptions match the real commands (both Japanese and English)', () => {
  const commands = [...Object.keys(PASSTHROUGH), ...ACCOUNT_COMMANDS, 'update', 'status', 'logs', 'version', 'help']
  for (const lang of ['ja', 'en']) {
    setLang(lang)
    const detail = helpDetail()
    const list = helpText()
    for (const c of commands) {
      assert.ok(detail[c], `⚠️ ${lang}: no detailed description for ${c}`)
      assert.ok(list.includes(`nyan ${c}`), `⚠️ ${lang}: ${c} is missing from the list`)
    }
    for (const c of Object.keys(detail)) assert.ok(commands.includes(c), `⚠️ description for a nonexistent command ${c}`)
  }
  setLang('ja')
})

test('★★ language: NYAN_LANG > LC_ALL > LC_MESSAGES > LANG. Japanese if it starts with ja, otherwise (unset, C) English', () => {
  assert.equal(cliLang({}), 'en', '⚠️⚠️ Japanese with nothing set (C locale = English)')
  assert.equal(cliLang({ LANG: 'C.UTF-8' }), 'en')
  assert.equal(cliLang({ LANG: 'ja_JP.UTF-8' }), 'ja')
  assert.equal(cliLang({ LANG: 'ja_JP.UTF-8', LC_ALL: 'en_US.UTF-8' }), 'en', '⚠️ LC_ALL is stronger than LANG')
  assert.equal(cliLang({ LANG: 'en_US.UTF-8', LC_MESSAGES: 'ja_JP.UTF-8' }), 'ja')
  assert.equal(cliLang({ LANG: 'ja_JP.UTF-8', NYAN_LANG: 'en' }), 'en', '⚠️ cannot change it with NYAN_LANG')
  assert.equal(cliLang({ LANG: 'C', NYAN_LANG: 'ja' }), 'ja')
  assert.equal(cliLang({ LANG: 'ja', NYAN_LANG: 'fr' }), 'en', '⚠️ decided by the first non-empty value (NYAN_LANG too)')
  assert.equal(cliLang({ LANG: 'C', NYAN_LANG: 'ja_JP.UTF-8' }), 'ja')
})

test('★★★ nyan help <command> / nyan <command> --help does not run the underlying script (pair does not show a QR)', () => {
  const ja = { ...process.env, NYAN_LANG: 'ja' }
  const out = execFileSync(process.execPath, [join(ROOT, 'scripts', 'nyan.mjs'), 'pair', '--help'], { encoding: 'utf8', env: ja })
  assert.match(out, /スマホを1台 登録する/)
  // ★ English in an English environment
  const en = execFileSync(process.execPath, [join(ROOT, 'scripts', 'nyan.mjs'), 'pair', '--help'], { encoding: 'utf8', env: { ...process.env, NYAN_LANG: '', LANG: 'C.UTF-8', LC_ALL: '', LC_MESSAGES: '' } })
  assert.match(en, /register one phone/)
  assert.doesNotMatch(out, /nyan:\/\/pair/, '⚠️⚠️ --help actually showed a QR (issued a one-time token)')
  assert.match(execFileSync(process.execPath, [join(ROOT, 'scripts', 'nyan.mjs'), 'help', 'update'], { encoding: 'utf8', env: ja }), /承認待ちがあると止まります/)
  assert.equal(main(['help', 'nosuch']), 2)
})

test('★★ pending check: stops if it could not check (3), proceeds only with --force (codex round 20, high #1)', () => {
  assert.equal(pendingDecision(0, false), 'go')
  assert.equal(pendingDecision(2, false), 'go', '⚠️ stops although the agent is stopped (no approvals to lose)')
  assert.equal(pendingDecision(1, false), 'stop-pending')
  assert.equal(pendingDecision(1, true), 'stop-pending', '⚠️⚠️ --force discards pending approvals')
  assert.equal(pendingDecision(3, false), 'stop-unknown', '⚠️⚠️ restarts although it could not check (existing approvals would be lost)')
  assert.equal(pendingDecision(3, true), 'go')
})

test('★★★ help is only right after the command (does not swallow a device id like -h… / codex round 20, low #8)', () => {
  assert.equal(wantsHelp(['--help']), true)
  assert.equal(wantsHelp(['-h']), true)
  assert.equal(wantsHelp(['--revoke', '-hAbc']), false, '⚠️⚠️ mistakes the value for help, so it cannot revoke')
  // ⚠️ Also pass it as a value when the prefix is exactly `-h` (the first 2 characters of an id)
  assert.equal(wantsHelp(['--revoke', '-h']), false, '⚠️⚠️ mistook the value -h for help')
})

test('★★ never overwrites a dangling symlink in the bin directory (codex round 20, medium #4)', async () => {
  const { symlinkSync, lstatSync, readlinkSync } = await import('node:fs')
  const d = mkdtempSync(join(tmpdir(), 'nyan-link-'))
  const bin = join(d, 'bin')
  mkdirSync(bin)
  symlinkSync(join(d, 'まだ無い道具'), join(bin, 'nyan'))
  const r = await installCli({ binDir: bin, root: '/opt/nr', pathEnv: bin })
  assert.equal(r.find((x) => x.name === 'nyan').result, 'skipped')
  assert.ok(lstatSync(join(bin, 'nyan')).isSymbolicLink(), "⚠️⚠️ replaced the user's link")
  assert.equal(readlinkSync(join(bin, 'nyan')), join(d, 'まだ無い道具'))
})

test('★★ if the bin directory is a symlink, removal deletes nothing (never removes another install behind the link / codex round 20, medium #5)', async () => {
  const { symlinkSync, existsSync } = await import('node:fs')
  const d = mkdtempSync(join(tmpdir(), 'nyan-rm-'))
  const real = join(d, 'real-bin')
  mkdirSync(real)
  await installCli({ binDir: real, root: '/opt/nr', pathEnv: real })
  symlinkSync(real, join(d, 'linked-bin'))
  await removeCli(join(d, 'linked-bin'))
  assert.ok(existsSync(join(real, 'nyan')), '⚠️⚠️ followed the link and removed commands in another bin directory')
  await removeCli(real)
  assert.equal(existsSync(join(real, 'nyan')), false, '(control) removed in a real bin directory')
})

test('★★★ an empty PATH entry is checked for clashes as "the current directory" (codex round 20, low #7)', () => {
  const d = mkdtempSync(join(tmpdir(), 'nyan-cwd-'))
  writeFileSync(join(d, 'nyan'), '#!/bin/sh\n')
  chmodSync(join(d, 'nyan'), 0o755)
  const prev = process.cwd()
  process.chdir(d)
  try {
    assert.equal(commandElsewhere('nyan', ':/nonexistent', '/some/bin'), join(d, 'nyan'), '⚠️ skips the empty entry')
  } finally {
    process.chdir(prev)
  }
})

test('★★★ even if a link in the bin directory points at "a nyan-remote-shaped file", the link is not replaced (only regular files are touched)', async () => {
  const { symlinkSync, lstatSync } = await import('node:fs')
  const d = mkdtempSync(join(tmpdir(), 'nyan-link2-'))
  const bin = join(d, 'bin')
  mkdirSync(bin)
  const target = join(d, 'elsewhere-nyan')
  writeFileSync(target, cliShim('/opt/other'))
  symlinkSync(target, join(bin, 'nyan'))
  const r = await installCli({ binDir: bin, root: '/opt/nr', pathEnv: bin })
  assert.equal(r.find((x) => x.name === 'nyan').result, 'skipped')
  assert.ok(lstatSync(join(bin, 'nyan')).isSymbolicLink(), "⚠️⚠️ replaced the user's link")
})

test('★ nyan status: the Codex lines (2026-11-15: on by default, so the PC says what it does and how to turn it off)', () => {
  setLang('en')
  const START = '[codex] start: homes=1'
  const connected = ['[relay] Connected', START, '[codex] .codex: connecting', '[codex] .codex: connected']
  const ok = (value) => ({ kind: 'ok', value })
  const has = (lines, re) => lines.some((l) => re.test(l))
  // On (no file, no section, a section without enabled): the setting, what this run logged, the User-Agent note
  for (const cfg of [{ kind: 'missing' }, ok({}), ok({ codex: {} }), ok({ codex: { enabled: true } })]) {
    const lines = codexStatusLines(cfg, connected)
    assert.equal(lines[0], 'Codex:      on in the settings', JSON.stringify(cfg))
    assert.ok(lines.includes('              .codex: connected'))
    assert.ok(has(lines, /"nyan-team".*User-Agent.*"enabled": false/))
    assert.ok(!has(lines, /restarts/))
  }
  assert.ok(has(codexStatusLines(ok({ codex: { clientName: 'other-name' } }), connected), /other-name/))
  // Off, and this run is off too: short
  assert.deepEqual(codexStatusLines(ok({ codex: { enabled: false } }), ['[codex] start: homes=0']), [
    'Codex:      off in the settings (config.json "codex": { "enabled": false })',
    '            This agent run: not connecting to Codex',
  ])
  // ★ Turned off in the file while this run is connected (round 14, medium #2): the connection stays visible
  const offButOn = codexStatusLines(ok({ codex: { enabled: false } }), connected)
  assert.match(offButOn[0], /off in the settings/)
  assert.ok(offButOn.includes('              .codex: connected'))
  assert.ok(has(offButOn, /User-Agent/))
  assert.ok(has(offButOn, /takes effect when the agent restarts/))
  // ★ An unusable config.json: off after a restart, and the running agent is still shown (round 13 high #1 / 14 medium #2)
  const unusable = codexStatusLines({ kind: 'unusable' }, connected)
  assert.match(unusable[0], /cannot be used \(after a restart the agent does not connect/)
  assert.ok(unusable.includes('              .codex: connected'))
  assert.ok(has(unusable, /takes effect when the agent restarts/))
  // No Codex on this PC: said as what the log showed
  const none = codexStatusLines({ kind: 'missing' }, [START, '[codex] .codex: no-daemon'])
  assert.ok(has(none, /no Codex daemon found/))
  // ★ Per home: one home without a daemon does not hide a connected one, nor the note
  const two = codexStatusLines({ kind: 'missing' }, ['[codex] start: homes=2', '[codex] a: connected', '[codex] b: no-daemon'])
  assert.ok(two.includes('              a: connected') && two.includes('              b: no-daemon'))
  assert.ok(has(two, /User-Agent/))
  // ★ Fewer states than homes (round 14, medium #1: two homes can share a label, or one was not seen): never "no daemon"
  for (const lines of [['[codex] start: homes=2', '[codex] .codex: no-daemon'], ['[codex] start: homes=2', '[codex] .codex: connected', '[codex] .codex: no-daemon']]) {
    const out = codexStatusLines({ kind: 'missing' }, lines)
    assert.ok(!has(out, /no Codex daemon found/), JSON.stringify(lines))
    assert.ok(has(out, /1 more home\(s\) not seen/), JSON.stringify(lines))
  }
  // ★ Only this run: states before the last start mark are another run's
  const restarted = codexStatusLines({ kind: 'missing' }, [START, '[codex] .codex: connected', START])
  assert.ok(!restarted.includes('              .codex: connected'))
  assert.ok(has(restarted, /1 more home\(s\) not seen/))
  // ★ A label with spaces, a failure with its detail; the one-time notice is not a state
  assert.ok(codexStatusLines({ kind: 'missing' }, [START, '[codex] work codex: failed (EPIPE)']).includes('              work codex: failed'))
  assert.ok(
    codexStatusLines({ kind: 'missing' }, [START, '[codex] .codex: connected', '[codex] ★ Connected to the Codex daemon as "nyan-remote" (…): x']).includes('              .codex: connected'),
  )
  // Nothing seen at all is said as such (never as "fine")
  assert.ok(has(codexStatusLines({ kind: 'missing' }, ['[relay] Connected']), /not in the recent logs/))
  // ★ round 15: the name this run used, not a name set since (low #3)
  const renamed = codexStatusLines(ok({ codex: { clientName: 'new-name' } }), ['[codex] start: homes=1 name=old name', '[codex] /a/.codex: connected'])
  assert.ok(has(renamed, /"old name"/) && !has(renamed, /new-name/))
  // ★ Turned on while this run is off: the restart is said too (low #2)
  assert.ok(has(codexStatusLines({ kind: 'missing' }, ['[codex] start: homes=0 name=nyan-remote']), /takes effect when the agent restarts/))
  // ★ Off in the file, a home of this run not seen: the note stays (it may be connected / medium #1)
  const offUnseen = codexStatusLines(ok({ codex: { enabled: false } }), ['[codex] start: homes=2 name=nyan-remote', '[codex] /b/.codex: no-daemon'])
  assert.ok(has(offUnseen, /User-Agent/))
  // Homes are told apart by their path (two homes may share a base name)
  const twoSame = codexStatusLines({ kind: 'missing' }, ['[codex] start: homes=2 name=nyan-remote', '[codex] /a/.codex: connected', '[codex] /b/.codex: no-daemon'])
  assert.ok(twoSame.includes('              /a/.codex: connected') && twoSame.includes('              /b/.codex: no-daemon'))
  setLang('ja')
})

test('the start mark nyan status looks for is the one the agent logs', async () => {
  const { CODEX_START_MARK } = await import('../agent/src/codex/marks.ts')
  const src = readFileSync(new URL('./nyan.mjs', import.meta.url), 'utf8')
  assert.ok(src.includes(`const CODEX_START_MARK = '${CODEX_START_MARK}'`))
})

test('★★ a git update hands the rest to the pulled nyan.mjs (a setup step added by the pulled commit runs in that same update)', () => {
  const argv = afterPullArgv('/r', ['--force', '--other'])
  assert.deepEqual(argv.slice(1), ['/r/scripts/nyan.mjs', 'update', '--after-pull', '--force'])
  assert.equal(argv[0], process.execPath)
  assert.deepEqual(afterPullArgv('/r', []).slice(1), ['/r/scripts/nyan.mjs', 'update', '--after-pull'])
})

test('★ the install is the only lockfile-conditional step (the parent runs it before the hand-over; the child skips them all)', () => {
  const plan = updatePlan({ root: '/r', isGit: true, kind: 'systemd', home: '/home/user' })
  assert.deepEqual(plan.filter((s) => s.onlyIfLockChanged).map((s) => s.id), ['deps'])
})

test('★ typingStatusLines: reads the rc only — ✅ when nothing follows the block, ⚠️ with file:line when a PATH line does', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { applyBlock, buildBlock } = await import('./install-relay.mjs')
  const { typingStatusLines } = await import('./nyan.mjs')
  const home = mkdtempSync(join(tmpdir(), 'nyan-status-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const rc = applyBlock('A=1\n', buildBlock(join(home, '.nyan-remote', 'bin')))
  writeFileSync(join(home, '.bashrc'), rc)
  assert.match((await typingStatusLines(home, '/bin/bash', 'linux')).join('\n'), /✅/)
  // ★ What the Antigravity CLI installer did (2026-11-19) — and `status` must not run the file (codex round 11)
  writeFileSync(join(home, '.bashrc'), `${rc}touch "${join(home, 'ran')}"\nexport ANTHROPIC_API_KEY=secret-value\n`)
  const lines = (await typingStatusLines(home, '/bin/bash', 'linux')).join('\n')
  assert.match(lines, /⚠️/)
  assert.match(lines, new RegExp(`\\.bashrc: ${rc.split('\n').length}, ${rc.split('\n').length + 1}`))
  // ⚠️ codex round 13: the rc's text (an API key here) must never be printed
  assert.doesNotMatch(lines, /secret-value/)
  const { existsSync } = await import('node:fs')
  assert.ok(!existsSync(join(home, 'ran')), 'status ran the rc')
})

test('★ typingStatusLines: unsure (⬜) when a return after the nyan block may skip the tail (codex round 12)', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { applyBlock, buildBlock } = await import('./install-relay.mjs')
  const { typingStatusLines } = await import('./nyan.mjs')
  const home = mkdtempSync(join(tmpdir(), 'nyan-status-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, '.nyan-remote', 'bin')
  writeFileSync(join(home, '.bashrc'), `${applyBlock('A=1\n', buildBlock(bin))}export PATH="/late:$PATH"\nreturn 0\n`)
  assert.match((await typingStatusLines(home, '/bin/bash', 'linux')).join('\n'), /⬜/)
})

test('★ versionOf: "1.0.1 (abc1234)" from RELEASE or from a git tree, the hash alone without a number (2026-12-07)', () => {
  setLang('en')
  const dir = mkdtempSync(join(tmpdir(), 'nyan-ver-'))
  writeFileSync(join(dir, 'RELEASE'), 'abc1234\n2026-12-07T00:00:00.000Z\n2026-12-07T00:00:00Z\n1.0.1\n')
  assert.equal(versionOf(dir), '1.0.1 (abc1234)')
  writeFileSync(join(dir, 'RELEASE'), 'abc1234\n2026-12-07T00:00:00.000Z\n2026-12-07T00:00:00Z\n')
  assert.equal(versionOf(dir), 'abc1234', 'an older RELEASE (no line 4)')
  const git = mkdtempSync(join(tmpdir(), 'nyan-ver-git-'))
  writeFileSync(join(git, 'package.json'), JSON.stringify({ version: '1.2.3' }))
  const fakeGit = () => ({ status: 0, stdout: 'def5678\n' })
  assert.equal(versionOf(git, fakeGit), '1.2.3 (def5678)')
  writeFileSync(join(git, 'package.json'), JSON.stringify({ version: 'latest' }))
  assert.equal(versionOf(git, fakeGit), 'def5678', '⚠️ a malformed number is not shown')
  assert.equal(versionOf(git, () => ({ status: 128, stdout: '' })), 'unknown')
})

test('★★ update: the state directory comes from the service unit, not the shell (2026-12-08 security review)', async () => {
  if (process.platform === 'darwin') return
  const home = mkdtempSync(join(tmpdir(), 'nyan-sd-'))
  const dir = join(home, '.config', 'systemd', 'user')
  mkdirSync(dir, { recursive: true })
  const unit = (extra) => `[Service]\nExecStart=/bin/bash /home/user/nyan-remote-app/scripts/agent-service.sh\n${extra}`
  // ★ systemd cannot be asked here (⚠️ never the real systemctl: it would read this machine's service)
  const noSystemd = () => undefined
  const sd = (env, show = noSystemd) => updateStateDir(env, home, show, () => true)
  writeFileSync(join(dir, 'nyan-remote.service'), unit('Environment=NYAN_REMOTE_STATE_DIR=/srv/nyan-state\n'))
  assert.deepEqual(await sd({}), { dir: '/srv/nyan-state' }, 'a shell without the variable must not fall back to ~/.nyan-remote')
  assert.deepEqual(await sd({ NYAN_REMOTE_STATE_DIR: '/other' }), { dir: '/srv/nyan-state' }, 'the running service wins')
  writeFileSync(join(dir, 'nyan-remote.service'), unit('Environment=NYAN_REMOTE_STATE_DIR="/a b"\n'))
  assert.ok((await sd({})).problem, 'an unreadable line stops the update')
  assert.ok((await sd({ NYAN_REMOTE_STATE_DIR: '/a b' })).problem, 'round 3: a named path does not override what cannot be read')
  // ★ round 2: a drop-in that sets it, or an EnvironmentFile, stops the update
  writeFileSync(join(dir, 'nyan-remote.service'), unit(''))
  mkdirSync(join(dir, 'nyan-remote.service.d'))
  writeFileSync(join(dir, 'nyan-remote.service.d', 'x.conf'), '[Service]\nEnvironment=NYAN_REMOTE_STATE_DIR=/srv/x\n')
  assert.ok((await sd({})).problem, '⚠️⚠️ a drop-in’s directory fell back to the default')
  assert.ok((await sd({ NYAN_REMOTE_STATE_DIR: '/srv/other' })).problem, '⚠️⚠️ a named path was taken over the drop-in’s')
  writeFileSync(join(dir, 'nyan-remote.service.d', 'x.conf'), '[Service]\nNice=5\n')
  writeFileSync(join(dir, 'nyan-remote.service.d', 'y.conf.bak'), '[Service]\nEnvironmentFile=/etc/nyan.env\n')
  assert.deepEqual(await sd({}), { dir: join(home, '.nyan-remote') }, 'a drop-in about something else, and a backup systemd ignores, are fine')
  writeFileSync(join(dir, 'nyan-remote.service.d', 'x.conf'), '[Service]\nEnvironmentFile=-/etc/nyan.env\n')
  assert.ok((await sd({})).problem, 'an EnvironmentFile in a drop-in')
  const { rmSync } = await import('node:fs')
  rmSync(join(dir, 'nyan-remote.service.d'), { recursive: true })
  writeFileSync(join(dir, 'nyan-remote.service'), unit('EnvironmentFile=/etc/nyan.env\n'))
  assert.ok((await sd({})).problem, 'an EnvironmentFile in the unit')
  // ★★ round 3: when systemd answers, its merged view decides (drop-ins anywhere; the unit file is not read)
  writeFileSync(join(dir, 'nyan-remote.service'), unit('Environment=NYAN_REMOTE_STATE_DIR=/srv/file\n'))
  const show = (text) => () => text
  assert.deepEqual(await sd({}, show('Environment=AGENT_NODE=/n NYAN_REMOTE_STATE_DIR=/srv/merged\n')), { dir: '/srv/merged' })
  assert.deepEqual(await sd({}, show('Environment=NYAN_REMOTE_STATE_DIR=/srv/a NYAN_REMOTE_STATE_DIR=/srv/b\n')), { dir: '/srv/b' }, 'the last one wins')
  assert.deepEqual(await sd({}, show('Environment=AGENT_NODE=/n\n')), { dir: join(home, '.nyan-remote') })
  assert.ok((await sd({}, show('Environment=\nEnvironmentFiles=/etc/nyan.env (ignore_errors=no)\n'))).problem, 'an EnvironmentFile')
  assert.ok((await sd({}, show('Environment="NYAN_REMOTE_STATE_DIR=/a b"\n'))).problem, 'a quoted value')
  assert.ok((await sd({}, show('Environment=NYAN_REMOTE_STATE_DIR=/srv/a "NYAN_REMOTE_STATE_DIR=/a b"\n'))).problem, 'quoted next to plain')
  // round 4: systemctl quotes a whole assignment holding `&`; edits not loaded; UnsetEnvironment
  assert.deepEqual(await sd({}, show('Environment="NYAN_REMOTE_STATE_DIR=/srv/R&D/nyan" AGENT_NODE=/n\n')), { dir: '/srv/R&D/nyan' })
  assert.ok((await sd({}, show('NeedDaemonReload=yes\nEnvironment=NYAN_REMOTE_STATE_DIR=/srv/a\n'))).problem, 'edits not loaded')
  assert.ok((await sd({}, show('Environment=NYAN_REMOTE_STATE_DIR=/srv/a\nUnsetEnvironment=NYAN_REMOTE_STATE_DIR\n'))).problem, 'unset')
  assert.deepEqual(await sd({}, show('NeedDaemonReload=no\nEnvironment=NYAN_REMOTE_STATE_DIR=/srv/a\nUnsetEnvironment=\n')), { dir: '/srv/a' })
  // ★★ round 4: with our service installed, the directory must hold the agent's config.json (a path read wrong stops)
  const used = []
  const r = await updateStateDir({}, home, show('Environment=NYAN_REMOTE_STATE_DIR=/home/user/my\n'), (d) => (used.push(d), false))
  assert.ok(r.problem && /config\.json/.test(r.problem), 'a directory this agent never used')
  assert.deepEqual(used, ['/home/user/my'])
  const none = mkdtempSync(join(tmpdir(), 'nyan-sd-'))
  assert.deepEqual(await updateStateDir({}, none, () => assert.fail('asked systemd without our unit'), () => assert.fail('no service: nothing to compare')), { dir: join(none, '.nyan-remote') })
})
