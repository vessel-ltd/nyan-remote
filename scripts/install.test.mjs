// ★★ Invariants of `install.sh` (2026-09-20 / distribution for ③).
//
// ⚠️⚠️ **This is the only shell script that runs on users' machines**, yet
//   ordinary tests never run a single line of it (the same hole as `relay/src/worker.ts`).
//   ⇒ **If it breaks, someone's machine breaks**, so at least **check the rules by machine**.
//
// ★ Mutations this hits:
//   ① keeps going when broken (removing `set -euo pipefail`)
//   ② asks for `sudo`
//   ③ installs without checking the old (pre-rename) state = **subscriptions and pairings are lost irrecoverably**
//   ④ silently overwrites an existing install
//   ⑤ installs the hooks without waiting for the agent to start (a race; hit in practice)
//   ⑥ half-installs on an unsupported OS
//   ㉒ does not pass node's absolute path to the mac service (launchd's PATH has no Homebrew)
//   ㉓ before an update, stops with a tool that does not match the service type
//   ⑦ writes a unit whose service gives up (where `StartLimitIntervalSec` goes)
//   ⑧ updates without confirming "is this a nyan-remote install" (breaks another directory)
//   ⑨ deletes the old tree on update (no way back)
//   ⑩ ⚠️⚠️ deletes the state directory (**irrecoverable**)
//   ⑫ places notify.sh after wiring (= not wired, no notifications at all)
//   ⑬ does not write the state directory into the unit (the checked location and the running one differ / codex medium #2)
//   ⑭ allows the state directory under the tree (moved away with the update / codex medium #3)
//   ⑯ ⚠️⚠️ the fetch origin disagrees with `shared/distribution.ts` (the 2026-09-21 move to our own domain)
//   ⑰ ⚠️⚠️ full-width characters right after `$VAR` (**actually stopped** on mac's bash 3.2)
// ★ ⑪⑮ (second-machine VAPID instructions, the private key temp file) **were retired on 2026-09-21**
//   (subscriptions are split into a scope per agent, so the step of copying keys by hand disappeared)

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DISTRIBUTION_ORIGIN } from '../shared/distribution.ts'

const SH = readFileSync(new URL('../install.sh', import.meta.url), 'utf8')

/**
 * ★★ **Look only at "lines that execute"** (hit this **for the 5th time** on 2026-09-20).
 *
 * ⚠️⚠️ This file explains things at length in comments, so **mutations hit the comments and
 *    slip through** (even removing `legacyStateProblem()` entirely stayed green because the comment just before it
 *    had the same text). ⇒ **Strip comments before matching.**
 * ⚠️ Position-based checks (ordering) must also use indexes into `CODE` (`SH` would pick up comment positions).
 */
const CODE = SH.split('\n')
  .filter((l) => !l.trim().startsWith('#'))
  .join('\n')

test('★★ stops when broken (① lesson of 2026-09-19)', () => {
  // ⚠️⚠️ When steps were handed over as a list, one broken line was silently skipped and "it looked like it succeeded".
  assert.match(CODE, /^set -euo pipefail$/m, '⚠️⚠️ it keeps going on failure')
})

test('★★ never asks for `sudo` (②)', () => {
  // ⚠️ Everything goes under ~/ (systemd with --user). ⇒ Needing no admin rights is itself a promise.
  const lines = SH.split('\n').filter((l) => /\bsudo\b/.test(l) && !l.trim().startsWith('#'))
  assert.deepEqual(lines, [], '⚠️⚠️ uses sudo')
  assert.match(CODE, /systemctl --user/, 'does not use systemd with --user')
})

test('★★ stops if pre-rename state remains (③ never create something irrecoverable)', () => {
  // ⚠️⚠️ Creating new state without checking the old one **recreates and irrecoverably loses**
  //    `vapid.json` (subscriptions) and `device-key.json` (pairings) (CLAUDE.md §0).
  //
  // ★★ **Do not copy the old name here** (2026-09-20). The check calls the same
  //   `legacyStateProblem()` as the agent = one place to fix.
  //   ⚠️⚠️ Copying it would **add a range outside** the `rename.test.ts` guard (a hiding place).
  assert.match(CODE, /legacyStateProblem\(\)/, '⚠️⚠️ does not check the old state')
  // ⚠️ Check **before installing** (stopping after installing leaves a half install and blocks retrying)
  const at = {
    check: CODE.indexOf('legacyStateProblem()'),
    install: CODE.indexOf('mv "$TMP/nyan-remote" "$HOME_DIR"'),
  }
  assert.ok(at.install >= 0, 'does not place what was extracted')
  assert.ok(at.check < at.install, '⚠️⚠️ checks the old state after installing (half-installed)')
})

test('★★ never silently overwrites an existing install (④ requires an explicit signal)', () => {
  // ⚠️⚠️ An update path was added (2026-09-21), but **it must never overwrite silently**.
  //    It requires `NYAN_REMOTE_UPDATE=1` = never delete an existing install by accident.
  assert.match(CODE, /\[ -e "\$HOME_DIR" \]/, '⚠️⚠️ does not check for an existing install')
  assert.match(CODE, /NYAN_REMOTE_UPDATE:-.*= *"1"/, '⚠️⚠️ overwrites without an explicit signal')
  assert.match(CODE, /die "\$\(tr2 "\$HOME_DIR が既に在ります/, 'does not stop without the signal')
})

test('★★ an update confirms "it is a nyan-remote install" before touching it (⑧)', () => {
  // ⚠️⚠️ Never break **some other directory** of someone who mistyped `NYAN_REMOTE_HOME`
  assert.match(CODE, /\$HOME_DIR\/RELEASE/, '⚠️⚠️ replaces without checking the contents')
  assert.match(CODE, /\$HOME_DIR\/agent\/src\/index\.ts/, 'same as above (one check alone is thin)')
})

test('★★ an update never deletes the old tree (⑨ keep a way back)', () => {
  assert.match(CODE, /mv "\$HOME_DIR" "\$OLD"/, '⚠️⚠️ does not move the old tree aside')
  assert.doesNotMatch(CODE, /rm -rf "\$HOME_DIR"/, '⚠️⚠️ deletes the old tree (no way back)')
})

test('★★ not a single line deletes the state directory (⑩ never create something irrecoverable)', () => {
  // ⚠️⚠️ `~/.nyan-remote` holds vapid.json (subscriptions) and device-key.json (pairings), and
  //    recreating them is **irrecoverable** (CLAUDE.md §0). ⇒ The installer swaps **only the tree**.
  assert.doesNotMatch(CODE, /rm -rf[^\n]*STATE_DIR/, '⚠️⚠️ deletes the state directory')
  assert.doesNotMatch(CODE, /rm -rf[^\n]*\.nyan-remote/, 'same as above (hard-coded)')
})


test('★★ installs the hooks after the agent has started (⑤ a race hit in practice)', () => {
  // ⚠️⚠️ `install-permission-hook.mjs` reads the `hook-token` the agent creates, so
  //    running it right after starting the service finds **nothing yet** (hit with a throwaway HOME on 2026-09-20).
  // ⚠️ Look at **lines that execute** (picking up mentions in comments makes the order look reversed / hit for real)
  const at = {
    wait: CODE.indexOf('wait_state ||'),
    hook: CODE.indexOf('node "$HOME_DIR/scripts/install-permission-hook.mjs"'),
  }
  assert.ok(at.wait >= 0, '⚠️⚠️ does not wait for the agent to start')
  assert.ok(at.hook >= 0, 'does not install the hooks')
  assert.ok(at.wait < at.hook, '⚠️⚠️ installs the hooks before waiting (a race)')
  assert.match(CODE, /hook-token/, 'what it waits for is not written')
})

test('★★ writes a unit whose service never gives up (⑦ measured 2026-09-20)', () => {
  // ⚠️⚠️ `StartLimitIntervalSec` is **a `[Unit]` key**. Placed in `[Service]`, systemd
  //    **drops it** with `Unknown key … ignoring` = the default "5 times in 10 seconds" applies, and
  //    **after repeated crashes it gives up and silently stays down** (the warning appeared in practice on machine C).
  // ★ **Check within the section** (checking the whole file for presence catches no misplacement at all)
  const unit = CODE.slice(CODE.indexOf('[Unit]'), CODE.indexOf('UNITFILE2\n', CODE.indexOf('[Unit]')))
  assert.ok(unit.includes('[Unit]') && unit.includes('[Service]'), 'unit definition not found')
  const sections = { unit: unit.slice(0, unit.indexOf('[Service]')), service: unit.slice(unit.indexOf('[Service]')) }
  assert.match(sections.unit, /^StartLimitIntervalSec=/m, '⚠️⚠️ not in [Unit] (it gives up and stays down)')
  assert.doesNotMatch(sections.service, /^StartLimitIntervalSec=/m, '⚠️⚠️ in [Service] (systemd drops it)')
  assert.match(sections.service, /^Restart=always$/m, 'does not come back up after a crash')
})

test('★★ places notify.sh "before wiring" (⑫ otherwise no notifications at all)', () => {
  // ⚠️⚠️ `install-permission-hook.mjs` wires **only when notify.sh exists** (fail-closed).
  //    ⇒ Placing it afterwards means **nothing is wired** = **not a single** "turn finished" notification.
  //    Hit in practice on 2026-09-21 (test notifications arrive, so it is indistinguishable from a subscription problem).
  const at = {
    // ★ 2026-09-24: from `cp` to `install-notify.mjs` (replace only when it equals a shipped version / codex round 23, high #1)
    copy: CODE.indexOf('node "$HOME_DIR/scripts/install-notify.mjs"'),
    wire: CODE.indexOf('node "$HOME_DIR/scripts/install-permission-hook.mjs"'),
  }
  assert.ok(at.copy >= 0, 'does not place notify.sh')
  assert.ok(at.wire >= 0, 'does not wire the hooks')
  assert.ok(at.copy < at.wire, '⚠️⚠️ places notify.sh after wiring (no notifications)')
  // ⚠️⚠️ Do not go back to a silently overwriting `cp` (a notify.sh the user modified would be lost)
  assert.doesNotMatch(CODE, /cp "\$HOME_DIR\/hooks\/notify\.sh"/)
})

test('★★ writes the state directory into the unit (⑬ codex medium #2)', () => {
  // ⚠️⚠️ Without it, the location the installer checks and the one the agent uses **differ**
  //    = keys and registrations are recreated and **every registered device stops connecting**.
  //    ⚠️ Shell environment variables are not passed to processes started by systemctl.
  const unit = CODE.slice(CODE.indexOf('[Unit]'), CODE.indexOf('UNITFILE2\n', CODE.indexOf('[Unit]')))
  assert.match(
    unit,
    /^Environment=NYAN_REMOTE_STATE_DIR=\$STATE_DIR$/m,
    '⚠️⚠️ the unit does not carry the state directory (the checked location and the running one differ)',
  )
})

test('★★ the unit runs the Node the installer checked (2026-12-04 / pre-release review B-2)', () => {
  // ⚠️⚠️ systemd's PATH has no fnm / volta / mise / asdf Node, and may have an old distro Node first
  //    ⇒ a fresh install ended in "The agent did not start". launchd already passes AGENT_NODE.
  const unit = CODE.slice(CODE.indexOf('[Unit]'), CODE.indexOf('UNITFILE2\n', CODE.indexOf('[Unit]')))
  assert.match(unit, /^Environment="AGENT_NODE=\$AGENT_NODE_UNIT"$/m, '⚠️⚠️ the unit does not pin the checked Node')
  // ★ launchd gets the same binary (a shim from `command -v` can pick another Node when the service starts)
  assert.match(CODE, /launchd\.mjs" install \\\n\s*--home-dir "\$HOME_DIR" --state-dir "\$STATE_DIR" --node "\$AGENT_NODE"/, '⚠️ launchd is not given AGENT_NODE')
  // ⚠️ The binary itself (a fnm per-shell link or a shim from `command -v` can vanish or need a shell)
  const set = CODE.indexOf(`AGENT_NODE="$(node -p 'process.execPath')"`)
  assert.ok(set > 0, '⚠️ AGENT_NODE is not taken from process.execPath')
  assert.ok(set > CODE.indexOf('NODE_MAJOR="$(node'), '⚠️ AGENT_NODE is set before the version check')
  assert.ok(set < CODE.indexOf('[Unit]'), '⚠️ AGENT_NODE is set after the unit is written')
  // ★ agent-service.sh is what reads it
  const svc = readFileSync(new URL('./agent-service.sh', import.meta.url), 'utf8')
  assert.match(svc, /if \[ -n "\$\{AGENT_NODE:-\}" \]; then/, '⚠️ agent-service.sh no longer reads AGENT_NODE')
})

/** ★ install.sh's language decision and `tr2` (⚠️ needed when running a cut-out block. Run pinned to Japanese) */
const TR2_FN = (() => {
  const line = SH.split('\n').find((l) => l.startsWith('tr2() {'))
  assert.ok(line, '⚠️ tr2 not found (the test itself is outdated)')
  return `NYAN_L=ja\n${line}`
})()

/** ★ Body of install.sh's `phys` function (resolves to the real path / codex round 16, high #1) */
const PHYS_FN = (() => {
  const i = SH.indexOf('phys() {')
  return SH.slice(i, SH.indexOf('\n}\n', i) + 3)
})()

test('★★ stops if the state directory is inside the tree (⑭ codex medium #3, ⚠️ also through links or // / round 16, high #1)', async () => {
  // ⚠️⚠️ Updates mv the whole tree, so if it is under it **the keys and subscriptions get moved away too**.
  // ★ Run it in real bash (⚠️ a plain string prefix match missed "inside" through links or `//`)
  const { execFileSync } = await import('node:child_process')
  const { mkdtempSync, mkdirSync, symlinkSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const start = SH.indexOf('STATE_PHYS="$(phys "$STATE_DIR")"')
  assert.ok(start > 0, 'the real-path guard was not found (the test itself is outdated)')
  const second = SH.indexOf('esac', SH.indexOf('esac', start) + 4)
  const guard = SH.slice(start, second + 4)
  const base = mkdtempSync(join(tmpdir(), 'nyan-guard-'))
  try {
    mkdirSync(join(base, 'app', 'state'), { recursive: true })
    mkdirSync(join(base, 'elsewhere'), { recursive: true })
    symlinkSync(join(base, 'app'), join(base, 'link'))
    const run = (home, state) => {
      const script = `die() { echo "DIE: $*"; exit 1; }\n${TR2_FN}\n${PHYS_FN}\nHOME_DIR=${JSON.stringify(home)}\nSTATE_DIR=${JSON.stringify(state)}\n${guard}\necho OK`
      try {
        return execFileSync('bash', ['-c', script], { encoding: 'utf8' }).trim()
      } catch (e) {
        return String(e.stdout).trim()
      }
    }
    assert.equal(run(join(base, 'app'), join(base, 'elsewhere', 's')), 'OK', '⚠️ stopped although unrelated')
    assert.match(run(join(base, 'app'), join(base, 'app', 'state')), /DIE: 状態ディレクトリ/)
    assert.match(run(join(base, 'app'), `${base}//app//state`), /DIE: 状態ディレクトリ/, '⚠️⚠️ missed it with //')
    assert.match(run(join(base, 'app'), join(base, 'link', 'state')), /DIE: 状態ディレクトリ/, '⚠️⚠️ missed it through a link')
    assert.match(run(join(base, 'link', 'state', 'x'), join(base, 'app')), /DIE: .*状態ディレクトリ .* の中にあります/, '⚠️ does not check the reverse (tree under the state)')
    // ★ Works even for paths that do not exist yet (first install)
    assert.match(run(join(base, 'app'), join(base, 'link', 'state', 'new', 'deep')), /DIE: 状態ディレクトリ/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})


test('★★ stops on an unsupported OS without half-installing (⑥)', () => {
  // ★ 2026-09-21: separated "does it run on this OS" from "how is it kept running".
  // ★ 2026-09-23: mac runs as a launchd service (`SVC=launchd`).
  //   ⚠️⚠️ The service type is held in a single `SVC` = the OS arms only decide `SVC`.
  const osCase = CODE.slice(CODE.indexOf('case "$(uname -s)"'), CODE.indexOf('esac', CODE.indexOf('case "$(uname -s)"')))
  assert.match(osCase, /Linux\)\s*\n\s*\[ -z "\$SERVICE" \] \|\| SVC=systemd/, 'the Linux service is not systemd')
  assert.match(osCase, /Darwin\)\s*\n\s*\[ -z "\$SERVICE" \] \|\| SVC=launchd/, 'the mac service is not launchd')
  assert.match(CODE, /未対応の OS/, 'does not stop on an unknown OS')
  // ⚠️ Require tools only when running as a service, and **only that type's tools** (check the subject too)
  assert.match(CODE, /case "\$SVC" in\s*\n\s*systemd\)\s*\n\s*command -v systemctl[^\n]*\|\|\s*\n\s*die/, 'the systemd requirement is not tied to SVC')
  assert.match(CODE, /\n\s*launchd\)\s*\n\s*command -v launchctl[^\n]*\|\|\s*\n\s*die/, 'does not check launchctl')
})

test('★★ the mac service passes node\'s absolute path to launchd.mjs (㉒ launchd\'s PATH has no Homebrew)', () => {
  // ⚠️⚠️ launchd passes only /usr/bin:/bin:/usr/sbin:/sbin as PATH ⇒ without it the agent does not start
  assert.match(
    CODE,
    /elif \[ "\$SVC" = launchd \]; then[\s\S]*?node "\$HOME_DIR\/scripts\/launchd\.mjs" install \\\n\s*--home-dir "\$HOME_DIR" --state-dir "\$STATE_DIR" --node "\$AGENT_NODE" \|\|\s*\n\s*die/,
    '⚠️⚠️ the launchd setup does not pass node\'s absolute path or the state directory (or does not stop on failure)',
  )
  // ⚠️ Never write the plist with a heredoc (the ⑱ hole / untestable)
  assert.doesNotMatch(SH, /<plist/, '⚠️ writes the plist in shell')
})

test('★★ before an update, stops with the tool matching the service type (㉓ it called systemctl on mac)', () => {
  const i = CODE.indexOf('mv "$HOME_DIR" "$OLD"')
  assert.ok(i > 0, 'the backup line was not found (the test itself is outdated)')
  const before = CODE.slice(0, i)
  const stop = before.lastIndexOf('case "$SVC" in')
  assert.ok(stop > before.lastIndexOf('pending.mjs'), '⚠️ stops before checking pending approvals')
  const arm = before.slice(stop)
  assert.match(arm, /systemd\) systemctl --user stop "\$UNIT"/, 'does not stop systemd')
  // ⚠️ Use the new tree's launchd.mjs (the old tree may not have it)
  assert.match(arm, /launchd\) node "\$TMP\/nyan-remote\/scripts\/launchd\.mjs" stop \|\|\s*\n\s*die/, 'does not stop launchd (⚠️⚠️ proceeds when it does not fully stop / codex round 15, medium #3)')
  // ⚠️ linger is systemd only
  assert.match(CODE, /if \[ "\$SVC" = systemd \]; then\s*\n\s*ME="\$\{USER:-\$\(id -un\)\}"\s*\n\s*loginctl enable-linger "\$ME"/, 'linger is not tied to systemd')
})

test('★★★ checks the Node version (⚠️ TypeScript runs directly, so 24 or later is required)', () => {
  assert.match(CODE, /NODE_MAJOR/, 'does not check the Node version')
  assert.match(CODE, /-ge 24/, 'the required version is not 24')
})

test('★★ the fetch origin can be overridden (★ needed for testing before release)', () => {
  assert.match(CODE, /NYAN_REMOTE_TARBALL/, 'the fetch origin cannot be overridden')
  // ⚠️ The default is the official distribution origin (⚠️ if empty it stops with "nowhere to fetch from")
  assert.match(CODE, /NYAN_REMOTE_TARBALL:-https:\/\//, 'no default fetch origin')
})

test('★★ the fetch origin matches the distribution constant (⑯ ⚠️⚠️ the one place a copy remains)', () => {
  // ★★ **`install.sh` is shell, so it cannot import `shared/distribution.ts`** =
  //   **the only remaining place in this repo where "the same value is written twice"**.
  //   ⚠️⚠️ The symptom of a mismatch is "**`curl | bash` works, but installs an old version**",
  //      and **the person installing cannot tell** (not until they look at RELEASE).
  //   ⇒ Since it cannot be a convention, check it by machine (the substitute for CLAUDE.md "promote conventions to invariants").
  // ⚠️ In the 2026-09-21 move to our own domain, this was exactly the place nearly left behind.
  const m = CODE.match(/^TARBALL="\$\{NYAN_REMOTE_TARBALL:-(\S+?)\}"$/m)
  assert.ok(m, '⚠️ cannot read the default TARBALL value (if its shape changed, fix this check too)')
  assert.equal(
    m[1],
    `${DISTRIBUTION_ORIGIN}/nyan-remote.tar.gz`,
    '⚠️⚠️ install.sh\'s fetch origin disagrees with the distribution origin (shared/distribution.ts)',
  )
})

test('★★ no full-width character right after a variable (⑰ actually stopped on mac\'s bash 3.2)', () => {
  // ★★ **Hit on a real mac on 2026-09-21** (never happened on Linux):
  //     say "入れました: $HOME_DIR（版 …）"
  //   ⇒ it stopped with `/tmp/nyan-install.sh: line 125: HOME_DIR?: unbound variable`.
  //   ⚠️⚠️ **`HOME_DIR?`, not `HOME_DIR`** (= the name got longer). The bytes of the following full-width `（`
  //      appear to have been **swallowed into the variable name** (`?` is the byte the terminal could not display).
  //      ⚠️ bash 5.3 here **does not reproduce it**, so the conditions (bash 3.2 / locale) are unconfirmed.
  //        ⇒ **Avoid it by forbidding the shape, not by pinning down the cause** (`${VAR}` is unambiguous in every version).
  //   ★ This is typical of code that "runs on users' machines but never runs in tests":
  //     **no matter how often it runs on Linux, it does not show up** = the only way is to check the shape by machine.
  const bad = [...CODE.matchAll(/\$[A-Za-z_][A-Za-z0-9_]*[^\u0000-\u007F]/g)].map((m) => m[0])
  assert.deepEqual(
    bad,
    [],
    `⚠️⚠️ full-width character right after a variable (wrap it in \${…}): ${bad.join(' / ')}`,
  )
})

test('★★ no backquotes inside heredocs (⑱ they were executed on a real machine)', () => {
  // ★★ **On a real mac, 2026-09-21** (⚠️ **the same happened on Linux but we had skimmed past it**):
  //     [Unit]: command not found / [Service]: command not found / Unknown: command not found
  //   ⚠️⚠️ `<<UNITFILE2` is **unquoted**, so the body undergoes not only variable expansion but
  //      **command substitution (backquotes) too**. What was meant as a comment `[Unit]` **got executed**.
  //   ⚠️ It cannot be quoted (`<<'DELIM'`) — `$STATE_DIR` and `$HOME_DIR` must expand.
  //   ⇒ **Keep comments outside the heredoc** (= this check).
  //   ★ `$(…)` is equally dangerous, but a day may come when `$(…)` is used on purpose, so **only backquotes** are forbidden
  //     (⚠️ forbidding too much invites other workarounds).
  const bodies = [...SH.matchAll(/<<-?([A-Za-z_][A-Za-z0-9_]*)\n([\s\S]*?)\n\1$/gm)]
  assert.ok(bodies.length > 0, 'no heredoc found (the test itself is outdated)')
  for (const m of bodies) {
    assert.ok(
      !m[2].includes('`'),
      `⚠️⚠️ backquotes inside an unquoted heredoc (<<${m[1]}) = they get executed`,
    )
  }
})

test('★★ writes the unit only when running as a service (⑲ it was placed on mac)', () => {
  // ⚠️ It used to sit **outside** `if [ -n "$SERVICE" ]`, so even on mac it
  //    created `~/.config/systemd/user/` and wrote the unit (placing something unused).
  // ★ Check that "the writing line" and "the branch before it" are in the same construct
  //   (⚠️ check the subject too, not just the arm / lesson of 2026-09-21).
  const i = CODE.indexOf('mkdir -p "$HOME/.config/systemd/user"')
  assert.ok(i > 0, 'the line creating the unit was not found (the test itself is outdated)')
  const before = CODE.slice(0, i)
  const guard = before.lastIndexOf('if [ "$SVC" = systemd ]; then')
  const closed = before.lastIndexOf('\nfi')
  assert.ok(
    guard > closed,
    '⚠️⚠️ writes the systemd unit even without a service (places something unused on mac)',
  )
})

test('★★ no QR at the end of the install (⑳ 2026-09-23 user decision)', () => {
  // ⚠️ Every update showed a QR (an image window on mac), and the one-time token stayed alive for 5 minutes
  assert.doesNotMatch(CODE, /scripts\/pair\.mjs/, '⚠️⚠️ the installer calls pair.mjs')
  // ★ Print instructions instead (⚠️ otherwise nobody knows how to register)
  // ★ 2026-09-24: point to `nyan pair` (⚠️ also list the form with the path for machines where nyan could not be placed)
  // ★ 2026-09-27: the free tier needs no account ⇒ `nyan login` is **not** a step before `nyan pair` (it is named after, for Plus)
  assert.doesNotMatch(CODE, /先にログイン|Sign in first/, '⚠️⚠️ the installer still tells people to sign in before pairing')
  // ★ 2026-12-06: no paid plan ⇒ the installer names no plan and no `nyan login` at all
  assert.match(CODE, /tr2 '   （アカウントは要りません）' '   \(No account needed\)'/, 'no "no account needed" line')
  assert.ok(CODE.indexOf(': nyan pair') < CODE.indexOf('（アカウントは要りません）'), 'the "no account" line must come after nyan pair')
  assert.doesNotMatch(CODE, /Plus|nyan login/, '⚠️ the installer still points to a paid plan')
  assert.match(CODE, /printf '%s\\n' "\$\(tr2 '★ スマホを登録するには（新しいシェルで）: nyan pair' '★ To register a phone \(in a new shell\): nyan pair'\)"/, '登録の案内が無い')
  assert.match(CODE, /printf '%s\\n' "\$\(tr2 "   （nyan が使えないときは: cd \$\{HOME_DIR\} && npm run pair）" "   \(if nyan is not available: cd \$\{HOME_DIR\} && npm run pair\)"\)"/, '⚠️ nyan を置けなかった台の案内が無い')
})

test('★★ an update checks pending approvals before stopping the agent (㉑ never kill answerable approvals)', () => {
  // ⚠️⚠️ The git one-liner had `npm run pending`, but **this update path did not**
  //    = on machines installed via install.sh (machine C) it was skipped every time (2026-09-23).
  const check = CODE.indexOf('node "$TMP/nyan-remote/scripts/pending.mjs"')
  const stop = CODE.indexOf('systemctl --user stop "$UNIT"')
  assert.ok(check > 0, '⚠️⚠️ the update path does not check pending approvals')
  assert.ok(stop > check, '⚠️⚠️ stops the agent before checking (wrong order)')
  // ★ Stops on "pending (1)" (⚠️ check the case's subject too, not just the arm)
  assert.match(
    CODE,
    /case "\$rc" in[\s\S]*?\n\s*1\) die "\$\(tr2 '承認待ちがあります/,
    '⚠️⚠️ does not stop even with pending approvals',
  )
  // ⚠️ With the new tree's guard, look at **the state directory of the agent running now**
  assert.match(CODE, /NYAN_REMOTE_STATE_DIR="\$STATE_DIR" node "\$TMP\/nyan-remote\/scripts\/pending\.mjs"/)
})

test('★★ an update keeps only the most recent backup (㉔ 2026-09-23) and removes only removable shapes', async () => {
  // ★ Actually run it in bash (⚠️ the text alone cannot show "what gets removed")
  const { execFileSync } = await import('node:child_process')
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  // ★ The cleanup block (the `if [ -n "$UPDATING" ]` block containing `if SP="$(phys …`)
  const start = SH.lastIndexOf('if [ -n "$UPDATING" ]; then', SH.indexOf('if SP="$(phys "$STATE_DIR")"'))
  assert.ok(start > 0, 'the cleanup block was not found (the test itself is outdated)')
  const end = SH.indexOf('\nfi\n', start)
  const block = SH.slice(start, end + 4)
  const base = mkdtempSync(join(tmpdir(), 'nyan-old-'))
  try {
    const home = join(base, 'app')
    const tree = (d, withIndex = true) => {
      mkdirSync(join(d, 'agent', 'src'), { recursive: true })
      if (withIndex) writeFileSync(join(d, 'agent', 'src', 'index.ts'), '')
      if (withIndex) writeFileSync(join(d, 'RELEASE'), 'abc1234\n')
    }
    tree(home)
    // ★ 2026-12-08 security review: look-alikes the user may keep on purpose (never removed)
    tree(`${home}.old-2026-my-fork`)
    tree(`${home}.old-1`)
    tree(`${home}.old-20260808-000000`)
    mkdirSync(join(`${home}.old-20260808-000000`, '.git'))
    tree(`${home}.old-20260909-000000`)
    rmSync(join(`${home}.old-20260909-000000`, 'RELEASE'))
    tree(`${home}.old-20260101-000000`)
    tree(`${home}.old-20260202-000000`)
    tree(`${home}.old-20260303-000000`, false)
    tree(`${home}.old-junk`)
    tree(`${home}.old-20260404-000000`)
    mkdirSync(join(`${home}.old-20260404-000000`, 'state'), { recursive: true })
    // ⚠️⚠️ Mix links and // (codex round 16, high #1: a plain string comparison removed a backup containing the state)
    const { symlinkSync } = await import('node:fs')
    symlinkSync(home, `${home}.old-20260606-000000`)
    const script = `say() { :; }\n${TR2_FN}\n${PHYS_FN}\nHOME_DIR=${JSON.stringify(home)}\nOLD=${JSON.stringify(home + '.old-20260202-000000')}\nSTATE_DIR=${JSON.stringify(join(home + '.old-20260404-000000', 'state'))}\nUPDATING=1\n${block}`
    execFileSync('bash', ['-c', script])
    assert.equal(existsSync(`${home}.old-20260101-000000`), false, '⚠️ an old backup remains (they pile up)')
    assert.equal(existsSync(`${home}.old-20260202-000000`), true, '⚠️⚠️ removed this run\'s backup (no way back)')
    assert.equal(existsSync(home), true, '⚠️⚠️ removed the current tree')
    assert.equal(existsSync(`${home}.old-20260303-000000`), true, '⚠️ removed something that does not look like a nyan-remote tree')
    assert.equal(existsSync(`${home}.old-junk`), true, '⚠️ removed something not in the fixed shape')
    assert.equal(existsSync(`${home}.old-2026-my-fork`), true, '⚠️⚠️ removed a look-alike name (not YYYYMMDD-HHMMSS)')
    assert.equal(existsSync(`${home}.old-1`), true, '⚠️⚠️ removed a look-alike name (not YYYYMMDD-HHMMSS)')
    assert.equal(existsSync(`${home}.old-20260808-000000`), true, '⚠️⚠️ removed a git checkout')
    assert.equal(existsSync(`${home}.old-20260909-000000`), true, '⚠️ removed a tree without RELEASE (not an installed tree)')
    assert.equal(existsSync(`${home}.old-20260404-000000`), true, '⚠️⚠️ removed a backup containing the state directory (irrecoverable)')
    // ★ Also never remove it when the state is inside another backup "through a link, with //"
    // ⚠️ Create it here so the first cleanup does not remove it
    tree(`${home}.old-20260505-000000`)
    mkdirSync(join(`${home}.old-20260505-000000`, 'keys'), { recursive: true })
    symlinkSync(`${home}.old-20260505-000000`, join(base, 'alias'))
    const script2 = `say() { :; }\n${TR2_FN}\n${PHYS_FN}\nHOME_DIR=${JSON.stringify(home)}\nOLD=${JSON.stringify(home + '.old-20260202-000000')}\nSTATE_DIR=${JSON.stringify(base + '//alias//keys')}\nUPDATING=1\n${block}`
    execFileSync('bash', ['-c', script2])
    assert.equal(existsSync(`${home}.old-20260505-000000`), true, '⚠️⚠️ removed a backup containing state through a link (irrecoverable)')
    assert.equal(existsSync(home), true, '⚠️⚠️ removed the current tree via a backup that links to it')
    // ★★ Even when the tree itself is given through a link (HOME_DIR contains a link), never remove a backup containing the state
    //   ⚠️ Comparing without resolving the backups to real paths removes it here (the core of codex round 16, high #1)
    symlinkSync(base, join(base, 'via'))
    tree(`${home}.old-20260707-000000`)
    mkdirSync(join(`${home}.old-20260707-000000`, 'st'), { recursive: true })
    const viaHome = join(base, 'via', 'app')
    const script3 = `say() { :; }\n${TR2_FN}\n${PHYS_FN}\nHOME_DIR=${JSON.stringify(viaHome)}\nOLD=${JSON.stringify(viaHome + '.old-20260202-000000')}\nSTATE_DIR=${JSON.stringify(join(`${home}.old-20260707-000000`, 'st'))}\nUPDATING=1\n${block}`
    execFileSync('bash', ['-c', script3])
    assert.equal(existsSync(`${home}.old-20260707-000000`), true, '⚠️⚠️ removed a backup containing the state via a linked tree')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('★★★ Node can start even if the current directory is gone (a shell opened inside the tree / 2026-09-24)', async () => {
  const { execFileSync } = await import('node:child_process')
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const line = CODE.split('\n').find((l) => l.startsWith('pwd -P >/dev/null 2>&1 ||'))
  assert.ok(line, '⚠️⚠️ no remedy for a vanished current directory')
  // ⚠️ Place it before the first node (after it, it fails first)
  assert.ok(CODE.indexOf(line) < CODE.indexOf('command -v node'), '⚠️ the remedy comes after calling node')
  const home = mkdtempSync(join(tmpdir(), 'nyan-cwd-'))
  const gone = join(home, 'gone')
  const out = execFileSync(
    'bash',
    ['-c', `mkdir "${gone}" && cd "${gone}" && rmdir "${gone}" && ${line} && node -e 'process.stdout.write(process.cwd())'`],
    { env: { ...process.env, HOME: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  )
  assert.equal(out, home, '⚠️⚠️ starts Node in the vanished directory')
})

test('★★ language: Japanese only for Japanese locales, otherwise (unset, C) English (2026-09-24)', async () => {
  const { execFileSync } = await import('node:child_process')
  const start = SH.indexOf('case "${NYAN_LANG:-')
  assert.ok(start > 0, '⚠️ language decision not found (the test itself is outdated)')
  const end = SH.indexOf('\n', SH.indexOf('tr2() {', start))
  const block = SH.slice(start, end)
  const run = (env) =>
    execFileSync('bash', ['-c', `set -euo pipefail\n${block}\ntr2 JA EN`], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
  assert.equal(run({}), 'EN', '⚠️⚠️ Japanese with nothing set')
  assert.equal(run({ LANG: 'C.UTF-8' }), 'EN')
  assert.equal(run({ LANG: 'ja_JP.UTF-8' }), 'JA')
  assert.equal(run({ LANG: 'ja_JP.UTF-8', LC_ALL: 'en_US.UTF-8' }), 'EN', 'LC_ALL comes before LANG')
  assert.equal(run({ LANG: 'en_US.UTF-8', LC_MESSAGES: 'ja_JP.UTF-8' }), 'JA', 'LC_MESSAGES comes before LANG')
  assert.equal(run({ LANG: 'ja_JP.UTF-8', NYAN_LANG: 'en' }), 'EN', 'NYAN_LANG comes first')
  assert.equal(run({ NYAN_LANG: 'ja' }), 'JA')
  // ⚠️ Japanese text always goes through tr2 (never show Japanese to English users)
  const bare = CODE.split('\n').filter((l) => /(^|[;|&]\s*|\s)(say|die|printf|echo) /.test(l) && /[\u3040-\u30ff\u4e00-\u9fff]/.test(l) && !l.includes('tr2 '))
  assert.deepEqual(bare, [], '⚠️⚠️ Japanese text that bypasses tr2')
})

test('★★ never relies on `$USER` being set (set -u stops after the tree is placed, and a rerun is refused / 2026-10-02)', () => {
  const bare = CODE.split('\n').filter((l) => /\$\{?USER\b(?!:-)/.test(l))
  assert.deepEqual(bare, [], `a bare $USER would stop the installer in a container or non-login shell: ${bare.join(' / ')}`)
})

test('★ a missing or old Node says where to get it (2026-10-02 / Claude Code users often have no Node)', () => {
  assert.match(CODE, /NODE_HINT="\$\(tr2 '[^']*https:\/\/nodejs\.org\/en\/download/, 'no download hint')
  const dies = CODE.split('\n').filter((l) => /Node (\$NODE_MAJOR|が見つかりません|not found)/.test(l) && /die /.test(l))
  assert.equal(dies.length, 2, `expected the two Node checks: ${dies.join(' / ')}`)
  for (const d of dies) {
    const at = CODE.indexOf(d)
    assert.match(CODE.slice(at, at + d.length + 40), /\$NODE_HINT"/, `a Node check does not print the hint: ${d}`)
  }
})

test('★★ a file cut short by the network runs nothing (#37 / curl | bash runs what has arrived)', async () => {
  const { spawnSync } = await import('node:child_process')
  const { mkdtempSync, readdirSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  // ★ The whole body is main(), and the last line that runs is the call
  const lines = CODE.split('\n').filter((l) => l.trim() !== '')
  assert.equal(lines.at(-1), 'main "$@"', '⚠️⚠️ something runs after main, or main is not called last')
  assert.match(CODE, /^set -euo pipefail\n+main\(\) \{$/m, '⚠️⚠️ steps run before main() is defined')
  // ★ Pipe cut copies to bash, as curl | bash does. ⚠️ Everything points into a throwaway folder, so a run that wrongly
  //   goes ahead stops at the missing tarball and touches nothing real.
  const base = mkdtempSync(join(tmpdir(), 'nyan-cut-'))
  try {
    const env = {
      PATH: process.env.PATH,
      HOME: base,
      NYAN_REMOTE_NO_SERVICE: '1',
      NYAN_REMOTE_TARBALL: join(base, 'missing.tar.gz'),
      NYAN_REMOTE_HOME: join(base, 'app'),
      NYAN_REMOTE_STATE_DIR: join(base, 'state'),
    }
    const full = Buffer.from(SH)
    for (const share of [0.1, 0.25, 0.5, 0.75, 0.9, 0.99]) {
      const cut = full.subarray(0, Math.floor(full.length * share))
      const r = spawnSync('bash', [], { input: cut, env, encoding: 'utf8' })
      assert.notEqual(r.status, 0, `cut at ${share}: bash did not fail`)
      assert.equal(r.stdout, '', `⚠️⚠️ cut at ${share}: steps ran (${r.stdout.slice(0, 80)})`)
      assert.deepEqual(readdirSync(base), [], `⚠️⚠️ cut at ${share}: something was written`)
    }
    // ★ The whole file does run (the check above is not green only because nothing ever runs)
    const r = spawnSync('bash', [], { input: full, env, encoding: 'utf8' })
    assert.match(r.stdout + r.stderr, /missing\.tar\.gz/, 'the full file did not run')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('★★ a first install that stops after placing the tree says how to start over (#43 polish 7)', async () => {
  const { spawnSync } = await import('node:child_process')
  const start = SH.indexOf('PLACED=\non_exit() {')
  assert.ok(start > 0, 'on_exit not found (the test itself is outdated)')
  const fn = SH.slice(start, SH.indexOf('\n}\n', start) + 3)
  assert.match(CODE, /^trap on_exit EXIT$/m)
  // ⚠️ No INT/TERM trap: it changed how the steps stop (a shell-only signal during `systemctl stop` / codex round 2)
  assert.doesNotMatch(CODE, /^trap .*\b(INT|TERM)\b/m)
  // ⚠️ The real, absolute paths (a relative NYAN_REMOTE_HOME would point the pasted line elsewhere / codex round 2)
  assert.ok(CODE.indexOf('HOME_PHYS="$(phys') < CODE.indexOf('trap on_exit EXIT'), 'HOME_PHYS is not known when the trap is set')
  // ⚠️ Set only after the fresh install's mv (an update or an earlier stop has nothing new to remove)
  const fresh = CODE.indexOf('mv "$TMP/nyan-remote" "$HOME_DIR"\n  PLACED=1')
  assert.ok(fresh > CODE.indexOf('mv "$HOME_DIR" "$OLD"'), '⚠️ PLACED is not set right after the fresh install places the tree')
  assert.equal(CODE.split('PLACED=1').length, 2, '⚠️ PLACED is set somewhere else too')
  const script = ({ placed = true, service = '1', home = '/home/user/nyan-remote', state = '', tail = '' }) =>
    `${state ? `export NYAN_REMOTE_STATE_DIR=${JSON.stringify(state)}\n` : ''}${TR2_FN}\nTMP=$(mktemp -d)\nSERVICE=${service}\nHOME_PHYS=${JSON.stringify(home)}\nSTATE_PHYS=${JSON.stringify(state || '/home/user/.nyan-remote')}\n${fn}\ntrap on_exit EXIT\n${placed ? 'PLACED=1' : ''}\n${tail}`
  const run = (o) => spawnSync('bash', ['-c', script(o)], { encoding: 'utf8' })
  /** ★ The printed line as the shell will read it when pasted (⚠️ a path with a space must stay one argument) */
  const pasted = (stderr) => {
    const line = stderr.split('\n').find((l) => /^ {3}(NYAN_REMOTE_STATE_DIR=.* )?node /.test(l))
    assert.ok(line, `no command line in: ${stderr}`)
    return spawnSync('bash', ['-c', `eval "set -- ${line.trim().replace(/"/g, '\\"')}"; printf '%s\\n' "$@"`], { encoding: 'utf8' }).stdout.trim().split('\n')
  }
  const failed = run({ tail: 'exit 1' })
  assert.equal(failed.status, 1, 'the exit code changed')
  assert.match(failed.stderr, /途中で止まりました/)
  // ⚠️ --force: after "The agent did not start" the pending check cannot ask the agent and would stop (codex)
  assert.deepEqual(pasted(failed.stderr), ['node', '/home/user/nyan-remote/scripts/uninstall.mjs', '--force'])
  assert.equal(run({ placed: false, tail: 'exit 1' }).stderr, '', '⚠️ speaks although nothing was placed')
  assert.equal(run({ tail: 'exit 0' }).stderr, '', '⚠️ speaks after a successful install')
  // ⚠️ Spaces stay inside one argument, and a state directory given by hand goes along (codex)
  const spaced = run({ home: '/h/Work Tools/app', state: '/srv/my state', tail: 'exit 1' })
  assert.deepEqual(pasted(spaced.stderr), ['NYAN_REMOTE_STATE_DIR=/srv/my state', 'node', '/h/Work Tools/app/scripts/uninstall.mjs', '--force'])
  // ⚠️ Without a service (a trial run) it says nothing: uninstall.mjs could find another install's unit (codex)
  assert.equal(run({ service: '', tail: 'exit 1' }).stderr, '', '⚠️ points a trial run at uninstall.mjs')
})

test('★ release_text: "1.0.1 (abc1234)" from RELEASE line 4, the hash alone for an older RELEASE (2026-12-07)', async () => {
  const { execFileSync } = await import('node:child_process')
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const start = SH.indexOf('case "${NYAN_LANG:-')
  const tr2End = SH.indexOf('\n', SH.indexOf('tr2() {', start))
  const fStart = SH.indexOf('release_text() {')
  assert.ok(start > 0 && fStart > 0, '⚠️ helper not found (the test itself is outdated)')
  const fEnd = SH.indexOf('\n}\n', fStart) + 2
  const block = `${SH.slice(start, tr2End)}\n${SH.slice(fStart, fEnd)}`
  const dir = mkdtempSync(join(tmpdir(), 'nyan-reltext-'))
  const run = (content) => {
    const f = join(dir, 'RELEASE')
    if (content !== undefined) writeFileSync(f, content)
    return execFileSync('bash', ['-c', `set -euo pipefail\n${block}\nrelease_text "$1"`, '_', content === undefined ? join(dir, 'none') : f], { encoding: 'utf8', env: { PATH: process.env.PATH } })
  }
  assert.equal(run('abc1234\n2026-12-07T00:00:00.000Z\n2026-12-07T00:00:00Z\n1.0.1\n'), '1.0.1 (abc1234)')
  assert.equal(run('abc1234\n2026-12-07T00:00:00.000Z\n2026-12-07T00:00:00Z\n'), 'abc1234', 'an older RELEASE has no number')
  assert.equal(run('abc1234\nx\ny\n1.0.1; rm -rf /\n'), 'abc1234', '⚠️ a malformed number is not shown')
  assert.equal(run(undefined), 'unknown', 'no RELEASE (and set -e does not stop)')
})

test('★★ an update stops when the service uses another state directory, or one it cannot read (2026-12-08 review, round 1)', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
  const { execFileSync } = await import('node:child_process')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  // ★ The guard block itself, run in bash against fake services
  const start = SH.indexOf('  OLD_STATE=\n')
  const end = SH.indexOf('\nfi\n\n# ★★ **The state directory must not be inside the tree**')
  assert.ok(start > 0 && end > start, 'the guard block was not found')
  const block = SH.slice(start, end)
  // ★ `@` in a case is the temp home; the state directory gets a config.json (an agent has used it) unless NO_CONFIG
  const run = (home, rawEnv, rawFiles) => {
    const at = (v) => (typeof v === 'string' ? v.replaceAll('@', home) : v)
    const env = Object.fromEntries(Object.entries(rawEnv).map(([k, v]) => [k, at(v)]))
    const files = Object.fromEntries(Object.entries(rawFiles).map(([k, v]) => [k, at(v)]))
    if (env.STATE_DIR && !env.NO_CONFIG) {
      mkdirSync(env.STATE_DIR, { recursive: true })
      writeFileSync(join(env.STATE_DIR, 'config.json'), '{}')
    }
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(join(home, rel, '..'), { recursive: true })
      writeFileSync(join(home, rel), body)
    }
    // ★ A fake systemctl: answers `show` from $HOME/show.txt, or fails like a machine without a user manager
    //   (⚠️ never the real one: it would read this machine's service)
    mkdirSync(join(home, 'bin'), { recursive: true })
    writeFileSync(join(home, 'bin', 'systemctl'), '#!/bin/sh\n[ -f "$HOME/show.txt" ] || exit 1\ncat "$HOME/show.txt"\n', { mode: 0o755 })
    const script = `set -euo pipefail\ndie() { echo "DIE: $*"; exit 3; }\ntr2() { echo "$2"; }\nUNIT=nyan-remote\n${block}\necho PASS`
    try {
      return execFileSync('bash', ['-c', script], { env: { PATH: `${join(home, 'bin')}:${process.env.PATH}`, HOME: home, ...env }, encoding: 'utf8' })
    } catch (e) {
      return String(e.stdout)
    }
  }
  const unit = (line) => `[Service]\nExecStart=/bin/bash /home/u/app/scripts/agent-service.sh\n${line}\n`
  const plist = (dir) => `<plist><dict>\n<key>ProgramArguments</key><array><string>/home/u/app/scripts/agent-service.sh</string></array>\n<key>EnvironmentVariables</key>\n<dict>\n  <key>NYAN_REMOTE_STATE_DIR</key>\n  <string>${dir}</string>\n</dict></dict></plist>\n`
  const U = '.config/systemd/user/nyan-remote.service'
  const P = 'Library/LaunchAgents/app.nyan-remote.agent.plist'
  const base = { SVC: 'systemd', HOME_DIR: '/home/u/app', STATE_DIR: '@/.nyan-remote' }
  const cases = [
    // ── systemd answers (`systemctl --user show`): every drop-in merged ──
    ['show: same dir', base, { [U]: unit(''), 'show.txt': 'Environment=NYAN_REMOTE_STATE_DIR=@/.nyan-remote AGENT_NODE=/usr/bin/node\n' }, /PASS/],
    ['show: another dir (a drop-in anywhere)', base, { [U]: unit(''), 'show.txt': 'Environment=AGENT_NODE=/n NYAN_REMOTE_STATE_DIR=@/srv/nyan\n' }, /DIE: .*\/srv\/nyan/],
    ['show: the last one wins', base, { [U]: unit(''), 'show.txt': 'Environment=NYAN_REMOTE_STATE_DIR=@/srv/a NYAN_REMOTE_STATE_DIR=@/.nyan-remote\n' }, /PASS/],
    ['show: not set', base, { [U]: unit(''), 'show.txt': 'Environment=AGENT_NODE=/n\n' }, /PASS/],
    ['show: an EnvironmentFile', base, { [U]: unit(''), 'show.txt': 'Environment=\nEnvironmentFiles=/etc/nyan.env (ignore_errors=no)\n' }, /DIE: Cannot check/],
    ['show: a quoted value', base, { [U]: unit(''), 'show.txt': 'Environment="NYAN_REMOTE_STATE_DIR=/a b"\n' }, /DIE: Cannot check/],
    ['show: quoted next to plain', base, { [U]: unit(''), 'show.txt': 'Environment=NYAN_REMOTE_STATE_DIR=@/.nyan-remote "NYAN_REMOTE_STATE_DIR=/a b"\n' }, /DIE: Cannot check/],
    ['show: a path named in the shell does not override', { ...base, NYAN_REMOTE_STATE_DIR: '@/srv/other', STATE_DIR: '@/srv/other' }, { [U]: unit(''), 'show.txt': 'Environment="NYAN_REMOTE_STATE_DIR=/a b"\n' }, /DIE: Cannot check/],
    ['show: a quoted value holding &', { ...base, STATE_DIR: '@/srv/R&D/nyan' }, { [U]: unit(''), 'show.txt': 'Environment="NYAN_REMOTE_STATE_DIR=@/srv/R&D/nyan" AGENT_NODE=/n\n' }, /PASS/],
    ['show: a quoted value holding &, another dir', base, { [U]: unit(''), 'show.txt': 'Environment="NYAN_REMOTE_STATE_DIR=@/srv/R&D/nyan"\n' }, /DIE: .*R&D/],
    ['show: a full-width space in the path (round 5)', { ...base, LC_ALL: 'C.UTF-8', STATE_DIR: '@/srv/状態\u3000保管' }, { [U]: unit(''), 'show.txt': 'Environment=NYAN_REMOTE_STATE_DIR=@/srv/状態\u3000保管\n' }, /PASS/],
    ['show: the retry line is quoted for the shell (round 5)', base, { [U]: unit(''), 'show.txt': 'Environment="NYAN_REMOTE_STATE_DIR=@/srv/R&D/nyan"\n' }, /Update with NYAN_REMOTE_STATE_DIR=\S*R\\&D\/nyan$/m],
    ['show: edits not loaded yet', base, { [U]: unit(''), 'show.txt': 'NeedDaemonReload=yes\nEnvironment=NYAN_REMOTE_STATE_DIR=@/.nyan-remote\n' }, /DIE: The service's settings were edited/],
    ['show: UnsetEnvironment of it', base, { [U]: unit(''), 'show.txt': 'Environment=NYAN_REMOTE_STATE_DIR=@/.nyan-remote\nUnsetEnvironment=NYAN_REMOTE_STATE_DIR\n' }, /DIE: Cannot check/],
    ['show: UnsetEnvironment of something else', base, { [U]: unit(''), 'show.txt': 'Environment=NYAN_REMOTE_STATE_DIR=@/.nyan-remote\nUnsetEnvironment=FOO\n' }, /PASS/],
    ['show: a dir this agent never used (round 4)', { ...base, NO_CONFIG: '1' }, { [U]: unit(''), 'show.txt': 'Environment=NYAN_REMOTE_STATE_DIR=@/.nyan-remote\n' }, /DIE: .*holds no config\.json/],
    ['show: the unit file is not what counts', base, { [U]: unit('Environment=NYAN_REMOTE_STATE_DIR=@/srv/nyan'), 'show.txt': 'Environment=NYAN_REMOTE_STATE_DIR=@/.nyan-remote\n' }, /PASS/],
    // ── systemd cannot be asked: the unit file only ──
    ['file: same dir', base, { [U]: unit('Environment=NYAN_REMOTE_STATE_DIR=@/.nyan-remote') }, /PASS/],
    ['file: another dir', base, { [U]: unit('Environment=NYAN_REMOTE_STATE_DIR=@/srv/nyan') }, /DIE: .*\/srv\/nyan/],
    ['file: a quoted line', base, { [U]: unit('Environment="NYAN_REMOTE_STATE_DIR=@/srv/nyan"') }, /DIE: Cannot check/],
    ['file: a quoted line, path named', { ...base, NYAN_REMOTE_STATE_DIR: '@/srv/nyan', STATE_DIR: '@/srv/nyan' }, { [U]: unit('Environment="NYAN_REMOTE_STATE_DIR=@/srv/nyan"') }, /DIE: Cannot check/],
    ['file: a drop-in sets it', base, { [U]: unit(''), [`${U}.d/x.conf`]: '[Service]\nEnvironment=NYAN_REMOTE_STATE_DIR=@/srv/nyan\n' }, /DIE: Cannot check/],
    ['file: an EnvironmentFile in the unit', base, { [U]: unit('EnvironmentFile=/etc/nyan.env') }, /DIE: Cannot check/],
    ['file: an EnvironmentFile in a drop-in', base, { [U]: unit(''), [`${U}.d/x.conf`]: '[Service]\nEnvironmentFile=-/etc/nyan.env\n' }, /DIE: Cannot check/],
    ['file: a backup systemd ignores', base, { [U]: unit(''), [`${U}.d/x.conf.bak`]: '[Service]\nEnvironmentFile=/etc/nyan.env\n' }, /PASS/],
    ['file: a drop-in about something else', base, { [U]: unit(''), [`${U}.d/x.conf`]: '[Service]\nNice=5\n' }, /PASS/],
    ['mac plist, another dir', { ...base, SVC: 'launchd' }, { [P]: plist('@/srv/nyan') }, /DIE: .*\/srv\/nyan/],
    ['mac plist, same dir', { ...base, SVC: 'launchd' }, { [P]: plist('@/.nyan-remote') }, /PASS/],
    ['mac plist, an escaped & (round 4)', { ...base, SVC: 'launchd', STATE_DIR: '@/srv/R&D' }, { [P]: plist('@/srv/R&amp;D') }, /PASS/],
    ['mac plist, an escaped &, another dir', { ...base, SVC: 'launchd' }, { [P]: plist('@/srv/R&amp;D') }, /DIE: .*\/srv\/R&D/],
    ['mac plist, unreadable', { ...base, SVC: 'launchd' }, { [P]: plist('srv-relative') }, /DIE: Cannot read/],
    ['no service, another tree', { ...base, SVC: '', HOME_DIR: '/home/u/trial' }, { [U]: unit('Environment=NYAN_REMOTE_STATE_DIR=@/srv/nyan') }, /PASS/],
    ['no service, this tree', { ...base, SVC: '' }, { [U]: unit('Environment=NYAN_REMOTE_STATE_DIR=@/srv/nyan') }, /DIE: .*\/srv\/nyan/],
  ]
  for (const [name, env, files, want] of cases) {
    const home = mkdtempSync(join(tmpdir(), 'nyan-guard-'))
    assert.match(run(home, env, files), want, name)
  }
  assert.ok(CODE.indexOf('OLD_STATE=') < CODE.indexOf('systemctl --user stop'), 'checked before the service is stopped')
})
