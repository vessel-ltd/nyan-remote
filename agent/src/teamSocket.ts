// ★★ The team socket (`nyan team …` / docs/TEAM.md §4.1 / codex design review, high #2).
//
// `/team/*` is served **only here**: a Unix socket in the state directory (`~/.nyan-remote/team.sock`).
// ⚠️⚠️ Not on 127.0.0.1:7777 with the hook token: while the agent is stopped, **another OS user can listen on 7777**
//    and collect the token a CLI sends; with the team routes that token could type into this user's sessions.
//    A socket inside a directory only this user can open needs no token: the directory is the lock.
// ⚠️ The directory is checked before listening (not a link, ours, closed to others); otherwise no socket is opened and
//    the teams are simply unavailable (the rest of the agent runs as before).
// ⚠️ One agent per state directory (as for every other state file): a second agent never takes a live socket away,
//    but two agents racing over the same leftover at the same instant are not arbitrated.
// ⚠️ Codex's sandbox refuses Unix sockets as it refuses TCP (measured 2026-11-18): a Codex lead's `nyan team` runs
//    outside it through the rule nyan update writes (docs/TEAM.md §10.2).
// ★★ agy's sandbox is the other way round (2026-11-29 / docs/TEAM.md §10.7): a second socket, in its own folder
//    (`<state>/agy-team/`), is mounted read-only into every agy sandbox by the permission nyan update writes, and an agy
//    lead's `nyan team` runs **inside** its sandbox through it. ⚠️ Every agy sandbox can reach it ⇒ it serves only an agy
//    lead's own routes (never `create`, `list` or `disband <id>`), and each caller proves its conversation first
//    (`teamAgyProof`: a code only that conversation's sandbox can read).

import { lstat, chmod, mkdir, unlink } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect } from 'node:net'
import { join } from 'node:path'
import { t } from '../../shared/i18n.ts'
import { HttpError, json, Router, type Ctx } from './router.ts'
import {
  AGY_SOCKET_LOGIN,
  teamAgyProof,
  teamApprove,
  teamCandidates,
  teamCreate,
  teamDisband,
  teamList,
  teamPending,
  teamRead,
  teamRemove,
  teamSend,
  teamStatus,
} from './routes/team.ts'
import { stateDir } from './state.ts'
import { sweepTeamsNow } from './teamHooks.ts'
import { privateDirProblem, privateDirReal } from './privateDir.ts'

export const TEAM_SOCKET_NAME = 'team.sock'
/** AF_UNIX path limit is 104 (mac) / 108 (Linux) bytes; keep a margin */
export const MAX_SOCKET_PATH = 100

export function teamSocketPath(dir = stateDir()): string {
  return join(dir, TEAM_SOCKET_NAME)
}

/** ★ The agy sandboxes' folder (its socket, and the copy of the team command they run) */
export const AGY_TEAM_DIR = 'agy-team'
export function agyTeamDir(dir = stateDir()): string {
  return join(dir, AGY_TEAM_DIR)
}

/**
 * ★ The agy sandboxes' routes: an agy lead's own (never `create` — it goes out of the sandbox through agy's own
 *   approval —, never the human's `list`), and the proof of a conversation every call starts with
 */
export function buildAgyTeamRouter(): Router {
  const r = new Router()
  r.post('/team/agy-proof', teamAgyProof)
  r.get('/team/candidates', teamCandidates)
  r.get('/team/status', teamStatus)
  r.post('/team/send', teamSend)
  r.get('/team/read', teamRead)
  r.get('/team/pending', teamPending)
  r.post('/team/approve', teamApprove)
  r.post('/team/remove', teamRemove)
  r.post('/team/disband', teamDisband)
  return r
}

export function buildTeamRouter(): Router {
  const r = new Router()
  r.get('/team/candidates', teamCandidates)
  r.post('/team/create', teamCreate)
  r.get('/team/status', teamStatus)
  r.get('/team/list', teamList)
  r.post('/team/send', teamSend)
  r.get('/team/read', teamRead)
  r.get('/team/pending', teamPending)
  r.post('/team/approve', teamApprove)
  r.post('/team/remove', teamRemove)
  r.post('/team/disband', teamDisband)
  return r
}

/** Whether a directory may hold the socket (`privateDir.ts`: the leaf private, every ancestor unchangeable by others) */
export async function dirProblem(dir: string, uid = process.getuid?.()): Promise<string | undefined> {
  return privateDirProblem(dir, uid)
}

const IDENTITY = { login: 'team-socket', deviceId: 'team-socket', via: 'local-hook' } as const
/** ★ A request through the agy sandboxes' socket (the routes tell it by this login: `viaAgySocket`) */
const AGY_IDENTITY = { login: AGY_SOCKET_LOGIN, deviceId: AGY_SOCKET_LOGIN, via: 'local-hook' } as const

async function handle(router: Router, req: IncomingMessage, res: ServerResponse, identity: Ctx['identity'] = IDENTITY): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', 'http://team')
    const m = router.match(req.method ?? 'GET', url.pathname)
    if (!m) {
      json(res, 404, { error: 'not found' })
      return
    }
    const ctx: Ctx = { req, res, url, params: m.params, identity }
    const result = await m.handler(ctx)
    if (!res.headersSent) json(res, 200, result ?? { ok: true })
  } catch (err) {
    if (res.headersSent) {
      res.destroy()
      return
    }
    if (err instanceof HttpError) {
      json(res, err.status, { error: err.message })
      return
    }
    console.error('[team] unhandled error:', err)
    json(res, 500, { error: 'internal error' })
  }
}

/** Whether something accepts connections on that socket now */
function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect(path)
    const timer = setTimeout(() => {
      sock.destroy()
      resolve(true) // a socket that neither refuses nor accepts: treat as taken (never unlink what may be live)
    }, 1000)
    sock.once('connect', () => {
      clearTimeout(timer)
      sock.destroy()
      resolve(true)
    })
    sock.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      // ⚠️ Only a definite "nobody listens" is a leftover (r6 medium #5); any other error: leave it alone
      resolve(err.code !== 'ECONNREFUSED')
    })
  })
}

/**
 * Open the team socket. Never throws: a problem is logged and the teams stay unavailable.
 * @returns the server (to close on shutdown), or undefined
 */
let socketUp = false
/** ★ Whether the main team socket (and its sweep timer) is running (`index.ts` runs the sweep itself otherwise) */
export function teamSocketUp(): boolean {
  return socketUp
}

export async function startTeamSocket(dir = stateDir(), kind: 'main' | 'agy' = 'main'): Promise<Server | undefined> {
  const warn = (why: string): undefined => {
    if (kind === 'agy') {
      console.warn(t(`[team] agy 用のチームのソケットを開けません（${why}）。agy はリーダーになれません`, `[team] Cannot open the agy team socket (${why}). agy cannot lead a team.`))
    } else console.warn(t(`[team] チームのソケットを開けません（${why}）。/nyan-team は使えません`, `[team] Cannot open the team socket (${why}). /nyan-team is unavailable.`))
    return undefined
  }
  // ★ The agy folder is ours to make (private), inside the checked state directory
  if (kind === 'agy') {
    try {
      await mkdir(dir, { mode: 0o700 })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return warn(err instanceof Error ? err.message : String(err))
    }
  }
  // ⚠️ Bound at the directory's **real** path (r2 high #2): a link on the given path could be swapped after the check
  const checked = privateDirReal(dir)
  if (!checked.ok) return warn(checked.problem)
  const path = teamSocketPath(checked.real)
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH) return warn('path too long')
  // ⚠️ A leftover socket from the last run is removed; anything else at that name is left alone (never unlink a file
  //    we did not make)
  try {
    const st = await lstat(path)
    if (!st.isSocket()) return warn('something else is at the socket path')
    // ⚠️ Another agent (another port, the same state directory) may be listening there: never take its socket away
    //    (codex review r5, medium #5). Only a socket nobody answers on is a leftover.
    if (await answers(path)) return warn('another agent is listening on the team socket')
    await unlink(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return warn(err instanceof Error ? err.message : String(err))
  }
  const router = kind === 'agy' ? buildAgyTeamRouter() : buildTeamRouter()
  const server = createServer((req, res) => void handle(router, req, res, kind === 'agy' ? AGY_IDENTITY : IDENTITY))
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(path, () => {
        server.off('error', reject)
        resolve()
      })
    })
    await chmod(path, 0o600)
  } catch (err) {
    server.close()
    return warn(err instanceof Error ? err.message : String(err))
  }
  if (kind === 'agy') {
    console.log(t('[team] agy 用のチームのソケットを開きました', '[team] agy team socket open'))
    return server
  }
  // ★ Delegations end on time even if nobody calls (`sweepTeamApprovals`)
  setInterval(() => void sweepTeamsNow().catch(() => undefined), 30_000).unref()
  socketUp = true
  console.log(t('[team] チームのソケットを開きました', '[team] Team socket open'))
  return server
}
