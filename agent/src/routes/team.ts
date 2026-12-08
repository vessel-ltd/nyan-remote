// ★★ The team routes (`nyan team …` / docs/TEAM.md §3–§4). Served **only on the team socket** (`teamSocket.ts`):
//    never on 127.0.0.1:7777, never through the relay. ⚠️ Who may call: whoever can open the socket = this OS user.
//
// Every route that acts for a leader takes `leader` (its Claude session id) and `pid` (the Claude process the CLI runs
// under) and checks them against the team's instance (`teamLedBy`) on every call.
// ★ A Codex lead (2026-11-27 / docs/TEAM.md §10) sends `codexThread` (its `CODEX_THREAD_ID`) and `codexHome` instead:
//   the agent makes the row id from them and the thread must be one its daemon lists.
// ★ An agy lead (2026-11-29 / docs/TEAM.md §10.7) calls from **inside its sandbox**, through the agy socket
//   (`teamSocket.ts`): it sends `agyConversation` (its `ANTIGRAVITY_CONVERSATION_ID`) and `agyProof`, a code the agent
//   wrote just before into that conversation's own folder (`teamAgyProof`) — only that conversation's sandbox (or
//   something already outside every sandbox) can read it. Its `create` alone runs outside the sandbox, approved by the
//   user in agy, on this socket with `agyConversation` and `pid` (the agy process the CLI runs under).

import { usageLimitFor } from '../usageLimits.ts'
import { createHash, randomBytes } from 'node:crypto'
import { t } from '../../../shared/i18n.ts'
import { commandLikeMessage, looksLikeCommand, MAX_SEND_BYTES, type LogEntry, type PermissionRequest, type SessionSummary, type ToolUsage } from '../../../shared/types.ts'
import { config } from '../config.ts'
import { discoverConfigDirs } from '../claude/configDirs.ts'
import { findTarget, sendToSession } from '../claude/inbox.ts'
import { aliveProcStartFreshSync, sameProcStart } from '../claude/sessionIndex.ts'
import { isCodexSessionId, shortSessionId } from '../codex/ids.ts'
import { codexSessionPrefix } from '../codex/daemon.ts'
import { isQuiet, originOf, pendingWithMeta } from '../permission.ts'
import { sweepResolved } from '../permissionSweep.ts'
import { HttpError, readJsonBody, type Ctx } from '../router.ts'
import {
  allTeams,
  approvalsActive,
  createTeam,
  findMember,
  membershipOf,
  removeMember,
  teamActor,
  teamById,
  leaderLive,
  teamLedBy,
  teamLeadBySession,
  teamView,
  findRemote,
  leaderShort,
  peerLed,
  type CreateFailure,
  type RemoteMember,
  type Team,
  type TeamMember,
} from '../team.ts'
import { BOOT_ID, peerGrant, peerRequest, type PeerRequest } from '../teamPeer.ts'
import { remotePeers, removeRemote, wordsTaken } from '../teamPeerFlow.ts'
import { fromPeerPC, oneLineData, TEAM_FRAME_CLOSE, TEAM_FRAME_MARK, TEAM_SENDER, agyInstructionSent, sendTag, agyStateNow, asMemberData, cardText, endTeam, soleProcessSync, indexStatusNow, leaderMay, leaderSessionNow, liveMember, memberUnique, ownsCard, revealed, cardRef, teamDeps, tellLeader } from '../teamHooks.ts'
import { agyDelivery, agyDeliveryMessage } from '../agy/cards.ts'
import { AGY_DELIVERY_WAIT_MS, settledWithin } from './permission.ts'
import { answerPermission, type AnswerBody } from './permission.ts'
import { codexMessage } from './message.ts'
import { codexLabelShared, codexLists, codexLog, codexRowsNow, codexSend, codexStatusKnown } from '../codex/run.ts'
import { AGY_PREFIX, agyDir, agyHome, conversationOf, isAgyProcess, readAgyPidFile, transcriptPathOf } from '../agy/sessions.ts'
import { AGY_SEND_REFUSAL, defaultAgyKeysDeps, findAgyTarget, looksLikeAgyShortcut, sendToAgy } from '../agy/keys.ts'
import { agyEntries } from '../agy/log.ts'
import { lastTurnStart } from '../agy/pending.ts'
import type { TeamTool } from '../team.ts'
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { sessions } from './sessions.ts'
import { readLogSlice, toTeamEntries } from '../claude/log.ts'
import { usage } from './usage.ts'
import { broadcast } from '../events.ts'

const WEEK_MINUTES = 7 * 24 * 60
/** `team read`: how many pages (100 entries each) it goes back at most before saying the read is incomplete */
const READ_PAGES_MAX = 200

interface LeaderBody {
  leader?: unknown
  pid?: unknown
  /** ★ A Codex lead: its thread id (`CODEX_THREAD_ID`) and its home (`CODEX_HOME`, absent = `~/.codex`) */
  codexThread?: unknown
  codexHome?: unknown
  /** ★ An agy lead: its conversation id (`ANTIGRAVITY_CONVERSATION_ID`); `pid` is then its agy process */
  agyConversation?: unknown
  /** ★ An agy lead inside its sandbox: the code `teamAgyProof` wrote for its conversation */
  agyProof?: unknown
}

/** Who calls: a Claude session (and the process the CLI runs under) or a Codex row */
type Caller =
  | { tool: 'claude' | 'agy'; sessionId: string; pid: number; proven?: undefined }
  | { tool: 'codex'; sessionId: string; pid?: undefined; proven?: undefined }
  /** ★ An agy lead calling from its sandbox: its conversation proven, and the one agy that held it when the code was made */
  | { tool: 'agy'; sessionId: string; pid: number; proven: true }

/** ⚠️ Matched to tell the agy sandboxes' socket (`teamSocket.ts` sets it on every request there) */
export const AGY_SOCKET_LOGIN = 'agy-team-socket'

/** ★ Whether the request came through the agy sandboxes' socket */
function viaAgySocket(ctx: Ctx): boolean {
  return ctx.identity.login === AGY_SOCKET_LOGIN
}

// ─── An agy sandbox proves its conversation (2026-11-29 / docs/TEAM.md §10.7) ──────────────────────────────────────
//
// ★ Measured (agy 1.5.19): inside a sandbox, of agy's `brain/` only that conversation's own folder is visible. ⇒ The
//   agent writes a random code into `brain/<conversation>/` and the CLI reads it back: only that conversation's sandbox
//   (or a process outside every sandbox — the same user, accepted / §6) can. ⚠️ Every agy sandbox can reach the agy
//   socket, so no route there trusts a conversation id without this.

/** How long a code may be used (one `nyan team` run, a few requests) */
export const AGY_PROOF_TTL_MS = 60_000
const PROOF_PREFIX = '.nyan-team-proof-'
/** Per conversation (codex review ③ r2: a global cap let one sandbox evict another lead's live code) */
const MAX_PROOFS_PER_CONV = 8
/** How long a code stays valid once used (the rest of that one CLI run) */
const USED_PROOF_MS = 15_000
/** Used codes kept per conversation at most (the oldest goes: only that conversation's own sandbox can use its codes) */
const MAX_USED_PER_CONV = 32
/** ★ Each code is bound to the one agy that held the conversation when it was written (its pid and start time) */
const proofs = new Map<string, { conv: string; file: string; until: number; pid: number; procStart: string; used?: true }>()

function dropProof(code: string): void {
  const p = proofs.get(code)
  if (!p) return
  proofs.delete(code)
  try {
    unlinkSync(p.file)
  } catch {
    // gone already
  }
}

/** The conversation's own folder (`brain/<conversation>`): a real folder of ours, never through a link; else undefined */
function brainDirOf(conv: string, home = homedir()): string | undefined {
  const uid = process.getuid?.()
  const root = agyHome(home)
  const parts = [join(home, '.gemini'), root, join(root, 'brain'), join(root, 'brain', conv)]
  try {
    for (const p of parts) {
      const st = lstatSync(p)
      if (st.isSymbolicLink() || !st.isDirectory() || (uid !== undefined && st.uid !== uid)) return undefined
    }
  } catch {
    return undefined
  }
  return parts[3]
}

/** ★ `POST /team/agy-proof` (the agy socket only): write a code into the conversation's own folder, say where */
export async function teamAgyProof(ctx: Ctx): Promise<unknown> {
  if (!viaAgySocket(ctx)) throw new HttpError(404, 'not found')
  const body = await readJsonBody<LeaderBody>(ctx.req)
  const conv = str(body.agyConversation)
  if (conv === undefined || !THREAD_ID.test(conv)) throw new HttpError(400, t('agy の会話が分かりません', 'The agy conversation is unknown.'))
  const dir = brainDirOf(conv)
  if (!dir) throw new HttpError(409, t('この agy の会話のフォルダを確かめられません', 'Cannot verify this agy conversation’s folder.'))
  const now = Date.now()
  for (const [code, p] of proofs) if (p.until <= now) dropProof(code)
  // ⚠️ Any agy sandbox may ask, for any conversation id it knows (codex review ③ r3): a code with time left is handed
  //    out again rather than replaced, so asking can never take a live code away from its conversation
  // ⚠️⚠️ Exactly one agy holds the conversation now (codex review ③ r4: a second agy opening it could read the same
  //    folder and act as the lead): the code is bound to that agy, and the lead check uses it
  const at = await proofTarget(conv)
  const procStart = at === undefined || typeof at === 'string' ? undefined : aliveProcStartFreshSync(at.pid)
  if (at === 'shared') {
    throw new HttpError(409, t('この会話を開いている agy が1つに決まりません（同じ会話を2つの agy で開いていませんか）', 'Cannot tell the one agy that has this conversation open (is it open in two agys?).'))
  }
  if (at === undefined || typeof at === 'string' || typeof procStart !== 'string') {
    throw new HttpError(
      409,
      t(
        'この agy のセッションを確かめられません（nyan update のあとに開いた agy で、その会話を1つの agy だけが開いているときにリーダーになれます。開いたばかりなら何か1つ送ってから）',
        'Cannot verify this agy session (an agy opened after nyan update, with the conversation open in that one agy only, can lead; if it was just opened, send it anything once first).',
      ),
    )
  }
  const live = [...proofs.values()].filter((p) => p.conv === conv && p.pid === at.pid && sameProcStart(p.procStart, procStart))
  // ★ Handed out again only while unused and still on disk (a used code's file is gone: see `provenConversation`)
  const fresh = live.find((p) => !p.used && p.until - now >= AGY_PROOF_TTL_MS / 2 && existsSync(p.file))
  if (fresh) return { file: fresh.file }
  // (codes already used were read once and are gone from disk: only the ones still waiting count / codex review ③ r5)
  for (const [c, p] of [...proofs].filter(([, x]) => x.conv === conv && x.used).slice(0, -MAX_USED_PER_CONV)) if (p) dropProof(c)
  if (live.filter((p) => !p.used).length >= MAX_PROOFS_PER_CONV) throw new HttpError(429, t('少し待ってからもう一度', 'Try again in a moment.'))
  // ★ Leftovers of an earlier run of the agent in this folder (codes nobody can use any more)
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(PROOF_PREFIX)) continue
      const f = join(dir, name)
      if ([...proofs.values()].some((p) => p.file === f)) continue
      if (lstatSync(f).mtimeMs < now - AGY_PROOF_TTL_MS) unlinkSync(f)
    }
  } catch {
    // best effort
  }
  const code = randomBytes(24).toString('base64url')
  const file = join(dir, `${PROOF_PREFIX}${randomBytes(6).toString('hex')}`)
  try {
    writeFileSync(file, code, { flag: 'wx', mode: 0o600 })
  } catch {
    throw new HttpError(409, t('この agy の会話のフォルダに書けません', 'Cannot write into this agy conversation’s folder.'))
  }
  proofs.set(code, { conv, file, until: now + AGY_PROOF_TTL_MS, pid: at.pid, procStart })
  setTimeout(() => dropProof(code), AGY_PROOF_TTL_MS).unref()
  return { file }
}

/** The conversation a code proves now, and the agy it was bound to (a fresh code for that very conversation) */
function provenConversation(o: LeaderBody): { conv: string; pid: number } | undefined {
  const code = str(o.agyProof)
  const conv = str(o.agyConversation)
  const p = code === undefined ? undefined : proofs.get(code)
  if (!p || conv === undefined || p.conv !== conv || p.until <= Date.now()) return undefined
  // ⚠️ Still that one agy's: no other live agy shows the conversation now (codex review ③ r5: a second agy opened on it
  //    between the code's issue and its use could have read it)
  if (!soleAgyOn(conv, p.pid)) {
    dropProof(code!)
    return undefined
  }
  // ⚠️ Read once: its file goes at first use (agy review ③ r4: a second agy opening the conversation could read it
  //    from the folder for the rest of the minute). The code stays valid for the rest of this one `nyan team` run.
  if (!p.used) {
    p.used = true
    // ★ A used code lives a little longer only (one `nyan team` run), so a loop of them stays small (agy review ③ r5)
    p.until = Math.min(p.until, Date.now() + USED_PROOF_MS)
    try {
      unlinkSync(p.file)
    } catch {
      // gone already
    }
  }
  return { conv, pid: p.pid }
}

/** ★ No live agy but `pid` has its own state file naming the conversation (read synchronously, from the agy folder) */
function realSoleAgyOn(conv: string, pid: number): boolean {
  try {
    for (const name of readdirSync(agyDir())) {
      const m = /^pid-(\d+)\.json$/.exec(name)
      if (!m || Number(m[1]) === pid) continue
      const other = Number(m[1])
      // (an agy process: a pid reused by something else after an agy exited is not one / agy review ③ r5)
      if (readAgyPidFile(agyDir(), other)?.state.conversationId === conv && aliveProcStartFreshSync(other) !== null && isAgyProcess(other)) return false
    }
    return true
  } catch {
    return false
  }
}
let soleAgyOn = realSoleAgyOn
export function setSoleAgyForTest(f: ((conv: string, pid: number) => boolean) | undefined): void {
  soleAgyOn = f ?? realSoleAgyOn
}

/** The one agy holding a conversation (tests replace it: there is no agy in a test) */
let proofTarget = (conv: string): Promise<{ pid: number } | string | undefined> => findAgyTarget(conv, defaultAgyKeysDeps())
export function setAgyProofTargetForTest(f: ((conv: string) => Promise<{ pid: number } | string | undefined>) | undefined): void {
  proofTarget = f ?? ((conv) => findAgyTarget(conv, defaultAgyKeysDeps()))
}

/** (tests) forget every code */
export function resetAgyProofsForTest(): void {
  for (const code of [...proofs.keys()]) dropProof(code)
}

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * ★ Whether a Claude profile has nyan's turn-end hook (`notify.sh` on `Stop`): without it a member's turn ends are never
 *   heard, neither by the leader nor the phone (a profile made after `nyan update` / codex review r10). A warning only:
 *   unreadable ⇒ false (the lead is told to check).
 */
export function hasTurnEndHook(configDir: string, home = homedir()): boolean {
  const script = join(home, '.claude', 'hooks', 'notify.sh')
  // ★ Only the forms the installer writes (`install-permission-hook.mjs` NOTIFY_COMMAND / its path, bare or quoted): a
  //   moved profile's stale path also names notify.sh but runs nothing (codex review r12)
  const ours = new Set(['"$HOME/.claude/hooks/notify.sh"', script, `'${script.replaceAll("'", "'\\''")}'`])
  try {
    // ⚠️ The script must be a regular, runnable file (a stale entry reports nothing / codex review r11)
    if (!statSync(script).isFile()) return false
    accessSync(script, constants.X_OK)
    const o = JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')) as { hooks?: Record<string, unknown> }
    // ★ Both turn ends: a finished turn (`Stop`) and a stop on an error or the plan limit (`StopFailure` / codex review r13)
    return ['Stop', 'StopFailure'].every((ev) => {
      const list = o.hooks?.[ev]
      return (
        Array.isArray(list) &&
        list.some((e) => {
          const hooks = e && typeof e === 'object' ? (e as { hooks?: unknown }).hooks : undefined
          return Array.isArray(hooks) && hooks.some((h) => !!h && typeof h === 'object' && (h as { type?: unknown }).type === 'command' && ours.has(String((h as { command?: unknown }).command)))
        })
      )
    })
  } catch {
    return false
  }
}

/** The same profile directory, however it was written (`configDirs` may end in `/` / codex review) */
function sameDir(a: string, b: string | undefined): boolean {
  return b !== undefined && resolve(a) === resolve(b)
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

function leaderOf(o: LeaderBody, ctx: Ctx): Caller {
  // ★ Through the agy sandboxes' socket: only an agy conversation proven just now (no other identity is taken there)
  if (viaAgySocket(ctx)) {
    const proven = provenConversation(o)
    if (proven === undefined) throw new HttpError(403, t('この agy の会話を確かめられません（nyan team をもう一度実行してください）', 'Cannot verify this agy conversation (run nyan team again).'))
    return { tool: 'agy', sessionId: AGY_PREFIX + proven.conv, pid: proven.pid, proven: true }
  }
  const thread = str(o.codexThread)
  if (thread !== undefined) {
    // ⚠️ Only the shape Codex gives (it becomes part of a row id we look up, never a path or a prefix)
    if (!THREAD_ID.test(thread)) throw new HttpError(400, t('Codex のスレッドが分かりません', 'The Codex thread is unknown.'))
    const home = str(o.codexHome)
    if (home !== undefined && !isAbsolute(home)) throw new HttpError(400, t('CODEX_HOME が絶対パスではありません', 'CODEX_HOME is not an absolute path.'))
    // ★ The same row id the daemon's line gives that thread (`codexHomes`: the resolved home path)
    return { tool: 'codex', sessionId: codexSessionPrefix(resolve(home ?? join(homedir(), '.codex'))) + thread }
  }
  const pid = typeof o.pid === 'number' ? o.pid : Number(o.pid)
  const conv = str(o.agyConversation)
  if (conv !== undefined) {
    // ⚠️ Only the shape agy gives (it becomes a row id we look up)
    if (!THREAD_ID.test(conv) || !Number.isInteger(pid) || pid <= 0) throw new HttpError(400, t('agy の会話が分かりません', 'The agy conversation is unknown.'))
    return { tool: 'agy', sessionId: AGY_PREFIX + conv, pid }
  }
  const sessionId = str(o.leader)
  if (!sessionId || !Number.isInteger(pid) || pid <= 0) {
    throw new HttpError(400, t('リーダーのセッションが分かりません（Claude Code の中から実行してください）', 'The leader session is unknown (run this inside Claude Code).'))
  }
  // ⚠️ A Codex or agy row id is never accepted as a Claude leader (they name their thread or conversation instead)
  if (isCodexSessionId(sessionId) || sessionId.startsWith(AGY_PREFIX)) throw new HttpError(400, t('リーダーのセッションが分かりません', 'The leader session is unknown.'))
  return { tool: 'claude', sessionId, pid }
}

function fromQuery(ctx: Ctx): LeaderBody {
  const p = (k: string): string | undefined => ctx.url.searchParams.get(k) ?? undefined
  return { leader: p('leader'), pid: p('pid'), codexThread: p('codexThread'), codexHome: p('codexHome'), agyConversation: p('agyConversation'), agyProof: p('agyProof') }
}

/** ★ A Codex lead's thread is listed by its daemon now (the only proof of its life) */
function codexLeadListed(sessionId: string): boolean {
  return codexRowsNow().some((r) => r.sessionId === sessionId)
}

/** The team this caller leads, or a 404/409 that says what to do */
function ledTeam(o: LeaderBody, ctx: Ctx): Team {
  const caller = leaderOf(o, ctx)
  const { sessionId } = caller
  // ★ A proven agy conversation acts as the agy its code was bound to: the team's own agy only (`teamLedBy`)
  const pid = caller.pid
  const r = teamLedBy(sessionId, pid, teamDeps())
  if (r.ok) return r.team
  if (r.reason === 'leader-gone' && r.ended) endTeam(r.ended, 'leader process gone')
  if (r.reason === 'not-this-leader') {
    throw new HttpError(409, t('このチームは同じセッションの別のプロセスが作ったものです', 'This team was made by another process of the same session.'))
  }
  throw new HttpError(404, t('このセッションが率いるチームはありません（/nyan-team で作ります）', 'This session leads no team (make one with /nyan-team).'))
}

/** ★ A member on another PC named by the leader (`m3`), if that is what the name is (docs/TEAM.md §12) */
function remoteOf(team: Team, ref: unknown): RemoteMember | undefined {
  const name = str(ref)
  return name ? findRemote(team, name) : undefined
}

/**
 * ★ Ask the PC hosting a member to act on it (docs/TEAM.md §12): its answer is passed back as is; a refusal keeps its
 *   status and words; a PC that cannot be reached is a 503 that names it.
 */
async function forwardToPeer(team: Team, member: RemoteMember, r: PeerRequest): Promise<unknown> {
  // ⚠️ The lead is still on the team's session right now (a `/clear` keeps the pid; the other PC cannot see that / agy)
  if (!leaderSessionNow(team)) throw new HttpError(409, REFUSAL_TEXT['no-team']!())
  const g = peerGrant(member.peer)
  if (!g) throw new HttpError(409, t(`${member.machine} との連携は終わっています`, `The link with ${member.machine} has ended.`))
  let res: Awaited<ReturnType<typeof peerRequest>>
  try {
    res = await peerRequest(g, { ...r, body: { ...(r.body ?? {}), team: team.id, boot: BOOT_ID } })
  } catch (err) {
    // ⚠️ No answer is not "not done": the other PC may still carry it out (its requests wait their turn there / codex)
    throw new HttpError(
      504,
      t(
        `${member.machine} から答えがありません（${err instanceof Error ? err.message : String(err)}）。向こうでは実行されたかもしれません。nyan team status / pending で確かめてから、やり直すか決めてください`,
        `No answer from ${member.machine} (${err instanceof Error ? err.message : String(err)}). It may still have been carried out there: check with nyan team status / pending before trying again.`,
      ),
    )
  }
  if (res.status === 200) return res.body
  const said = typeof res.body === 'object' && res.body !== null ? (res.body as { error?: unknown }).error : undefined
  // ⚠️ The other PC's words, one marked line (the CLI prints them outside any fence / round 1)
  throw new HttpError(res.status >= 400 && res.status < 600 ? res.status : 502, typeof said === 'string' && said ? `${member.machine}: ${peerWords(said)}` : `${member.machine}: HTTP ${res.status}`)
}

/** ★ A short string from a member PC, made safe to print outside a fence: one line, marked, short */
function peerWords(v: string): string {
  return oneLineData(v.slice(0, 300))
}

/** ★ How each member on another PC is now, asked of its PC (shown by `status`; an unreachable PC is said) */
async function remoteStatus(team: Team): Promise<unknown[]> {
  const out: unknown[] = []
  for (const fp of remotePeers(team)) {
    const mine = (team.remote ?? []).filter((m) => m.peer === fp)
    let rows: { name?: unknown; status?: unknown; title?: unknown; limits?: unknown; reachable?: unknown; noReports?: unknown }[] = []
    let unreachable = false
    try {
      const body = (await forwardToPeer(team, mine[0]!, { method: 'POST', path: '/peer/team/state', body: { detail: true } })) as { rows?: unknown }
      if (Array.isArray(body.rows)) rows = body.rows as typeof rows
    } catch {
      unreachable = true
    }
    for (const m of mine) {
      const row = rows.find((r) => r.name === m.name)
      out.push({
        name: m.name,
        sessionId: m.sessionId,
        tool: m.tool,
        account: m.account,
        machine: m.machine,
        title: typeof row?.title === 'string' ? revealed(row.title) : '',
        // ⚠️ B's word, printed outside the data fence by the CLI: one short lowercase word or nothing (2026-12-08 security review)
        status: unreachable ? 'unreachable' : typeof row?.status === 'string' ? (/^[a-z][a-z-]{0,23}$/.test(row.status) ? row.status : 'unknown') : 'gone',
        ...(row?.reachable === true ? { reachable: true as const } : {}),
        // ★ Its PC says it cannot report back (no nyan hook there): the lead is warned as for a member here (codex)
        ...(row?.noReports === true ? { noReports: true as const } : {}),
        // ⚠️ Rebuilt: printed outside the data fence (round 1)
        ...(peerLimits(row?.limits) ? { limits: peerLimits(row?.limits) } : {}),
      })
    }
  }
  return out
}

function memberOf(team: Team, ref: unknown): TeamMember {
  const name = str(ref)
  if (!name) throw new HttpError(400, t('メンバーを指定してください（m1 など）', 'Name a member (m1, …).'))
  const m = findMember(team, name)
  if (m === 'ambiguous') throw new HttpError(400, t(`「${name}」に当たるメンバーが複数います`, `"${name}" matches more than one member.`))
  if (!m) throw new HttpError(404, t(`メンバー「${name}」はいません`, `No member "${name}".`))
  return m
}

function toolOf(row: SessionSummary): TeamTool {
  return row.tool === 'codex' ? 'codex' : row.tool === 'agy' ? 'agy' : 'claude'
}

/**
 * The short reference a candidate is picked by: never a list position (positions shift / codex review, medium #6).
 * ⚠️ A Codex thread id is a UUIDv7: its head is a timestamp, so threads started the same minute share their first
 *    8 characters (measured: four `astra` threads printed one ref). ⇒ Codex refs use the random tail.
 */
export function refOf(row: Pick<SessionSummary, 'sessionId'>): string {
  // ⚠️⚠️ Made by us, hex only (codex review r3, high #6): the leader types it into its own shell, and a session id is
  //    another program's text. A Claude id that is a plain UUID keeps its first 8 characters (the same as /status).
  if (!isCodexSessionId(row.sessionId) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.sessionId)) {
    return row.sessionId.slice(0, 8)
  }
  const kind = isCodexSessionId(row.sessionId) ? 'cx' : row.sessionId.startsWith(AGY_PREFIX) ? 'ag' : 'c'
  return `${kind}-${createHash('sha256').update(row.sessionId, 'utf8').digest('hex').slice(0, 8)}`
}

interface Candidate {
  ref: string
  tool: TeamTool
  account: string
  title: string
  project: string
  status: string
  model?: string
  effort?: string
  contextTokens?: number
  /** Claude: its inbox can be written to now (`nyan team send` reaches it). Codex / agy: absent */
  reachable?: true
  /** Weekly limit used (0–100) of that profile's login, when known. ⚠️ Kept for an older `nyan team` (use `limits`) */
  weeklyUsedPercent?: number
  /** ★ That login's plan-limit windows with their reset times, and when they were read (2026-11-19) */
  limits?: Limits
  /** Already in a team (`lead` / `member`) */
  team?: { id: string; role: 'lead' | 'member' }
}

/**
 * ★ A login's plan-limit windows as the team commands show them (2026-11-19): each window's use **and reset time**, and
 * when the numbers were read, so the lead can tell how stale they are. Longest window first.
 * ⚠️ Only what the tool reported (some plans have no 5-hour window); windows whose reset passed are already dropped.
 */
interface Limits {
  windows: { minutes: number; usedPercent: number; resetsAt: string }[]
  at: string
  /** ★ Other profiles logged in to the same account: one quota (codex review r4). Labels only, never the account */
  sameLoginAs?: string[]
  /** ★ The line the human drew for this profile (2026-12-01 / `usageLimits.ts`): a reference for the lead */
  line?: { week?: number; five?: number }
}

/**
 * ★★ A member PC's limits, rebuilt field by field (round 1 of the 2026-12-08 review): the CLI prints them outside the data
 *    fence, so only numbers in range and times this PC writes again pass; anything else is dropped (never an error).
 */
export function peerLimits(x: unknown): Limits | undefined {
  if (typeof x !== 'object' || x === null) return undefined
  const o = x as Record<string, unknown>
  const iso = (v: unknown): string | undefined => {
    const ms = typeof v === 'string' && v.length <= 40 ? Date.parse(v) : NaN
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
  }
  const at = iso(o.at)
  if (!at || !Array.isArray(o.windows)) return undefined
  const windows: Limits['windows'] = []
  for (const w of o.windows.slice(0, 4) as unknown[]) {
    const r = typeof w === 'object' && w !== null ? (w as Record<string, unknown>) : {}
    const resetsAt = iso(r.resetsAt)
    if (!Number.isInteger(r.minutes) || (r.minutes as number) < 1 || (r.minutes as number) > 100_000) continue
    if (typeof r.usedPercent !== 'number' || !Number.isFinite(r.usedPercent) || r.usedPercent < 0 || r.usedPercent > 1000) continue
    if (!resetsAt) continue
    windows.push({ minutes: r.minutes as number, usedPercent: Math.round(r.usedPercent), resetsAt })
  }
  if (windows.length === 0) return undefined
  const sameLoginAs = Array.isArray(o.sameLoginAs)
    ? (o.sameLoginAs as unknown[]).filter((v): v is string => typeof v === 'string').slice(0, 8).map((v) => v.replace(/[^\p{L}\p{N}._@·:() -]/gu, '').slice(0, 40)).filter((v) => v !== '')
    : []
  const pct = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100 ? (v as number) : undefined)
  const l = typeof o.line === 'object' && o.line !== null ? (o.line as Record<string, unknown>) : {}
  const week = pct(l.week)
  const five = pct(l.five)
  const line = week !== undefined || five !== undefined ? { ...(week !== undefined ? { week } : {}), ...(five !== undefined ? { five } : {}) } : undefined
  return { windows, at, ...(sameLoginAs.length ? { sameLoginAs } : {}), ...(line ? { line } : {}) }
}

export function limitsOf(u: { usage: ToolUsage[] }, tool: TeamTool, account: string): Limits | undefined {
  // ⚠️ Two homes can share a label (`work/.codex` and `personal/.codex`): then which login a row is cannot be told,
  //    so nothing is shown rather than another login's numbers (codex review r1)
  const found = u.usage.filter((x) => x.tool === tool && x.account === account)
  const own = found.length === 1 ? found[0] : undefined
  if (!own) return undefined
  // ★ Two profiles can be one account (measured: `.claude-r` and `.claude-rs`), so one quota: every profile of it shows
  //   the newest reading and names the others, or the lead would see 96% and 12% for the same 5 hours (codex review r4)
  const same = own.accountKey ? u.usage.filter((x) => x.tool === tool && x.accountKey === own.accountKey) : [own]
  // ⚠️ The newest reading wins even when it has no window left: an older one could bring back a window the plan no
  //    longer has (codex review r5)
  const got = [...same].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]
  if (!got || got.windows.length === 0) return undefined
  const windows = [...got.windows]
    .sort((a, b) => b.minutes - a.minutes)
    .map((w) => ({ minutes: w.minutes, usedPercent: Math.round(w.usedPercent), resetsAt: w.resetsAt }))
  const others = [...new Set(same.map((x) => x.account).filter((a) => a !== account))].sort()
  const drawn = usageLimitFor(tool, account)
  const line = drawn ? { ...(drawn.week !== undefined ? { week: drawn.week } : {}), ...(drawn.five !== undefined ? { five: drawn.five } : {}) } : undefined
  return { windows, at: got.at, ...(others.length ? { sameLoginAs: others } : {}), ...(line ? { line } : {}) }
}

/**
 * The readings the team commands use. ⚠️ A Codex label shared by two watched homes is left out even when only one of
 * them has a reading (codex review r2): which home a row with that label belongs to cannot be told.
 */
async function teamUsage(): Promise<{ usage: ToolUsage[] }> {
  return withoutSharedLabels(await usage().catch(() => ({ usage: [] as ToolUsage[] })), codexLabelShared)
}

export function withoutSharedLabels(u: { usage: ToolUsage[] }, shared: (label: string) => boolean): { usage: ToolUsage[] } {
  return { usage: u.usage.filter((x) => !(x.tool === 'codex' && shared(x.account))) }
}

export async function liveRows(): Promise<SessionSummary[]> {
  const page = await sessions()
  return page.sessions.filter((s) => s.live)
}

export async function teamCandidates(ctx: Ctx): Promise<{ candidates: Candidate[]; pick?: { id: string; refs: string[] } }> {
  const { sessionId: self } = leaderOf(fromQuery(ctx), ctx)
  const [rows, u] = await Promise.all([liveRows(), teamUsage()])
  const dirs = await discoverConfigDirs(config().configDirs)
  /** (each row's full session id, kept beside it: the numbered table remembers it / never sent) */
  const out: (Candidate & { sessionId: string; proc?: { pid: number; procStart: string } })[] = []
  // ⚠️ A session id shown by more than one live row (two profiles holding the same conversation) is no candidate: which
  //    process a pick would reach cannot be told (codex review; `findTarget` refuses it the same way by ref)
  const seenIds = new Map<string, number>()
  for (const row of rows) seenIds.set(row.sessionId, (seenIds.get(row.sessionId) ?? 0) + 1)
  for (const row of rows) {
    if (row.sessionId === self) continue
    if ((seenIds.get(row.sessionId) ?? 0) > 1) continue
    const tool = toolOf(row)
    // ★ agy (docs/TEAM.md §9): only a conversation nyan can type into (started through the relay, shown by one agy)
    if (tool === 'agy' && (row.sendRoute !== 'keys' || row.agyShared)) continue
    let reachable = false
    let proc: { pid: number; procStart: string } | undefined
    if (tool === 'claude') {
      const target = await findTarget(dirs, row.sessionId)
      if ('reason' in target) continue // not reachable now (no inbox, unverifiable, ambiguous): not a candidate
      // ⚠️ The process found must be this row's own profile (codex review: two profiles sharing a session id gave both
      //    rows one process)
      if (basename(dirname(target.sessionsDir)) !== row.account) continue
      reachable = true
      // ⚠️ No row without its process identity (codex review: one that exited right here would have been numbered with
      //    none, and a resume under the same id picked later)
      const start = aliveProcStartFreshSync(target.pid)
      if (typeof start !== 'string') continue
      proc = { pid: target.pid, procStart: start }
    }
    const limits = limitsOf(u, tool, row.account)
    const week = limits?.windows.find((w) => w.minutes === WEEK_MINUTES)
    const led = allTeams().find((x) => x.leader.sessionId === row.sessionId)
    const inTeam = led ? { id: led.id, role: 'lead' as const } : membershipOf(row.sessionId) ? { id: membershipOf(row.sessionId)!.team.id, role: 'member' as const } : undefined
    out.push({
      sessionId: row.sessionId,
      ...(proc ? { proc } : {}),
      ref: refOf(row),
      tool,
      account: row.account,
      title: revealed(row.title),
      project: revealed(row.project),
      status: row.status,
      ...(row.model ? { model: row.model } : {}),
      ...(row.effort ? { effort: row.effort } : {}),
      ...(row.contextTokens !== undefined ? { contextTokens: row.contextTokens } : {}),
      ...(reachable ? { reachable: true as const } : {}),
      ...(week ? { weeklyUsedPercent: week.usedPercent } : {}),
      ...(limits ? { limits } : {}),
      ...(inTeam ? { team: inTeam } : {}),
    })
  }
  // ★ One fixed order (the table numbers rows in it): the ones that can be picked first — by tool, by state, by title
  const order = (c: Candidate): [number, number, number] => [c.team ? 1 : 0, TOOL_ORDER[c.tool] ?? 9, STATE_ORDER[c.status] ?? 9]
  out.sort((a, b) => {
    const x = order(a)
    const y = order(b)
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || a.title.localeCompare(b.title) || a.ref.localeCompare(b.ref)
  })
  // ⚠️ Each numbered row is remembered as its full session id, not its ref (codex review: two sessions can share a short
  //    ref — if the one shown ended, the other would have been picked)
  // ★ Only a table that is shown is remembered (`?table=1`): a JSON lookup between showing it and the answer keeps it
  if (ctx.url.searchParams.get('table') !== '1') return { candidates: out.map(({ sessionId: _, proc: __, ...c }) => c) }
  const pick = rememberTable(
    self,
    out.filter((c) => !c.team).map((c) => ({ ref: c.ref, sessionId: c.sessionId, ...(c.proc ? { proc: c.proc } : {}) })),
  )
  const candidates: Candidate[] = out.map(({ sessionId: _, proc: __, ...c }) => c)
  return pick ? { candidates, pick } : { candidates }
}

/** One numbered row of a table: the ref shown and the session it is */
export interface TableRow {
  ref: string
  sessionId: string
  /** A Claude session's process and its start time when shown (a resume under the same id is another member / codex review) */
  proc?: { pid: number; procStart: string }
}

/**
 * ★ Remember the numbered table this lead is shown now (its pickable rows in order); none to pick ⇒ forgotten.
 * @returns what the CLI numbers the table by (the refs in order)
 */
export function rememberTable(leadId: string, rows: TableRow[], now = Date.now()): { id: string; refs: string[] } | undefined {
  if (rows.length === 0) {
    shownTables.delete(leadId)
    return undefined
  }
  const id = randomBytes(3).toString('hex')
  shownTables.set(leadId, { id, rows, at: now })
  return { id, refs: rows.map((r) => r.ref) }
}

const TOOL_ORDER: Record<string, number> = { claude: 0, codex: 1, agy: 2 }
const STATE_ORDER: Record<string, number> = { idle: 0, done: 1, working: 2, waiting: 3 }

/**
 * ★★ The numbered table each lead was shown last (2026-11-28 / user decision: the user answers "1 3 A"). The agent,
 *   not the model, turns the numbers into refs, from **this** table (sessions that came or went since cannot shift a
 *   number onto someone else). Memory only, one per lead, `PICK_TTL_MS`.
 */
const shownTables = new Map<string, { id: string; rows: TableRow[]; at: number }>()
const PICK_TTL_MS = 30 * 60_000

/** The rows a pick names (`{ id, numbers }` from `nyan team create --pick <id> 1 3`), or the 4xx that says why */
export function rowsFromPick(leadId: string, pick: unknown, now = Date.now()): TableRow[] {
  const p = pick as { id?: unknown; numbers?: unknown } | null
  if (!p || typeof p.id !== 'string' || !Array.isArray(p.numbers) || !p.numbers.every((n) => Number.isInteger(n))) {
    throw new HttpError(400, t('番号の形が違います', 'Not a pick (a table id and numbers).'))
  }
  const shown = shownTables.get(leadId)
  if (!shown || shown.id !== p.id || now - shown.at > PICK_TTL_MS) {
    throw new HttpError(409, t('その表は古くなりました。nyan team candidates でもう一度表を出して、利用者に選び直してもらってください', 'That table is no longer current. Show it again with nyan team candidates and ask the user to pick again.'))
  }
  const numbers = p.numbers as number[]
  if (numbers.length === 0) throw new HttpError(409, CREATE_TEXT['no-members']())
  const picked: TableRow[] = []
  for (const n of numbers) {
    if (n < 1 || n > shown.rows.length) throw new HttpError(409, t(`表に ${n} 番はありません（1〜${shown.rows.length}）`, `The table has no row ${n} (1–${shown.rows.length}).`))
    const row = shown.rows[n - 1]!
    if (picked.includes(row)) throw new HttpError(409, CREATE_TEXT['duplicate-member']())
    picked.push(row)
  }
  return picked
}

export const CREATE_TEXT: Record<CreateFailure, () => string> = {
  'no-members': () => t('メンバーを1つ以上選んでください', 'Pick at least one member.'),
  'too-many': () => t('メンバーは8つまでです', 'At most 8 members.'),
  'duplicate-member': () => t('同じメンバーが2回あります', 'The same member is listed twice.'),
  'leader-is-member': () => t('自分自身はメンバーにできません', 'The leader cannot be its own member.'),
  'already-leading': () => t('このセッションはもうチームを率いています（nyan team disband で解散してから）', 'This session already leads a team (disband it first with nyan team disband).'),
  'leader-in-team': () => t('このセッションは別のチームのメンバーです', 'This session is a member of another team.'),
  'member-in-team': () => t('選んだセッションの1つが、もう別のチームに入っています', 'One of the picked sessions is already in another team.'),
  'member-is-leader': () => t('選んだセッションの1つは、別のチームのリーダーです', 'One of the picked sessions leads another team.'),
  'bad-duration': () => t('承認を任せる長さは 3h か 24h です', 'The approvals duration is 3h or 24h.'),
}

interface CreateBody extends LeaderBody {
  members?: unknown
  approvals?: unknown
  /** ★ Rows of the numbered table instead of refs: `{ id, numbers }` (`refsFromPick`) */
  pick?: unknown
}

/** ★ The one live session a candidate ref names (never the lead itself), or the 400/404 that says why */
function rowForRef(rows: SessionSummary[], ref: string, leadId: string): SessionSummary {
  // ⚠️ Matched only against our own refs (never a prefix of another program's id)
  if (!/^(c-|cx-|ag-)?[0-9a-f]{8}$/.test(ref)) throw new HttpError(400, t(`参照の形が違います: ${ref}`, `Not a candidate ref: ${ref}`))
  const hits = rows.filter((r) => r.sessionId !== leadId && refOf(r) === ref)
  if (hits.length === 0) throw new HttpError(404, t(`「${ref}」に当たる生きているセッションがありません（nyan team candidates で確かめて）`, `No live session matches "${ref}" (check with nyan team candidates).`))
  if (hits.length > 1) throw new HttpError(400, t(`「${ref}」に当たるセッションが複数あります`, `"${ref}" matches more than one session.`))
  return hits[0]!
}

/** Synchronously: the process's own index entry names this session (its status is not required / r22 low #3) */
function indexNamesSession(configDir: string, pid: number, sessionId: string): boolean {
  try {
    const o = JSON.parse(readFileSync(join(configDir, 'sessions', `${pid}.json`), 'utf8')) as { sessionId?: unknown }
    return o.sessionId === sessionId
  } catch {
    return false
  }
}

export type MemberIn = { sessionId: string; tool: TeamTool; account: string; pid?: number; procStart?: string; configDir?: string; busyAtJoin?: boolean }

/** ★ The member a picked row becomes: a Claude or agy member bound to its process instance now, or the 409 saying why */
export async function bindMember(row: SessionSummary, ref: string, dirs: Awaited<ReturnType<typeof discoverConfigDirs>>): Promise<MemberIn> {
  const tool = toolOf(row)
  if (tool === 'claude') {
    // ★ Bind a Claude member to its process instance (codex review, high #1): a resume is another member
    const at = await findTarget(dirs, row.sessionId)
    const start = 'reason' in at ? undefined : aliveProcStartFreshSync(at.pid)
    if ('reason' in at || typeof start !== 'string') {
      throw new HttpError(409, t(`「${ref}」のセッションを確かめられません（いま繋がっていない）`, `Cannot verify the session "${ref}" (not reachable now).`))
    }
    return { sessionId: row.sessionId, tool, account: row.account, pid: at.pid, procStart: start, configDir: dirname(at.sessionsDir), ...(row.status === 'working' || row.status === 'waiting' ? { busyAtJoin: true } : {}) }
  } else if (tool === 'agy') {
    // ★ Bind an agy member to the agy process that shows the conversation now (the one keys would go to)
    const conv = conversationOf(row.sessionId)
    const at = conv === undefined || row.agyShared ? undefined : await findAgyTarget(conv, defaultAgyKeysDeps())
    const start = at === undefined || typeof at === 'string' ? undefined : aliveProcStartFreshSync(at.pid)
    if (at === undefined || typeof at === 'string' || typeof start !== 'string') {
      throw new HttpError(409, t(`「${ref}」の agy を確かめられません（中継を通して起動した agy で、1つだけが開いているときに選べます）`, `Cannot verify the agy "${ref}" (pick one started through the relay, open in one agy only).`))
    }
    // ⚠️ Its own state file (`pid-<pid>.json`) must name the conversation: every later check reads it (codex review:
    //    an agy with only the older per-conversation file was accepted, then shown as replaced and never usable)
    if (!agyStateNow({ tool, pid: at.pid, sessionId: row.sessionId })) {
      throw new HttpError(
        409,
        t(
          `「${ref}」の agy の状態がまだ読めません（更新の前から開いている agy など）。その agy で何か1つ送ってから、もう一度作ってください`,
          `Cannot read the state of the agy "${ref}" yet (an agy opened before an update, for example). Send it anything once, then create the team again.`,
        ),
      )
    }
    return { sessionId: row.sessionId, tool, account: row.account, pid: at.pid, procStart: start }
  }
  return { sessionId: row.sessionId, tool, account: row.account, ...(row.status === 'working' || row.status === 'waiting' ? { busyAtJoin: true } : {}) }
}

/**
 * ★ The members are still the instances bound, and the grant's baseline (synchronous: called after the last await, right
 *   before `createTeam`): approvals waiting now and members waiting now stay with the human. Throws the 409 saying why.
 *   ★ Shared by a team made here and one hosted for a lead on another PC (docs/TEAM.md §12).
 */
export function grantBaseline(
  members: readonly MemberIn[],
  approvals: string | undefined,
  /** ★ Only these members' cards (members added to a team that already has a grant: the others' cards stay the lead's / codex · agy) */
  onlyTheirs = false,
): { waiting: string[]; waitingNow: string[]; cardless: string[] } {
  // ⚠️ Every Claude or agy member is still the very instance bound above — read synchronously, after the last await
  //    (r4 #4: one could end or move on while a later pick was looked up, before a team existed to hear of it), and
  //    **before** the baseline below (r5 #5: these reads can be slow on macOS — `ps` — and the baseline must be last)
  for (const m of members) {
    if (m.pid === undefined || m.procStart === undefined) continue
    const now = aliveProcStartFreshSync(m.pid)
    const same =
      typeof now === 'string' &&
      sameProcStart(now, m.procStart) &&
      (m.tool === 'agy' ? !!agyStateNow({ tool: 'agy', pid: m.pid, sessionId: m.sessionId }) : m.configDir !== undefined && indexNamesSession(m.configDir, m.pid, m.sessionId))
    if (!same) throw new HttpError(409, t('選んだセッションの1つが、いま変わりました。もう一度作ってください', 'One of the picked sessions just changed. Create the team again.'))
  }
  // ★ Approvals already waiting now stay with the human (`mayLeaderAnswer`, low #2)
  const waiting = pendingWithMeta()
    .filter((p) => !onlyTheirs || members.some((m) => m.sessionId === p.info.sessionId))
    .map((p) => originOf(p.info))
  // ★ Members waiting right now (a Codex wait may have no card yet: a join replays it later / r4 high #4)
  //    ⚠️ Codex rows read synchronously right here, after every await (a thread can start waiting while the Claude
  //    members were being looked up / r5 high #2); a Claude member with a card is covered by `waiting` (its keys)
  const codexNow = codexRowsNow()
  // ⚠️ Claude members: their own index entry, read synchronously right here (r13 high #1: a member could start
  //    waiting while the others were looked up). Unreadable ⇒ no grant (the state is not known).
  const claudeNow = new Map(members.filter((m) => m.tool === 'claude').map((m) => [m.sessionId, indexStatusNow(m)]))
  if (approvals !== undefined && [...claudeNow.values()].some((st) => st === undefined)) {
    throw new HttpError(409, t('選んだ Claude のセッションの様子をいま確かめられません。少し待ってからもう一度作ってください', 'Cannot read a Claude session’s state right now. Wait a moment and create the team again.'))
  }
  // ★ agy members are not listed here: each agy card carries the time of its own call (`PendingMeta.requestedAt`), so a
  //   call made before the grant stays the human's by that alone (agy review: a member held here missed later cards)
  const waitingNow = members
    .filter((m) => (m.tool === 'codex' ? codexNow.find((r) => r.sessionId === m.sessionId)?.status === 'waiting' : m.tool === 'claude' && claudeNow.get(m.sessionId) === 'waiting'))
    .map((m) => m.sessionId)
  // ⚠️ A grant needs every Codex member's state known now (a line reconnecting lists nothing: a wait that began then
  //    would replay later as "new" / r6 high #2)
  // ⚠️ Every Codex member must still be listed now (one that closed meanwhile would stay in a team nobody ends / r10 low #1)
  if (members.some((m) => m.tool === 'codex' && !codexNow.some((r) => r.sessionId === m.sessionId))) {
    throw new HttpError(409, t('選んだ Codex のセッションの1つが、いま開かれていません', 'One of the picked Codex sessions is not open right now.'))
  }
  if (approvals !== undefined && members.some((m) => m.tool === 'codex' && !codexStatusKnown(m.sessionId))) {
    throw new HttpError(409, t('Codex のセッションの様子をいま確かめられません。少し待ってからもう一度作ってください', 'Cannot read a Codex session’s state right now. Wait a moment and create the team again.'))
  }
  const cardless = waitingNow.filter((id) => !id.startsWith('codex-') && !id.startsWith(AGY_PREFIX) && !pendingWithMeta().some((p) => p.info.sessionId === id))
  return { waiting, waitingNow, cardless }
}

export async function teamCreate(ctx: Ctx): Promise<unknown> {
  // ★ The CLI going away (the command interrupted), tracked from the very start (codex review ② r3 #4): no team is
  //   made for it. ⚠️ The response's `close`, never the request's: a request's `close` fires as soon as its body is read
  //   (Node 24, measured 2026-11-27: 2 ms after the body, while the client still waits)
  let cliGone = false
  /** The team made, until the reply has gone out (a Codex lead only) */
  let unreported: Team | undefined
  const onGone = (): void => {
    if (ctx.res.writableEnded) return
    cliGone = true
    // ⚠️ Made, but the command that asked was stopped before it heard so (r4 #3): the team does not stay behind it
    if (unreported && teamById(unreported.id) === unreported) endTeam(unreported, t('チームを作ったコマンドが止められた', 'the command that made it was stopped'))
  }
  ctx.res.once('close', onGone)
  ctx.req.once('aborted', onGone)
  const goneError = (): HttpError => new HttpError(409, t('コマンドが止められたので、チームは作りません', 'The command was stopped, so no team is made.'))
  const body = await readJsonBody<CreateBody>(ctx.req)
  const lead = leaderOf(body, ctx)
  const { sessionId } = lead
  // ⚠️ Never from inside an agy sandbox: a team is made outside it, through agy's own approval (docs/TEAM.md §10.7)
  if (lead.proven) throw new HttpError(403, t('create は sandbox の外で実行してください（BypassSandbox）', 'Run create outside the sandbox (BypassSandbox).'))
  const refs = Array.isArray(body.members) ? body.members.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
  const approvals = body.approvals === undefined || body.approvals === null ? undefined : String(body.approvals)
  let picked: TableRow[] | undefined
  if (body.pick !== undefined) {
    if (refs.length > 0) throw new HttpError(400, t('ref か表の番号の、どちらか一方で選んでください', 'Pick by refs or by table numbers, not both.'))
    picked = rowsFromPick(sessionId, body.pick)
  }

  // ★ The leader instance: its live index entry must name the process the CLI runs under
  const dirs = await discoverConfigDirs(config().configDirs)
  let claudeLead: { pid: number; procStart: string; configDir: string } | undefined
  let agyLead: { pid: number; procStart: string } | undefined
  if (lead.tool === 'agy') {
    // ★ An agy lead: the agy the CLI runs under is the one showing the conversation (the one notices are typed into)
    const conv = conversationOf(lead.sessionId)
    const at = conv === undefined ? undefined : await findAgyTarget(conv, defaultAgyKeysDeps())
    const procStart = aliveProcStartFreshSync(lead.pid)
    // ⚠️ Its relay must read the screen and paste long text: notices are typed into it only on an empty box, in one
    //    paste (agy review: an old relay took every notice silently as "busy" forever)
    const relayOk = at !== undefined && typeof at !== 'string' && at.pane.screen === true && at.pane.paste === true
    if (at === undefined || typeof at === 'string' || !relayOk || at.pid !== lead.pid || typeof procStart !== 'string' || !agyStateNow({ tool: 'agy', pid: lead.pid, sessionId: lead.sessionId })) {
      throw new HttpError(
        409,
        t(
          'この agy のセッションを確かめられません（nyan update のあとに開いた agy で、その会話を1つの agy だけが開いているときにリーダーになれます。開いたばかりなら何か1つ送ってから）',
          'Cannot verify this agy session (an agy opened after nyan update, with the conversation open in that one agy only, can lead; if it was just opened, send it anything once first).',
        ),
      )
    }
    agyLead = { pid: lead.pid, procStart }
  } else if (lead.tool === 'codex') {
    // ★ A Codex lead: a thread its daemon lists (one the phone shows), started in the Codex app or CLI
    if (!codexLeadListed(sessionId)) {
      throw new HttpError(
        409,
        t(
          'この Codex のセッションは nyan から見えていません（Codex のアプリか codex コマンドで開いたセッションから使ってください。codex exec は使えません）',
          'nyan does not see this Codex session (use it from a session opened in the Codex app or the codex command; codex exec is not supported).',
        ),
      )
    }
  } else {
    const target = await findTarget(dirs, sessionId)
    if ('reason' in target || target.pid !== lead.pid) {
      throw new HttpError(409, t('リーダーのセッションを確かめられません（Claude Code の中から実行してください）', 'Cannot verify the leader session (run this inside Claude Code).'))
    }
    const procStart = aliveProcStartFreshSync(lead.pid)
    if (typeof procStart !== 'string') throw new HttpError(409, t('リーダーのプロセスを確かめられません', 'Cannot verify the leader process.'))
    claudeLead = { pid: lead.pid, procStart, configDir: dirname(target.sessionsDir) }
  }

  // ★ A Codex lead's create was approved by the human in Codex itself (its rule asks for every `nyan team create` /
  //   user decision 2026-11-28 / docs/TEAM.md §10.5) — as a Claude lead's create goes through Claude's own approval
  const rows = await liveRows()
  const members: MemberIn[] = []
  if (picked) {
    // ★ The very sessions the table showed (by full id): one that ended since is said, never replaced by a namesake
    for (const [i, p] of picked.entries()) {
      const row = rows.find((r) => r.sessionId === p.sessionId && r.sessionId !== sessionId)
      const n = (body.pick as { numbers: number[] }).numbers[i]
      const gone = () => new HttpError(409, t(`表の ${n} 番（${p.ref}）のセッションは、表を出したあとで閉じたか替わりました。表を出し直してください`, `The session in row ${n} (${p.ref}) ended or was replaced after the table was shown. Show the table again.`))
      if (!row) throw gone()
      const m = await bindMember(row, p.ref, dirs)
      if (p.proc && (m.pid !== p.proc.pid || m.procStart === undefined || !sameProcStart(m.procStart, p.proc.procStart))) throw gone()
      members.push(m)
    }
  } else for (const ref of refs) members.push(await bindMember(rowForRef(rows, ref, sessionId), ref, dirs))
  const leaderRow = rows.find((r) => r.sessionId === sessionId)
  // ⚠️⚠️ No await from here to `createTeam`: the snapshot below is the grant's moment
  const { waiting, waitingNow, cardless } = grantBaseline(members, approvals)
  // ⚠️ The leader itself, again, synchronously (r21 low #1: its session could end during the baseline reads)
  const leaderNow = claudeLead ? aliveProcStartFreshSync(claudeLead.pid) : agyLead ? aliveProcStartFreshSync(agyLead.pid) : undefined
  const leaderStill = claudeLead
    ? typeof leaderNow === 'string' && sameProcStart(leaderNow, claudeLead.procStart) && indexNamesSession(claudeLead.configDir, claudeLead.pid, sessionId)
    : agyLead
      ? typeof leaderNow === 'string' && sameProcStart(leaderNow, agyLead.procStart) && !!agyStateNow({ tool: 'agy', pid: agyLead.pid, sessionId })
      : codexLeadListed(sessionId)
  if (!leaderStill) {
    throw new HttpError(409, t('リーダーのセッションが変わりました。もう一度 /nyan-team から始めてください', 'The leader session changed. Start again from /nyan-team.'))
  }
  // ⚠️ Right before the team is made: the command that asked is still there (r3 #4)
  if (cliGone) throw goneError()
  // ⚠️ And a pick's table is still the one shown (a newer `candidates` meanwhile replaced it / codex review)
  const pickId = picked ? (body.pick as { id: string }).id : undefined
  if (pickId !== undefined && shownTables.get(sessionId)?.id !== pickId) {
    throw new HttpError(409, t('その表は古くなりました。nyan team candidates でもう一度表を出して、利用者に選び直してもらってください', 'That table is no longer current. Show it again with nyan team candidates and ask the user to pick again.'))
  }
  const r = createTeam(
    claudeLead
      ? { sessionId, account: leaderRow?.account ?? '', ...claudeLead }
      : agyLead
        ? { tool: 'agy', sessionId, account: leaderRow?.account ?? '', ...agyLead }
        : { tool: 'codex', sessionId, account: leaderRow?.account ?? '' },
    members,
    approvals,
    Date.now(),
    waiting,
    waitingNow,
    cardless,
  )
  if (!r.ok) throw new HttpError(409, CREATE_TEXT[r.reason]())
  if (lead.tool === 'codex' || lead.tool === 'agy') unreported = r.team
  // (a table is picked from once)
  if (pickId !== undefined && shownTables.get(sessionId)?.id === pickId) shownTables.delete(sessionId)
  console.log(
    `[team] created team=${r.team.id} lead=${shortSessionId(sessionId)} members=${r.team.members.map((m) => `${m.name}:${shortSessionId(m.sessionId)}`).join(',')}` +
      (r.team.approvals ? ` approvals=${r.team.approvals.duration}` : ''),
  )
  broadcast({ type: 'sessions-changed', at: new Date().toISOString() })
  // ★ agy stamps its calls to the second (measured: `2026-11-23T01:06:53Z` for a call made 0.6 s after a grant at
  //   53.421): a call in the grant's own second reads as before it and stays the human's. The leader's first
  //   instruction is sent after this reply ⇒ reply once the next second has begun, so its calls are judged after.
  if (r.team.approvals && r.team.members.some((m) => m.tool === 'agy')) await new Promise((res) => setTimeout(res, untilNextSecondMs(Date.now())))
  const out = await statusOf(r.team)
  // ⚠️ Stopped meanwhile: `onGone` ended the team; never reported as made
  if (cliGone) throw goneError()
  unreported = undefined
  return out
}

/** How long until the next whole second (+ a margin): an agy call's time has whole seconds only */
export function untilNextSecondMs(now: number): number {
  return 1000 - (now % 1000) + 20
}

export async function statusOf(team: Team): Promise<unknown> {
  const [rows, u] = await Promise.all([liveRows(), teamUsage()])
  const dirs = await discoverConfigDirs(config().configDirs)
  const v = teamView(team)
  const members = []
  for (const m of v.members) {
    const row = rows.find((r) => r.sessionId === m.sessionId)
    let reachable = false
    let replaced = false
    if (m.tool === 'claude') {
      // ⚠️ Only the process the team was made with (a resume under the same id is a session the human never picked /
      //    r4 medium #10): otherwise no address, and the member is shown as replaced
      const target = await findTarget(dirs, m.sessionId)
      if (!('reason' in target) && target.pid === m.pid && liveMember(m)) reachable = true
      else replaced = true
    } else if (m.tool === 'agy') {
      // ★ No longer the recorded agy on this conversation (it exited, or the PC moved it elsewhere)
      if (!liveMember(m) || !agyStateNow(m)) replaced = true
    }
    const limits = limitsOf(u, m.tool, m.account)
    members.push({
      name: m.name,
      sessionId: m.sessionId,
      // ★ The ref a re-made team names it by (codex review: `m1` could not be told from the refs under the table)
      ref: refOf({ sessionId: m.sessionId }),
      tool: m.tool,
      account: m.account,
      title: row ? revealed(row.title) : '',
      status: replaced ? 'replaced' : (row?.status ?? 'gone'),
      ...(reachable ? { reachable: true as const } : {}),
      ...(m.tool === 'claude' && m.configDir && !hasTurnEndHook(m.configDir) ? { noReports: true as const } : {}),
      ...(limits ? { limits } : {}),
    })
  }
  // ★ Members on other PCs (docs/TEAM.md §12), after the ones here
  if (v.remote?.length) members.push(...((await remoteStatus(team)) as typeof members))
  const l = v.leader
  return {
    id: v.id,
    leader:
      l.tool === 'peer'
        ? { sessionId: l.short, tool: 'peer', account: l.account, machine: l.machine }
        : { sessionId: l.sessionId, tool: l.tool ?? 'claude', account: l.account, ...leaderLimits(u, l.tool ?? 'claude', l.account) },
    members,
    ...(v.approvals ? { approvals: { duration: v.approvals.duration, until: new Date(v.approvals.untilMs).toISOString(), active: v.approvals.untilMs > Date.now() } } : {}),
    createdAt: new Date(v.createdAtMs).toISOString(),
  }
}

/** The lead's own login's limits, since its work counts too */
function leaderLimits(u: { usage: ToolUsage[] }, tool: TeamTool, account: string): { limits?: Limits } {
  const limits = limitsOf(u, tool, account)
  return limits ? { limits } : {}
}

export async function teamStatus(ctx: Ctx): Promise<unknown> {
  return statusOf(ledTeam(fromQuery(ctx), ctx))
}

/** ★ Every team on this machine (the human's view: `nyan team status` outside a session) */
export async function teamList(): Promise<unknown> {
  return { teams: await Promise.all(allTeams().map((x) => statusOf(x))) }
}

interface SendBody extends LeaderBody {
  member?: unknown
  text?: unknown
}

/**
 * ★ An instruction to a member of any tool (2026-11-27): Claude through its inbox, Codex through its daemon, agy typed
 *   into its TUI through its relay, only while it is idle (`sendToAgy`, docs/TEAM.md §9).
 * ⚠️⚠️ The body is checked **before** the frame is added: `[nyan-team] …` in front would hide a leading `/` or `!`
 *    (codex design review, medium #1).
 */
export async function teamSend(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<SendBody>(ctx.req)
  const team = ledTeam(body, ctx)
  const text = typeof body.text === 'string' ? body.text : ''
  // ★ A member on another PC: its own agent frames, checks and delivers it (docs/TEAM.md §12)
  const remote = remoteOf(team, body.member)
  if (remote) {
    if (!text.trim()) throw new HttpError(400, t('本文が空です', 'The text is empty.'))
    if (looksLikeCommand(text)) throw new HttpError(400, commandLikeMessage())
    // ⚠️ The size checked here too (the other PC checks it framed; one too big for the tunnel never leaves / codex review)
    if (Buffer.byteLength(text, 'utf8') > MAX_SEND_BYTES) throw new HttpError(400, t('長すぎます', 'Too long.'))
    // ⚠️ A long wait: an agy member is typed into, and a lead that gave up early would send it again
    return forwardToPeer(team, remote, { method: 'POST', path: '/peer/team/send', body: { member: remote.name, text }, timeoutMs: 60_000 })
  }
  return sendToMember(team, memberOf(team, body.member), text)
}

/**
 * ★ An instruction to one member of a team (a team led here, or one hosted here for a lead on another PC / §12).
 * ⚠️ The text is checked here, whoever sent it (a peer's word is not trusted for `/` `!` either).
 */
export async function sendToMember(team: Team, member: TeamMember, text: string): Promise<{ ok: true; at: string }> {
  if (!text.trim()) throw new HttpError(400, t('本文が空です', 'The text is empty.'))
  if (looksLikeCommand(text)) throw new HttpError(400, commandLikeMessage())
  // ★ agy: this send's own tag in the frame (the safety net knows its prompt by it / docs/TEAM.md §9.2)
  const tag = member.tool === 'agy' ? ` ${sendTag()}` : ''
  // ★ Claude: the inbox says "from another session", and Claude then looks for someone to reply to — `nyan-team` is no
  //   session, and a guessed recipient got the work in an unrelated session (docs/ARCHITECTURE.md, the inbox's side
  //   effect / codex review r6). ⇒ Said in the frame: no reply message, the turn's last message is the report
  const noReply =
    member.tool === 'claude'
      ? t('\n（SendMessage などで返事を送らないでください。nyan-team は受け取れません。）', '\n(Do not send a reply with SendMessage or any other tool; nyan-team cannot receive it.)')
      : ''
  const framed = t(
    `${TEAM_FRAME_MARK}リーダー（${leaderShort(team)}${tag}）からの指示:\n${text}\n\n${TEAM_FRAME_CLOSE.ja}${noReply}`,
    `${TEAM_FRAME_MARK}Instruction from the team lead (${leaderShort(team)}${tag}):\n${text}\n\n${TEAM_FRAME_CLOSE.en}${noReply}`,
  )
  if (Buffer.byteLength(framed, 'utf8') > MAX_SEND_BYTES) throw new HttpError(400, t('長すぎます', 'Too long.'))
  // ⚠️ Asked right before the daemon write: still this team's member, the leader still the same (r6 medium #3)
  const stillOurs = (): boolean => teamById(team.id) === team && team.members.includes(member) && leaderLive(team, teamDeps()) && leaderSessionNow(team)
  if (member.tool === 'claude') {
    // ★ Claude: its inbox (the socket Claude's own SendMessage writes to), busy or idle — Claude queues it (2026-11-27 /
    //   every member is reached through nyan). ⚠️ Only the recorded process, in its own profile (a resume under the same
    //   id, or the same id in another profile, is not the member the human picked / r5 medium #3, r6 medium #4)
    if (!(await memberUnique(member))) throw new HttpError(409, REFUSAL_TEXT['member-gone']!())
    if (!stillOurs()) throw new HttpError(409, REFUSAL_TEXT['no-team']!())
    const dirs = (await discoverConfigDirs(config().configDirs)).filter((d) => sameDir(d.dir, member.configDir))
    const r = await sendToSession(dirs, member.sessionId, framed, {
      from: TEAM_SENDER,
      ...(member.pid !== undefined ? { pid: member.pid } : {}),
      ...(member.procStart !== undefined ? { procStart: member.procStart } : {}),
      // ⚠️ Right before the write: still the member's process and session (a `/clear` keeps the pid / codex review)
      guard: () => stillOurs() && liveMember(member) && soleProcessSync(member),
    })
    if (!r.ok) {
      console.log(`[team] send team=${team.id} to=${member.name} not delivered (${r.reason})`)
      throw new HttpError(409, r.message ?? REFUSAL_TEXT['member-gone']!())
    }
    console.log(`[team] send team=${team.id} to=${member.name} ${text.length} chars`)
    return { ok: true, at: new Date().toISOString() }
  }
  if (member.tool === 'agy') {
    // ⚠️ agy opens its shortcut list on a leading `?` (judged on the leader's own text, like `/` `!` above)
    if (looksLikeAgyShortcut(text)) throw new HttpError(400, AGY_SEND_REFUSAL['shortcut-like']()[1])
    // ⚠️ Only the recorded agy, still the only one on the conversation (a resume elsewhere, a second agy ⇒ refused)
    if (!(await memberUnique(member))) throw new HttpError(409, REFUSAL_TEXT['member-gone']!())
    if (!stillOurs()) throw new HttpError(409, REFUSAL_TEXT['no-team']!())
    // ⚠️⚠️ Bound to the member's own agy inside the queue and before each key (codex · agy review): a send waiting behind
    //    another operation must not type into a second agy that opened the conversation, or after the team ended
    // ★ The process checks (slow: `ps` on a Mac) once, on the first ask — inside the queue, before any screen read —
    //   then only the quick ones before each key (codex review: a slow check right before Enter let the PC open a
    //   subagent's dialog in between)
    let processes: boolean | undefined
    // ★ The safety net's baseline (docs/TEAM.md §9.2): the time and the conversation's last turn, taken at each check
    //   right before a key — the last one is just before Enter, inside the agy's queue (codex · agy review: taken before
    //   the queue, a short PC turn in between was taken for the sent one)
    const path = transcriptPathOf(conversationOf(member.sessionId)!)
    let sentAtMs = Date.now()
    let before = lastTurnStart(path)
    const mtimeOf = (): number | undefined => {
      try {
        return statSync(path).mtimeMs
      } catch {
        return undefined
      }
    }
    let beforeMtime = mtimeOf()
    const res = await sendToAgy(conversationOf(member.sessionId)!, framed, defaultAgyKeysDeps(), (target) => {
      processes ??= liveMember(member) && leaderLive(team, teamDeps())
      const ok = processes && target.pid === member.pid && teamById(team.id) === team && team.members.includes(member) && leaderSessionNow(team)
      if (ok) {
        sentAtMs = Date.now()
        before = lastTurnStart(path)
        beforeMtime = mtimeOf()
      }
      return ok
    }, { emptyBoxOnly: true })
    if (!res.ok) {
      console.log(`[team] send team=${team.id} to=${member.name} not typed (${res.reason})`)
      throw new HttpError(...AGY_SEND_REFUSAL[res.reason ?? 'unreachable']())
    }
    console.log(`[team] send team=${team.id} to=${member.name} ${text.length} chars`)
    // ★ The leader is owed how this turn ends, even if no "done" comes (docs/TEAM.md §9.2 / `agyTeamSafetyNet`)
    agyInstructionSent(member, sentAtMs, before, tag.trim(), beforeMtime)
    return { ok: true, at: new Date().toISOString() }
  }
  const res = await codexMessage(member.sessionId, framed, { lists: codexLists, send: (id, text, images) => codexSend(id, text, images, stillOurs) })
  if (!res) throw new HttpError(409, t('この Codex のセッションは、いま開かれていません。', 'This Codex session is not open right now.'))
  console.log(`[team] send team=${team.id} to=${member.name} ${text.length} chars`)
  return { ok: true, at: res.at }
}

export async function teamRead(ctx: Ctx): Promise<unknown> {
  const team = ledTeam(fromQuery(ctx), ctx)
  const n = Math.min(40, Math.max(1, Number(ctx.url.searchParams.get('last') ?? 10) || 10))
  const remote = remoteOf(team, ctx.url.searchParams.get('member'))
  if (remote) {
    const got = (await forwardToPeer(team, remote, { method: 'POST', path: '/peer/team/read', body: { member: remote.name, last: n }, timeoutMs: 30_000 })) as { text?: unknown }
    // ★★ The other PC's text, in a fence this PC writes (round 1: it reached the lead as is, and could speak as nyan-team)
    return { member: remote.name, text: fromPeerPC(remote.machine, typeof got?.text === 'string' ? got.text : '', 1_000_000) }
  }
  return readMember(team, memberOf(team, ctx.url.searchParams.get('member')), n)
}

/** ★ A member's last `n` messages (a team led here, or hosted here for a lead on another PC / §12) */
export async function readMember(team: Team, member: TeamMember, n: number, maxBytes?: number): Promise<{ member: string; text: string }> {
  let entries: LogEntry[]
  let incomplete = false
  if (member.tool === 'codex') {
    // ★ Back through the history until `n` messages are found or it ends (tool steps cannot hide them / r13–r14 low)
    entries = []
    let before: number | null = null
    for (let page = 0; page < READ_PAGES_MAX; page++) {
      const got = await codexLog(member.sessionId, { before, limit: 100 })
      if (!got) break
      entries = [...got.entries, ...entries]
      if (entries.filter(said).length >= n || got.cursor === null) break
      // ⚠️ A cursor that does not move would loop: stop and say the read is incomplete
      if (before !== null && got.cursor >= before) {
        incomplete = true
        break
      }
      before = got.cursor
      if (page === READ_PAGES_MAX - 1) incomplete = true
    }
  } else if (member.tool === 'agy') {
    // ★ The conversation's own transcript (one per conversation id). ⚠️ Not once the recorded agy is gone or moved on
    if (!liveMember(member) || !agyStateNow(member)) throw new HttpError(409, REFUSAL_TEXT['member-gone']!())
    entries = []
    const path = transcriptPathOf(conversationOf(member.sessionId)!)
    let before: number | undefined
    for (let page = 0; page < READ_PAGES_MAX; page++) {
      const got = await readLogSlice(path, 100, before, agyEntries).catch(() => undefined)
      if (!got) break
      entries = [...got.entries, ...entries]
      if (entries.filter(said).length >= n || got.cursor === null) break
      if (before !== undefined && got.cursor >= before) {
        incomplete = true
        break
      }
      before = got.cursor
      if (page === READ_PAGES_MAX - 1) incomplete = true
    }
  } else {
    // ⚠️⚠️ The member's own process and profile only (codex review r5, medium #3): the same id's transcript in another
    //    profile is not this member's work, and a resumed process is not the member the human picked
    if (!(await memberUnique(member))) throw new HttpError(409, REFUSAL_TEXT['member-gone']!())
    // ⚠️ Exactly one transcript with that id in the member's own profile directory (r6 medium #4)
    const dirs = (await discoverConfigDirs(config().configDirs)).filter((d) => sameDir(d.dir, member.configDir))
    const paths = await transcriptsOf(dirs, member.sessionId)
    if (paths.length > 1) throw new HttpError(409, t('この id の記録が複数あるので読めません', 'More than one transcript has this id; not read.'))
    entries = []
    if (paths[0]) {
      let before: number | undefined
      for (let page = 0; page < READ_PAGES_MAX; page++) {
        const got = await readLogSlice(paths[0], 100, before, toTeamEntries)
        entries = [...got.entries, ...entries]
        if (entries.filter(said).length >= n || got.cursor === null) break
        if (before !== undefined && got.cursor >= before) {
          incomplete = true
          break
        }
        before = got.cursor
        if (page === READ_PAGES_MAX - 1) incomplete = true
      }
    }
  }
  const lines: string[] = []
  // ⚠️ The history readers cut a very long message (Claude 8,000 / Codex 20,000 characters): said, never silent (r12 low)
  const cutAt = member.tool === 'codex' ? 20_000 : 8_000
  for (const e of entries.filter(said).slice(-n)) {
    lines.push(`${e.kind === 'user' ? 'USER' : 'ASSISTANT'}: ${e.text}${e.text.length >= cutAt ? t('\n（この発言は途中で切れているかもしれません）', '\n(this message may be cut)') : ''}`)
  }
  // ★ Whole messages (the report's cut points here for the rest / r11 low #1); bounded by the count asked for
  if (incomplete || lines.length < n) {
    lines.unshift(
      incomplete
        ? t('（履歴を読み切れませんでした。これより前もあります）', '(the history could not be read to the end; there is more before this)')
        : member.tool === 'codex'
          // ⚠️ The agent keeps only the newest part of a long Codex thread (r16 low): not proof that nothing came before
          ? t(`（見つかった発言は ${lines.length} 件だけです。長いスレッドは古い部分を保持していないことがあります）`, `(only ${lines.length} message(s) found; older parts of a long thread may not be kept)`)
          : t(`（見つかった発言は ${lines.length} 件だけです）`, `(only ${lines.length} message(s) found)`),
    )
  }
  // ★ A bound (another PC's read must fit one tunnel frame): the oldest messages go first, said — before fencing
  if (maxBytes !== undefined) {
    let cut = 0
    while (lines.length > 1 && Buffer.byteLength(lines.join('\n\n'), 'utf8') > maxBytes) {
      lines.shift()
      cut++
    }
    if (Buffer.byteLength(lines.join('\n\n'), 'utf8') > maxBytes) {
      // one message alone is too long: its end is kept, cut on a character boundary
      let one = lines[0] ?? ''
      while (Buffer.byteLength(one, 'utf8') > maxBytes) one = one.slice(Math.ceil(one.length / 10))
      lines.splice(0, lines.length, `…${one}`)
    }
    if (cut > 0) lines.unshift(t(`（長すぎるので、古い ${cut} 件を省きました。--last を小さくして読めます）`, `(too long: the oldest ${cut} message(s) were left out; read them with a smaller --last)`))
  }
  return { member: member.name, text: asMemberData(member, lines.join('\n\n'), Number.POSITIVE_INFINITY) }
}

/** Every `<id>.jsonl` under these profiles' projects (not only the first) */
async function transcriptsOf(dirs: readonly { projectsDir: string }[], sessionId: string): Promise<string[]> {
  if (!/^[A-Za-z0-9._-]+$/.test(sessionId)) return []
  const out: string[] = []
  for (const d of dirs) {
    let projects: string[] = []
    try {
      projects = await readdir(d.projectsDir)
    } catch {
      continue
    }
    for (const p of projects) {
      const path = join(d.projectsDir, p, `${sessionId}.jsonl`)
      try {
        if ((await stat(path)).isFile()) out.push(path)
      } catch {
        // not here
      }
    }
  }
  return out
}

function said(e: LogEntry): e is Extract<LogEntry, { kind: 'user' | 'assistant' }> {
  return (e.kind === 'user' || e.kind === 'assistant') && e.text.trim().length > 0
}

/** ★ The members' waiting approvals, and whether the leader may answer each (and why not) */
export async function teamPending(ctx: Ctx): Promise<unknown> {
  const team = ledTeam(fromQuery(ctx), ctx)
  // ★ One member only (the CLI's check before an answer): a member here never waits on another PC, and one elsewhere
  //   asks only its own PC (codex review: an agy lead's proof expired while a slow PC was asked)
  const only = ctx.url.searchParams.get('member') ?? undefined
  const onlyRemote = only !== undefined ? findRemote(team, only) : undefined
  const here = only !== undefined && onlyRemote ? { pending: [] as unknown[] } : await pendingOf(team)
  // ★ Members on other PCs: their own agents list their cards (docs/TEAM.md §12). An unreachable PC is said, not hidden
  const out: unknown[] = [...here.pending]
  const unreachable: string[] = []
  /** PCs with more cards than one answer carries (answer some, then list again) */
  const moreOn: string[] = []
  // ★ All PCs at once, each briefly: a stalled PC must not hold up an answer to a member here (the CLI reads this
  //   list before each approve / codex review)
  const peersAsked = only === undefined ? remotePeers(team) : onlyRemote ? [onlyRemote.peer] : []
  await Promise.all(
    peersAsked.map(async (fp) => {
      const first = team.remote!.find((m) => m.peer === fp)!
      try {
        const r = await forwardToPeer(team, first, { method: 'POST', path: '/peer/team/pending', body: {}, timeoutMs: 8_000 })
        const list = (r as { pending?: unknown; more?: unknown }).pending
        // ★★ Rebuilt field by field here: B's answer is data, never spread as it came (2026-12-08 security review)
        if (Array.isArray(list)) for (const x of list) {
          const card = peerCard(team, fp, x, first.machine)
          if (card) out.push(card)
        }
        const more = (r as { more?: unknown }).more
        if (typeof more === 'number' && more > 0) moreOn.push(`${first.machine} (+${more})`)
      } catch {
        unreachable.push(first.machine)
      }
    }),
  )
  return { pending: out, ...(unreachable.length ? { unreachable } : {}), ...(moreOn.length ? { more: moreOn } : {}) }
}

/**
 * ★★ One card from a member PC's `pending` answer, rebuilt from checked fields (2026-12-08 security review).
 * B's answer used to be spread as it came, so newlines in `member`, `ref` or `why` printed lines outside the data fence
 * that read as nyan's own output to the lead. ⚠️ The member must be this team's member on that very PC.
 */
/**
 * ★★ Cards this PC cut short when it showed them (`fp/member/ref`): the lead may not answer them (round 2 of the
 *   2026-12-08 review: the member PC, which saw them whole, would have taken the answer). Kept small; the oldest go first.
 */
const clippedHere = new Set<string>()
function noteClipped(key: string): void {
  clippedHere.delete(key)
  clippedHere.add(key)
  while (clippedHere.size > 500) clippedHere.delete(clippedHere.values().next().value as string)
}

export function peerCard(team: Team, fp: string, x: unknown, machine: string): Record<string, unknown> | undefined {
  if (typeof x !== 'object' || x === null) return undefined
  const o = x as Record<string, unknown>
  const member = (team.remote ?? []).find((m) => m.name === o.member && m.peer === fp)
  if (!member || typeof o.ref !== 'string' || !/^r[0-9a-f]{10}$/.test(o.ref)) return undefined
  // ★ Anything cut here makes the card "clipped", and not one the lead answers (round 1: a cut option looked whole)
  let cut = false
  const text = (v: unknown, max: number): string => {
    if (typeof v !== 'string') return ''
    if (v.length > max) cut = true
    return revealed(v.slice(0, max))
  }
  const questions = Array.isArray(o.questions)
    ? o.questions.slice(0, 8).flatMap((q) => {
        if (typeof q !== 'object' || q === null) return []
        const qq = q as { question?: unknown; multiSelect?: unknown; options?: unknown }
        if (Array.isArray(qq.options) && qq.options.length > 20) cut = true
        const options = Array.isArray(qq.options) ? qq.options.slice(0, 20).map((op) => text(op, 2000)) : []
        return [{ question: text(qq.question, 2000), multiSelect: qq.multiSelect === true, options }]
      })
    : undefined
  if (Array.isArray(o.questions) && o.questions.length > 8) cut = true
  const tool = text(o.tool, 80).replace(/[\r\n\u2028\u2029]+/g, ' ')
  const summary = text(o.summary, 20_000)
  const cwd = typeof o.cwd === 'string' ? text(o.cwd, 1000) : undefined
  const mayAnswer = o.mayAnswer === true && !cut
  if (cut) noteClipped(`${fp}/${member.name}/${o.ref}`)
  return {
    member: member.name,
    memberTool: member.tool,
    ref: o.ref,
    tool,
    summary,
    ...(cwd !== undefined ? { cwd } : {}),
    ...(o.clipped === true || cut ? { clipped: true } : {}),
    ...(o.hidden === true ? { hidden: true } : {}),
    ...(o.subagent === true ? { subagent: true } : {}),
    ...(questions ? { questions } : {}),
    mayAnswer,
    ...(mayAnswer ? {} : { why: cut ? 'too-long' : typeof o.why === 'string' && /^[a-z][a-z-]{0,39}$/.test(o.why) ? o.why : 'other' }),
    ...(typeof o.at === 'string' && o.at.length <= 40 ? { at: o.at } : {}),
    machine,
  }
}

/** ★ The members' waiting approvals of one team, and whether its lead may answer each (and why not) */
export async function pendingOf(team: Team): Promise<{ pending: unknown[] }> {
  // ★ Cards the PC already answered go first (the hook connection can stay open after a PC answer / r19 medium #1)
  await sweepResolved().catch(() => undefined)
  const out = []
  for (const { info } of pendingWithMeta()) {
    const member = team.members.find((m) => m.sessionId === info.sessionId)
    if (!member) continue
    // ⚠️ Not this member's card (another profile or tool with the same id): not listed at all — its contents are not
    //    the leader's to read (codex review r6, medium #1)
    if (!ownsCard(team, info)) continue
    // ⚠️ Not listed while in its quiet period, as on the phones (r30 medium #2)
    if (isQuiet(info.key)) continue
    const judged = leaderMay(team, info)
    const unique = await memberUnique(member)
    const may = unique ? judged : ({ ok: false, reason: 'member-gone' } as const)
    const shown = cardText(info)
    out.push({
      member: member.name,
      memberTool: member.tool,
      // ★ The name the leader answers with (never the key: it can carry ids the member's CLI chose / r2 high #4)
      ref: cardRef(info),
      tool: revealed(info.toolName),
      // ★ The whole input (a Claude card) or the command/patch (Codex), with its directory (`cardText` / r9 high #3)
      summary: revealed(shown.text),
      // ⚠️ Said, never dropped: what cannot be shown whole is the human's to answer; hidden characters are marked
      ...(shown.clipped || info.detailClipped ? { clipped: true } : {}),
      ...(info.hidden ? { hidden: true } : {}),
      ...(info.subagent ? { subagent: true } : {}),
      ...(info.interaction?.kind === 'question'
        ? {
            questions: info.interaction.questions.map((q) => ({
              question: revealed(q.question),
              multiSelect: q.multiSelect,
              // ★ With each option's description: the label alone ("A", "B") can hide what is chosen (r10 medium #5)
              options: q.options.map((o) => (o.description ? `${revealed(o.label)} — ${revealed(o.description)}` : revealed(o.label))),
            })),
          }
        : {}),
      mayAnswer: may.ok,
      ...(may.ok ? {} : { why: may.reason }),
      at: info.at,
    })
  }
  return { pending: out }
}

export interface ApproveBody extends LeaderBody {
  /** ★ The member the card belongs to (a member on another PC is answered through its PC / §12) */
  member?: unknown
  ref?: unknown
  behavior?: unknown
  /** `"2"` = option 2 of the only question; `"1:3"` = option 3 of question 1 (numbers only / r2 high #4) */
  choices?: unknown
  feedback?: unknown
  notes?: unknown
}

/**
 * ★ Option numbers ⇒ the agent's own labels for that card (the leader never types a label: a label is member text and
 *   would be evaluated by the leader's shell inside quotes / codex review r2, high #4).
 */
export function answersFromChoices(
  info: Pick<PermissionRequest, 'interaction'>,
  choices: unknown,
): { ok: true; answers?: Record<string, string[]> } | { ok: false; reason: string } {
  if (choices === undefined) return { ok: true }
  const list = Array.isArray(choices) ? choices : [choices]
  if (list.length === 0) return { ok: true }
  const qs = info.interaction?.kind === 'question' ? info.interaction.questions : []
  // ⚠️ No prototype: a question named `constructor` or `__proto__` is just a question (r3 low #1)
  const out: Record<string, string[]> = Object.create(null) as Record<string, string[]>
  for (const c of list) {
    const m = /^(?:(\d+):)?(\d+)$/.exec(String(c))
    if (!m) return { ok: false, reason: t('選択肢は番号で指定します（2 か 1:3）', 'Choose options by number (2 or 1:3).') }
    const q = qs[m[1] ? Number(m[1]) - 1 : 0]
    const o = q?.options[Number(m[2]) - 1]
    if (!q || !o) return { ok: false, reason: t(`その番号の選択肢はありません: ${String(c)}`, `No such option: ${String(c)}`) }
    ;(out[q.question] ??= []).push(o.label)
  }
  return { ok: true, answers: out }
}

const REFUSAL_TEXT: Record<string, () => string> = {
  'not-member': () => t('この承認はチームのメンバーのものではありません', 'This approval is not a team member’s.'),
  'not-delegated': () => t('このチームでは承認を任されていません（人が答えます）', 'This team was not given the approvals (the human answers).'),
  expired: () => t('承認を任される期限が切れています（人が答えます）', 'The time to answer approvals is over (the human answers).'),
  'before-grant': () => t('任される前から待っていた承認です（人が答えます）', 'This approval was waiting before the grant (the human answers).'),
  plan: () => t('計画の承認は人が答えます', 'Plan approvals are answered by the human.'),
  'broken-question': () => t('この質問は読み取れないので人が答えます', 'This question cannot be read; the human answers.'),
  'team-command': () => t('nyan team のコマンドなので人が答えます', 'It runs nyan team; the human answers.'),
  'member-gone': () => t('このメンバーはチームを作ったときのセッションではありません（人が答えます）', 'This member is no longer the session the team was made with (the human answers).'),
  quiet: () => t('まだ表示されていない承認です（少し待ってから）', 'Not shown yet (wait a moment).'),
  clipped: () => t('コマンドが長すぎて全体を見せられないので、人が答えます', 'The command is too long to show whole; the human answers.'),
  gone: () => t('もう答えられません（答え済み・取り下げ）', 'It can no longer be answered (answered or withdrawn).'),
  'no-team': () => t('チームはもうありません（解散したか、リーダーが終わった）', 'The team is gone (disbanded, or the leader ended).'),
}

export async function teamApprove(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<ApproveBody>(ctx.req)
  const team = ledTeam(body, ctx)
  // ★ A member on another PC: its own agent judges and answers (every member-side check runs there / §12)
  const forwarded = approveRemote(team, body)
  if (forwarded) return forwarded
  return approveOn(team, body, teamActor(team))
}

/** ★ `approve` for a member on another PC (undefined = not such a member) */
function approveRemote(team: Team, body: ApproveBody): Promise<unknown> | undefined {
  const remote = remoteOf(team, body.member)
  if (!remote) return undefined
  // ★ Whether the lead may answer is the member PC's alone (the person chose it there, on the phone / §12.4)
  if (body.notes !== undefined) throw new HttpError(400, t('リーダーは選択肢の番号だけで答えます（書き足しはできません）', 'The leader answers with option numbers only (no notes).'))
  // ★★ A card this PC showed cut short: what was answered is not what was seen (round 2)
  if (typeof body.ref === 'string' && clippedHere.has(`${remote.peer}/${remote.name}/${body.ref}`)) {
    throw new HttpError(409, t('この承認は長すぎて一部しか見えていないので、人が答えます', 'This approval was too long to show whole here, so the human answers it.'))
  }
  // ★ What the other PC answers is rebuilt (round 1): its words come back as one marked line each
  return forwardToPeer(team, remote, {
    method: 'POST',
    path: '/peer/team/approve',
    timeoutMs: 30_000,
    body: {
      member: remote.name,
      ...(typeof body.ref === 'string' ? { ref: body.ref } : {}),
      ...(typeof body.behavior === 'string' ? { behavior: body.behavior } : {}),
      ...(body.choices !== undefined ? { choices: Array.isArray(body.choices) ? body.choices.map(String) : String(body.choices) } : {}),
      ...(typeof body.feedback === 'string' ? { feedback: body.feedback } : {}),
    },
  }).then((r) => {
    const o = typeof r === 'object' && r !== null ? (r as Record<string, unknown>) : {}
    const word = (k: string) => (typeof o[k] === 'string' ? { [k]: `${remote.machine}: ${peerWords(o[k] as string)}` } : {})
    return { ok: o.ok === true, ...word('note'), ...word('reason') }
  })
}

/**
 * ★ Answer one member's card as the team's lead (a team led here, or hosted here for a lead on another PC / §12).
 * @param actor who answered, for the journal
 */
export async function approveOn(team: Team, body: ApproveBody, actor: string, onlyMember?: string): Promise<unknown> {
  // ⚠️⚠️ Labels only (codex review, medium #6): a Codex question's note can become the whole answer (`isOther`) =
  //    free text from the leader. The phone may write notes; the leader may not.
  if (body.notes !== undefined) throw new HttpError(400, t('リーダーは選択肢の番号だけで答えます（書き足しはできません）', 'The leader answers with option numbers only (no notes).'))
  const ref = str(body.ref)
  if (!ref) throw new HttpError(400, t('答える承認（r…）を指定してください', 'Name the approval to answer (r…).'))
  // ★ Settle what the PC already answered before looking the card up (r19 medium #1); the final check below is on the
  //   exact card generation, with no await before the answer
  await sweepResolved().catch(() => undefined)
  const card = pendingWithMeta().find(
    (p) => p.info.sessionId !== undefined && (onlyMember === undefined || p.info.sessionId === onlyMember) && team.members.some((m) => m.sessionId === p.info.sessionId) && cardRef(p.info) === ref,
  )
  if (!card) return { ok: false, reason: REFUSAL_TEXT['gone']!() }
  const member = team.members.find((m) => m.sessionId === card.info.sessionId)!
  // ⚠️⚠️ The member is still the only process with its id (r2 high #1). Checked before the answer; the guard below
  //    re-judges the very card the answer goes to
  if (!(await memberUnique(member))) return { ok: false, reason: REFUSAL_TEXT['member-gone']!() }
  const built = answersFromChoices(card.info, body.choices)
  if (!built.ok) return { ok: false, reason: built.reason }
  const agyQuestion = card.info.tool === 'agy' && card.info.interaction?.kind === 'question'
  const answer: AnswerBody = {
    key: card.info.key,
    ...(typeof body.behavior === 'string' ? { behavior: body.behavior } : {}),
    ...(built.answers ? { answers: built.answers } : {}),
    ...(typeof body.feedback === 'string' ? { feedback: body.feedback } : {}),
    // ★ An agy question is declined by skipping it (ESC per question; the turn goes on / docs/AGY.md §13)
    ...(agyQuestion && body.behavior === 'deny' ? { skip: true } : {}),
  }
  // ★ An agy card is answered by typing a key: the leader is told whether it went out, as the phone is (taken before
  //   answering: answering starts the typing / `permissionAnswer`)
  const delivery = card.info.tool === 'agy' ? agyDelivery(card.info.key) : undefined
  const r = answerPermission(answer, actor, (target) => {
    if (!target) return { ok: false, reason: REFUSAL_TEXT['gone']!() }
    // ⚠️⚠️ Judged again **now**, with no await before the answer (codex review r3, high #1): the team may have been
    //    disbanded, or its leader may have exited, while the member's uniqueness was being read
    if (teamById(team.id) !== team || !leaderLive(team, teamDeps()) || !leaderSessionNow(team)) return { ok: false, reason: REFUSAL_TEXT['no-team']!() }
    // ⚠️ Still the only process of its profile with that session, judged now (r27 medium #3: a second terminal could
    //    appear while the other profiles were being read)
    if ((member.tool === 'claude' || member.tool === 'agy') && !soleProcessSync(member)) return { ok: false, reason: REFUSAL_TEXT['member-gone']!() }
    const may = leaderMay(team, target)
    return may.ok ? { ok: true } : { ok: false, reason: REFUSAL_TEXT[may.reason]!() }
  }, () =>
    // ★ Asked again right before an agy key (codex review: a disband or the expiry during its settle wait typed it)
    // ⚠️ Quick checks only (file reads, memory): the process checks (`ps` on a Mac) ran in the guard above, at the
    //    answer. A slow check here sat between the card check and the key (codex review rounds 16-17)
    teamById(team.id) === team && team.members.includes(member) && leaderSessionNow(team) && approvalsActive(team),
  )
  if (!r.ok || !delivery) return r
  const d = await settledWithin(delivery, AGY_DELIVERY_WAIT_MS)
  if (d === 'slow') return { ...r, note: t('agy にキーを打っている途中です。nyan team pending で確かめてください', 'Still typing the key into agy; check with nyan team pending.') }
  if (d && !d.ok) return { ok: false, reason: agyDeliveryMessage(d.reason) }
  return r
}

interface MemberBody extends LeaderBody {
  member?: unknown
}

export async function teamRemove(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<MemberBody>(ctx.req)
  const team = ledTeam(body, ctx)
  // ★ A member on another PC: taken out here at once; its PC is told (best effort — its own checks end it there too)
  const remote = remoteOf(team, body.member)
  if (remote) {
    const left = removeRemote(team, remote, 'by the leader')
    broadcast({ type: 'sessions-changed', at: new Date().toISOString() })
    // ★ "Removed" once its PC took it (nothing forwarded before can land after / codex review)
    const told = await wordsTaken(team.id)
    if (!told) console.log(`[team] removed team=${team.id} ${remote.name}: ${remote.machine} has not confirmed`)
    return { ok: true, disbanded: left?.disbanded ?? false, ...(told ? {} : { note: t(`${remote.machine} にはまだ伝わっていません（その PC が自分で外します）`, `${remote.machine} has not heard yet (it will drop the member by itself)`) }) }
  }
  const member = memberOf(team, body.member)
  const left = removeMember(member.sessionId)
  if (left?.disbanded) endTeam(team, 'last member removed')
  console.log(`[team] removed team=${team.id} ${member.name}`)
  broadcast({ type: 'sessions-changed', at: new Date().toISOString() })
  return { ok: true, disbanded: left?.disbanded ?? false }
}

interface DisbandBody extends LeaderBody {
  team?: unknown
}

/**
 * ★ End a team. From the leader (its session) or by the human with the team id (`nyan team disband <id>` in a
 *   terminal: the human's way out, docs/TEAM.md §3). ⚠️ The socket is this user's only (`teamSocket.ts`).
 */
export async function teamDisband(ctx: Ctx): Promise<unknown> {
  const body = await readJsonBody<DisbandBody>(ctx.req)
  const id = str(body.team)
  // ⚠️ `disband <team id>` is the human's (a plain terminal): never from an agy sandbox
  if (id && viaAgySocket(ctx)) throw new HttpError(403, t('disband <team id> は人が普通の端末から使うものです', 'disband <team id> is for a person at a plain terminal.'))
  const team = id ? teamById(id) : ledTeam(body, ctx)
  if (!team) throw new HttpError(404, t('そのチームはありません', 'No such team.'))
  endTeam(team, id ? 'disbanded by id' : 'disbanded by the leader')
  // ★ A team hosted here for a lead on another PC: its PC is told member by member (`left`) and tells its lead (agy)
  if (id && !peerLed(team)) void tellLeader(team, t('[nyan-team] チームは人の操作で解散されました', '[nyan-team] The team was disbanded by the human.'), undefined, { final: true })
  // ★ "Disbanded" once the other PCs took it (nothing forwarded before can land after / codex review); said when not
  const told = await wordsTaken(team.id)
  return { ok: true, ...(told ? {} : { note: t('ほかの PC にはまだ伝わっていません（その PC は自分の確かめで数分以内に外します。それまでは、そこのメンバーの承認は PC かスマホで答えてください）', 'Another PC has not confirmed yet (it drops its members by its own check within minutes; until then answer their approvals on the PC or the phone).') }) }
}

