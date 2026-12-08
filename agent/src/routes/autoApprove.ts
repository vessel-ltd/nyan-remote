// The endpoint that toggles auto-approve mode (`POST /sessions/:id/auto-approve`).
//
// ★ Why a dedicated endpoint: for the same reason as the `/command` table, it is **an endpoint that can fire only this operation**.
//   ⚠️ Authentication goes through the single place in index.ts (`auth.ts`). Do not look at identity here (discipline 3).
//   ⚠️ Being POST, it rides the existing Origin check (CSRF). **Never register it as GET**
//      (merely getting someone to follow a link would put another person's session on auto-approve).
//
// ⚠️⚠️ **Confirmation is the UI's responsibility** (the agent cannot confirm). This operation creates a state that
//   passes even arbitrary `Bash` commands, so the wording lives in one place: `web/src/ui/commands.ts`.

import { notificationText, type AutoApproveResult, type PushPayload } from '../../../shared/types.ts'
import { AUTO_APPROVE_DEFAULT, type AutoApproveEntry, autoApproveChanges, setAutoApprove, toAutoApproveDuration } from '../autoApprove.ts'
import { broadcast } from '../events.ts'
import { withPendingPerms } from '../permission.ts'
import { sendToAll } from '../push.ts'
import { threadUrl } from '../pushUrl.ts'
import { actorOf, requestStillAuthorized } from '../auth.ts'
import { HttpError, readJsonBody, type Ctx } from '../router.ts'
import { t } from '../../../shared/i18n.ts'
import { machineName } from '../machine.ts'
import { isCodexSessionId, shortSessionId } from '../codex/ids.ts'
import { config } from '../config.ts'
import { discoverConfigDirs } from '../claude/configDirs.ts'
import { liveClaudeProcess } from '../claude/sessionIndex.ts'
import { AGY_PREFIX, conversationOf } from '../agy/sessions.ts'
import { defaultAgyKeysDeps, findAgyTarget, type AgyKeysDeps, type AgyTargetFailure } from '../agy/keys.ts'
import { setAgyGrantOwner } from '../agy/grants.ts'

/**
 * ★ Why "on" is refused for an agy conversation (2026-11-20 / docs/AGY.md §10): auto-approve types `1` into the agy, so
 * it needs the same way in as a phone answer (the relay, the lock, one agy on the conversation). "Off" is never refused.
 */
const AGY_AUTO_REFUSAL: Record<AgyTargetFailure, () => string> = {
  'not-open': () => t('この agy の会話は、いま開かれていません。', 'This agy conversation is not open right now.'),
  shared: () =>
    t('この会話は2つの agy で開かれています。スマホからは自動承認をオンにできません。', 'This conversation is open in two agys. Auto-approve cannot be turned on from the phone.'),
  'no-relay': () =>
    t(
      'この agy は nyan-team を通さずに起動しています。新しいターミナルで agy を起こし直すと、自動承認を使えます。',
      'This agy was not started through nyan-team. Start agy again in a new terminal to use auto-approve.',
    ),
  broken: () => t('この agy への入口が壊れています。agy を起こし直してください。', 'The way into this agy is broken. Start agy again.'),
  unverified: () => t('この agy を確かめられませんでした。少し待ってからもう一度押してください。', 'Could not verify this agy. Wait a moment and press it again.'),
}

/** ★ Finds the running Claude process of a session (replaceable in tests: the route tests load no config) */
type ClaudeProcLookup = (sessionId: string) => Promise<{ pid: number; procStart: string } | undefined>
const defaultClaudeProcLookup: ClaudeProcLookup = async (id) => liveClaudeProcess(await discoverConfigDirs(config().configDirs), id)
let claudeProcLookup = defaultClaudeProcLookup
export function setClaudeProcLookupForTest(f?: ClaudeProcLookup): void {
  claudeProcLookup = f ?? defaultClaudeProcLookup
}

interface Body {
  on?: unknown
  /** ★ The duration's name (`'3h'` / `'24h'`). ⚠️ No length is accepted (the agent's table owns it) */
  duration?: unknown
  /** ★ agy: the phone showed agy's own confirmation (an older PWA showed Claude's for an agy row) */
  agy?: unknown
}

export async function sessionAutoApprove(ctx: Ctx, agyDeps: () => AgyKeysDeps = defaultAgyKeysDeps): Promise<AutoApproveResult> {
  const sessionId = ctx.params['id']
  if (!sessionId) throw new HttpError(400, t('session id が必要です', 'A session id is required.'))
  const body = await readJsonBody<Body>(ctx.req)
  // ⚠️⚠️ **Never silently interpret non-booleans** (turning `'false'` or `0` into "on" does
  //    the opposite of what the user meant. This is the only entry that can fall toward the dangerous side)
  if (body.on !== true && body.on !== false) {
    throw new HttpError(400, t('on は true か false です', '`on` must be true or false.'))
  }
  // ★★ The duration is received by **name**. If absent, 3 hours as before (old UI).
  //   ⚠️⚠️ **Unknown names are refused** (no default fallback: silently turning `'72h'` into 3 hours leaves the UI saying 72 hours)
  let duration = AUTO_APPROVE_DEFAULT
  if (body.duration !== undefined) {
    const d = toAutoApproveDuration(body.duration)
    if (!d) throw new HttpError(400, t('期限は 3h か 24h です', '`duration` must be 3h or 24h.'))
    duration = d
  }
  // ★ agy: "on" only for a conversation the phone could answer (`AGY_AUTO_REFUSAL`)
  let installed: (() => void) | undefined
  if (body.on && sessionId.startsWith(AGY_PREFIX)) {
    // ⚠️ A PWA from before agy support takes an agy row for Claude's and confirms with Claude's words (codex review)
    if (body.agy !== true) {
      throw new HttpError(409, t('アプリを更新してから、もう一度オンにしてください（agy の自動承認には新しい版が要ります）。', 'Update the app, then turn it on again (agy auto-approve needs the new version).'))
    }
    const ticket = autoApproveChanges(sessionId)
    const conv = conversationOf(sessionId)
    const target = conv === undefined ? 'not-open' : await findAgyTarget(conv, agyDeps())
    if (typeof target === 'string') throw new HttpError(409, AGY_AUTO_REFUSAL[target]())
    // ⚠️ Another toggle came while the agy was looked up (an "off" from another phone): this older "on" must not undo it
    if (autoApproveChanges(sessionId) !== ticket) {
      throw new HttpError(409, t('自動承認の状態が変わりました。画面を確かめてから、もう一度押してください。', 'Auto-approve changed meanwhile. Check the screen and press it again.'))
    }
    // ★ The consent is for this agy process (`grants.ts`), bound the moment the grant takes effect
    installed = () => setAgyGrantOwner(target.conversationId, { pid: target.pid, startedAt: target.pane.startedAt })
  }
  // ★★ A Claude session: bound to its running process (round 1 of the 2026-12-08 review): a resumed session, or one whose
  //    SessionEnd never arrived, does not inherit it. ⚠️⚠️ Not found ⇒ refused (round 2: an unbound grant would pass for
  //    whatever process takes the session id later; `shouldAutoApprove` passes no Claude grant without one)
  let proc: { pid: number; procStart: string } | undefined
  if (body.on && !sessionId.startsWith(AGY_PREFIX) && !isCodexSessionId(sessionId)) {
    const ticket = autoApproveChanges(sessionId)
    proc = await claudeProcLookup(sessionId)
    if (!proc) {
      throw new HttpError(409, t('このセッションの Claude が動いているのを確かめられませんでした。少し待ってから、もう一度押してください。', 'Could not find this session’s Claude running. Wait a moment and press it again.'))
    }
    // ⚠️ Another toggle came while the process was looked up: this older "on" must not undo it
    if (autoApproveChanges(sessionId) !== ticket) {
      throw new HttpError(409, t('自動承認の状態が変わりました。画面を確かめてから、もう一度押してください。', 'Auto-approve changed meanwhile. Check the screen and press it again.'))
    }
  }
  // ★ Who asked goes to the journal (a toggle that lets any command run must be traceable to a phone)
  // ★ The phone is kept on the entry: revoking it turns this off (2026-12-08 security review)
  const device = ctx.identity.via === 'device' ? ctx.identity.deviceId : undefined
  const res = await setAutoApprove(sessionId, body.on, Date.now(), duration, actorOf(ctx.identity), installed, device, () => requestStillAuthorized(ctx.req), proc)
  // ★ The list's marker (`SessionSummary.autoApprove`) changes, so announce it
  broadcast({ type: 'sessions-changed', at: new Date().toISOString() })
  if (!res.ok) return { ok: false, reason: res.reason, saved: res.saved }
  return { ok: true, ...(res.entry ? { until: res.entry.until } : {}), saved: true }
}

/**
 * ★★ Announce that it turned off automatically at expiry (just one notification).
 *
 * ⚠️ Why: if you forget it is on, you leave it thinking "it's still auto-passing".
 *    **Approvals stop the moment it expires**, so that is worth announcing.
 * ⚠️⚠️ Conversely, **do not send one per auto-passed approval** (iPhone ignores tag replacement, so they
 *    just pile up / CLAUDE.md §2).
 * ⚠️ Only identifiers and fixed vocabulary are included (§6.2). ⚠️ Always include `at`
 *    (adding `pendingPerms` to a payload without it breaks ordering in the sw).
 */
export const AUTO_APPROVE_OFF_LABEL = '自動承認 終了'

export function autoApproveOffPayload(entry: AutoApproveEntry, machine = machineName()): PushPayload {
  const text = notificationText({
    title: '',
    titleSource: 'fallback',
    sessionId: entry.id,
    project: '—',
    machine,
    account: '',
    label: AUTO_APPROVE_OFF_LABEL,
  })
  return {
    title: text.title,
    body: text.body,
    // ★ One slot per session (if the same session expires twice, replacing is fine)
    tag: `auto-approve:${machine}:${entry.id}`,
    url: threadUrl(entry.id),
    event: 'AutoApproveExpired',
    at: entry.until,
  }
}

export async function notifyAutoApproveExpired(entry: AutoApproveEntry): Promise<void> {
  try {
    const res = await sendToAll(withPendingPerms(autoApproveOffPayload(entry)))
    console.log(t(`[auto] 期限切れを通知 push=${res.sent} session=${shortSessionId(entry.id)}`, `[auto] Notified expiry push=${res.sent} session=${shortSessionId(entry.id)}`))
  } catch (err) {
    console.warn(t('[auto] 期限切れの通知に失敗: ', '[auto] Failed to notify expiry: ') + (err instanceof Error ? err.message : String(err)))
  }
}
