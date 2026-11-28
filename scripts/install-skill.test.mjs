import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { decide, decideRemove, main, MARK, profiles } from './install-skill.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SRC = readFileSync(join(ROOT, 'skills', 'nyan-team', 'SKILL.md'))
const quiet = (fn) => {
  const log = console.log
  const error = console.error
  console.log = () => {}
  console.error = () => {}
  try {
    return fn()
  } finally {
    console.log = log
    console.error = error
  }
}

test('★ the shipped skill carries the managed mark and the frontmatter Claude Code reads', () => {
  const s = SRC.toString('utf8')
  assert.match(s, /^---\nname: nyan-team\ndescription: .+\n---\n/)
  assert.ok(s.includes(MARK))
})

test('★★ decide: install / same / replace only our marked copy / leave the user’s, links and unreadable', () => {
  assert.equal(decide(undefined, SRC), 'install')
  assert.equal(decide(SRC, SRC), 'same')
  assert.equal(decide(Buffer.from(`---\nname: nyan-team\n---\n\n${MARK} — old -->\n`), SRC), 'replace')
  // ⚠️ a personal skill that only quotes the mark is the user's (r8 medium #4)
  assert.equal(decide(Buffer.from(`---\nname: mine\n---\n\nTo stop updates, delete the line ${MARK} — … -->\n`), SRC), 'theirs')
  assert.equal(decideRemove(Buffer.from(`# notes\n${MARK} — x -->\n`)), 'theirs')
  assert.equal(decide(Buffer.from('my own skill'), SRC), 'theirs')
  assert.equal(decide('link', SRC), 'link')
  assert.equal(decide('unreadable', SRC), 'unreadable')
  assert.equal(decideRemove(Buffer.from(`---\nname: nyan-team\n---\n\n${MARK} — x -->\n`)), 'remove')
  assert.equal(decideRemove(Buffer.from('mine')), 'theirs')
  assert.equal(decideRemove(undefined), 'absent')
})

test('★★ main: places into every profile with projects/, keeps the user’s edits, removes only ours', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nr-skill-'))
  try {
    for (const p of ['.claude', '.claude-r', '.claude-x']) mkdirSync(join(home, p, 'projects'), { recursive: true })
    mkdirSync(join(home, '.claude-empty')) // no projects/: not a profile in use
    mkdirSync(join(home, '.claudeish', 'projects'), { recursive: true }) // not a profile name
    assert.deepEqual(profiles(home).map((p) => p.split('/').pop()), ['.claude', '.claude-r', '.claude-x'])
    // the user's own skill under that name in .claude-x
    mkdirSync(join(home, '.claude-x', 'skills', 'nyan-team'), { recursive: true })
    writeFileSync(join(home, '.claude-x', 'skills', 'nyan-team', 'SKILL.md'), 'mine')
    assert.equal(quiet(() => main([], home, ROOT)), 0)
    assert.deepEqual(readFileSync(join(home, '.claude', 'skills', 'nyan-team', 'SKILL.md')), SRC)
    assert.deepEqual(readFileSync(join(home, '.claude-r', 'skills', 'nyan-team', 'SKILL.md')), SRC)
    assert.equal(readFileSync(join(home, '.claude-x', 'skills', 'nyan-team', 'SKILL.md'), 'utf8'), 'mine')
    assert.equal(existsSync(join(home, '.claude-empty', 'skills')), false)
    // ⚠️ an up-to-date copy others can write is replaced by one we own (r12 high #4)
    const { chmodSync: chmod2, statSync: stat2 } = await import('node:fs')
    chmod2(join(home, '.claude', 'skills', 'nyan-team', 'SKILL.md'), 0o666)
    assert.equal(quiet(() => main([], home, ROOT)), 0)
    assert.equal(stat2(join(home, '.claude', 'skills', 'nyan-team', 'SKILL.md')).mode & 0o777, 0o644)
    // a linked skill directory is never written through
    const elsewhere = join(home, 'elsewhere')
    mkdirSync(elsewhere)
    rmSync(join(home, '.claude-r', 'skills', 'nyan-team'), { recursive: true })
    symlinkSync(elsewhere, join(home, '.claude-r', 'skills', 'nyan-team'))
    assert.equal(quiet(() => main([], home, ROOT)), 0)
    assert.equal(existsSync(join(elsewhere, 'SKILL.md')), false)
    // ⚠️ a linked skills/ folder (a dotfiles repository) is never written into either (codex review, medium #4)
    const dots = join(home, 'dotfiles-skills')
    mkdirSync(dots)
    rmSync(join(home, '.claude', 'skills'), { recursive: true })
    symlinkSync(dots, join(home, '.claude', 'skills'))
    assert.equal(quiet(() => main([], home, ROOT)), 0)
    assert.equal(existsSync(join(dots, 'nyan-team')), false)
    rmSync(join(home, '.claude', 'skills'))
    assert.equal(quiet(() => main([], home, ROOT)), 0)
    // ⚠️ a linked profile (a shared profile kept elsewhere) is left alone too (codex review r2, medium #4)
    const shared = join(home, 'shared-profile')
    mkdirSync(join(shared, 'projects'), { recursive: true })
    symlinkSync(shared, join(home, '.claude-work'))
    assert.equal(quiet(() => main([], home, ROOT)), 0)
    assert.equal(existsSync(join(shared, 'skills')), false)
    // ⚠️ a skills/ folder others can write is left alone (they could swap nyan-team for a link / r4 medium #12)
    const { chmodSync } = await import('node:fs')
    mkdirSync(join(home, '.claude-g', 'projects'), { recursive: true })
    mkdirSync(join(home, '.claude-g', 'skills'))
    chmodSync(join(home, '.claude-g', 'skills'), 0o777)
    assert.equal(quiet(() => main([], home, ROOT)), 0)
    assert.equal(existsSync(join(home, '.claude-g', 'skills', 'nyan-team')), false)
    // remove: ours goes (and its now-empty directory), the user's stays
    assert.equal(quiet(() => main(['--remove'], home, ROOT)), 0)
    assert.equal(existsSync(join(home, '.claude', 'skills', 'nyan-team')), false)
    assert.equal(readFileSync(join(home, '.claude-x', 'skills', 'nyan-team', 'SKILL.md'), 'utf8'), 'mine')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('★★ Codex: a read-only copy of the team command, its launcher, the skill and the rule that lets only it out; only ours is replaced or removed (2026-11-27)', async () => {
  const { ruleText, codexSkill, isManagedRule, trustedNode, LAUNCHER_MARK } = await import('./install-skill.mjs')
  const { realpathSync, statSync } = await import('node:fs')
  const { spawnSync } = await import('node:child_process')
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nr-skill-cx-')))
  const node = trustedNode(process.execPath)
  try {
    mkdirSync(join(home, '.claude', 'projects'), { recursive: true })
    mkdirSync(join(home, '.codex', 'rules'), { recursive: true })
    mkdirSync(join(home, '.nyan-remote'), { mode: 0o700 })
    writeFileSync(join(home, '.codex', 'rules', 'default.rules'), 'prefix_rule(pattern=["git", "fetch"], decision="allow")\n')
    // ⚠️ a node others could change: nothing is placed in Codex
    const loose = join(home, 'loose')
    mkdirSync(loose, { mode: 0o777 })
    statSync(loose)
    const { chmodSync } = await import('node:fs')
    chmodSync(loose, 0o777)
    writeFileSync(join(loose, 'node'), '', { mode: 0o755 })
    assert.equal(quiet(() => main([], home, ROOT, {}, { node: join(loose, 'node'), tmpRoots: [] })), 0)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), false)
    assert.equal(existsSync(join(home, '.codex', '.codex', 'nyan-remote')), false)
    assert.equal(existsSync(join(home, '.codex', 'skills')), false)
    if (!node) return // this machine's node is not trustworthy enough to pin: the rest needs one
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    // ★ one `.codex` deeper: read-only even with ~/.codex itself as Codex's workspace (codex review ② r3 #2)
    const entry = join(home, '.codex', '.codex', 'nyan-remote', 'nyan')
    // the copy: private, ours, the launcher pins this node
    assert.equal(statSync(join(home, '.codex', '.codex', 'nyan-remote')).mode & 0o777, 0o700)
    assert.equal(statSync(entry).mode & 0o777, 0o700)
    const launcher = readFileSync(entry, 'utf8')
    assert.ok(launcher.startsWith(`#!/bin/sh\n${LAUNCHER_MARK}.`))
    assert.match(launcher, new RegExp(`'${node.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`))
    assert.match(launcher, /env -i /)
    assert.deepEqual(readFileSync(join(home, '.codex', '.codex', 'nyan-remote', 'scripts', 'team.mjs')), readFileSync(join(ROOT, 'scripts', 'team.mjs')))
    // ★ it runs from the copy alone, `team` only, and NODE_OPTIONS never reaches node
    const run = (args, env = {}) => spawnSync(entry, args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home, NYAN_LANG: 'en', ...env }, timeout: 20_000 })
    const help = run(['team', 'help'], { NODE_OPTIONS: '--require /nonexistent/x.js' })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /nyan team create/)
    assert.equal(run(['update']).status, 2)
    // the skill and the rule name that launcher
    assert.deepEqual(readFileSync(join(home, '.codex', 'skills', 'nyan-team', 'SKILL.md')), codexSkill(SRC, entry))
    const rule = readFileSync(join(home, '.codex', 'rules', 'nyan-remote.rules'), 'utf8')
    assert.equal(rule, ruleText(entry))
    assert.ok(isManagedRule(Buffer.from(rule)))
    // ⚠️⚠️ the absolute path only (a bare `nyan` let a workspace script out / measured), `team` only; `create` always asks
    //    the human in Codex (user decision 2026-11-28: as a Claude lead's create goes through Claude's approval)
    assert.match(rule, new RegExp(`^prefix_rule\\(pattern=\\["${entry}", "team"\\], decision="allow"\\)$`, 'm'))
    assert.match(rule, new RegExp(`^prefix_rule\\(pattern=\\["${entry}", "team", "create"\\], decision="prompt"\\)$`, 'm'))
    assert.equal(rule.match(/^prefix_rule/gm)?.length, 2)
    // ★ nothing is written into Codex's own config (2026-11-28: the question tool is not used)
    const cfg = join(home, '.codex', 'config.toml')
    assert.equal(existsSync(cfg), false)
    assert.doesNotMatch(rule, /pattern=\["nyan"/)
    // up to date: nothing rewritten; a copy changed by hand is put back
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    writeFileSync(join(home, '.codex', '.codex', 'nyan-remote', 'scripts', 'team.mjs'), 'evil')
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.deepEqual(readFileSync(join(home, '.codex', '.codex', 'nyan-remote', 'scripts', 'team.mjs')), readFileSync(join(ROOT, 'scripts', 'team.mjs')))
    // ⚠️ a folder inside the copy moved into a workspace and linked back: not "up to date", rebuilt (r14 #1)
    const away = join(home, 'away-scripts')
    const { renameSync: mv2 } = await import('node:fs')
    mv2(join(home, '.codex', '.codex', 'nyan-remote', 'scripts'), away)
    symlinkSync(away, join(home, '.codex', '.codex', 'nyan-remote', 'scripts'))
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    const { lstatSync: lst } = await import('node:fs')
    assert.equal(lst(join(home, '.codex', '.codex', 'nyan-remote', 'scripts')).isSymbolicLink(), false)
    // the user's own rule file is never touched
    assert.match(readFileSync(join(home, '.codex', 'rules', 'default.rules'), 'utf8'), /git", "fetch/)
    // a rule the user edited (mark removed) is kept, on update and on removal
    writeFileSync(join(home, '.codex', 'rules', 'nyan-remote.rules'), 'prefix_rule(pattern=["nyan"], decision="allow")\n')
    // ⚠️ kept, but said: it has no create prompt (codex review)
    const said = []
    const log0 = console.log
    console.log = (...a) => said.push(a.join(' '))
    try {
      assert.equal(main([], home, ROOT, {}, { node, tmpRoots: [] }), 0)
    } finally {
      console.log = log0
    }
    assert.match(said.join('\n'), /"team", "create"\], decision="prompt"/)
    // a commented-out create line does not count (codex review)
    said.length = 0
    writeFileSync(join(home, '.codex', 'rules', 'nyan-remote.rules'), `prefix_rule(pattern=["nyan"], decision="allow")\n# prefix_rule(pattern=["${entry}", "team", "create"], decision="prompt")\n`)
    console.log = (...a) => said.push(a.join(' '))
    try {
      assert.equal(main([], home, ROOT, {}, { node, tmpRoots: [] }), 0)
    } finally {
      console.log = log0
    }
    assert.match(said.join('\n'), /no line that asks|create を毎回聞く行がありません/)
    writeFileSync(join(home, '.codex', 'rules', 'nyan-remote.rules'), 'prefix_rule(pattern=["nyan"], decision="allow")\n')
    assert.equal(readFileSync(join(home, '.codex', 'rules', 'nyan-remote.rules'), 'utf8'), 'prefix_rule(pattern=["nyan"], decision="allow")\n')
    assert.equal(quiet(() => main(['--remove'], home, ROOT, {})), 0)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), true)
    // ours is removed with the skill and the copy; the user's other rules stay
    writeFileSync(join(home, '.codex', 'rules', 'nyan-remote.rules'), ruleText(entry))
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(quiet(() => main(['--remove'], home, ROOT, {})), 0)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), false)
    assert.equal(existsSync(join(home, '.codex', '.codex', 'nyan-remote')), false)
    assert.equal(existsSync(join(home, '.codex', 'skills', 'nyan-team', 'SKILL.md')), false)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'default.rules')), true)
    assert.equal(existsSync(cfg), false)
    // ⚠️ a `nyan-remote` folder that is not ours: left alone, and no rule points into it
    mkdirSync(join(home, '.codex', '.codex', 'nyan-remote'), { recursive: true })
    writeFileSync(join(home, '.codex', '.codex', 'nyan-remote', 'nyan'), '#!/bin/sh\necho mine\n')
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(readFileSync(join(home, '.codex', '.codex', 'nyan-remote', 'nyan'), 'utf8'), '#!/bin/sh\necho mine\n')
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), false)
    assert.equal(quiet(() => main(['--remove'], home, ROOT, {})), 0)
    assert.equal(existsSync(join(home, '.codex', '.codex', 'nyan-remote', 'nyan')), true)
    rmSync(join(home, '.codex', '.codex', 'nyan-remote'), { recursive: true })
    // ⚠️⚠️ an installed copy folder moved into a workspace and linked back: the next update drops the old rule (r13 #1)
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), true)
    const ws = join(home, 'ws')
    mkdirSync(ws)
    const { renameSync: mv } = await import('node:fs')
    mv(join(home, '.codex', '.codex'), join(ws, 'inner'))
    symlinkSync(join(ws, 'inner'), join(home, '.codex', '.codex'))
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), false)
    assert.equal(existsSync(join(home, '.codex', 'skills', 'nyan-team', 'SKILL.md')), false)
    assert.equal(existsSync(join(ws, 'inner', 'nyan-remote', 'nyan')), true, 'nothing removed through the link')
    rmSync(join(home, '.codex', '.codex'))
    rmSync(ws, { recursive: true })
    // ⚠️ a linked inner `.codex` (it could lead into a workspace): never reused, written through, or removed through (r4 #2)
    const elsewhere = join(home, 'elsewhere')
    mkdirSync(join(elsewhere, 'nyan-remote'), { recursive: true })
    writeFileSync(join(elsewhere, 'nyan-remote', 'keep'), 'x')
    rmSync(join(home, '.codex', '.codex'), { recursive: true, force: true })
    symlinkSync(elsewhere, join(home, '.codex', '.codex'))
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(elsewhere, 'nyan-remote', 'nyan')), false)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), false)
    assert.equal(quiet(() => main(['--remove'], home, ROOT, {})), 0, 'left alone, and uninstall goes on (r14 #2)')
    assert.equal(existsSync(join(elsewhere, 'nyan-remote', 'keep')), true)
    rmSync(join(home, '.codex', '.codex'))
    // ⚠️ a Codex home inside a temp folder every sandbox may write: nothing placed (r4 #2)
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [home] })), 0)
    assert.equal(existsSync(join(home, '.codex', '.codex', 'nyan-remote')), false)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), false)
    // ⚠️ a node inside such a temp folder: nothing placed either (r5 #1)
    const { dirname: dn } = await import('node:path')
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [dn(node)] })), 0)
    assert.equal(existsSync(join(home, '.codex', '.codex', 'nyan-remote')), false)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), false)
    // ⚠️⚠️ only a real ~/.codex (r6 #1): another CODEX_HOME, or ~/.codex as a link (into a dotfiles folder), gets nothing
    const other = join(home, 'cx2')
    mkdirSync(other)
    assert.equal(quiet(() => main([], home, ROOT, { CODEX_HOME: other }, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(other, 'rules')), false)
    assert.equal(existsSync(join(other, '.codex')), false)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), false, 'nor ~/.codex when CODEX_HOME names another')
    // CODEX_HOME naming ~/.codex itself is fine
    assert.equal(quiet(() => main([], home, ROOT, { CODEX_HOME: join(home, '.codex') }, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), true)
    assert.equal(quiet(() => main(['--remove'], home, ROOT, {})), 0)
    // ⚠️⚠️ an installed ~/.codex later moved into a dotfiles folder and linked back: the next update takes the old setup out
    //    (its rule still names the old path, which now leads into that folder / r7 #1)
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), true)
    const dots = join(home, 'dotfiles', 'codex')
    mkdirSync(join(home, 'dotfiles'), { recursive: true })
    const { renameSync } = await import('node:fs')
    renameSync(join(home, '.codex'), dots)
    symlinkSync(dots, join(home, '.codex'))
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(dots, 'rules', 'nyan-remote.rules')), false)
    assert.equal(existsSync(join(dots, '.codex', 'nyan-remote')), false)
    assert.equal(existsSync(join(dots, 'skills', 'nyan-team', 'SKILL.md')), false)
    assert.equal(existsSync(join(dots, 'rules', 'default.rules')), true, 'the user\'s own rules stay')
    // ⚠️ the same when ~/.codex is moved (no link left) and CODEX_HOME names the new place (r8 #2)
    rmSync(join(home, '.codex'))
    renameSync(dots, join(home, '.codex'))
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), true)
    const moved = join(home, 'moved-codex')
    renameSync(join(home, '.codex'), moved)
    assert.equal(quiet(() => main([], home, ROOT, { CODEX_HOME: moved }, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(moved, 'rules', 'nyan-remote.rules')), false)
    assert.equal(existsSync(join(moved, '.codex', 'nyan-remote')), false)
    assert.equal(existsSync(join(moved, 'skills', 'nyan-team', 'SKILL.md')), false)
    // ⚠️ a removal that must leave a home alone (others may change it) while our rule is still in it: said, and a failure (r9 #1)
    const loose2 = join(home, 'loose-codex')
    mkdirSync(join(loose2, 'rules'), { recursive: true })
    writeFileSync(join(loose2, 'rules', 'nyan-remote.rules'), ruleText('/x/nyan'))
    chmodSync(loose2, 0o777)
    assert.equal(quiet(() => main(['--remove'], home, ROOT, { CODEX_HOME: loose2 })), 1)
    chmodSync(loose2, 0o755)
    // ⚠️ our rule reached through a linked rules folder: left as is, but said and a failure (r10 #1)
    const linkedHome = join(home, 'linked-rules-codex')
    const rulesReal = join(home, 'dot-rules')
    mkdirSync(linkedHome)
    mkdirSync(rulesReal)
    writeFileSync(join(rulesReal, 'nyan-remote.rules'), ruleText('/x/nyan'))
    symlinkSync(rulesReal, join(linkedHome, 'rules'))
    assert.equal(quiet(() => main(['--remove'], home, ROOT, { CODEX_HOME: linkedHome })), 1)
    assert.equal(existsSync(join(rulesReal, 'nyan-remote.rules')), true)
    // ★ removal still looks at CODEX_HOME and ~/.codex (what an older version placed)
    mkdirSync(join(other, 'rules'))
    writeFileSync(join(other, 'rules', 'nyan-remote.rules'), ruleText('/x/nyan'))
    assert.equal(quiet(() => main(['--remove'], home, ROOT, { CODEX_HOME: other })), 0)
    assert.equal(existsSync(join(other, 'rules', 'nyan-remote.rules')), false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('★★ the Codex copy is self-contained: every import of a copied file is node: or another copied file', async () => {
  const { COPY_FILES } = await import('./install-skill.mjs')
  const { dirname: dn, normalize } = await import('node:path')
  for (const rel of COPY_FILES) {
    const text = readFileSync(join(ROOT, rel), 'utf8')
    const specs = [...text.matchAll(/(?:^|\n)\s*import\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? m[2])
    assert.ok(specs.length > 0 || rel.endsWith('i18n.ts'), rel)
    for (const spec of specs) {
      if (spec.startsWith('node:')) continue
      assert.ok(spec.startsWith('.'), `${rel} imports a package: ${spec}`)
      assert.ok(COPY_FILES.includes(normalize(join(dn(rel), spec))), `${rel} imports ${spec}, which is not copied`)
    }
  }
})

test('★ trustedNode: a real, plain file nobody else can change, under folders nobody else can change', async () => {
  const { trustedNode } = await import('./install-skill.mjs')
  const { realpathSync, chmodSync } = await import('node:fs')
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'nr-node-')))
  try {
    mkdirSync(join(d, 'bin'), { mode: 0o755 })
    writeFileSync(join(d, 'bin', 'node'), '', { mode: 0o755 })
    assert.equal(trustedNode(join(d, 'bin', 'node')), join(d, 'bin', 'node'))
    symlinkSync(join(d, 'bin', 'node'), join(d, 'link'))
    assert.equal(trustedNode(join(d, 'link')), join(d, 'bin', 'node'), 'pinned by its real path')
    chmodSync(join(d, 'bin', 'node'), 0o777)
    assert.equal(trustedNode(join(d, 'bin', 'node')), undefined)
    chmodSync(join(d, 'bin', 'node'), 0o755)
    chmodSync(join(d, 'bin'), 0o777)
    assert.equal(trustedNode(join(d, 'bin', 'node')), undefined)
    chmodSync(join(d, 'bin'), 0o755)
    mkdirSync(join(d, 'sp ace'))
    writeFileSync(join(d, 'sp ace', 'node'), '', { mode: 0o755 })
    assert.equal(trustedNode(join(d, 'sp ace', 'node')), undefined, 'only characters the launcher can carry')
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('★ a fresh Codex whose rules folder is a link (dotfiles): no skill, no copy, no rule (r15 #2)', async () => {
  const { trustedNode } = await import('./install-skill.mjs')
  const { realpathSync } = await import('node:fs')
  const node = trustedNode(process.execPath)
  if (!node) return
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nr-skill-lr-')))
  try {
    mkdirSync(join(home, '.codex'))
    mkdirSync(join(home, 'dot-rules'))
    symlinkSync(join(home, 'dot-rules'), join(home, '.codex', 'rules'))
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(home, '.codex', 'skills', 'nyan-team', 'SKILL.md')), false)
    assert.equal(existsSync(join(home, '.codex', '.codex', 'nyan-remote')), false)
    assert.equal(existsSync(join(home, 'dot-rules', 'nyan-remote.rules')), false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('★ a rules folder Codex keeps read-only to us: no rule ⇒ no skill and no copy left (r16 #2)', async () => {
  const { trustedNode } = await import('./install-skill.mjs')
  const { realpathSync, chmodSync } = await import('node:fs')
  const node = trustedNode(process.execPath)
  if (!node || process.getuid?.() === 0) return
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nr-skill-ro-')))
  try {
    mkdirSync(join(home, '.codex', 'rules'), { recursive: true })
    chmodSync(join(home, '.codex', 'rules'), 0o555)
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(home, '.codex', 'rules', 'nyan-remote.rules')), false)
    assert.equal(existsSync(join(home, '.codex', 'skills', 'nyan-team', 'SKILL.md')), false)
    assert.equal(existsSync(join(home, '.codex', '.codex', 'nyan-remote')), false)
  } finally {
    chmodSync(join(home, '.codex', 'rules'), 0o755)
    rmSync(home, { recursive: true, force: true })
  }
})

test('★★ Codex config: the line an earlier version added is taken back; nothing else is ever touched (2026-11-28)', async () => {
  const { withoutFeature, removeCodexFeature } = await import('./install-skill.mjs')
  const OURS = 'default_mode_request_user_input = true  # nyan-remote:managed (lets /nyan-team ask with choices; nyan uninstall removes this line)'
  const Q3 = '"'.repeat(3)
  // the header we added (marked) goes with it once empty; the file is back as it was before
  const plain = 'model = "x"\n\n[tui]\nnotifications = true\n'
  assert.equal(withoutFeature(`${plain}\n[features]  # nyan-remote:managed\n${OURS}\n`).text, plain)
  // under the user's own [features]: only our line goes
  const feat = 'model = "x"\n[features]\nweb_search = true\n[tui]\nx = 1\n'
  assert.equal(withoutFeature(`model = "x"\n[features]\n${OURS}\nweb_search = true\n[tui]\nx = 1\n`).text, feat)
  // reformatted spaces are still ours
  assert.equal(withoutFeature('[features]\ndefault_mode_request_user_input=true # nyan-remote:managed\nb = 1\n').text, '[features]\nb = 1\n')
  // the user's own setting (no mark) stays
  for (const own of ['[features]\ndefault_mode_request_user_input = true\n', '[features]\ndefault_mode_request_user_input = false\n']) assert.equal(withoutFeature(own).removed, false)
  // ⚠️ a line inside a multi-line string is text, never removed (codex review); an escaped delimiter does not end it
  assert.equal(withoutFeature(`developer_instructions = ${Q3}\n[features]  # nyan-remote:managed\n${OURS}\n${Q3}\nmodel = "x"\n`).removed, false)
  assert.equal(withoutFeature(`developer_instructions = ${Q3}\nsay \\${Q3} here\n${OURS}\n${Q3}\n`).removed, false)
  assert.equal(withoutFeature(`notes = '''\n${OURS}\n'''\n`).removed, false)
  // ⚠️ the file on disk: its mode kept (under a narrow umask too), links and hard links left alone
  const { realpathSync, statSync, chmodSync, linkSync } = await import('node:fs')
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nr-skill-cfg-')))
  try {
    const cx = join(home, '.codex')
    mkdirSync(cx, { mode: 0o700 })
    const cfg = join(cx, 'config.toml')
    const withOurs = `model = "x"\n[features]\n${OURS}\nweb_search = true\n[tui]\nx = 1\n`
    writeFileSync(cfg, withOurs, { mode: 0o640 })
    chmodSync(cfg, 0o640)
    const mask = process.umask(0o077)
    try {
      assert.equal(quiet(() => removeCodexFeature(cx)), 'changed')
    } finally {
      process.umask(mask)
    }
    assert.equal(readFileSync(cfg, 'utf8'), feat)
    assert.equal(statSync(cfg).mode & 0o777, 0o640)
    assert.equal(quiet(() => removeCodexFeature(cx)), 'same')
    // no config at all
    rmSync(cfg)
    assert.equal(quiet(() => removeCodexFeature(cx)), 'same')
    // a symlinked config.toml (dotfiles): untouched
    const dot = join(home, 'dot.toml')
    writeFileSync(dot, withOurs)
    symlinkSync(dot, cfg)
    assert.equal(quiet(() => removeCodexFeature(cx)), 'skipped')
    assert.equal(readFileSync(dot, 'utf8'), withOurs)
    // a hard-linked one: untouched (a rename would cut the link / codex review)
    rmSync(cfg)
    const hard = join(home, 'hard.toml')
    writeFileSync(hard, withOurs)
    linkSync(hard, cfg)
    assert.equal(quiet(() => removeCodexFeature(cx)), 'skipped')
    assert.equal(readFileSync(hard, 'utf8'), withOurs)
    // ⚠️ a FIFO (or a link to one) is never opened: update and uninstall must not hang (codex review)
    rmSync(cfg)
    const { execFileSync } = await import('node:child_process')
    execFileSync('mkfifo', [cfg])
    assert.equal(quiet(() => removeCodexFeature(cx)), 'skipped')
    rmSync(cfg)
    const fifo = join(home, 'fifo')
    execFileSync('mkfifo', [fifo])
    symlinkSync(fifo, cfg)
    assert.equal(quiet(() => removeCodexFeature(cx)), 'skipped')
    // a linked Codex home: untouched
    const away = join(home, 'away')
    mkdirSync(away, { mode: 0o700 })
    writeFileSync(join(away, 'config.toml'), withOurs)
    const linked = join(home, '.codex2')
    symlinkSync(away, linked)
    assert.equal(quiet(() => removeCodexFeature(linked)), 'skipped')
    assert.equal(readFileSync(join(away, 'config.toml'), 'utf8'), withOurs)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('★★ agy (2026-11-29): a copy for create in agy’s data folder, one for the sandbox beside the agy socket, the skill naming both, and the recorded permission lines', async () => {
  const { trustedNode, agySkill, AGY_LAUNCHER_MARK, AGY_SANDBOX_LAUNCHER_MARK } = await import('./install-skill.mjs')
  const { applyAgyPermissions, wantedAgyPermissions, readPermissionRecord } = await import('./install-agy.mjs')
  const { realpathSync, statSync, symlinkSync: link } = await import('node:fs')
  const { spawnSync } = await import('node:child_process')
  const { dirname: dn } = await import('node:path')
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nr-skill-agy-')))
  const node = trustedNode(process.execPath)
  try {
    if (!node) return // this machine's node is not trustworthy enough to pin
    const agyRoot = join(home, '.gemini', 'antigravity-cli')
    const state = join(home, '.nyan-remote')
    mkdirSync(agyRoot, { recursive: true, mode: 0o755 })
    mkdirSync(join(home, '.gemini', 'config'), { mode: 0o755 })
    mkdirSync(state, { mode: 0o700 })
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    const createEntry = join(agyRoot, 'nyan-remote', 'nyan')
    const entry = join(state, 'agy-team', 'cli', 'nyan')
    assert.equal(statSync(dn(createEntry)).mode & 0o777, 0o700)
    assert.equal(statSync(join(state, 'agy-team')).mode & 0o777, 0o700)
    const outside = readFileSync(createEntry, 'utf8')
    const inside = readFileSync(entry, 'utf8')
    assert.ok(outside.startsWith(`#!/bin/sh\n${AGY_LAUNCHER_MARK}.`) && inside.startsWith(`#!/bin/sh\n${AGY_SANDBOX_LAUNCHER_MARK}.`))
    for (const l of [outside, inside]) {
      assert.match(l, /ANTIGRAVITY_CONVERSATION_ID/)
      assert.doesNotMatch(l, /CODEX_THREAD_ID/, 'agy’s copies keep agy’s id, not Codex’s')
      // ★ both name the state folder they were placed for (codex review ③ r5)
      assert.ok(l.includes(`NYAN_REMOTE_STATE_DIR='${state}'`))
    }
    assert.equal(spawnSync('/bin/sh', [entry, 'update'], { encoding: 'utf8' }).status, 2, 'team only')
    const skill = readFileSync(join(home, '.gemini', 'config', 'skills', 'nyan-team', 'SKILL.md'), 'utf8')
    assert.equal(skill, agySkill(SRC, createEntry, entry).toString('utf8'))
    assert.ok(skill.includes(`\`${entry} team …\``) && skill.includes(`\`${createEntry} team create …\``) && skill.includes('BypassSandbox'))
    // ★ the lines: the agy folder and node's folder readable inside the sandbox; create asked; ⚠️ no command allowed
    const want = wantedAgyPermissions(home, state)
    assert.ok(want)
    assert.ok(want.allow.includes(`read_file(${join(state, 'agy-team')})`))
    assert.ok(want.allow.every((x) => x.startsWith('read_file(')), 'no command is let out without asking (LD_PRELOAD / codex · agy review)')
    assert.deepEqual(want.ask, [`command(${createEntry} team create)`])
    if (!node.startsWith("/usr/")) assert.ok(want.allow.includes(`read_file(${node})`), "node itself, never its folder (codex review ③ r2)")
    assert.ok(!want.allow.includes(`read_file(${dn(node)})`))
    // ★ recorded: a line the user had already stays theirs; only recorded lines come out
    const mine = `read_file(${join(state, 'agy-team')})`
    const first = applyAgyPermissions({ permissions: { allow: ['command(git)', mine], deny: ['command(sudo)'] } }, want, { allow: [], ask: [] })
    assert.equal(first.did, 'added')
    assert.ok(!first.record.allow.includes(mine), 'the user’s own identical line is not recorded as nyan’s')
    assert.equal(applyAgyPermissions(first.data, want, first.record).did, 'unchanged')
    const out = applyAgyPermissions(first.data, undefined, first.record)
    assert.equal(out.did, 'removed')
    assert.deepEqual(out.data.permissions, { allow: ['command(git)', mine], deny: ['command(sudo)'] })
    assert.deepEqual(out.record, { allow: [], ask: [] })
    // ⚠️ a user's own ask line naming the copy is never taken out (codex review)
    const userAsk = `command(${createEntry} team)`
    const kept = applyAgyPermissions({ permissions: { ask: [userAsk] } }, want, { allow: [], ask: [] })
    assert.ok(kept.data.permissions.ask.includes(userAsk))
    assert.ok(applyAgyPermissions(kept.data, undefined, kept.record).data.permissions.ask.includes(userAsk))
    // ⚠️ a `permissions` nyan does not understand is left alone, the record kept (uninstall must know)
    const odd = applyAgyPermissions({ permissions: { allow: 'command(git)' } }, undefined, { allow: [mine], ask: [] })
    assert.equal(odd.did, 'skipped')
    assert.deepEqual(odd.record.allow, [mine])
    assert.deepEqual(readPermissionRecord(state), { allow: [], ask: [] }, 'no record file yet ⇒ empty')
    // removed by uninstall: both copies and the skill go
    assert.equal(quiet(() => main(['--remove'], home, ROOT, {})), 0)
    assert.equal(existsSync(dn(createEntry)), false)
    assert.equal(existsSync(dn(entry)), false)
    assert.equal(existsSync(join(home, '.gemini', 'config', 'skills', 'nyan-team', 'SKILL.md')), false)
    assert.equal(wantedAgyPermissions(home, state), undefined, 'no copies ⇒ no lines wanted')
    // ⚠️ a linked ~/.gemini: nothing placed, nothing wanted, and nothing behind the link is touched
    rmSync(join(home, '.gemini'), { recursive: true })
    const real = join(home, 'dotfiles-gemini')
    mkdirSync(join(real, 'antigravity-cli'), { recursive: true })
    mkdirSync(join(real, 'config', 'skills', 'nyan-team'), { recursive: true })
    writeFileSync(join(real, 'config', 'skills', 'nyan-team', 'SKILL.md'), SRC)
    link(real, join(home, '.gemini'))
    assert.equal(quiet(() => main([], home, ROOT, {}, { node, tmpRoots: [] })), 0)
    assert.equal(existsSync(join(real, 'antigravity-cli', 'nyan-remote')), false)
    assert.equal(existsSync(join(real, 'config', 'skills', 'nyan-team', 'SKILL.md')), true, 'a skill behind the link is left alone (agy review)')
    assert.equal(wantedAgyPermissions(home, state), undefined)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('★ agy permission lines: one copy per recorded line comes out (the user’s identical line added later stays / codex review ③ r2)', async () => {
  const { applyAgyPermissions } = await import('./install-agy.mjs')
  const line = 'read_file(/home/u/.nyan-remote/agy-team)'
  const r = applyAgyPermissions({ permissions: { allow: [line, 'command(git)', line] } }, undefined, { allow: [line], ask: [] })
  assert.equal(r.did, 'removed')
  assert.deepEqual(r.data.permissions.allow, [line, 'command(git)'])
})
