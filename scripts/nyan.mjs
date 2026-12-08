#!/usr/bin/env node
// ★★ The `nyan` / `nyan-remote` commands (2026-09-24 / user decision).
//
// ★ Why: with `cd ~/nyan-remote && npm run pair`, you had to remember **the install location** every time (a git working tree,
//   or the installer's `~/nyan-remote-app`) (we stumbled over it repeatedly on machine C).
//   ⇒ Make `nyan pair` / `nyan update` work from anywhere (the commands are placed by `scripts/lib/cli.mjs`).
// ⚠️ It only calls the existing `scripts/*.mjs` (never write a step in two places).
// ⚠️ `nyan update` stops if approvals are pending (a restart loses pending approvals / CLAUDE.md §3).

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { homedir, platform } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hints, LAUNCHD_LABEL, launchdLogPath, recentLogLines, serviceKind } from './lib/service.mjs'
import { t } from '../shared/i18n.ts'
import { PLAN_LIMITS } from '../shared/license.ts'
import { parseRelease, VERSION_RE, versionText } from '../shared/release.ts'
import { initCliLang } from './lib/lang.mjs'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** ⚠️ Same as `DISTRIBUTION_ORIGIN` in `shared/distribution.ts` (`nyan.test.mjs` checks it) */
export const DISTRIBUTION_ORIGIN = 'https://app.nyan-team.app'

/** ★ Commands that call the existing steps as they are (name → script) */
export const PASSTHROUGH = {
  pair: 'scripts/pair.mjs',
  devices: 'scripts/devices.mjs',
  pending: 'scripts/pending.mjs',
  keys: 'scripts/keys-status.mjs',
  uninstall: 'scripts/uninstall.mjs',
  // ★ Teams (`/nyan-team` / docs/TEAM.md): a lead session directs other sessions
  team: 'scripts/team.mjs',
}

/** ★ Account (2026-09-24 / billing). ⚠️ One script, given the command name (`scripts/account.mjs`) */
export const ACCOUNT_COMMANDS = ['login', 'logout', 'account']

// ★ Language: `scripts/lib/lang.mjs` (one place for every CLI tool)
export { cliLang } from './lib/lang.mjs'

/**
 * ★ Detailed description per command (`nyan help <command>` / `nyan <command> --help`).
 * ⚠️ `nyan.test.mjs` cross-checks the list (`helpText`) against the command table (catches forgotten additions or removals).
 * ⚠️ It is a function (calling `t()` at load time freezes the default before the language is decided).
 */
export function helpDetail() {
  return {
    pair: t(
      `nyan pair — スマホを1台 登録する

  QR を出して、スマホの nyan-team で読みます（登録されたら自動で終わります）。
  Ctrl-C で取り消すと、出したワンタイムも無効になります。
  ワンタイムは 1回きり・5分で切れます。2台目には新しい QR が要ります。

  --image   QR を画像にして開く（端末で読めないとき。mac は最初から画像）
  --text    QR を端末に文字で描く（mac では使えません）
`,
      `nyan pair — register one phone

  Shows a QR code; scan it with nyan-team on the phone (it ends by itself once registered).
  Ctrl-C cancels it and invalidates the one-time code.
  The one-time code works once and expires in 5 minutes. A second phone needs a new QR.

  --image   open the QR as an image (when the terminal can't show it; mac always uses an image)
  --text    draw the QR as text in the terminal (not available on mac)
`,
    ),
    update: t(
      `nyan update [--force] — 更新する

  git の作業ツリーで入れた台:  git pull → 承認待ちの確認 → ビルド → 再起動
  インストーラで入れた台:       install.sh で入れ直す（入れた場所はそのまま・状態は触らない）

  ⚠️ 承認待ちがあると止まります（再起動すると、待っている承認が消えるため）。
     スマホか PC で答えてから、もう一度打ってください。
  ⚠️ 承認待ちがあるか確かめられないときも止まります。無いことを確かめてから --force で進めます。
`,
      `nyan update [--force] — update

  Installed from a git checkout:  git pull → check pending approvals → build → restart
  Installed with the installer:   re-run install.sh (same place, state is not touched)

  ⚠️ Stops if an approval is pending (restarting would drop it).
     Answer it on the phone or PC, then run this again.
  ⚠️ Also stops if it can't tell whether one is pending. Check there is none, then use --force.
`,
    ),
    devices: t(
      `nyan devices — このマシンに登録されている端末

  nyan devices                     一覧
  nyan devices --revoke <id の先頭>  失効（1件に絞れたときだけ）
  nyan devices --revoke all        全部 失効（⚠️ 全端末が繋がらなくなる）
`,
      `nyan devices — phones registered on this machine

  nyan devices                        list
  nyan devices --revoke <id prefix>   revoke (only when it matches exactly one)
  nyan devices --revoke all           revoke all (⚠️ no phone can connect afterwards)
`,
    ),
    status: t(
      `nyan status — このマシンの様子

  版・入れた場所・常駐の様子・relay の最後の1行を出します。
  スマホから繋がらないときは、まずこれを見てください。
`,
      `nyan status — this machine's state

  Shows the version, install location, service state, and the last relay log line.
  Check this first when the phone can't connect.
`,
    ),
    logs: t(
      `nyan logs — agent のログ

  nyan logs      最後の 50 行
  nyan logs -f   追いかける（Ctrl-C で終わる）
`,
      `nyan logs — agent logs

  nyan logs      last 50 lines
  nyan logs -f   follow (Ctrl-C to stop)
`,
    ),
    pending: t(
      `nyan pending — 承認待ちがあるか

  終了コード: 0 なし ／ 1 ある ／ 2 agent が止まっている ／ 3 確かめられない
`,
      `nyan pending — whether an approval is pending

  Exit code: 0 none / 1 pending / 2 agent is stopped / 3 could not check
`,
    ),
    team: t(
      `nyan team — 管理役のセッションから、ほかのセッションを使う

  Claude Code の管理役のセッションの中で使います（skill の /nyan-team が使い方を教えます）。
  nyan team help で一覧。人が端末から使えるのは list と disband <team id> だけです。
`,
      `nyan team — direct other sessions from a lead session

  Used inside the lead Claude Code session (the /nyan-team skill teaches it).
  nyan team help lists the commands. From a plain terminal only list and disband <team id> work.
`,
    ),
    keys: t(
      `nyan keys — 打鍵の入口の確認

  スマホから送った文字が「枠なしで」PC に届くかを確かめます
  （届かないときは受信箱に落ちて、英文の枠が付きます）。
`,
      `nyan keys — check the keystroke path

  Checks whether text sent from the phone reaches the PC as typed input
  (if not, it falls back to the inbox and gets an English wrapper).
`,
    ),
    login: t(
      `nyan login — nyan-team のアカウントにログインする（いまは要りません）

  GitHub でログインし、このマシンをアカウントに登録します（ブラウザでコードを入れます）。
  いまは有料のプランがありません。nyan-team relay はアカウントなしで無料です
  （スマホ1台につきマシン${PLAN_LIMITS.free.maxMachines}台・マシン1台につきスマホ${PLAN_LIMITS.free.maxDevices}台）。
  ⚠️ Tailscale や自分の relay で使うなら要りません。
`,
      `nyan login — sign in to a nyan-team account (not needed now)

  Signs in with GitHub and registers this machine to your account (you enter a code in the browser).
  There is no paid plan right now: the nyan-team relay is free without an account
  (${PLAN_LIMITS.free.maxMachines} machines per phone, ${PLAN_LIMITS.free.maxDevices} phones per machine).
  ⚠️ Not needed with Tailscale or your own relay.
`,
    ),
    logout: t(
      `nyan logout — ログアウトする

  このマシンをアカウントから外します（枠が空きます）。
  外せなかったときはログインを残します（もう一度 打つ）。
  nyan logout --force   外せなくても、このマシンのログインだけ消す
`,
      `nyan logout — sign out

  Removes this machine from your account (frees a slot).
  If that fails, you stay signed in (run it again).
  nyan logout --force   remove the sign-in on this machine even if that fails
`,
    ),
    account: t(
      `nyan account — ログインの様子

  このマシンがログインしているか、しているならそのプラン・台数と relay が受け付けているかを出します。
`,
      `nyan account — sign-in state

  Shows whether this machine is signed in and, if it is, its plan, limits and whether the relay accepts it.
`,
    ),
    uninstall: t(
      `nyan uninstall [--purge] [--yes] [--force] — このマシンから外す

  常駐・Claude Code のフック・notify.sh・claude の入口（PATH）・nyan コマンド・入れた木を外します
  （git の作業ツリーは残します）。ログインしていれば、このマシンをアカウントから外します。
  ★ 状態ディレクトリ（~/.nyan-remote: 鍵と登録）は残します。入れ直せばスマホはそのまま繋がります。

  --purge   状態ディレクトリも消す（⚠️ 入れ直したらスマホの登録をやり直し）
  --yes     確かめずに進む
  --force   承認待ちを確かめられない・アカウントから外せないときも進む
`,
      `nyan uninstall [--purge] [--yes] [--force] — remove nyan-team from this machine

  Removes the background service, the Claude Code hooks, notify.sh, the claude entry point (PATH), the nyan command
  and the installed tree (a git checkout is kept). If you are signed in, this machine is removed from your account.
  ★ The state directory (~/.nyan-remote: keys and registrations) is kept. Reinstall and your phones still connect.

  --purge   remove the state directory too (⚠️ after a reinstall you pair your phones again)
  --yes     do not ask for confirmation
  --force   continue even if pending approvals cannot be checked or the machine cannot be removed from the account
`,
    ),
    version: t(`nyan version — 版を出す
`, `nyan version — print the version
`),
    help: t(`nyan help [コマンド] — 使い方を出す
`, `nyan help [command] — show usage
`),
  }
}

/** ★ The list (⚠️ a function = built after the language is decided) */
export function helpText() {
  return t(
    `nyan — nyan-team のコマンド

  nyan pair        スマホを登録する（QR を出す）
  nyan update      更新する（git の作業ツリーは git pull、インストーラで入れた台は install.sh）
  nyan devices     登録済みの端末の一覧（--revoke <id の先頭> で失効）
  nyan status      版・常駐の様子・relay の様子
  nyan logs        ログを見る（-f で追いかける）
  nyan pending     承認待ちがあるか
  nyan keys        打鍵の入口の確認
  nyan team        管理役のセッションからほかのセッションを使う（/nyan-team）
  nyan login       アカウントにログインする（いまは要りません）
  nyan logout      ログアウトする（このマシンをアカウントから外す）
  nyan account     ログインの様子
  nyan uninstall   このマシンから外す（鍵と登録は残す。--purge で全部）
  nyan version     版
  nyan help <コマンド>  そのコマンドの詳しい使い方（nyan <コマンド> --help でも同じ）

入れた場所: ${ROOT}
（言語は LANG に従います。変えるときは NYAN_LANG=en か ja）
`,
    `nyan — nyan-team commands

  nyan pair        register a phone (shows a QR code)
  nyan update      update (git pull for a git checkout, install.sh for installer setups)
  nyan devices     list registered phones (--revoke <id prefix> to revoke)
  nyan status      version, service state, relay state
  nyan logs        show logs (-f to follow)
  nyan pending     whether an approval is pending
  nyan keys        check the keystroke path
  nyan team        direct other sessions from a lead session (/nyan-team)
  nyan login       sign in to an account (not needed now)
  nyan logout      sign out (removes this machine from the account)
  nyan account     sign-in state
  nyan uninstall   remove from this machine (keeps keys and registrations; --purge removes all)
  nyan version     version
  nyan help <command>  detailed usage (same as nyan <command> --help)

Installed at: ${ROOT}
(Language follows LANG. Set NYAN_LANG=ja or en to change it.)
`,
  )
}

/**
 * ★ Version: `1.0.1 (caf0cb0)` (`versionText`, the same words as the app). Installer machines read RELEASE (line 4 is
 *   the release number; an older RELEASE has none ⇒ the hash alone), git machines package.json and the short hash.
 */
export function versionOf(root, run = spawnSync) {
  let text
  try {
    text = readFileSync(join(root, 'RELEASE'), 'utf8')
  } catch {
    // no RELEASE = a git working tree
  }
  if (text !== undefined) {
    const rel = parseRelease(text)
    if (rel) return versionText(rel)
    const first = text.split('\n')[0]?.trim()
    if (first) return first
  }
  const r = run('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' })
  if (r.status !== 0) return t('不明', 'unknown')
  // ⚠️ Read here, not through agent/src/version.ts: `nyan` must not load the agent's modules (uninstall runs from a tree being removed)
  let version
  try {
    const v = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
    if (typeof v === 'string' && VERSION_RE.test(v)) version = v
  } catch {
    // no package.json ⇒ the hash alone
  }
  return versionText({ commit: String(r.stdout).trim(), version })
}

/** ★ Restart steps (per service type / from the one place in `service.mjs`) */
export function restartArgv(kind, uid = process.getuid?.() ?? 0) {
  if (kind === 'systemd') return ['systemctl', '--user', 'restart', 'nyan-remote']
  if (kind === 'launchd') return ['launchctl', 'kickstart', '-k', `gui/${uid}/${LAUNCHD_LABEL}`]
  return undefined
}

/**
 * ★★ Update steps (a pure function = tests check it).
 * - git working tree: `git pull` → pending check → `npm run build` → restart (same as the old one-liner)
 * - installer machines: `install.sh` with `NYAN_REMOTE_UPDATE=1 NYAN_REMOTE_HOME=<install location>` (⚠️ always pass the location = machine C)
 * @returns the list of steps. A `pendingCheck` step stops on exit code 1 (approvals pending)
 */
export function updatePlan({ root, isGit, kind, home }) {
  if (isGit) {
    const restart = restartArgv(kind)
    return [
      { label: 'git pull', argv: ['git', '-C', root, 'pull', '--ff-only'], cwd: root },
      // ★ Reinstall dependencies only when the lockfile (package-lock.json) changed with the pull (codex round 20, medium #3)
      //   ⚠️ Without reinstalling, it restarts with parts the new version needs missing, and the agent crashes
      { id: 'deps', label: t('依存の入れ直し', 'Reinstall dependencies'), argv: ['npm', 'install'], cwd: root, onlyIfLockChanged: true },
      { label: t('承認待ちの確認', 'Check pending approvals'), argv: [process.execPath, join(root, 'scripts', 'pending.mjs')], cwd: root, pendingCheck: true },
      { label: t('ビルド', 'Build'), argv: ['npm', 'run', 'build'], cwd: root },
      ...(restart
        ? [
            { label: t('再起動', 'Restart'), argv: restart, cwd: root },
            // ★ After restarting, check it **really came up** (the agent can crash even if the restart command succeeded / medium #3)
            { label: t('起動の確認', 'Check it started'), argv: [process.execPath, join(root, 'scripts', 'pending.mjs')], cwd: root, waitAlive: true },
          ]
        : []),
      // ★★ Set up again (the same 3 as the installer's update / 2026-09-24). ⚠️ This used to be missing only on git machines, so
      //    changes to `nyan` itself, the generated shim, notify.sh and hooks did not arrive with `git pull`, and one line had to be typed by hand.
      //    ⚠️ After the agent is up (hook setup looks at the agent / same order as install.sh). Each is idempotent.
      ...setupSteps(root),
    ]
  }
  // ⚠️ The installer swaps the tree ⇒ run from home (never start inside a place that disappears / same remedy as install.sh)
  // ⚠️⚠️ **Run only after the download finishes** (codex round 20, medium #2): with `curl … | bash`, even if the fetch failed, bash read nothing,
  //    exited 0 and said "updated". It may also run a partially downloaded script ⇒ download to a temp file, then run it
  return [
    {
      label: t('インストーラで更新', 'Update with the installer'),
      argv: [
        'bash',
        '-c',
        `set -eu; f="$(mktemp)"; trap 'rm -f "$f"' EXIT; curl -fsSL ${DISTRIBUTION_ORIGIN}/install.sh -o "$f"; bash "$f"`,
      ],
      cwd: home,
      env: { NYAN_REMOTE_UPDATE: '1', NYAN_REMOTE_HOME: root },
    },
  ]
}

/**
 * ★ Setup steps (same as the end of `install.sh`'s update: place notify.sh → hooks → the keystroke path and `nyan`).
 * ⚠️ notify.sh lives in one place, `install-notify.mjs` (replaced **only when it equals a version we shipped**; links left alone /
 *    codex round 23, high #1. It used to be silently overwritten with bash `cp`).
 */
export function setupSteps(root) {
  return [
    { label: t('notify.sh を置き直す', 'Reinstall notify.sh'), argv: [process.execPath, join(root, 'scripts', 'install-notify.mjs')], cwd: root },
    { label: t('フックの設置', 'Install hooks'), argv: [process.execPath, join(root, 'scripts', 'install-permission-hook.mjs')], cwd: root },
    { label: t('打鍵の経路と nyan の設置', 'Install the keystroke relay and nyan'), argv: [process.execPath, join(root, 'scripts', 'install-relay.mjs')], cwd: root },
    // ★ The /nyan-team skill in every Claude profile (docs/TEAM.md §5). ⚠️ Only our marked copy is replaced
    { label: t('/nyan-team の skill を置く', 'Place the /nyan-team skill'), argv: [process.execPath, join(root, 'scripts', 'install-skill.mjs')], cwd: root },
    // ★ agy's status line relay (docs/AGY.md). ⚠️ Does nothing when agy is not installed
    { label: t('agy の設定', 'Set up agy'), argv: [process.execPath, join(root, 'scripts', 'install-agy.mjs')], cwd: root },
  ]
}

/** ★ Fingerprint of the lockfile (⚠️ empty if missing = only used to compare whether it changed) */
export function lockHash(root) {
  try {
    return createHash('sha256').update(readFileSync(join(root, 'package-lock.json'))).digest('hex')
  } catch {
    return ''
  }
}

/**
 * ★★ Whether to proceed based on the pending check (codex round 20, high #1).
 *   0 none ⇒ proceed / 1 pending ⇒ stop / 2 agent is stopped (no approvals to lose) ⇒ proceed /
 *   ⚠️⚠️ 3 could not check ⇒ **stop** (never lose approvals that may exist by restarting). Proceeds only with `--force`
 */
export function pendingDecision(code, force) {
  if (code === 0 || code === 2) return 'go'
  if (code === 1) return 'stop-pending'
  return force ? 'go' : 'stop-unknown'
}

function run(argv, opts = {}) {
  const r = spawnSync(argv[0], argv.slice(1), {
    stdio: 'inherit',
    cwd: opts.cwd ?? ROOT,
    env: { ...process.env, ...(opts.env ?? {}) },
  })
  return r.status ?? 1
}

/**
 * ★★ The command line that hands the rest of a git update to the **pulled** `nyan.mjs` (2026-11-19 / found on a second
 *    machine: `/nyan-team`'s skill was not placed). The plan used to be built before `git pull`, so a setup step added
 *    by the very commit being pulled never ran in that update. ⇒ After the pull, the new code builds and runs its own plan.
 * The parent has already installed the dependencies, so the child skips every lockfile-conditional step.
 */
/**
 * ★ Whether **our** agent answers on its port: GET /health with the hook token returns JSON naming an agent version.
 *   Anything else (refused, no answer, another server's page) is "not up".
 */
export function isOurAgent(stateDir, timeoutMs = 3000) {
  let port = Number(process.env.NYAN_REMOTE_PORT)
  if (!port) {
    try {
      port = Number(JSON.parse(readFileSync(join(stateDir, 'config.json'), 'utf8')).port) || 7777
    } catch {
      port = 7777
    }
  }
  let token = ''
  try {
    token = readFileSync(join(stateDir, 'hook-token'), 'utf8').trim()
  } catch {
    // without the token /health is refused: then "not up" cannot be told from "up" ⇒ not up (the caller says so)
  }
  return new Promise((resolveP) => {
    // ★ One overall time limit for connecting and reading the body (a trickling or half-closed answer cannot hold it
    //   past the deadline / codex review r3); settled once
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveP(v)
    }
    const req = httpRequest({ host: '127.0.0.1', port, path: '/health', method: 'GET', headers: token ? { 'x-nyan-remote-token': token } : {} }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('error', () => done(false))
      res.on('aborted', () => done(false))
      res.on('end', () => {
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          done(res.statusCode === 200 && typeof j?.agentVersion === 'string')
        } catch {
          done(false)
        }
      })
    })
    const timer = setTimeout(() => {
      req.destroy()
      done(false)
    }, timeoutMs)
    req.on('error', () => done(false))
    req.end()
  })
}

/**
 * ★ The state directory for an update: the one the service file names (unit / plist), else the environment, else the default.
 *   ⚠️ An explicit NYAN_REMOTE_STATE_DIR wins over an unreadable unit line (the person said where it is).
 */
/**
 * ★★ The service's effective environment as systemd has it loaded (every drop-in merged, files systemd ignores left out).
 * `undefined` when systemctl cannot answer (no user manager): the unit file is read instead.
 */
export function systemdShow() {
  const r = spawnSync('systemctl', ['--user', 'show', 'nyan-remote', '-p', 'Environment', '-p', 'EnvironmentFiles', '-p', 'UnsetEnvironment', '-p', 'NeedDaemonReload'], { encoding: 'utf8', timeout: 10_000 })
  return r.status === 0 && typeof r.stdout === 'string' ? r.stdout : undefined
}

/**
 * ★★ The state directory from `systemctl show` output (round 3 of the 2026-12-08 review: reading drop-in files by hand
 *   missed the system and runtime drop-in directories, and read backups systemd ignores).
 * ⚠️ An EnvironmentFile, or a value in a form we do not read (spaces, quotes): a problem, never a guess.
 */
export function stateDirFromShow(shown, env, home) {
  const cannot = t(
    '常駐の設定（EnvironmentFile か、空白・引用符を含む NYAN_REMOTE_STATE_DIR）から状態ディレクトリを確かめられません。NYAN_REMOTE_STATE_DIR は unit の Environment= の行に空白の無いパスで書き、systemctl --user daemon-reload を走らせてください（再起動は更新がする）',
    "cannot check the state directory from the service's settings (an EnvironmentFile, or a NYAN_REMOTE_STATE_DIR with spaces or quotes). Keep NYAN_REMOTE_STATE_DIR in an Environment= line of the unit, as a path without spaces, then run systemctl --user daemon-reload (the update restarts it)",
  )
  // ⚠️ Edits on disk not loaded yet (round 4): the update reloads them, so what is loaded now would not be what runs
  if (/^NeedDaemonReload=yes$/m.test(shown)) {
    return { problem: t('常駐の設定が書き換わっていますが、まだ読み込まれていません（systemctl --user daemon-reload のあと、もう一度 更新。再起動は更新がする）', "the service's settings were edited but are not loaded yet (run systemctl --user daemon-reload, then update again; the update restarts it)") }
  }
  if (/^EnvironmentFiles=\S/m.test(shown) || /^UnsetEnvironment=.*NYAN_REMOTE_STATE_DIR/m.test(shown)) return { problem: cannot }
  const words = (/^Environment=(.*)$/m.exec(shown)?.[1] ?? '').split(' ')
  const mentions = words.filter((w) => w.includes('NYAN_REMOTE_STATE_DIR'))
  if (mentions.length === 0) return { dir: env.NYAN_REMOTE_STATE_DIR || join(home, '.nyan-remote') }
  // ★ systemctl quotes a whole assignment holding a shell-special character such as `&` (round 4): read that form too.
  //   ⚠️ Every mention must be readable (as install.sh: the same words, the same rule)
  const read = mentions.map((w) => /^"?NYAN_REMOTE_STATE_DIR=(\/[^"'\\]*)"?$/.exec(w)).filter((m) => m && (m[0].startsWith('"') === m[0].endsWith('"')))
  if (read.length !== mentions.length) return { problem: cannot }
  return { dir: read.at(-1)[1] }
}

export async function updateStateDir(env, home, show = systemdShow, used = (dir) => existsSync(join(dir, 'config.json'))) {
  const found = await serviceStateDir(env, home, show)
  // ★★ Round 4 (as install.sh): the directory must be the one this agent has used (it holds its config.json) — a path
  //   read wrong (cut at a space by an older systemctl, a unit systemd has not loaded) stops instead of new keys
  if (found.dir && found.service && !used(found.dir)) {
    return { problem: t(`状態ディレクトリ ${found.dir} に config.json がありません（この agent が使ってきた場所か確かめられません）`, `the state directory ${found.dir} holds no config.json (cannot confirm it is the one this agent has used)`) }
  }
  // ⚠️ Neither a directory nor a reason (an empty value in a hand-edited plist): still a problem, never `undefined`
  return found.dir ? { dir: found.dir } : { problem: found.problem ?? t('常駐の設定の状態ディレクトリが空です', "the service's state directory setting is empty") }
}

async function serviceStateDir(env, home, show) {
  const { isOurPlist, isOurUnit, stateDirOf, unitPath } = await import('./uninstall.mjs')
  const { launchdPlistPath } = await import('./lib/service.mjs')
  const read = (p) => {
    try {
      return readFileSync(p, 'utf8')
    } catch {
      return ''
    }
  }
  const mac = platform() === 'darwin'
  // ★ Whether our service is installed here (then its directory must already be in use / `updateStateDir`)
  const service = mac ? isOurPlist(read(launchdPlistPath(home))) : isOurUnit(read(unitPath(home)))
  if (!mac && service) {
    const shown = show()
    if (shown !== undefined) return { ...stateDirFromShow(shown, env, home), service }
    // ⚠️ systemd cannot be asked: only the unit itself is read, and anything that extends it stops the update
    const dropIn = `${unitPath(home)}.d`
    let dropIns = []
    try {
      dropIns = readdirSync(dropIn).filter((f) => f.endsWith('.conf')).map((f) => read(join(dropIn, f)))
    } catch {
      // no drop-in
    }
    if (/^[ \t]*EnvironmentFile/m.test(read(unitPath(home))) || dropIns.some((b) => /EnvironmentFile|NYAN_REMOTE_STATE_DIR/.test(b))) {
      return {
        problem: t(
          `常駐の設定が drop-in（${dropIn}）か EnvironmentFile で書き足されていて、状態ディレクトリを確かめられません`,
          `the service's settings are extended by a drop-in (${dropIn}) or an EnvironmentFile, so the state directory cannot be checked`,
        ),
      }
    }
  }
  return { ...stateDirOf({ unitBody: mac ? '' : read(unitPath(home)), plistBody: mac ? read(launchdPlistPath(home)) : '', env, home }), service }
}

export function afterPullArgv(root, args) {
  return [process.execPath, join(root, 'scripts', 'nyan.mjs'), 'update', '--after-pull', ...args.filter((a) => a === '--force')]
}

async function update(args) {
  const force = args.includes('--force')
  // ★★ Every step must use the state directory the service uses (2026-12-08 security review): the installer, the
  //    pending check and the setup steps read NYAN_REMOTE_STATE_DIR, and without it they fell back to ~/.nyan-remote
  //    (the installer then rewrote the unit there = new keys, every phone paired again). Same reading as `nyan uninstall`.
  const sd = await updateStateDir(process.env, homedir())
  if (sd.problem) {
    console.error(t(`✗ agent の状態ディレクトリが分かりません（${sd.problem}）。常駐の設定を直してから、もう一度 nyan update を走らせてください。何も変えていません。`, `✗ Cannot tell the agent's state directory (${sd.problem}). Fix the service's settings, then run nyan update again. Nothing was changed.`))
    return 2
  }
  process.env.NYAN_REMOTE_STATE_DIR = sd.dir
  const kind = serviceKind(platform(), homedir())
  const isGit = existsSync(join(ROOT, '.git'))
  const plan = updatePlan({ root: ROOT, isGit, kind, home: homedir() })
  if (isGit && !args.includes('--after-pull')) {
    const lockBefore = lockHash(ROOT)
    // ★ The pull only; then the pulled code takes over (`afterPullArgv`)
    const pull = plan[0]
    console.log(`▸ ${pull.label}`)
    const code = run(pull.argv, pull)
    if (code !== 0) {
      console.error(t(`✗ 「${pull.label}」で止まりました（終了コード ${code}）`, `✗ Stopped at "${pull.label}" (exit code ${code})`))
      return code
    }
    // ★ Dependencies here, before the hand-over (codex review: a pulled older nyan.mjs would not know the hand-over and
    //   compare the lockfile with itself; and a newer one may import a dependency the pull added)
    // ⚠️ An install that failed last time is still owed (codex review r2: the retry found the lockfile already pulled and
    //    skipped it) ⇒ a marker in .git, written before npm runs and removed only on success
    const deps = plan.find((st) => st.id === 'deps')
    //    ⚠️ The git directory is asked of git (in a linked worktree `.git` is a file / codex review r3)
    const gitDir = String(spawnSync('git', ['-C', ROOT, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).stdout ?? '').trim()
    const owed = gitDir ? join(gitDir, 'nyan-deps-pending') : undefined
    if (deps && (lockHash(ROOT) !== lockBefore || (owed !== undefined && existsSync(owed)))) {
      console.log(`▸ ${deps.label}`)
      try {
        if (owed) writeFileSync(owed, `${new Date().toISOString()}\n`)
      } catch {
        // no marker: the recovery line below still says what to do
      }
      const dc = run(deps.argv, deps)
      if (dc !== 0) {
        console.error(t(`✗ 「${deps.label}」で止まりました（終了コード ${dc}）`, `✗ Stopped at "${deps.label}" (exit code ${dc})`))
        // ★ Said explicitly (an older CLI pulled by a rollback would not know the marker / codex review r3)
        const q = `'${ROOT.replaceAll("'", `'\\''`)}'`
        console.error(t(`  直してから: cd ${q} && npm install && nyan update`, `  After fixing it: cd ${q} && npm install && nyan update`))
        return dc
      }
      if (owed) rmSync(owed, { force: true })
    }
    const argv = afterPullArgv(ROOT, args)
    const r = spawnSync(argv[0], argv.slice(1), { cwd: ROOT, stdio: 'inherit' })
    return r.status ?? 1
  }
  for (const step of isGit ? plan.slice(1) : plan) {
    // ★ The parent ran the install before the hand-over. ⚠️ Keep the install the only lockfile-conditional step: a second
    //   one would be skipped here (a retry after a stop would no longer see the lockfile change / codex review r5)
    if (step.onlyIfLockChanged) continue
    console.log(`▸ ${step.label}`)
    if (step.waitAlive) {
      // ★ Up = it answers an HTTP request (codex review: the pending check's "could not check" (3) was taken for "up"
      //   even with the agent dead). Wait up to 30 seconds.
      //   ⚠️ And it must be **our agent** (codex review r2: another server on the port answered 404): its /health, read
      //      with the hook token, names an agent version. One 30-second deadline for probes and pauses together.
      const stateDir = process.env.NYAN_REMOTE_STATE_DIR ?? join(homedir(), '.nyan-remote')
      const deadline = Date.now() + 30_000
      let alive = false
      while (!alive && Date.now() < deadline) {
        // ★ A connected probe may use the whole remaining budget (/health can take seconds on a large set of sessions / r4)
        alive = await isOurAgent(stateDir, Math.max(500, deadline - Date.now()))
        const left = deadline - Date.now()
        if (!alive && left > 0) spawnSync('sleep', [String(Math.min(1, left / 1000))])
      }
      if (!alive) {
        console.error(t('✗ 再起動したあと agent が起きません。ログを見てください: nyan logs', '✗ The agent did not come back after the restart. Check the logs: nyan logs'))
        return 1
      }
      continue
    }
    const code = run(step.argv, step)
    if (step.pendingCheck) {
      const d = pendingDecision(code, force)
      if (d === 'stop-pending') {
        console.error(t('✗ 承認待ちがあります。答えてからもう一度 nyan update を打ってください（再起動すると待っている承認が消えます）', '✗ An approval is pending. Answer it, then run nyan update again (restarting would drop it).'))
        return 1
      }
      if (d === 'stop-unknown') {
        console.error(
          t(
            '✗ 承認待ちがあるか確かめられませんでした（再起動すると、あった場合に消えます）。\n' +
              '  スマホか PC で承認待ちが無いことを確かめてから: nyan update --force',
            '✗ Could not check for pending approvals (restarting would drop any that exist).\n' +
              '  Make sure none is pending on the phone or PC, then: nyan update --force',
          ),
        )
        return 3
      }
      if (code !== 0) console.log(t('  （agent が止まっているので、消える承認はありません。このまま進めます）', '  (The agent is stopped, so no approval can be lost. Continuing.)'))
      continue
    }
    if (code !== 0) {
      console.error(t(`✗ 「${step.label}」で止まりました（終了コード ${code}）`, `✗ Stopped at "${step.label}" (exit code ${code})`))
      return code
    }
  }
  if (!restartArgv(kind) && existsSync(join(ROOT, '.git'))) {
    console.log(t(`★ 常駐させていないので、agent は自分で起こし直してください: ${hints(kind).start}`, `★ No background service here, so restart the agent yourself: ${hints(kind).start}`))
  }
  console.log(t(`✔ 更新しました（版 ${versionOf(ROOT)}）`, `✔ Updated (version ${versionOf(ROOT)})`))
  return 0
}

async function status() {
  const kind = serviceKind(platform(), homedir())
  console.log(t(`版:         ${versionOf(ROOT)}`, `Version:    ${versionOf(ROOT)}`))
  const git = existsSync(join(ROOT, '.git'))
  console.log(t(`入れた場所: ${ROOT}${git ? '（git の作業ツリー）' : '（インストーラ）'}`, `Installed:  ${ROOT}${git ? ' (git checkout)' : ' (installer)'}`))
  console.log(t(`常駐:       ${kind}`, `Service:    ${kind}`))
  if (kind === 'systemd') {
    const r = spawnSync('systemctl', ['--user', 'is-active', 'nyan-remote'], { encoding: 'utf8' })
    console.log(t(`動いているか: ${String(r.stdout || r.stderr).trim() || '不明'}`, `Running:    ${String(r.stdout || r.stderr).trim() || 'unknown'}`))
  } else if (kind === 'launchd') {
    const r = spawnSync('launchctl', ['print', `gui/${process.getuid?.()}/${LAUNCHD_LABEL}`], { encoding: 'utf8' })
    const state = String(r.stdout).match(/state = (\S+)/)?.[1]
    console.log(t(`動いているか: ${state ?? '不明'}`, `Running:    ${state ?? 'unknown'}`))
  }
  // ★ For the relay, print "the last line of that kind" in the affirmative (never cut by line count / CLAUDE.md §2)
  const recent = recentLogLines(kind, homedir())
  const relay = recent.filter((l) => l.includes('[relay]')).at(-1)
  console.log(`relay:      ${relay ? relay.replace(/^.*\[relay\]\s*/, '') : t('（ログにまだ出ていません）', '(not in the logs yet)')}`)
  // ⚠️ Loaded only here: every other command (uninstall, help…) must not depend on the agent's sources being there
  const { inspectConfig } = await import('../agent/src/config.ts')
  for (const line of codexStatusLines(await inspectConfig(), recent)) console.log(line)
  for (const line of await typingStatusLines(homedir())) console.log(line)
  return 0
}

/**
 * ★ The typing line of `nyan status` (2026-11-19): a tool installed after us can append a PATH line after our rc
 *   block, and typing then silently falls back to the inbox. ⚠️ Read the rc files only — running them from `status`
 *   started the user's own startup programs (codex round 11). The live check stays in `nyan keys`.
 */
export async function typingStatusLines(home, shell = process.env['SHELL'], os = platform()) {
  const { linesAfterLastBlock, loginProfileFor, mayEndBeforeTail, rcPathFor } = await import('./install-relay.mjs')
  const files = [...new Set([rcPathFor(shell, home, os), loginProfileFor(shell, home, os)].filter(Boolean))]
  const found = []
  const unsure = []
  let installed = false
  for (const file of files) {
    let rc
    try {
      rc = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const nos = linesAfterLastBlock(rc)
    if (nos === null) continue
    installed = true
    // ⚠️ Line numbers only: the text may hold secrets (codex round 13: an exported API key was printed)
    if (nos.length) found.push(`${file}: ${nos.slice(0, 5).join(', ')}`)
    if (mayEndBeforeTail(rc)) unsure.push(file)
  }
  if (!installed) return [t('打鍵:       rc に nyan のブロックがありません（打鍵は受信箱に落ちます）⇒ nyan update', 'Typing:     no nyan block in the rc (typing falls back to the inbox) ⇒ nyan update')]
  // ⚠️ A return / exit / exec after the block: the file alone cannot tell, and nyan update adds no tail after one
  if (unsure.length) {
    return [
      t(`打鍵:       ⬜ ファイルからは判断できません（${unsure.join(' / ')} の nyan のブロックの後ろに return / exit / exec があります）⇒ nyan keys で確かめてください`, `Typing:     ⬜ cannot tell from the file (a return / exit / exec follows the nyan block in ${unsure.join(' / ')}) ⇒ check with nyan keys`),
      ...found.slice(0, 5).map((l) => `            ${l}`),
    ]
  }
  if (!found.length) return [t('打鍵:       ✅ rc の nyan のブロックの後ろに足された行はありません（実際に確かめるなら nyan keys）', 'Typing:     ✅ nothing was added after the nyan block in the rc (live check: nyan keys)')]
  return [
    t('打鍵:       ⚠️ nyan のブロックの後ろに行が足されています（PATH を変えると、新しいセッションは英文の枠つきで届きます）⇒ nyan update で直ります', 'Typing:     ⚠️ lines were added after the nyan block (if they change PATH, new sessions get the English frame) ⇒ nyan update repairs it'),
    ...found.slice(0, 5).map((l) => `            ${l}`),
  ]
}

/** = `CODEX_START_MARK` in `agent/src/codex/marks.ts` (a test keeps the two equal; not imported, see above) */
const CODEX_START_MARK = '[codex] start: homes='
const CODEX_STATES = ['no-daemon', 'denied', 'settling', 'connecting', 'connected', 'failed', 'stopped']
/** `[codex] <home label>: <state>` with an optional ` (<detail>)` (⚠️ a label can hold spaces) */
const CODEX_STATE_LINE = new RegExp(`\\[codex\\] (.+): (${CODEX_STATES.join('|')})(?: \\(.*\\))?\\s*$`)

/**
 * What this run of the agent logged about Codex: the number of homes it watches (`undefined` = no start mark in the
 * recent logs) and the last state of each home, from the lines after the last start mark only (older ones are another run's).
 */
function codexRun(logLines) {
  const startAt = logLines.findLastIndex((l) => l.includes(CODEX_START_MARK))
  if (startAt < 0) return { homes: undefined, name: undefined, byHome: new Map() }
  // `<mark><n> name=<name>` (the name is the rest of the line: it may hold spaces)
  const rest = logLines[startAt].slice(logLines[startAt].indexOf(CODEX_START_MARK) + CODEX_START_MARK.length)
  const m = rest.match(/^(\d+)(?: name=(.+?))?\s*$/)
  const homes = m ? Number(m[1]) : NaN
  const byHome = new Map()
  for (const l of logLines.slice(startAt + 1)) {
    const m = l.match(CODEX_STATE_LINE)
    if (m) byHome.set(m[1], m[2])
  }
  return { homes: Number.isInteger(homes) && homes >= 0 ? homes : undefined, name: m?.[2], byHome }
}

/**
 * ★ The Codex lines of `nyan status` (2026-11-15 / user decision: Codex is on by default, so the PC says so).
 * @param config what `inspectConfig()` says (the agent's own reading of config.json — same validation, no writes)
 * @param logLines the recent log lines
 *
 * ⚠️ Two things, always said apart (codex rounds 13–14): **the setting** (config.json now — not in effect until the
 *    agent restarts) and **what this run of the agent logged** ("last seen", not a live check). Turning it off in the
 *    file does not hide a connection the running agent still has.
 * ⚠️ "No daemon" only when **every** home this run watches (`homes=<n>` of the start mark) said `no-daemon`
 *    (two homes can share a label; fewer states than homes = not everything was seen). Nothing seen is said as such.
 */
export function codexStatusLines(config, logLines) {
  const codex = config.kind === 'ok' ? config.value.codex : undefined
  const setting = config.kind === 'unusable' ? 'unusable' : codex?.enabled === false ? 'off' : 'on'
  const run = codexRun(logLines)
  // ★ The name this run uses (start mark); the setting's only when the run did not say (codex round 15, low #3)
  const name = run.name ?? (typeof codex?.clientName === 'string' ? codex.clientName : 'nyan-team')
  const states = [...run.byHome.values()]
  const seenAll = run.homes !== undefined && run.byHome.size >= run.homes
  const connected = states.includes('connected')

  const head =
    setting === 'unusable'
      ? t('Codex:      config.json が使えません（agent を起動し直すと Codex には繋ぎません）', 'Codex:      config.json cannot be used (after a restart the agent does not connect to Codex)')
      : setting === 'off'
        ? t('Codex:      設定はオフ（config.json の "codex": { "enabled": false }）', 'Codex:      off in the settings (config.json "codex": { "enabled": false })')
        : t('Codex:      設定はオン', 'Codex:      on in the settings')
  const lines = [head]
  if (run.homes === undefined) {
    lines.push(t('            いまの agent の様子: 最近のログに出ていません', '            This agent run: not in the recent logs'))
  } else if (run.homes === 0) {
    lines.push(t('            いまの agent の様子: Codex には繋いでいません', '            This agent run: not connecting to Codex'))
  } else if (seenAll && states.every((s) => s === 'no-daemon')) {
    lines.push(t('            いまの agent の様子（ログで最後に見えたもの）: Codex の daemon は見つかっていません（Codex が無いか、動いていません）', '            This agent run (last seen in the log): no Codex daemon found (Codex is not installed or not running)'))
  } else {
    lines.push(t('            いまの agent の様子（ログで最後に見えたもの）:', '            This agent run (last seen in the log):'))
    for (const [home, state] of run.byHome) lines.push(`              ${home}: ${state}`)
    if (!seenAll) {
      const missing = run.homes - run.byHome.size
      lines.push(missing > 0 ? t(`              （ほかに ${missing} 個の home の様子は見えていません）`, `              (${missing} more home(s) not seen)`) : t('              （見えていない home があります）', '              (some homes not seen)'))
    }
  }
  // ★ What a connection does, and the way off — whenever one is on, or may be (a home of this run not seen yet)
  if (setting === 'on' || connected || (run.homes !== undefined && run.homes > 0 && !seenAll)) {
    lines.push(
      t(
        `            Codex に繋ぐと、この PC の Codex が送る User-Agent の末尾に「${name}」が載ります。オフ: config.json に "codex": { "enabled": false } を書いて再起動`,
        `            While connected, "${name}" appears at the end of the User-Agent of this PC's Codex requests. Off: put "codex": { "enabled": false } in config.json and restart`,
      ),
    )
  }
  // ⚠️ Both directions (codex round 15, low #2): turned off while this run watches, or turned on while it does not
  if (run.homes !== undefined && (setting === 'on' ? run.homes === 0 : run.homes > 0)) {
    lines.push(t('            ⚠️ 設定は agent を起動し直すまで反映されません', '            ⚠️ The setting takes effect when the agent restarts'))
  }
  return lines
}

function logs(args) {
  const kind = serviceKind(platform(), homedir())
  const follow = args.includes('-f') || args.includes('--follow')
  if (kind === 'systemd') {
    return run(['journalctl', '--user', '-u', 'nyan-remote', '-n', '50', '--no-pager', ...(follow ? ['-f'] : [])])
  }
  if (kind === 'launchd') return run(['tail', '-n', '50', ...(follow ? ['-f'] : []), launchdLogPath(homedir())])
  console.log(t(`常駐させていないので、ログは ${hints(kind).logs} に出ています`, `No background service here; logs go to: ${hints(kind).logs}`))
  return 0
}

/** ★ Is it `nyan <command> --help` (⚠️ look only right after the command = do not swallow a value like `-h…`) */
export function wantsHelp(rest) {
  return rest[0] === '--help' || rest[0] === '-h'
}

/** ★ Print usage (⚠️ for an unknown command, print the list and exit with 2) */
export function help(cmd) {
  if (!cmd) {
    process.stdout.write(helpText())
    return 0
  }
  const detail = helpDetail()[cmd]
  if (!detail) {
    console.error(t(`知らないコマンドです: ${cmd}\n`, `Unknown command: ${cmd}\n`))
    process.stdout.write(helpText())
    return 2
  }
  process.stdout.write(detail)
  return 0
}

export function main(argv, env = process.env) {
  initCliLang(env)
  const [cmd, ...rest] = argv
  if (!cmd || cmd === '-h' || cmd === '--help') return help(undefined)
  if (cmd === 'help') return help(rest[0])
  // ★ `nyan <command> --help` too (⚠️ never pass it to the underlying script = pair would show a QR)
  //   ⚠️⚠️ Look **only right after the command** (codex round 20, low #8): device ids can start with `-h`, so
  //      the value in `nyan devices --revoke -hAbc` would be misread as help and revoking would fail
  if (wantsHelp(rest)) return help(cmd)
  if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
    console.log(versionOf(ROOT))
    return 0
  }
  if (cmd === 'update') return update(rest)
  if (cmd === 'status') return status()
  if (cmd === 'logs') return logs(rest)
  const script = PASSTHROUGH[cmd]
  if (script) return run([process.execPath, join(ROOT, script), ...rest])
  if (ACCOUNT_COMMANDS.includes(cmd)) return run([process.execPath, join(ROOT, 'scripts', 'account.mjs'), cmd, ...rest])
  console.error(t(`知らないコマンドです: ${cmd}\n`, `Unknown command: ${cmd}\n`))
  process.stdout.write(helpText())
  return 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // ★ `status` answers asynchronously (it reads config.json the agent's way); the others return a number
  Promise.resolve(main(process.argv.slice(2))).then((code) => process.exit(code))
}
