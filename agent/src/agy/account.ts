// ★ Which Google account agy is signed in to (2026-11-29 / user request: shown on the usage list as Claude's and
//   Codex's are). agy's status line does not say it (only `plan_tier`), but agy writes one line when it signs in, in its
//   own log: `applyAuthResult: email=<e-mail>, authMethod=…` (measured 1.5.19: ~11 KB into each `log/cli-<start>.log`).
// ✅ Accepted (2026-11-29): an agy that signs in to another account while running, after its log passed the 64 KB read
//    here, keeps the old address until it is restarted (the phone groups that agy's quota under the old one meanwhile).
// ⚠️ Only that line is taken (the logs hold other things), only from the head of the newest few logs. ⚠️ Never the
//    OAuth token file. ⚠️ agy's own log format: when it changes nothing is found, and the list shows no e-mail (as
//    before) — never a guess.

import { constants } from 'node:fs'
import { open, lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { agyHome } from './sessions.ts'
import { shownText } from '../usage.ts'

/** How much of a log's head is read (the line was at ~11 KB) */
const HEAD_BYTES = 64 * 1024
/** How many of the newest logs are looked at. ★ 20 (2026-12-07): every agy start writes one, and a reading must find
 *  the sign-in before it (five review runs pushed it out). Heads are read again only when a log changed (`cached`);
 *  ⚠️ no per-file cache of heads (tried: a rewrite, a reused inode or a short read kept a stale head / codex · agy) */
const LOOK = 20
/** A reading is kept this long (the list asks every few seconds) */
const CACHE_MS = 60_000

// glog's prefix (local time, no year): `I1129 08:10:12.375235 …`
// ⚠️ The whole address only: `, authMethod=` must follow it (a head cut inside it gave another address / codex review)
//    The fraction of the second is required (glog always writes it; without it a time would round down / agy review).
const LINE = /^[IWE](\d\d)(\d\d) (\d\d):(\d\d):(\d\d)\.(\d{1,6}) .*applyAuthResult: email=([^\s,]+), authMethod=/gm
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Who signed in, and when (ms) */
export interface AgySignIn {
  email: string
  atMs: number
}

/** ★ Kept while the logs looked at are the same files, unchanged (a new sign-in shows at once / codex review).
 *  `signIns`: every sign-in found, `undefined` = cannot tell (an unreadable log) */
let cached: { at: number; home: string; sig: string; signIns: AgySignIn[] | undefined } | undefined

/**
 * The sign-in in one log's head, if its line is there. `year` comes from the log's name (glog writes none); a line
 * dated later in the year than the name's month (a log started on Dec 31 and signed in on Jan 1) is the next year.
 */
export function signInInLog(head: string, year: number, month: number): AgySignIn | undefined {
  // ★ The latest sign-in in the log (one agy can sign in again / agy review)
  return latest(signInsInLog(head, year, month), Infinity)
}

/** Every sign-in line in one log's head (see `signInInLog`) */
export function signInsInLog(head: string, year: number, month: number): AgySignIn[] {
  const out: AgySignIn[] = []
  for (const m of head.matchAll(LINE)) {
    const email = shownText(m[7], 254)
    if (!email || email !== m[7] || !EMAIL.test(email)) continue
    const mo = Number(m[1])
    const y = mo < month ? year + 1 : year
    // ★ With the fraction of the second (two sign-ins in one second / codex review)
    const atMs = new Date(y, mo - 1, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])).getTime() + Number(`0.${m[6]}`) * 1000
    if (Number.isFinite(atMs)) out.push({ email, atMs })
  }
  return out
}

/** The latest of `list` at or before `asOfMs` */
function latest(list: readonly AgySignIn[], asOfMs: number): AgySignIn | undefined {
  let best: AgySignIn | undefined
  for (const s of list) if (s.atMs <= asOfMs && (!best || s.atMs > best.atMs)) best = s
  return best
}

async function readHead(path: string): Promise<string | undefined> {
  // ⚠️ A plain file of ours, judged on the file opened (never through a link, never waiting on a FIFO)
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = await fh.stat()
    if (!st.isFile()) return undefined
    const buf = Buffer.alloc(Math.min(HEAD_BYTES, st.size))
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await fh.close()
  }
}

/**
 * The latest sign-in agy made on this machine (by the line's own time: an agy started first can sign in last / codex
 * review), or undefined (not found / cannot tell). With `readingAtMs`: the account of a usage reading taken then
 * (`signInForReading`).
 */
export async function agyAccount(home: string = homedir(), now: number = Date.now(), readingAtMs?: number): Promise<AgySignIn | undefined> {
  const list = await agySignIns(home, now)
  if (!list) return undefined
  return readingAtMs === undefined ? latest(list, Infinity) : signInForReading(list, readingAtMs)
}

/** A status write this close after a sign-in may still be the old login's (codex review) */
const SWITCH_GRACE_MS = 1000

/**
 * ★★ The account a usage reading taken at `readingAtMs` belongs to (2026-12-07), or undefined (cannot tell).
 *   agy writes a sign-in line **at every start** (measured: 12 launches, 12 lines, one account), so "the latest sign-in"
 *   was nearly always after the last reading once any agy had started (a review's `agy -p`), and the reading lost its
 *   account: the phone could not put one login's PCs together.
 *   ⇒ The latest sign-in more than a second before the reading — **and only when every sign-in after that point names
 *   the same account** (codex · agy review: a switch near or after the reading, or a restart as another login, must
 *   leave the reading without an account, as before, never lend it one).
 */
export function signInForReading(list: readonly AgySignIn[], readingAtMs: number): AgySignIn | undefined {
  if (!Number.isFinite(readingAtMs)) return undefined
  const cut = readingAtMs - SWITCH_GRACE_MS
  const before = latest(list, cut)
  if (!before) return undefined
  const who = before.email.toLowerCase()
  return list.some((s) => s.atMs > cut && s.email.toLowerCase() !== who) ? undefined : before
}

async function agySignIns(home: string, now: number): Promise<AgySignIn[] | undefined> {
  const found: AgySignIn[] = []
  try {
    const dir = join(agyHome(home), 'log')
    // `cli-YYYYMMDD_HHMMSS.log`: the name sorts by start time
    const names = (await readdir(dir)).filter((n) => /^cli-\d{8}_\d{6}\.log$/.test(n)).sort().reverse().slice(0, LOOK)
    // (identity, size, contents and permissions: a chmod changes only ctime / codex review)
    const sizes = await Promise.all(names.map((n) => lstat(join(dir, n)).then((s) => `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`, () => '?')))
    const sig = names.map((n, i) => `${n}=${sizes[i]}`).join('|')
    if (cached && cached.home === home && cached.sig === sig && now - cached.at < CACHE_MS) return cached.signIns
    for (const n of names) {
      try {
        const head = await readHead(join(dir, n))
        if (head !== undefined) found.push(...signInsInLog(head, Number(n.slice(4, 8)), Number(n.slice(8, 10))))
      } catch (err) {
        // (a link is not agy's own log: skipped)
        if ((err as NodeJS.ErrnoException).code === 'ELOOP') continue
        // ⚠️ An unreadable log may hold a later sign-in (another login): cannot tell ⇒ no account (codex review)
        cached = { at: now, home, sig, signIns: undefined }
        return undefined
      }
    }
    cached = { at: now, home, sig, signIns: found }
    return found
  } catch {
    return undefined
  }
}

/** (tests) forget the reading */
export function resetAgyAccountForTest(): void {
  cached = undefined
}
