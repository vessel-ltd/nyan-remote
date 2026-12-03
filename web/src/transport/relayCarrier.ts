// Step 6-③b② of ③: **the PWA-side carrier** (connects to the relay, handshakes, and builds a `relayWire`).
//
// ★ It has one job: **give the route (`Wire` in `relay.ts`) a "real line"**.
//   `relay.ts` only knows envelope round trips, not lines (`RelayCarrier` is passed in from outside).
//
// ★★ **The tunnel's first message (handshake) is raw, not an envelope** (same contract as the agent side's `relayLink.ts`):
//
// ```
//   device → agent : [init]              ← raw (the first message of `shared/crypto.ts`)
//   agent → device : [reply][confirm]    ← in this order (⚠️ if swapped the handshake never completes)
//   afterwards     : tunnel envelopes (`shared/tunnel.ts`)
// ```
//
// ★★ **Buffer what arrives "from right after connecting"**.
//   ⚠️⚠️ Attaching the receiver after waiting **loses the first message that arrived** (actually hit in the relay smoke test).
//   ⇒ Attach the receiver first and process in order on **one chain** (the handshake is async, so without serialization
//      a `confirm` arriving while `reply` is being processed **gets dropped**).
//
// ⚠️⚠️ **Agent impersonation can't happen in principle** (the agent public key passed to `startHandshake` was
//    exchanged directly via QR / §14.1.2.5). ⇒ The relay only knows "from which key to which key".
//
// ★★ **The relay may ask this phone to prove its key** (2026-09-27 / the free tier without sign-in / `shared/relayAuth.ts`):
//   our relay counts "one machine per phone" by the phone's public key, so it challenges the phone once, right after the wire
//   opens. The challenge can cross the handshake's first message in flight; the type byte tells it from the agent's reply, and
//   the relay holds the crossing message until the proof is in. A phone on a self-hosted relay is never challenged.
//   ⚠️ Answered only during the handshake phase and only once; the answer uses `relayProof` (the same one the agent uses:
//      HKDF over ECDH with a relay-chosen ephemeral key = no session key can be derived from it / `shared/crypto.ts`).
//
// ⚠️ Not yet present (stated honestly / **not written ahead of time**):
//   ⬜ reconnection (④ of ③b; for now, on drop it shows the reason and ends)
//   ⬜ a `probeUrl` equivalent (reachability via relay is decided when `kind` is added in ④)
//   ⬜ backpressure (`bufferedAmount` isn't checked)

import {
  exportPublicKey,
  finishHandshake,
  fromBase64Url,
  relayProof,
  startHandshake,
  type Handshake,
  type KeyPair,
  type PendingSession,
  type Session,
} from '../../../shared/crypto.ts'
import { answerContext, decodeDeviceChallenge, encodeDeviceProof, relayBinding } from '../../../shared/relayAuth.ts'
import { RELAY_PING, RELAY_PING_MS, relayUrl } from '../../../shared/relayFrame.ts'
import { relayWire, type RelayWire } from './relay.ts'
import type { Wire } from './wire.ts'
import { pickBilingual, t } from '../../../shared/i18n.ts'
import { errorOfKind, type DownKind } from './unreachable.ts'

/** A line carrying one envelope at a time (⚠️ **must preserve order**. The real one is a WebSocket) */
export interface CarrierSocket {
  send(bytes: Uint8Array): void
  close(code?: number, reason?: string): void
}

/** ⚠️ Things that happen on the line (★ only the `WebSocket` events this file looks at) */
export interface LineEvent {
  data?: unknown
  code?: number
  reason?: string
}

/**
 * ★ **Minimal shape** of a real WebSocket (⚠️ only tests swap it).
 *
 * ⚠️⚠️ Without this, the wiring itself — "**buffer before open, close on drop, stop the heartbeat**" —
 *    could only be observed by the smoke test against a real relay (named by codex round 4).
 */
export interface CarrierLine {
  send(data: Uint8Array | string): void
  close(): void
  addEventListener(
    type: 'message' | 'open' | 'error' | 'close',
    listener: (ev: LineEvent) => void,
  ): void
}

export interface RelayCarrier {
  /**
   * The route after the handshake completes.
   *
   * ⚠️ Failures (refused, timed out, line dropped) **reject with a reason**
   *    = the text to show on screen goes in as-is.
   */
  readonly ready: Promise<Wire>
  /** Hand over one byte sequence received by the line (⚠️⚠️ **doesn't throw**; no exceptions inside the receiver) */
  receive(bytes: Uint8Array): void
  /**
   * The line dropped (⚠️ we don't close it). ★ Ends pending requests **with the reason**.
   * ★ `kind`: `unreachable` = never got through to the relay/agent (the list shows it as "offline", not as an error);
   *   `free-slot` = the relay refused because this phone's free slot is another machine (`unreachable.ts`)
   */
  down(reason: string, kind?: DownKind): void
  /**
   * ★ Wait until received envelopes **have been processed**.
   *
   * ⚠️ Needed for the same reason as `relayLink.flush`: receiving is processed async on one chain, so
   *    without waiting, "not yet reached the screen" gets misread as "didn't arrive".
   */
  flush(): Promise<void>
  /** Close from our side (= `down` + close the line) */
  close(reason?: string): void
}

/** ⚠️ Same as `http.ts` (if the wait time varied by route, behavior would look different to the user) */
const TIMEOUT_MS = 10_000

export type { DownKind }

/** ★ Relay close codes that mean "this phone's free slot is elsewhere" (`CLOSE.freeUsed` / `CLOSE.freeMoved` in `relay/src/room.ts`) */
const FREE_SLOT_CLOSE_CODES: readonly number[] = [4008, 4011]
/**
 * ★ The relay's device-limit close (`CLOSE.tooMany` in `relay/src/room.ts`; its reason carries the limit, "台数の上限です（5台まで）").
 *   Shown as the reason itself plus how to free a slot (2026-12-01 / user request; it showed as a plain "offline").
 */
const DEVICE_LIMIT_CLOSE = 4002

function text(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * ★ Handshake over a given line (**doesn't create the line itself** = tests can pass a fake line).
 *
 * ⚠️ `identity` is **this device's key** (`web/src/identity.ts`, `extractable: false`).
 * ⚠️ `agentPublicKey` is **the agent public key from the QR** (base64url).
 */
export function openRelayCarrier(o: {
  socket: CarrierSocket
  identity: KeyPair
  agentPublicKey: string
  /**
   * ★★ The relay URL this wire dialed (the v2 key proof is bound to its host and room / 2026-11-10 / `relayBinding`).
   * ⚠️ Required: without it the phone could only answer unbound proofs, which our relay refuses.
   */
  url: string
  /** ⚠️ Handshake wait and per-request wait (for tests; not passed from screens) */
  timeoutMs?: number
  onDown?: (reason: string) => void
}): RelayCarrier {
  /** ★ Where we are (⚠️ once `dead`, never comes back) */
  let phase: 'reply' | 'confirm' | 'open' | 'dead' = 'reply'
  /** ★ The relay's key challenge was answered (⚠️ once per wire: a second one is not a relay keeping the contract) */
  let proved = false
  let handshake: Handshake | undefined
  let pending: PendingSession | undefined
  let wire: RelayWire | undefined

  let settleReady!: (w: Wire) => void
  let breakReady!: (err: Error) => void
  const ready = new Promise<Wire>((resolve, reject) => {
    settleReady = resolve
    breakReady = reject
  })
  // ⚠️ Don't make it an "unhandled rejection" even if no one is waiting (the caller's `catch` still works)
  void ready.catch(() => undefined)

  // ⚠️⚠️ **The handshake has a timeout too** (otherwise, if the agent stays silent, **the screen waits forever**)
  const timer = setTimeout(() => {
    // ★ By design the agent doesn't return why it refused the handshake (no plaintext outside envelopes) ⇒ mention both likely causes
    //   (measured: an unregistered device was refused all night, yet the screen only said "timed out")
    down(
      t(
        '握手が終わりません（時間切れ）。このマシンにこの端末が登録されていないか、agent が止まっている可能性があります',
        'Handshake did not finish (timed out). This device may not be registered on this machine, or the agent may be stopped',
      ),
    )
  }, o.timeoutMs ?? TIMEOUT_MS)

  function down(reason: string, kind?: DownKind): void {
    if (phase === 'dead') return
    const wasOpen = phase === 'open'
    phase = 'dead'
    clearTimeout(timer)
    // ★ If open, tell the route (pending requests end **with the reason** = no 10s wait)
    if (wasOpen) wire?.fail(reason, kind)
    else breakReady(errorOfKind(reason, kind))
    o.onDown?.(reason)
  }

  function close(reason?: string): void {
    down(reason ?? t('接続を閉じました', 'Connection closed'))
    try {
      o.socket.close()
    } catch {
      // ⚠️ Even if closing fails, cleanup is done
    }
  }

  /**
   * ★★ One chain. **Its head is "send the first message"** (= structurally no branch processes a reply before sending).
   */
  let chain: Promise<void> = (async () => {
    // ⚠️⚠️ The key from the QR is **hostile input from the camera** (if unreadable, don't start the handshake)
    const agentRaw = fromBase64Url(o.agentPublicKey)
    handshake = await startHandshake(o.identity, agentRaw)
    o.socket.send(handshake.message)
  })().catch((err: unknown) => {
    down(t(`握手を始められません: ${text(err)}`, `Could not start the handshake: ${text(err)}`))
  })

  async function handle(bytes: Uint8Array): Promise<void> {
    if (phase === 'dead') return
    if (phase === 'reply') {
      // ★★ The relay's key challenge (2026-09-27). ⚠️ Only here (before the agent's reply) and only once
      const challenge = decodeDeviceChallenge(bytes)
      if (challenge.ok) {
        if (proved) return down(t('relay が証明を2回 求めました', 'The relay asked for the key proof twice'))
        proved = true
        try {
          // ★★ v2: bound to the host this wire dialed and the room (a forwarding relay's proof does not verify at ours)
          const tag = await relayProof(
            o.identity.privateKey,
            challenge.value.relayPublicRaw,
            challenge.value.nonce,
            answerContext(challenge.value.v, 'device', relayBinding(o.url)),
          )
          o.socket.send(encodeDeviceProof({ devicePublicRaw: await exportPublicKey(o.identity.publicKey), tag, v: challenge.value.v }))
        } catch (err) {
          return down(t(`鍵の証明を作れません: ${text(err)}`, `Could not produce the key proof: ${text(err)}`))
        }
        return
      }
      try {
        pending = await finishHandshake(handshake as Handshake, bytes)
      } catch (err) {
        return down(t(`握手できませんでした: ${text(err)}`, `Handshake failed: ${text(err)}`))
      }
      phase = 'confirm'
      return
    }
    if (phase === 'confirm') {
      let session: Session
      try {
        // ★★ A `Session` can't be obtained without going through `accept` (§14.1.2.6, item 4)
        session = await (pending as PendingSession).accept(bytes)
      } catch (err) {
        return down(t(`確認できませんでした: ${text(err)}`, `Could not confirm: ${text(err)}`))
      }
      wire = relayWire({
        session,
        carrier: { send: (frame) => o.socket.send(frame) },
        ...(o.timeoutMs === undefined ? {} : { timeoutMs: o.timeoutMs }),
        // ★★ **If the route dies, close the line too** (2026-09-15 / codex round 4, medium #6).
        //   ⚠️⚠️ When the agent sends "close the whole tunnel" (revocation etc.), `deliver`
        //      handled it correctly and returns `{ok:true}` = **without this the carrier doesn't notice**.
        //      The line stays open while the route stays dead ⇒ **it never reconnects**.
        onDead: (reason) => close(reason),
      })
      phase = 'open'
      clearTimeout(timer)
      settleReady(wire)
      return
    }
    const result = await (wire as RelayWire).deliver(bytes)
    // ⚠️⚠️ An envelope breaking the contract (tampered, unknown kind). **Close the whole line**
    //    (`relay.ts` doesn't know the line, so only here can it be closed)
    if (!result.ok) close(result.reason)
  }

  function receive(bytes: Uint8Array): void {
    // ★ "Don't receive after it's over" is checked at the head of `handle` (⚠️ writing it here too gives
    //   **the same result** = an unkillable guard / mutation N8 on 2026-09-15)
    chain = chain.then(() => handle(bytes)).then(
      () => undefined,
      (err: unknown) => {
        down(t(`受け取れませんでした: ${text(err)}`, `Could not receive: ${text(err)}`))
      },
    )
  }

  async function flush(): Promise<void> {
    // ⚠️ The chain only carries "order" (it swallows failures), so wait twice to catch **what was added inside**
    await chain
    await chain
  }

  return { ready, receive, down, close, flush }
}

/**
 * ★ Connect to the relay with a real WebSocket.
 *
 * ⚠️⚠️ **Only this file may construct a WebSocket** (same position as `http.ts`;
 *    checked mechanically by `web/src/discipline.test.ts`). Neither `relay.ts` nor `agent.ts` knows the line.
 * ⚠️ **We can't tell precisely** why it fails to connect (the browser hides 503 / 429 before the upgrade)
 *    ⇒ the text includes "the agent may not be connected".
 */
export async function connectRelayCarrier(o: {
  /** relay entrance (e.g. `wss://nyan-relay.example.workers.dev`) */
  base: string
  /** Agent public key from the QR (base64url) */
  agentPublicKey: string
  identity: KeyPair
  timeoutMs?: number
  onDown?: (reason: string) => void
  /** ⚠️ Heartbeat interval (for tests and smoke; not passed from screens) */
  pingMs?: number
  /** ⚠️ For tests (default is a real WebSocket) */
  openLine?: (url: string) => CarrierLine
  /** ★ Ask the relay to move this phone's free slot to this machine (`f=1` / pairing and the "use this machine for free" button) */
  takeover?: boolean
  /** ★ An agent's team line: ask to be counted as one of this account's PCs, not a phone (`k=1` / 2026-12-03 / `teamPeer.ts`) */
  peer?: boolean
}): Promise<{ wire: Wire; close(reason?: string): void }> {
  // ★ `p=1` = this phone answers the relay's key proof (2026-09-27). ⚠️ Old and self-hosted relays ignore it
  const url = relayUrl(o.base, 'device', o.agentPublicKey, {
    proof: true,
    ...(o.takeover ? { takeover: true } : {}),
    ...(o.peer ? { peer: true } : {}),
  })
  const ws = (o.openLine ?? realLine)(url)

  // ★★ Buffer anything sent before open (⚠️ the handshake's first message may be ready before `open`)
  let live = false
  const queued: Uint8Array[] = []
  const carrier = openRelayCarrier({
    ...o,
    url,
    socket: {
      send: (bytes) => {
        if (live) ws.send(bytes)
        else queued.push(bytes)
      },
      close: () => ws.close(),
    },
  })
  // ★★ Attach the receiver **first** (⚠️ attaching later loses the first message that arrived)
  ws.addEventListener('message', (ev) => {
    // ⚠️ Text isn't carried (the relay also rejects text)
    if (typeof ev.data === 'string') return
    carrier.receive(new Uint8Array(ev.data as ArrayBuffer))
  })
  // ★★ **Keep-alive heartbeat** (③ of ③b / `shared/relayFrame.ts`).
  //   ⚠️⚠️ Sending a heartbeat with content every 5s means **the relay's DO can't hibernate**
  //      (= exceeds the free tier). ⇒ Keep it alive with a **text** pair the relay answers by itself.
  //   ⚠️ The returned pong is **text**, so the receiver above drops it (it isn't an envelope).
  let beat: ReturnType<typeof setInterval> | undefined
  ws.addEventListener('open', () => {
    live = true
    for (const bytes of queued.splice(0, queued.length)) ws.send(bytes)
    beat = setInterval(() => {
      try {
        ws.send(RELAY_PING)
      } catch {
        // ⚠️ Closing. Cleanup is done by the `close` listener
      }
    }, o.pingMs ?? RELAY_PING_MS)
  })
  ws.addEventListener('error', () => {
    // ★ Most often the PC is simply off (the relay refuses with 503 when its agent is not connected) ⇒ "unreachable", shown as a
    //   quiet offline line. ⚠️ The browser hides the refusal's reason (503 / 429 / 402), so the line's details list the other checks.
    carrier.down(t('relay 経由で繋がりません', 'Cannot reach it through the relay'), 'unreachable')
  })
  ws.addEventListener('close', (ev) => {
    if (beat !== undefined) clearInterval(beat)
    // ★ The relay sends "English / Japanese", so show only the current language's side.
    //   ⚠️ The guesses are for a close **without** a reason (the browser hides a refusal before the upgrade); a reason from the
    //      relay (device limit, free tier, update the app) already says what to do, so it is shown alone
    const why = ev.reason ? `: ${pickBilingual(ev.reason)}` : ''
    // ★ "This phone's free slot is another machine" is a state with its own screen (the connections page offers to move it)
    const kind: DownKind | undefined = typeof ev.code === 'number' && FREE_SLOT_CLOSE_CODES.includes(ev.code) ? 'free-slot' : undefined
    if (ev.code === DEVICE_LIMIT_CLOSE && ev.reason) {
      const said = pickBilingual(ev.reason)
      carrier.down(
        t(`${said}。ほかのスマホやブラウザのタブでこのアプリを閉じると空きます`, `${said}. Close the app on another phone or browser tab to free a slot`),
        kind,
      )
      return
    }
    carrier.down(
      ev.reason
        ? t(`relay の線が切れました（${ev.code ?? ''}${why}）`, `The relay connection dropped (${ev.code ?? ''}${why})`)
        : t(
            `relay の線が切れました（${ev.code ?? ''}）。agent が繋がっていないか、台数の上限かもしれません`,
            `The relay connection dropped (${ev.code ?? ''}). The agent may not be connected, or the device limit may be reached`,
          ),
      kind,
    )
  })
  try {
    const wire = await carrier.ready
    return { wire, close: (reason) => carrier.close(reason) }
  } catch (err) {
    // ★★ **A line that failed the handshake is always closed** (2026-09-15 / codex round 4, medium #5).
    //   ⚠️⚠️ Otherwise, for a revoked device etc. **lines pile up with every request**, and
    //      **we eat relay's device slots (8) ourselves so real phones can't connect**.
    //      ⚠️ The heartbeat timer is also cleaned up by the `close` listener.
    carrier.close(t('握手できませんでした', 'Handshake failed'))
    throw err
  }
}

/** ★ The real line (⚠️ **the only place allowed to construct a WebSocket** / discipline.test.ts) */
function realLine(url: string): CarrierLine {
  const ws = new WebSocket(url)
  ws.binaryType = 'arraybuffer'
  return {
    send: (data) => ws.send(data),
    close: () => ws.close(),
    addEventListener: (type, listener) =>
      ws.addEventListener(type, (ev: Event) => listener(ev as unknown as LineEvent)),
  }
}
