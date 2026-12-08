// ★★ Teams across PCs — the link between two agents (2026-11-30 / docs/TEAM.md §12 / beta, Plus).
//
// The phone, which every PC already trusts, introduces two of them for one team: the member PC is told "let this
// agent key (the lead's PC) reach these sessions of mine, for this team", and the lead's PC is told "these sessions
// live on that PC, at that relay, with that key". From then on the two agents talk over the relay without the phone,
// for as long as the team lasts — **nothing is written to disk** (an agent restart forgets every grant, as it forgets
// every team / docs/TEAM.md §4.2).
//
// ★ What this file holds (no team logic: that is `teamPeerFlow.ts` and `routes/teamPeer.ts`):
//   1. **grants**: the peer agents this agent lets in now, each for named uses (a team, an open invite). Checked by
//      `auth.ts` at the handshake and **on every request** (`isLivePeerGrant`): a grant that ends cuts its line.
//   2. **links**: this agent dialing a peer agent's relay room as a device (the phone's own handshake, `relayCarrier`),
//      with this agent's static key. One per peer, opened on demand, closed when the grant ends.
//   3. this agent's **boot id** (a restart is another lead: the member PC ends a team whose lead's boot changed).
//
// ⚠️⚠️ A grant lets the peer reach **only `/peer/team/*`** (`auth.ts`, `via:'peer'`), and each of those routes checks
//    that the team is one the grant names (`routes/teamPeer.ts`). It never becomes a device (no sessions list, no
//    keystrokes, no auto-approve, no device admin).
// ⚠️ The peer's key comes from the phone (its QR-learned endpoint) and is pinned in the handshake: the relay cannot
//    stand in for it.

import { createHash, randomBytes } from 'node:crypto'
import { fingerprint, fromBase64Url, importPublicKey, sameBytes, toBase64Url } from '../../shared/crypto.ts'
import { isRelayBase } from '../../shared/relayFrame.ts'
import { connectRelayCarrier, type CarrierLine } from '../../web/src/transport/relayCarrier.ts'
import type { Wire } from '../../web/src/transport/wire.ts'
import { config } from './config.ts'
import { agentKeyAsDevice, agentPublicRaw } from './deviceKey.ts'

/** ★ This agent's run: a restart is another lead (the member PCs end its teams / docs/TEAM.md §12) */
export const BOOT_ID = randomBytes(8).toString('hex')

/** A peer is "there" while it answered within this long (the card marks, whether a report may go to it) */
export const PEER_ALIVE_MS = 90_000
/**
 * A peer unreachable this long is given up: its teams end on this side (the human answers everything again).
 * ⚠️ Also how long a restarted peer goes unnoticed: it refuses our handshake (it forgot the grant), which looks the same
 *    as being off (agy review) ⇒ kept short.
 */
export const PEER_GONE_MS = 3 * 60_000
/** An invite from the phone waits this long for the lead's PC to claim it */
export const INVITE_TTL_MS = 3 * 60_000

export interface PeerGrant {
  /** The peer agent's key fingerprint (= its `deviceId` here) */
  readonly fp: string
  /** Its raw public key, base64url (canonical) */
  readonly key: string
  readonly raw: Uint8Array
  /** Its relay entrance (from the phone) */
  relay: string
  /** Its PC's name (shown only) */
  machine: string
  /** What it is let in for (`team:<id>`, `invite:<id>`): the grant ends with its last use */
  readonly uses: Set<string>
  /** When it last answered or asked (ms) */
  lastOkMs: number
}

const grants = new Map<string, PeerGrant>()

export function resetPeersForTest(): void {
  for (const fp of [...links.keys()]) closePeerLink(fp)
  grants.clear()
  invites.clear()
  setUpBy.clear()
  sendForTest = undefined
  lineForTest = undefined
}

/**
 * ★ Whether this PC may link to other PCs for teams (beta): whenever it uses a relay. No relay ⇒ no link (agents meet
 *   only over relays in this beta).
 * ★★ 2026-12-06 (user decision, no paid plan): no Plus check on our relay any more (it was 2026-11-30 to 12-06).
 *   ⚠️ It never protected anything: this check runs in the agent, which is open source. The relay does the limiting:
 *   a team line is a phone wire of the other PC's room (a slot there, and an entry in the free ledger under this PC's
 *   key), or — with a Plus ticket — a PC line of that account (`relay/src/room.ts` `#tryPeer`), as before.
 */
export function peerPlan(): 'ok' | 'no-relay' {
  return isRelayBase(config().relayUrl ?? '') ? 'ok' : 'no-relay'
}

/**
 * ★ The peer described by the phone, checked: a canonical P-256 key that is not ours, and a relay entrance.
 * ⚠️ Hostile input (any registered phone may send it): nothing here is trusted beyond its shape.
 */
export async function peerOf(o: { key?: unknown; relay?: unknown; machine?: unknown }): Promise<{ key: string; raw: Uint8Array; fp: string; relay: string; machine: string } | undefined> {
  if (typeof o.key !== 'string' || !/^[A-Za-z0-9_-]{80,100}$/.test(o.key)) return undefined
  if (!isRelayBase(o.relay)) return undefined
  let raw: Uint8Array
  try {
    raw = fromBase64Url(o.key)
    // ⚠️ Only the canonical spelling (the same key spelled twice would be two grants / CLAUDE.md §2)
    if (toBase64Url(raw) !== o.key) return undefined
    await importPublicKey(raw)
  } catch {
    return undefined
  }
  if (sameBytes(raw, agentPublicRaw())) return undefined
  const machine = typeof o.machine === 'string' ? o.machine.replace(/[^\p{L}\p{N}._ -]/gu, '').slice(0, 40) : ''
  return { key: o.key, raw, fp: await fingerprint(raw), relay: o.relay, machine: machine || '?' }
}

/** ★ Let a peer in for one more use (a grant for the same key is shared; its relay and name follow the newest word) */
export function grantPeer(p: { key: string; raw: Uint8Array; fp: string; relay: string; machine: string }, use: string, now = Date.now()): PeerGrant {
  let g = grants.get(p.fp)
  if (!g) {
    g = { fp: p.fp, key: p.key, raw: p.raw, relay: p.relay, machine: p.machine, uses: new Set(), lastOkMs: now }
    grants.set(p.fp, g)
  } else if (g.relay !== p.relay) {
    // ⚠️ A new entrance: the old line goes (it dialed the old one)
    g.relay = p.relay
    closePeerLink(g.fp)
  }
  g.machine = p.machine
  g.uses.add(use)
  return g
}

/** ★ One use is over; the grant (and its line, both ways) ends with its last use */
export function releasePeer(fp: string, use: string): void {
  const g = grants.get(fp)
  if (!g) return
  g.uses.delete(use)
  if (g.uses.size > 0) return
  grants.delete(fp)
  // ★ No new request goes out on it from now (`isLivePeerGrant`), and the line is detached at once (a grant made again
  //   dials a fresh one — the old line is bound to the old grant there / agy review), but it closes only once the
  //   requests already on it are answered: the other PC handles them in order, so an `end` queued behind a long send
  //   still lands (codex · agy review: closing at once dropped it)
  const l = links.get(fp)
  links.delete(fp)
  if (!l) return
  const pending = outstanding.get(fp)
  const close = (): void => void l.then((x) => x.close(), () => undefined)
  if (!pending || pending.size === 0) return close()
  void Promise.allSettled([...pending]).then(close)
}

/** Requests on each peer's line still waiting for their answer */
const outstanding = new Map<string, Set<Promise<unknown>>>()

/** Swap a use for another (an invite becoming its team), never leaving the grant use-less in between */
export function renamePeerUse(fp: string, from: string, to: string): void {
  const g = grants.get(fp)
  if (!g) return
  g.uses.add(to)
  g.uses.delete(from)
}

export function peerGrant(fp: string): PeerGrant | undefined {
  return grants.get(fp)
}

export function peerGrants(): PeerGrant[] {
  return [...grants.values()]
}

/** ★ `auth.ts` at a handshake: the grant this key holds now, if any (the object is bound to the connection) */
export function authorizePeer(info: { devicePublicRaw: Uint8Array }): PeerGrant | undefined {
  const g = grants.get(fingerprintSync(info.devicePublicRaw))
  return g && sameBytes(g.raw, info.devicePublicRaw) ? g : undefined
}

/**
 * ★★ The grant bound at the handshake is still the one in force (checked on every request and before every frame —
 *    `auth.ts`). ⚠️ By identity: a grant ended and made again for the same key is another grant (an old line does
 *    not come back to life / same rule as device revocation).
 */
export function isLivePeerGrant(g: PeerGrant): boolean {
  return grants.get(g.fp) === g && g.uses.size > 0
}

/** The peer answered or asked just now */
export function peerSeen(fp: string, now = Date.now()): void {
  const g = grants.get(fp)
  if (g) g.lastOkMs = now
}

/** ★ Whether a peer is there now (answered within `PEER_ALIVE_MS`) */
export function peerAlive(fp: string, now = Date.now()): boolean {
  const g = grants.get(fp)
  return g !== undefined && now - g.lastOkMs < PEER_ALIVE_MS
}

// ── The fingerprint, synchronously ────────────────────────────────────────────────────────────────────────────────
// `shared/crypto.ts` `fingerprint` is async (WebCrypto); the handshake's authorizer is synchronous. Same function
// (SHA-256 of the raw key, base64url) through node:crypto — checked against `fingerprint` by the tests.
export function fingerprintSync(raw: Uint8Array): string {
  return toBase64Url(new Uint8Array(createHash('sha256').update(raw).digest()))
}

// ── Invites (the member PC's half of the phone's introduction) ───────────────────────────────────────────────────

export interface Invite {
  id: string
  /** The lead's PC (its grant holds `invite:<id>` until claimed) */
  fp: string
  /** The team on the lead's PC */
  team: string
  /** The sessions of this PC the phone picked (full ids) */
  sessions: string[]
  /**
   * ★ The process instance each was when the phone picked it (Claude, agy): the join binds the same instance or none
   *   (a session resumed in between is not the one the user picked / codex review)
   */
  procs: { sessionId: string; pid?: number; procStart?: string }[]
  /**
   * ★★ What the **person** chose on the phone for these members: the lead may answer their approvals for this long
   *    (a name of `TEAM_APPROVAL_DURATIONS`), or not at all. The lead's PC has no say in it (round 2: a lead's PC that
   *    reported its own delegation could stretch it / codex review).
   */
  approvals?: '3h' | '24h'
  until: number
  /** Who invited (the journal) */
  by: string
  /** ★ The phone that invited (its full key fingerprint): revoking it cancels the invite and ends what it led to */
  device?: string
  /**
   * ★★ Whether that phone is still registered (`requestStillAuthorized` on its request): checked when the join takes
   *    effect, since a claimed invite is no longer in `invites` for a revocation to cancel (round 1)
   */
  stillAllowed?: () => boolean
}

const invites = new Map<string, Invite>()

/**
 * ★★ Which phone set up each cross-PC member (2026-12-08 security review). A phone admits another PC's key on its own
 *    (`/peer-invite`, adding members from another PC), so revoking that phone must end what it admitted: before, the
 *    other PC kept sending instructions, reading output and answering delegated approvals after the revocation.
 *    Keys: `hosted:<team>/<member>` (B: a member hosted for a lead PC) and `remote:<team>/<member>` (A: a member on
 *    another PC). ⚠️ Per member, one owner (round 1: per link, revoking phone A also ended members phone B added later).
 *    Member names are never reused within a team (`nextName`), so an entry left after its member went matches nothing.
 *    Memory only, like the grants themselves.
 */
const setUpBy = new Map<string, string>()

export function noteSetUpBy(what: string, device: string | undefined): void {
  if (device) setUpBy.set(what, device)
  else setUpBy.delete(what)
}

/** ★ What one phone set up (and forget it): the caller ends each */
export function takeSetUpBy(device: string): string[] {
  const out: string[] = []
  for (const [what, by] of setUpBy) {
    if (by !== device) continue
    out.push(what)
    setUpBy.delete(what)
  }
  return out
}

/** ★ Cancel the invites a phone made (their grants go with them) */
export function cancelInvitesBy(device: string): number {
  let n = 0
  for (const inv of [...invites.values()]) {
    if (inv.device !== device) continue
    cancelInvite(inv.id)
    n++
  }
  return n
}

export function addInvite(i: Omit<Invite, 'id' | 'until'>, now = Date.now()): Invite {
  dropExpiredInvites(now)
  const inv: Invite = { ...i, id: randomBytes(8).toString('hex'), until: now + INVITE_TTL_MS }
  invites.set(inv.id, inv)
  return inv
}

/** ★ Take an invite for this peer and team (once): undefined if unknown, expired or someone else's */
export function claimInvite(id: string, fp: string, team: string, now = Date.now()): Invite | undefined {
  dropExpiredInvites(now)
  const inv = invites.get(id)
  if (!inv || inv.fp !== fp || inv.team !== team) return undefined
  invites.delete(id)
  return inv
}

export function cancelInvite(id: string): Invite | undefined {
  const inv = invites.get(id)
  if (!inv) return undefined
  invites.delete(id)
  releasePeer(inv.fp, `invite:${inv.id}`)
  return inv
}

export function dropExpiredInvites(now = Date.now()): void {
  for (const inv of [...invites.values()]) if (inv.until <= now) cancelInvite(inv.id)
}

// ── Links (this agent dialing a peer's relay room) ───────────────────────────────────────────────────────────────

export interface PeerRequest {
  method: 'GET' | 'POST'
  path: string
  body?: Record<string, unknown>
  timeoutMs?: number
}
export interface PeerResponse {
  status: number
  body?: unknown
}

const links = new Map<string, Promise<{ wire: Wire; close(reason?: string): void }>>()
let sendForTest: ((g: PeerGrant, r: PeerRequest) => Promise<PeerResponse>) | undefined

/** ⚠️ For tests: replace the line (every peer request goes through it) */
/** ★ For tests: the line `link()` dials over (the real dial path, with a fake socket) */
let lineForTest: ((url: string) => CarrierLine) | undefined
export function setPeerLineForTest(f: ((url: string) => CarrierLine) | undefined): void {
  lineForTest = f
}

export function setPeerSendForTest(f: ((g: PeerGrant, r: PeerRequest) => Promise<PeerResponse>) | undefined): void {
  sendForTest = f
}

/** Forget the current line (closing it once what is on it is answered) */
function dropLine(fp: string): void {
  const l = links.get(fp)
  if (!l) return
  links.delete(fp)
  const pending = outstanding.get(fp)
  const close = (): void => void l.then((x) => x.close(), () => undefined)
  if (!pending || pending.size === 0) return close()
  void Promise.allSettled([...pending]).then(close)
}

/**
 * ★ Another program's words (a relay's close reason, the other PC's error) made safe for one log line: no control
 *   characters and no direction marks (no forged or scrambled lines), and short (codex review: never a whole body in the journal)
 */
export function logText(x: unknown): string {
  const raw = x instanceof Error ? x.message : String(x)
  const flat = raw.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ').trim()
  return flat.length > 200 ? `${flat.slice(0, 200)}…` : flat
}

function relayHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return '?'
  }
}

export function closePeerLink(fp: string): void {
  const l = links.get(fp)
  if (!l) return
  links.delete(fp)
  void l.then((x) => x.close(), () => undefined)
}

function link(g: PeerGrant): Promise<{ wire: Wire; close(reason?: string): void }> {
  let l = links.get(g.fp)
  if (l) return l
  // ★ The phone's own carrier: this agent's static key as the device key, the peer's key pinned from the phone
  // ⚠️ A device handshake takes only a non-extractable private key: the static key's device copy (found on two real PCs —
  //    every dial failed before the first byte, and the tests had stubbed the send)
  // ★ Taken before dialling: the line it logs is this dial's (the grant's relay may change later / codex review)
  const started = performance.now()
  const host = relayHost(g.relay)
  const opened: Promise<{ wire: Wire; close(reason?: string): void }> = (async () =>
    connectRelayCarrier({
      base: g.relay,
      agentPublicKey: g.key,
      identity: await agentKeyAsDevice(),
      // ★ Counted as one of this account's PCs, not a phone, when the relay can tell (2026-12-03 / docs/TEAM.md §12.2)
      peer: true,
      onDown: () => {
        if (links.get(g.fp) === opened) links.delete(g.fp)
      },
      ...(lineForTest ? { openLine: lineForTest } : {}),
    }))()
  l = opened
  links.set(g.fp, l)
  l.catch((err: unknown) => {
    if (links.get(g.fp) === l) links.delete(g.fp)
    // ★ Logged here, on the dialling PC: the other PC sees nothing of a handshake that never reached its agent
    //   (a member add failed twice on a real PC with no line on either side)
    console.log(`[team] peer line failed peer=${g.fp.slice(0, 8)} relay=${host} after=${Math.round(performance.now() - started)}ms: ${logText(err)}`)
  })
  return l
}

/**
 * ★ One request to a peer agent (its `/peer/team/*`). Throws when the line cannot be had or the request times out
 *   (the line is then thrown away: the next request dials again). ⚠️ Never retried (an instruction typed twice).
 */
export async function peerRequest(g: PeerGrant, r: PeerRequest): Promise<PeerResponse> {
  const res = await peerRequestOnce(g, r)
  // ★ A 403 is the other PC's auth refusing this line before anything ran (its grant was made again since this line
  //   was opened): once more on a fresh line — a grant that really ended there refuses the new handshake (agy review)
  // ⚠️ If the fresh line is refused too, the grant there really ended: the 403 stands (agy review)
  if (res.status === 403 && !sendForTest && isLivePeerGrant(g)) return peerRequestOnce(g, r).catch(() => res)
  return res
}

async function peerRequestOnce(g: PeerGrant, r: PeerRequest): Promise<PeerResponse> {
  if (!isLivePeerGrant(g)) throw new Error('peer grant ended')
  const p = (async () => (sendForTest ? await sendForTest(g, r) : await (await link(g)).wire.request({ method: r.method, path: r.path, ...(r.body ? { body: r.body } : {}), ...(r.timeoutMs ? { timeoutMs: r.timeoutMs } : {}) })))()
  let set = outstanding.get(g.fp)
  if (!set) outstanding.set(g.fp, (set = new Set()))
  set.add(p)
  void p.then(
    () => undefined,
    () => undefined,
  ).finally(() => {
    set.delete(p)
    if (set.size === 0 && outstanding.get(g.fp) === set) outstanding.delete(g.fp)
  })
  try {
    const res = await p
    // ⚠️ Only a proper answer says the peer is there (a 403: our link there has ended; a 5xx: it is not well / codex · agy)
    if ((res.status >= 200 && res.status < 300) || res.status === 404) peerSeen(g.fp)
    // ★ A 403: this line was let in under a grant that has ended there — the next request dials afresh (agy review)
    if (res.status === 403) dropLine(g.fp)
    return res
  } catch (err) {
    // ⚠️ The line is not thrown away here: one request's timeout must not fail a longer one still running on it (the
    //    wire itself drops a dead line, and its `onDown` forgets it / codex · agy review)
    throw err
  }
}

/**
 * ★ Something for a lead on another PC (`teamHooks.ts` `tellLeader`): the peer puts it into its lead's session the way
 *   it tells its own members' news. @returns whether the peer took it (false ⇒ the caller rings the phone as usual)
 * ⚠️ The guards that ran here (still the member, the card still waits) are not re-run there: a notice may arrive a
 *    moment stale, and the peer's `approve` is then refused by this PC's own checks.
 */
export async function peerTell(
  team: { id: string; leader: { peer: string; boot: string } },
  text: string,
  /**
   * `report`: a member's report, by the member's name (the lead's PC adds the lead's own usage line to it, and tells it
   * only while that member is still in the team / docs/TEAM.md §13)
   */
  opts: { waitForStopped?: boolean; report?: string } = {},
): Promise<boolean> {
  const g = grants.get(team.leader.peer)
  if (!g) return false
  try {
    const r = await peerRequest(g, {
      method: 'POST',
      path: '/peer/team/tell',
      body: { team: team.id, boot: team.leader.boot, text, ...(opts.waitForStopped ? { waitForStopped: true } : {}), ...(opts.report ? { report: opts.report } : {}) },
      timeoutMs: 15_000,
    })
    return r.status === 200 && typeof r.body === 'object' && r.body !== null && (r.body as { ok?: unknown }).ok === true
  } catch (err) {
    console.log(`[team] could not reach the lead's PC team=${team.id}: ${logText(err)}`)
    return false
  }
}
