#!/usr/bin/env bash
# ★★ Install nyan-remote on one machine (distribution for ③ / 2026-09-20).
#
#   curl -fsSL https://<distribution origin>/install.sh | bash
#
# ★ The user's machine needs **only Node 24 or later**.
#   ⚠️ No npm, git or vite needed (the tarball bundles the built PWA and
#      the 18 runtime dependencies / `scripts/pack.mjs`).
# ⚠️⚠️ **Never asks for `sudo`.**
#
# ⚠️⚠️ **Stops when something breaks** (lesson of 2026-09-19: when steps were handed over as a list, one broken line
#    was silently skipped and "it looked like it succeeded"). ⇒ `set -euo pipefail`.
#
# What can be changed (environment variables):
#   NYAN_REMOTE_TARBALL=<path|url>   where to fetch from (★ default is the official one; use this for local testing)
#   NYAN_REMOTE_HOME=<dir>           where to install (default ~/nyan-remote)
#   NYAN_REMOTE_UPDATE=1             ★ **update an existing install** (refused by default)
#   NYAN_REMOTE_NO_SERVICE=1         do not run as a service (★ for testing with a throwaway HOME.
#                                    ⚠️ systemd looks at **the real ~/.config**, so
#                                    it always fails with a fake HOME = that part cannot be tested)
set -euo pipefail

# ★★ **The whole body is one function, called on the last line** (2026-12-06 / pre-release review L-1, #37).
#   ⚠️⚠️ `curl … | bash` runs what has arrived so far: a connection cut half-way ran the first half of the steps
#      (e.g. stopped the agent for an update and never started it again). bash reads a function to its closing
#      brace before running any of it, so a cut file now fails as a syntax error and runs nothing.
#   ⚠️ The body is not indented on purpose (the unit heredoc ends at column 0, and install.test.mjs reads lines as they are).
main() {

# ★★★★ Language of the messages (2026-09-24): NYAN_LANG > LC_ALL > LC_MESSAGES > LANG (the first non-empty one).
#   `ja*` => Japanese, anything else (unset / C) => English (same rule as shared/i18n.ts `langFromEnv`).
case "${NYAN_LANG:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}" in
  [Jj][Aa]*) NYAN_L=ja ;;
  *) NYAN_L=en ;;
esac
tr2() { if [ "$NYAN_L" = ja ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }

TARBALL="${NYAN_REMOTE_TARBALL:-https://app.nyan-team.app/nyan-remote.tar.gz}"
HOME_DIR="${NYAN_REMOTE_HOME:-$HOME/nyan-remote}"
STATE_DIR="${NYAN_REMOTE_STATE_DIR:-$HOME/.nyan-remote}"
UNIT="nyan-remote"

say() { printf '▸ %s\n' "$*"; }
die() { printf '✗ %s\n' "$*" >&2; exit 1; }

# ★★★ **If the current directory is gone, move to home** (2026-09-24 / seen in practice on machine C).
#   ⚠️⚠️ An update moves the tree to `.old-<timestamp>`, so a shell opened **inside the tree** is left in a deleted directory.
#      Running the next update from there made Node fail on `process.cwd()` and stop with **the wrong reason**, "could not check the old state".
#   ⚠️ Does nothing when it still exists (never changes the meaning of values passed as relative paths).
pwd -P >/dev/null 2>&1 || cd "$HOME" || cd /

# ★★ Resolve paths to **the real path** (follow symlinks, fix `//` and trailing `/` / codex round 16, high #1).
#   A path that does not exist yet becomes "the real path of the deepest existing parent + the rest" (on first install neither state nor tree exists).
#   ⚠️ No `realpath` (old macs lack it). ⚠️ Returns 1 on failure (the caller stops and removes nothing).
phys() {
  local p="$1" rest="" base
  while [ -n "$p" ] && [ "$p" != "/" ] && [ ! -d "$p" ]; do
    rest="/$(basename "$p")$rest"
    p="$(dirname "$p")"
  done
  [ -n "$p" ] || p=/
  base="$(cd "$p" 2>/dev/null && pwd -P)" || return 1
  [ "$base" = "/" ] && base=""
  [ -n "$base$rest" ] || { printf '/'; return 0; }
  printf '%s%s' "$base" "$rest"
}
# ★ The version as the app shows it: `1.0.1 (caf0cb0)` (RELEASE line 4 = the release number / 2026-12-07; an older
#   RELEASE has none ⇒ the hash alone). ⚠️ Only a number of the right shape is shown (the file came from the download).
release_text() {
  local commit num
  commit="$(head -1 "$1" 2>/dev/null)" || commit=
  num="$(sed -n 4p "$1" 2>/dev/null)" || num=
  [ -n "$commit" ] || { tr2 '不明' 'unknown'; return; }
  if printf '%s' "$num" | grep -Eqx '(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})'; then
    printf '%s (%s)' "$num" "$commit"
  else
    printf '%s' "$commit"
  fi
}

# ── ① Preflight (⚠️ only stop here for things that would otherwise break silently later) ─────────
# ★ Say how to get Node, not only that it is missing (2026-10-02): Claude Code has a native installer now, so many users have
#   no Node at all, and distro packages are older than 24. ⚠️ Point to the official page instead of hard-coding one command
#   (the right one differs by OS and shell; that page shows nvm / fnm / Homebrew / installers per OS).
NODE_HINT="$(tr2 '入れ方: https://nodejs.org/en/download （24 以上を選んでください。入れたら新しい端末でこの1行をもう一度）' 'Get it from https://nodejs.org/en/download (pick 24 or later), then run this one-liner again in a new terminal')"
command -v node >/dev/null 2>&1 || die "$(tr2 'Node が見つかりません（24 以上が要ります）' 'Node not found (version 24 or later is required)')
  $NODE_HINT"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 24 ] || die "$(tr2 "Node $NODE_MAJOR は古すぎます（24 以上が要ります。TypeScript を直接 実行します）" "Node $NODE_MAJOR is too old (24 or later is required; it runs TypeScript directly)")
  $NODE_HINT"
# ★★ The service runs **this** Node (2026-12-04 / pre-release review B-2 = DIST-7).
#   ⚠️⚠️ systemd starts the agent with its own minimal PATH: with Node from fnm / volta / mise / asdf there is no `node` on it,
#      and with a distro Node 18 in /usr/bin plus nvm's 24 it picked Node 18 ⇒ "The agent did not start" on a fresh install.
#   ⚠️ The binary's own path, not `command -v node`: fnm puts a per-shell link dir first on PATH that disappears later,
#      and volta / asdf answer with a shim. If this path goes away (a Node upgrade), agent-service.sh searches again.
AGENT_NODE="$(node -p 'process.execPath')"
# ⚠️ For the unit: systemd reads `\` `"` and `%` itself inside a quoted assignment (a path rarely has them)
AGENT_NODE_UNIT="$(printf '%s' "$AGENT_NODE" | sed -e 's/[\\"]/\\&/g' -e 's/%/%%/g')"

# ★★ **Separate "does it run on this OS" from "how is it kept running"** (2026-09-21).
#   ⚠️ It used to reject Darwin unconditionally, but **only the service (launchd) was missing**, so
#      skipping the service let us try it on mac (= measure the other parts first).
#   ⚠️⚠️ **Never install half-way silently**: arriving on mac with the service enabled is **refused**.
# ★★ 2026-09-23: mac runs as a **launchd** service (`scripts/launchd.mjs`).
#   ⚠️ The service type is held in a single `SVC` (systemd / launchd / empty = no service).
#      ⚠️⚠️ Do not add places that branch on the OS = **branches look only at `SVC`**.
SERVICE=1
[ "${NYAN_REMOTE_NO_SERVICE:-}" = "1" ] && SERVICE=
SVC=
case "$(uname -s)" in
  Linux)
    [ -z "$SERVICE" ] || SVC=systemd
    ;;
  Darwin)
    [ -z "$SERVICE" ] || SVC=launchd
    [ -n "$SERVICE" ] || say "$(tr2 '⚠️ mac です。常駐させないので、agent は自分で起動してください（下に出します）' '⚠️ This is a Mac and no background service will be set up, so start the agent yourself (shown below)')"
    ;;
  *) die "$(tr2 "未対応の OS です: $(uname -s)" "Unsupported OS: $(uname -s)")" ;;
esac
# ⚠️ Require the service tools **only when running as a service** (do not block a trial run)
case "$SVC" in
  systemd)
    command -v systemctl >/dev/null 2>&1 ||
      die "$(tr2 'systemd が見つかりません（常駐に使います。無しで試すなら NYAN_REMOTE_NO_SERVICE=1）' 'systemd not found (used to run in the background; to try without it, set NYAN_REMOTE_NO_SERVICE=1)')"
    ;;
  launchd)
    command -v launchctl >/dev/null 2>&1 ||
      die "$(tr2 'launchctl が見つかりません（常駐に使います。無しで試すなら NYAN_REMOTE_NO_SERVICE=1）' 'launchctl not found (used to run in the background; to try without it, set NYAN_REMOTE_NO_SERVICE=1)')"
    ;;
esac
# ★ "How to read the logs" per service type (⚠️ never print instructions that cannot run / same wording as scripts/lib/service.mjs)
case "$SVC" in
  launchd) LOG_HINT="tail -n 30 ~/Library/Logs/nyan-remote/agent.log" ;;
  *) LOG_HINT="journalctl --user -u $UNIT -n 30" ;;
esac

# ★★ **The update path** (2026-09-21 / we got stuck in practice).
#
# ⚠️⚠️ The installed tree has no `.git` (it is just an extracted tarball), so **`git pull` does not work**.
#    And this used to stop unconditionally here, so **people who installed had no way at all to update**
#    = a clear hole in the distribution.
# ⚠️ But **never overwrite silently**. Requires `NYAN_REMOTE_UPDATE=1` (= never delete by accident).
UPDATING=
if [ -e "$HOME_DIR" ]; then
  [ "${NYAN_REMOTE_UPDATE:-}" = "1" ] ||
    die "$(tr2 "$HOME_DIR が既に在ります（更新するなら NYAN_REMOTE_UPDATE=1 を付けてください）" "$HOME_DIR already exists (to update it, set NYAN_REMOTE_UPDATE=1)")"
  # ⚠️⚠️ **Confirm it is a nyan-remote install before** touching it (never break some other directory)
  [ -f "$HOME_DIR/RELEASE" ] && [ -f "$HOME_DIR/agent/src/index.ts" ] ||
    die "$(tr2 "$HOME_DIR は nyan-team の導入に見えません（RELEASE と agent/src/index.ts がありません）" "$HOME_DIR does not look like a nyan-team install (RELEASE and agent/src/index.ts are missing)")"
  UPDATING=1
  # ★★ The update must keep the state directory the service already uses (2026-12-08 security review).
  #   `nyan update` started without NYAN_REMOTE_STATE_DIR in the shell fell back to ~/.nyan-remote and rewrote the unit:
  #   the agent came up with new keys (every phone paired again) and the pending check looked in the wrong place.
  #   ⚠️ Stop instead of guessing (the unit is ours: the name is fixed and it starts agent-service.sh).
  #   ★ Both kinds of service (round 1: the mac plist was not read), and a form we cannot read stops too (a hand-edited
  #     quoted line, a systemd drop-in): never fall back to the default.
  OLD_STATE=
  OLD_UNIT="$HOME/.config/systemd/user/$UNIT.service"
  # ⚠️ Only a service this run rewrites, or one that runs this tree (a trial update with NYAN_REMOTE_NO_SERVICE=1 of
  #    another tree is not stopped by the real install's unit / agy round 1)
  ours_svc() { grep -q 'agent-service.sh' "$1" && { [ -n "$SVC" ] || grep -qF "$HOME_DIR/scripts/agent-service.sh" "$1"; }; }
  SVC_FOUND=
  if [ -f "$OLD_UNIT" ] && ours_svc "$OLD_UNIT"; then
    SVC_FOUND=1
    CANNOT="$(tr2 "常駐の設定（EnvironmentFile か、空白・引用符を含む NYAN_REMOTE_STATE_DIR）から状態ディレクトリを確かめられません。NYAN_REMOTE_STATE_DIR は unit の Environment= の行に空白の無いパスで書き、systemctl --user daemon-reload のあと、もう一度 更新してください（再起動は更新がする ＝ 承認待ちを先に確かめる）" "Cannot check the state directory from the service's settings (an EnvironmentFile, or a NYAN_REMOTE_STATE_DIR with spaces or quotes). Keep NYAN_REMOTE_STATE_DIR in an Environment= line of the unit, as a path without spaces, run systemctl --user daemon-reload, then update again (the update restarts it, after checking pending approvals)")"
    # ★★ Round 3: what systemd has loaded, every drop-in merged (reading drop-in files by hand missed the system and
    #   runtime directories, and read backups systemd ignores). ⚠️ The same reading as `nyan update` (stateDirFromShow)
    if [ "$SVC" = systemd ] && SHOWN="$(systemctl --user show "$UNIT" -p Environment -p EnvironmentFiles -p UnsetEnvironment -p NeedDaemonReload 2>/dev/null)"; then
      # ⚠️ Here-strings, not pipes into `grep -q` (an early exit there is SIGPIPE, which pipefail turns into "no match")
      # ⚠️ Edits on disk not loaded yet (round 4): this run reloads them, so what is loaded now would not be what runs
      ! grep -q '^NeedDaemonReload=yes' <<<"$SHOWN" ||
        die "$(tr2 "常駐の設定が書き換わっていますが、まだ読み込まれていません。systemctl --user daemon-reload のあと、もう一度 更新してください（再起動は更新がする ＝ 承認待ちを先に確かめる）" "The service's settings were edited but are not loaded yet. Run systemctl --user daemon-reload, then update again (the update restarts it, after checking pending approvals)")"
      ! grep -q '^EnvironmentFiles=[^[:space:]]' <<<"$SHOWN" || die "$CANNOT"
      ! grep -q '^UnsetEnvironment=.*NYAN_REMOTE_STATE_DIR' <<<"$SHOWN" || die "$CANNOT"
      ENV_WORDS="$(sed -n 's/^Environment=//p' <<<"$SHOWN" | tr ' ' '\n')"
      # ⚠️ Only the ASCII space and tab end a word (`[:space:]` also matched a full-width space, valid in a path / round 5)
      TAB="$(printf '\t')"
      N_ALL="$(grep -c 'NYAN_REMOTE_STATE_DIR' <<<"$ENV_WORDS" || true)"
      if [ "$N_ALL" -gt 0 ]; then
        # ★ systemctl quotes a whole assignment holding a shell-special character such as `&` (round 4): that form is read too
        OK_WORDS="$(grep -E '^(NYAN_REMOTE_STATE_DIR=/[^"'"'"'\\ '"$TAB"']*|"NYAN_REMOTE_STATE_DIR=/[^"'"'"'\\ '"$TAB"']*")$' <<<"$ENV_WORDS" || true)"
        [ -n "$OK_WORDS" ] && [ "$(grep -c . <<<"$OK_WORDS")" = "$N_ALL" ] || die "$CANNOT"
        OLD_STATE="$(tail -n 1 <<<"$OK_WORDS" | sed -e 's/^"//' -e 's/"$//' -e 's/^NYAN_REMOTE_STATE_DIR=//')"
      fi
    else
      # ⚠️ systemd cannot be asked: only the unit itself is read, and anything that extends it stops the update
      if grep -qs '^[[:space:]]*EnvironmentFile' "$OLD_UNIT" || grep -qsE 'EnvironmentFile|NYAN_REMOTE_STATE_DIR' "$OLD_UNIT.d"/*.conf; then
        die "$CANNOT"
      fi
      if grep -q 'NYAN_REMOTE_STATE_DIR' "$OLD_UNIT"; then
        OLD_STATE="$(grep 'NYAN_REMOTE_STATE_DIR' "$OLD_UNIT" | tail -n 1 | sed -n 's|^Environment=NYAN_REMOTE_STATE_DIR=\(/[^[:space:]"'"'"'\\]*\)[[:space:]]*$|\1|p')"
        [ -n "$OLD_STATE" ] || die "$CANNOT"
      fi
    fi
  fi
  OLD_PLIST="$HOME/Library/LaunchAgents/app.nyan-remote.agent.plist"
  [ -f "$OLD_PLIST" ] && ours_svc "$OLD_PLIST" && SVC_FOUND=1
  if [ -f "$OLD_PLIST" ] && ours_svc "$OLD_PLIST" && grep -q 'NYAN_REMOTE_STATE_DIR' "$OLD_PLIST"; then
    # ★ Entities decoded as the plist was written (`launchd.mjs` escapes & < > " / round 4: an `R&D` path stopped updates)
    OLD_STATE="$(tr -d '\n\r' < "$OLD_PLIST" | sed -n 's|.*<key>NYAN_REMOTE_STATE_DIR</key>[[:space:]]*<string>\(/[^<]*\)</string>.*|\1|p' | sed -e 's/&lt;/</g' -e 's/&gt;/>/g' -e 's/&quot;/"/g' -e 's/&amp;/\&/g')"
    [ -n "$OLD_STATE" ] ||
      die "$(tr2 "常駐の plist の状態ディレクトリが読めません（${OLD_PLIST}）" "Cannot read the state directory in the service plist ($OLD_PLIST)")"
  fi
  if [ -n "$OLD_STATE" ] && [ "$OLD_STATE" != "$STATE_DIR" ]; then
    # ★ Quoted for the shell (a path with `&` split the command when pasted / round 5)
    OLD_Q="$(printf '%q' "$OLD_STATE")"
    die "$(tr2 "常駐は状態ディレクトリ $OLD_STATE を使っています（いまの指定は ${STATE_DIR}）。NYAN_REMOTE_STATE_DIR=$OLD_Q を付けて更新してください" "The service uses the state directory $OLD_STATE (this run would use $STATE_DIR). Update with NYAN_REMOTE_STATE_DIR=$OLD_Q")"
  fi
  # ★★ Round 4: whatever was read, the directory the update goes on with must be the one this agent has used (it holds
  #   its config.json). A path read wrong (cut at a space by an older systemctl, a unit systemd has not loaded) stops here
  #   instead of starting the agent on an empty directory (new keys = every phone paired again).
  if [ -n "$SVC_FOUND" ] && [ ! -f "$STATE_DIR/config.json" ]; then
    die "$(tr2 "状態ディレクトリ $STATE_DIR に config.json がありません（この agent が使ってきた場所か確かめられません）。何も変えていません" "The state directory $STATE_DIR holds no config.json (cannot confirm it is the one this agent has used). Nothing was changed")"
  fi
fi

# ★★ **The state directory must not be inside the tree** (2026-09-21 / codex medium #3).
#
# ⚠️⚠️ Updates `mv` the whole tree, so if `$STATE_DIR` is under `$HOME_DIR`
#    **the keys and subscriptions get moved away too** (= they look gone from the new tree,
#    and removing `.old-*` as instructed **loses the recovery source too**).
# ⚠️ "Never touch the state" **only holds when the locations are separate**, so check it here.
#
# ★★ **Compare real paths** (2026-09-23 / codex round 16, high #1). ⚠️⚠️ A plain string prefix match
#   missed "inside" for paths containing `//` or symlinks (⇒ cleaning up the backups could remove the keys too).
#   ⚠️ If it cannot be resolved to a real path, **stop** (never treat something unverifiable as "unrelated" / fail-closed).
STATE_PHYS="$(phys "$STATE_DIR")" || die "$(tr2 "状態ディレクトリ $STATE_DIR の実体を確かめられません" "Could not resolve the real path of the state directory $STATE_DIR")"
HOME_PHYS="$(phys "$HOME_DIR")" || die "$(tr2 "$HOME_DIR の実体を確かめられません" "Could not resolve the real path of $HOME_DIR")"
case "$STATE_PHYS/" in
  "$HOME_PHYS"/*) die "$(tr2 "状態ディレクトリ $STATE_DIR が $HOME_DIR の中にあります（更新で一緒に動くので、外に出してください）" "The state directory $STATE_DIR is inside $HOME_DIR (it would be moved along on update; move it outside)")" ;;
esac
case "$HOME_PHYS/" in
  "$STATE_PHYS"/*) die "$(tr2 "$HOME_DIR が状態ディレクトリ $STATE_DIR の中にあります（入れ替えで状態を壊します）" "$HOME_DIR is inside the state directory $STATE_DIR (replacing it would break the state)")" ;;
esac

# ── ② Fetch and extract ─────────────────────────────────────────────────────────
TMP="$(mktemp -d)"
# ★★ A first install that stops after the tree is placed says how to start over (2026-12-06 / pre-release review polish 7).
#   ⚠️ Otherwise the tree (and a unit that keeps restarting) stays, and the second try stops at "already exists".
#   ⚠️ `nyan` is not on PATH yet, so name uninstall.mjs by its path. It keeps the state directory (no re-pairing).
#   ⚠️ `--force`: the usual failure is "The agent did not start" (no hook-token), where the pending check cannot ask the
#      agent and would stop; a first install that never ran has no approval to lose (codex).
#   ⚠️ The real, absolute paths and %q (a relative path or a space would point the pasted line elsewhere / codex).
#   ⚠️ Said only with a service: without one (a trial run) the "Installed:" line already names the tree, and uninstall.mjs
#      finds a service by its unit, which could be another install's (codex).
#   ⚠️ No INT/TERM trap: it changed how the steps stop (codex round 2). So Ctrl-C mostly says nothing; when it does (in a
#      shell step such as the wait for the agent) the install really did stop part-way, and the advice holds.
PLACED=
on_exit() {
  local rc=$?
  rm -rf "$TMP"
  [ "$rc" -ne 0 ] && [ -n "$PLACED" ] && [ -n "$SERVICE" ] || return 0
  local env_prefix=""
  [ -z "${NYAN_REMOTE_STATE_DIR:-}" ] || env_prefix="NYAN_REMOTE_STATE_DIR=$(printf '%q' "$STATE_PHYS") "
  printf '\n%s\n' "$(tr2 '✗ インストールは途中で止まりました。やり直すには、上の理由を直してから:' '✗ The install stopped part-way. To start over, fix the reason above, then:')" >&2
  printf '   %snode %q --force\n' "$env_prefix" "$HOME_PHYS/scripts/uninstall.mjs" >&2
  printf '%s\n' "$(tr2 '   （入れたものを外します。状態ディレクトリは残します）そのあと、インストールの1行をもう一度。' '   (removes what was placed; keeps the state directory), then run the install line again.')" >&2
}
trap on_exit EXIT
say "$(tr2 "取得します: $TARBALL" "Downloading: $TARBALL")"
if [ -f "$TARBALL" ]; then
  cp "$TARBALL" "$TMP/n.tar.gz"
else
  command -v curl >/dev/null 2>&1 || die "$(tr2 'curl が見つかりません' 'curl not found')"
  curl -fsSL "$TARBALL" -o "$TMP/n.tar.gz" || die "$(tr2 "取得できませんでした: $TARBALL" "Download failed: $TARBALL")"
fi
tar xzf "$TMP/n.tar.gz" -C "$TMP" || die "$(tr2 '展開できませんでした（壊れた tarball？）' 'Could not extract (broken tarball?)')"
[ -d "$TMP/nyan-remote" ] || die "$(tr2 'tarball の中身が想定と違います' 'The tarball does not contain what was expected')"
[ -f "$TMP/nyan-remote/web/dist/index.html" ] || die "$(tr2 'PWA のビルドが入っていません' 'The tarball has no PWA build')"

# ⚠️⚠️ **If state under the old name remains, stop before installing** (the 2026-09-19 rename / CLAUDE.md §0).
#    Recreating it **irrecoverably loses** `vapid.json` (subscriptions) and `device-key.json` (pairings).
#
# ★★ **The check calls the same implementation as the agent** (`legacyStateProblem()`).
#   ⚠️⚠️ Do not write the old name here again. That would make **two places to fix**, and
#      add **one more range outside** the `rename.test.ts` guard (= one more hiding place).
#   ★ Called from the freshly extracted tree (not yet placed in $HOME_DIR = never half-installed).
LEGACY="$(NYAN_SRC="$TMP/nyan-remote" node --input-type=module -e \
  'const m = await import(process.env.NYAN_SRC + "/agent/src/state.ts"); process.stdout.write((await m.legacyStateProblem()) ?? "")')" \
  || die "$(tr2 '古い状態を確認できませんでした（Node が TypeScript を直接 実行できていない？）' 'Could not check for old state (is Node unable to run TypeScript directly?)')"
[ -z "$LEGACY" ] || die "$LEGACY"

# ★★ **Never touch the state directory (`~/.nyan-remote`) at all.**
#   ⚠️⚠️ It holds `vapid.json` (subscriptions) and `device-key.json` (pairings), and
#      recreating them is **irrecoverable** (CLAUDE.md §0). ⇒ Only **the tree** is swapped.
if [ -n "$UPDATING" ]; then
  # ★★ **Check pending approvals before stopping** (2026-09-23).
  #   ⚠️⚠️ Stopping the agent makes pending approvals **unanswerable from the phone** (the hook connections die).
  #      The git one-liner (`git pull && npm run pending && …`) had this guard,
  #      but **this update path did not** = on machines installed via install.sh (machine C) it was skipped every time.
  #   ★ Ask **the agent running now** with `pending.mjs` from **the newly extracted tree**.
  #   ⚠️ Exit codes: 0 none / 1 **pending** / 2 agent is stopped / 3 could not check (pending.mjs's contract)
  #   ⚠️ Do not stop on 3: old agents do not allow the hook token, so stopping would mean **old machines can never update**.
  #      ⇒ Say so and proceed (same as before = no worse).
  if [ -n "$SERVICE" ]; then
    rc=0
    NYAN_REMOTE_STATE_DIR="$STATE_DIR" node "$TMP/nyan-remote/scripts/pending.mjs" || rc=$?
    case "$rc" in
      0 | 2) ;;
      1) die "$(tr2 '承認待ちがあります。先に答えてから、もう一度 実行してください（止めると答えられなくなります）' 'There are pending approvals. Answer them first, then run this again (stopping the agent would make them unanswerable)')" ;;
      *) say "$(tr2 '⚠️ 承認待ちを確かめられませんでした（古い agent かもしれません）。そのまま進みます' '⚠️ Could not check for pending approvals (maybe an old agent). Continuing')" ;;
    esac
  fi
  # ⚠️ Never swap the tree while it is running (files being read would disappear)
  # ⚠️ Stop launchd with the **new tree's** launchd.mjs (the old tree may not have it. The label is a constant)
  case "$SVC" in
    systemd) systemctl --user stop "$UNIT" 2>/dev/null || true ;;
    # ⚠️⚠️ **Do not proceed unless it has fully stopped** (codex round 15, medium #3. Never swap the tree while it runs)
    launchd) node "$TMP/nyan-remote/scripts/launchd.mjs" stop ||
      die "$(tr2 "古い agent を止められませんでした（見てください: ${LOG_HINT}）" "Could not stop the old agent (see: ${LOG_HINT})")" ;;
  esac
  # ★ The old tree is **moved aside, not deleted** (⚠️ keep a way back)
  OLD="$HOME_DIR.old-$(date +%Y%m%d-%H%M%S)"
  mv "$HOME_DIR" "$OLD"
  mv "$TMP/nyan-remote" "$HOME_DIR"
  VER="$(release_text "$HOME_DIR/RELEASE")"
  say "$(tr2 "更新しました: ${HOME_DIR}（版 ${VER}）" "Updated: ${HOME_DIR} (version ${VER})")"
  say "$(tr2 "前の版は ${OLD} に置いてあります（次に更新すると自動で消えます。戻すときはこれを使います）" "The previous version is kept at ${OLD} (removed automatically on the next update; use it to roll back)")"
else
  mv "$TMP/nyan-remote" "$HOME_DIR"
  PLACED=1
  VER="$(release_text "$HOME_DIR/RELEASE")"
  say "$(tr2 "入れました: ${HOME_DIR}（版 ${VER}）" "Installed: ${HOME_DIR} (version ${VER})")"
fi


# ── ③ Service (⚠️ no sudo) ────────────────────────────────────────────
# ⚠️ Without this, it stops when the shell is closed
if [ "$SVC" = systemd ]; then
  # ⚠️ `$USER` is not always set (containers, some non-login shells) and `set -u` would stop here,
  #   **after** the tree was placed, so a rerun is refused as "already exists" (found by a clean-container install / 2026-10-02)
  ME="${USER:-$(id -un)}"
  loginctl enable-linger "$ME" >/dev/null 2>&1 ||
    printf '%s\n' "$(tr2 "⚠️ linger を有効にできませんでした（端末を閉じると止まります。\`loginctl enable-linger ${ME}\`）" "⚠️ Could not enable linger (the agent stops when you close the terminal; run \`loginctl enable-linger ${ME}\`)")"
fi

# ★★ **Write the unit only when running as a service** (2026-09-21 / noticed on a real mac).
#   ⚠️⚠️ It used to sit **outside** `if [ -n "$SERVICE" ]`, so **even on mac it wrote a systemd unit**
#      (creating `~/.config/systemd/user/` along the way) = placing something unused.
#
# ★★ **Never write backquotes inside the heredoc** (same day / showed up on a real mac).
#   ⚠️⚠️ `<<UNITFILE2` is **unquoted**, so the body undergoes not only variable expansion but
#      **command substitution too**. ⇒ backquotes like `[Unit]` written in comments inside it
#      **were executed**, printing `[Unit]: command not found` 3 times.
#      ⚠️ **Not mac-specific. The same happened on Linux** (we had skimmed past the output).
#   ⚠️ It cannot be quoted (`<<'"'"'UNITFILE2'"'"'`) — `$STATE_DIR` and `$HOME_DIR` must expand.
#   ⇒ **Keep comments outside the heredoc** (the unit file itself also reads better).
#
# ⚠️⚠️ `StartLimitIntervalSec` is **a [Unit] key** (measured 2026-09-20: placed in [Service],
#    systemd drops it with "Unknown key … ignoring" = the default "5 times in 10 seconds" applies,
#    and after repeated crashes it gives up and silently stays down).
#
# ★★ **Make the location we checked and the one the agent actually uses the same value** (2026-09-21 / codex medium #2).
#   ⚠️⚠️ Without it, the installer looks at STATE_DIR while the agent uses the default (~/.nyan-remote)
#      = keys and registrations are recreated, and every registered device stops connecting.
#   ⚠️ Shell environment variables are not passed to processes started by systemctl.
if [ "$SVC" = systemd ]; then
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/$UNIT.service" <<UNITFILE2
[Unit]
Description=nyan-remote
After=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
Environment=NYAN_REMOTE_STATE_DIR=$STATE_DIR
Environment="AGENT_NODE=$AGENT_NODE_UNIT"
WorkingDirectory=$HOME_DIR
ExecStart=$HOME_DIR/scripts/agent-service.sh
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
UNITFILE2
  systemctl --user daemon-reload
  systemctl --user enable --now "$UNIT"
  say "$(tr2 "常駐させました: $UNIT.service" "Running as a background service: $UNIT.service")"
elif [ "$SVC" = launchd ]; then
  # ★★ The plist is built in Node (⚠️ never in a heredoc = the hole hit with the unit above / tests check the contents)
  # ⚠️⚠️ **Pass node's absolute path** (launchd's PATH has no Homebrew = it does not start without it)
  # ⚠️ Pass the state directory too (same reason as the unit's Environment=)
  node "$HOME_DIR/scripts/launchd.mjs" install \
    --home-dir "$HOME_DIR" --state-dir "$STATE_DIR" --node "$AGENT_NODE" ||
    die "$(tr2 "launchd に常駐させられませんでした（見てください: ${LOG_HINT}）" "Could not set up the launchd service (see: ${LOG_HINT})")"
  # ⚠️ A mac LaunchAgent runs **only while logged in** (there is no equivalent of linger)
  say "$(tr2 '⚠️ mac はログインしている間だけ動きます（画面のロックでは止まりません。ログアウトで止まります）' '⚠️ On a Mac it runs only while you are logged in (locking the screen does not stop it; logging out does)')"
else
  say "$(tr2 '常駐は飛ばしました（NYAN_REMOTE_NO_SERVICE=1）' 'Skipped the background service (NYAN_REMOTE_NO_SERVICE=1)')"
fi

# ── ④ Install the hooks (⚠️ once per machine. git pull does not install them) ──────────────
#
# ⚠️⚠️ **Wait until the agent has started once.** `install-permission-hook.mjs` reads
#    `$STATE_DIR/hook-token` (created by the agent), so right after starting the service **it is a race**
#    (hit for real with a throwaway HOME on 2026-09-20).
wait_state() {
  local i=0
  while [ ! -f "$STATE_DIR/hook-token" ]; do
    i=$((i + 1))
    [ "$i" -gt 30 ] && return 1
    sleep 1
  done
  return 0
}

# ★★ **Place `notify.sh` first** (order changed on 2026-09-21).
#
# ⚠️⚠️ `install-permission-hook.mjs` wires Stop / StopFailure / Notification **only when `~/.claude/hooks/notify.sh` exists**
#    (fail-closed).
#    ⇒ **Placing it afterwards means nothing is wired** = **no notifications at all**. Exactly the shape we hit in practice.
# ⚠️⚠️ **Installed as a copy** (`notify.sh` sends a header name, so if only one side is old every notification drops)
# ★★ Reinstall it only when it equals **one of the versions we shipped** (if modified, leave it and say so / codex round 23, high #1).
#    ⚠️ Handling when `~/.claude` is missing or it is a link also lives in one place, `install-notify.mjs`
node "$HOME_DIR/scripts/install-notify.mjs"

if [ -z "$SERVICE" ]; then
  say "$(tr2 'フックの設置は飛ばしました（agent を動かしていないため）' 'Skipped installing the hooks (the agent is not running)')"
  # ⚠️⚠️ **Ending here gives "installed but no notifications or approvals"** (2026-09-21 / a real mac).
  #    Without a service, the hooks must be installed **by yourself** after starting the agent.
  say "$(tr2 '⚠️ agent を起こしたあとに、もう一度だけこれを実行してください:' '⚠️ After starting the agent, run this once:')"
  printf '   cd %s && node scripts/install-permission-hook.mjs && node scripts/install-relay.mjs && node scripts/install-skill.mjs && node scripts/install-agy.mjs\n' "$HOME_DIR"
else
  wait_state || die "$(tr2 "agent が起動していません（見てください: ${LOG_HINT}）" "The agent did not start (see: ${LOG_HINT})")"
  node "$HOME_DIR/scripts/install-permission-hook.mjs"
  node "$HOME_DIR/scripts/install-relay.mjs"
fi
# ★ The /nyan-team skill (docs/TEAM.md §5): needs no agent; only our marked copy is ever replaced
node "$HOME_DIR/scripts/install-skill.mjs"
# ★ agy (Antigravity CLI) status line relay (docs/AGY.md): does nothing when agy is not installed
node "$HOME_DIR/scripts/install-agy.mjs"

# ── Cleanup: keep **only the most recent** update backup (2026-09-23 / user decision) ─────────
# ⚠️ Each update used to add another `.old-<timestamp>`, and **the only way to remove them was by hand** (they piled up in the user's home).
# ★ Reaching here = the update went all the way through. ⇒ Keep only this run's backup (`$OLD`) and remove **older backups**.
#   ⚠️ If it fails midway it never gets here = all backups stay (never reduce the ways back).
# ⚠️⚠️ Remove only things "shaped `$HOME_DIR.old-YYYYMMDD-HHMMSS`" that "look like an installed nyan-remote tree"
#    (`agent/src/index.ts` and `RELEASE` exist, no `.git`). ⚠️ If the state directory is inside one, **leave it** (never create something irrecoverable).
if [ -n "$UPDATING" ]; then
  # ⚠️⚠️ **Compare real paths** (codex round 16, high #1). ⚠️ If any real path is unknown, **remove nothing**.
  if SP="$(phys "$STATE_DIR")" && HP="$(phys "$HOME_DIR")" && OP="$(phys "$OLD")"; then
    for d in "$HOME_DIR".old-*; do
      [ -d "$d" ] || continue
      # ★ A linked backup is stopped below by "is its real path the current tree or this run's backup" (`rm -rf` removes only the link itself)
      # ⚠️⚠️ Exactly the name this script gives (`.old-YYYYMMDD-HHMMSS`), an installed tree (RELEASE + agent), never a git
      #    checkout (2026-12-08 security review: "starts with a digit" also matched `<tree>.old-2026-my-fork` with work in it).
      #    Same rule as `uninstall.mjs`.
      case "$d" in "$HOME_DIR".old-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]) ;; *) continue ;; esac
      [ -f "$d/agent/src/index.ts" ] || continue
      [ -f "$d/RELEASE" ] || continue
      [ -e "$d/.git" ] && continue
      DP="$(phys "$d")" || continue
      # ★ Never remove the current tree or this run's backup itself (even under another name)
      [ "$DP" = "$HP" ] && continue
      [ "$DP" = "$OP" ] && continue
      # ⚠️⚠️ If the state directory is inside it, leave it (never create something irrecoverable)
      case "$SP/" in "$DP"/*) continue ;; esac
      rm -rf -- "$d" && say "$(tr2 "古い退避を消しました: ${d}" "Removed an old backup: ${d}")"
    done
  else
    say "$(tr2 '⚠️ パスの実体を確かめられなかったので、古い退避は消しませんでした' '⚠️ Could not resolve the real paths, so old backups were not removed')"
  fi
fi

# ── ⑤ Register one phone (⚠️ no QR here) ──────────────────────
# ★★ **Do not show a QR at the end of the install** (2026-09-23 / user decision).
#   ⚠️ Every update showed a QR (and on mac an image window) = a nuisance every time for people already registered,
#      and the issued one-time token stayed **alive for 5 minutes**.
#   ⇒ Only print instructions. People who want to register type `npm run pair` themselves (it exits once scanned).
printf '\n%s\n\n' "$(tr2 '✅ 入りました。' '✅ Installed.')"
# ★ Our hosted relay (the default) needs no account (2026-09-27; no paid plan from 2026-12-06, 3 machines per phone) ⇒ say so, after pairing
# ★ 2026-09-24: point to `nyan`, which works from anywhere (`scripts/lib/cli.mjs`; from a new shell).
#   ⚠️ For machines where `nyan` could not be placed (another tool uses the name), also list the form with the path
if [ -z "$SERVICE" ]; then
  printf '%s\n' "$(tr2 '★ スマホを登録するには、agent を起こしてから（新しいシェルで）: nyan pair' '★ To register a phone, start the agent, then (in a new shell): nyan pair')"
else
  printf '%s\n' "$(tr2 '★ スマホを登録するには（新しいシェルで）: nyan pair' '★ To register a phone (in a new shell): nyan pair')"
fi
printf '%s\n' "$(tr2 '   （アカウントは要りません）' '   (No account needed)')"
printf '%s\n' "$(tr2 "   （nyan が使えないときは: cd ${HOME_DIR} && npm run pair）" "   (if nyan is not available: cd ${HOME_DIR} && npm run pair)")"
printf '%s\n' "$(tr2 '★ 更新は: nyan update ／ 様子は: nyan status' '★ To update: nyan update / status: nyan status')"
# ⚠️ mac uses zsh (`install-relay.mjs` also detects zsh and writes `.zshrc`), so
#    saying `exec bash` would be **an instruction that cannot run** ⇒ print the shell in use.
SH_NAME="$(basename "${SHELL:-sh}")"
printf '\n%s\n' "$(tr2 "⚠️ 打鍵の経路は**新しいシェル**から有効になります（exec ${SH_NAME}）。" "⚠️ Typing from the phone works from a **new shell** (exec ${SH_NAME}).")"

# ★ Without a service, print how to start it (⚠️ otherwise it becomes "installed but nothing happens")
if [ -z "$SERVICE" ]; then
  printf '\n%s\n' "$(tr2 '⚠️ 常駐させていないので、agent は自分で起動してください:' '⚠️ No background service was set up, so start the agent yourself:')"
  printf '   cd %s && npm start\n' "$HOME_DIR"
  printf '%s\n' "$(tr2 '   （止めるのは Ctrl-C。⚠️ 閉じると通知も承認も止まります）' '   (Stop it with Ctrl-C. ⚠️ Closing it stops notifications and approvals)')"
fi

# ★ From the second machine on, **nothing extra is needed** (changed to 1:1 on 2026-09-21).
#   ⚠️⚠️ This used to say "copy vapid.json from the first machine".
#      Now the phone holds **a separate subscription per machine**, so the keys need not match
#      (one subscription per Service Worker registration (scope) / HANDOFF 5.0-bt).

}

# ⚠️ Keep this the last line (see the top: nothing runs until the whole file has arrived)
main "$@"
