// ★★ Push notifications for agy conversations (2026-11-20 / docs/AGY.md §9).
//
// Input: the rows of this machine's agys, looked at whenever a status file changes (`watch.ts`).
// Output: at most one push per turn and state — "needs you" (a card is up), "done", "failed" — in the list's words.
//
// The rules (the same as Codex's `codex/notify.ts` where they apply):
//  1. ⚠️⚠️ The words come from the row (`statusLabel(row.status)`): the list and the notification cannot disagree.
//  2. ⚠️⚠️ "Done" only when the turn ended with the model's answer (`pending.ts` `turnEnd(...).answered`). A turn
//     stopped with ESC, or ended by declining a card, also ends idle (agy sends nothing that tells them apart), and
//     its transcript ends without an answer ⇒ nothing is sent (someone stopped it by hand).
//  3. Only changes are told: the first look after the agent starts is the baseline — except a card waiting then, which
//     rings ("needs you" is always something to do; codex review: a card that appeared while the agent was down, or
//     whose auto-approve grant the restart ended, stayed silent). Accepted: a restart rings a still-waiting card again.
//  4. Same turn and same words ⇒ not sent again; for "needs you", same card (each card rings once, like a Claude
//     approval). ⚠️ Remembered only when a send succeeded. The turn is the last USER_INPUT's step.
//     ★ For "done", same answer too (2026-12-11): a prompt can be answered twice — "running in the background, I will
//     report" and, when that task ends, the real result (agy goes on by itself, no new USER_INPUT). Each answer is told.
//  4b. ★ A send that reached no device is tried again while the row stays in that state (at most every
//     `RETRY_MS`; codex review: a short push outage left a card waiting with no ring at all, since only changes are told).
//  5. Never conversation content: the title goes through `notificationText`, which only lets AI titles through.
//  6. ⚠️ A look that waited behind a slow push does not speak for a state a newer look no longer shows (codex review:
//     a "needs you" sent after the card had been declined on the PC). The newer look handles its own state.
//     ⚠️ Read again before every send (a send inside the same look can be the slow one).
//  7. A conversation that appears already answered rings "done" when the answer is newer than the previous look
//     (7b: or when the same answer an `idle` look stood on is now `done` — a child's closing record became readable)
//     (a first turn that started and ended between two looks / codex review); an old answer of a resumed
//     conversation does not.
//  9. ⚠️ No "done" when another agy wrote into the conversation during the turn (its visit mark / `agyOthersWrote`):
//     the shared transcript's last answer may be that agy's, while this one's turn was declined.
// 10. A long turn whose prompt is out of the transcript tail: the prompt is looked for further back (`lastTurnStart`,
//     cached by the file's size) when the rows are read, so every look knows the turn (codex review).
// 11. ★ A card the phone answered but whose key did not land comes back (`cards.ts` rule 4c) ⇒ `owe` rings "needs you"
//     again on a look that sees it waiting (the phone had closed the old one when it denied).
// 12. ★ A card auto-approve is answering (`cards.ts` rule 5b / `quiet`) does not ring "needs you". If its key does not
//     land, the card goes to the phone and `owe` rings it (rule 11).
//  8. ★ The rows come from each agy's own state (`agyOwnRows`: the agys holding their conversation's lock), not
//     from the per-conversation file a second agy on the same conversation can overwrite.

import type { NotifyFields, SessionSummary } from '../../../shared/types.ts'
import { statusLabel } from '../../../shared/types.ts'
import { conversationOf, transcriptPathOf } from './sessions.ts'
import { readTailRecords, turnEnd, type TurnEnd } from './pending.ts'

export interface AgyNotifyDeps {
  /** The listed agy rows now */
  rows(): Promise<SessionSummary[]>
  /** ★ A stop at a limit about to be told (the usage history counts it once per conversation and stop) */
  onLimit?(sessionId: string, stop: string): void
  /**
   * Rule 7b: whether this conversation's answer stands after children that reported and finished well
   * (`agyChildrenSettled`). Absent ⇒ rule 7b never rings.
   */
  childrenSettled?: (sessionId: string) => boolean
  home: string
  /**
   * Build the payload (the one text builder) and send it. Returns how many devices got it.
   * @param current asked right before each device's send (`sendToAll`'s guard): false = the state moved on, not sent
   */
  /** @param at this completion's turn and answer, when known (a team member's phone fallback checks that answer / codex review) */
  send(row: SessionSummary, fields: NotifyFields, current?: () => boolean, at?: { turn: number; at: number; answer?: number }): Promise<number>
  tail?: (path: string) => Record<string, unknown>[]
  log?: (line: string) => void
  now?: () => number
  /**
   * ★ The row's state and turn right now, read from the files (the sender's guard: a look can be behind, or missed when
   * a file event was lost)
   */
  statusNow?: (sessionId: string) => { status: string; turn: number | undefined; card?: string } | undefined
  /** ★ Whether another agy wrote into this conversation since `since` (rule 9); undefined = cannot tell now. Absent = never */
  othersWrote?: (sessionId: string, since: number) => Promise<boolean | undefined> | boolean | undefined
  /** ★ The turn's prompt looked for further back, when the tail did not hold it (rule 10). Absent = not looked for */
  turnStart?: (sessionId: string) => { turn: number; at: number } | undefined
  /**
   * ★ Rule 12: whether this card (`cardOf`) is being answered by auto-approve. undefined = cannot tell now (held back
   * for the next looks, at most `QUIET_UNSURE_MAX`, then rung). Absent = never
   */
  quiet?: (sessionId: string, card: string) => boolean | undefined | Promise<boolean | undefined>
}

interface Sent {
  turn: number | undefined
  label: string
  /** For "needs you": which card (each card of a turn rings once / rule 4) */
  card?: string
  /** For "done": the answer's step (`TurnEnd.answeredStep` / rule 4) */
  answer?: number
}

const ACTIVE = new Set(['working', 'waiting'])
const MAX_REMEMBERED = 500
/** How long a conversation missing from the looks is still remembered (a lock probe that failed for a while) */
export const MISSING_KEEP_MS = 60_000
/** Rule 4b: how often a push that reached nobody is tried again */
export const RETRY_MS = 30_000

interface Snapshot {
  at: number
  items: { row: SessionSummary; end: TurnEnd }[]
}

interface Owed {
  status: string
  turn: number | undefined
  /** For "needs you": the card (what decides whether it is still the same one) */
  card?: string
  label: string
  nextAt: number
  /** Rule 12: how many looks in a row could not tell whether auto-approve is answering this card */
  unsure?: number
  /** For "done": the answer it is for (a retry for another answer, or one no read can confirm, is not sent / rule 4) */
  answer?: number
}

/** Rule 12: looks that may hold back a "needs you" while it cannot be told whether auto-approve answers it */
export const QUIET_UNSURE_MAX = 3

/**
 * ★ Whether the row's state belongs to the transcript's newest prompt. The prompt's time is whole seconds, so a state
 * written in the same second may be the previous turn's (a prompt queued while agy worked goes in the moment the
 * turn ends / codex review) ⇒ the newest turn's only when the model already wrote something after the prompt, or the
 * state was written a whole second later.
 */
/**
 * ★★ Which card a "needs you" is about: the write of the agy's own state file that said a card is up (`lastActivity` of
 * an own row). agy writes its state once per card and not again while it stays up (measured: unchanged for 20 s), and
 * no other agy writes that file — unlike the shared transcript, whose last call can be another agy's (codex review,
 * rounds 31–33). ⚠️ A terminal resize while a card is up may write it again: that card then rings once more.
 * ★ A question (`ask_question`) is named by the transcript write that posed it instead (`agyOwnRows` /
 *   `agyQuestionAt`): a background subagent's progress rewrites the state file while it stays up.
 */
/** The card named `a` began after the one named `b` (names are ISO times); unreadable ⇒ yes (rings as before) */
function laterCard(a: string, b: string | undefined): boolean {
  const ta = Date.parse(a)
  const tb = b === undefined ? NaN : Date.parse(b)
  return !(Number.isFinite(ta) && Number.isFinite(tb)) || ta > tb
}

function cardOf(row: Pick<SessionSummary, 'status' | 'lastActivity'>): string | undefined {
  return row.status === 'waiting' ? row.lastActivity : undefined
}

/** A `done` row's answer step, when read (rule 4) */
function answerOf(row: Pick<SessionSummary, 'status'>, end: TurnEnd): { answer?: number } {
  return row.status === 'done' && end.answered && end.answeredStep !== undefined ? { answer: end.answeredStep } : {}
}

/** ★ For "done", the same answer when both are known (codex review: a stale look sent answer A while B was current) */
function answerMatches(a: number | undefined, b: number | undefined, to: string): boolean {
  return to !== 'done' || a === undefined || b === undefined || a === b
}

function stateOfTurn(row: Pick<SessionSummary, 'lastActivity'>, end: TurnEnd | undefined): boolean {
  if (end?.turnAt === undefined) return true
  const at = Date.parse(row.lastActivity)
  return at >= end.turnAt + 1000 || (at >= end.turnAt && end.afterPrompt === true)
}

/**
 * ★ Whether a row first seen at a limit is news: its error or its turn was written since the previous look.
 * ⚠️ Records only: a reopened conversation gets a fresh status file, so its time says nothing about the error (codex).
 *    A limit always has its error record (words only), so there is always something to go by; undated ⇒ quiet.
 */
export const NEW_SINCE_SLACK_MS = 3000

function newSince(end: { erroredAt?: number; turnAt?: number }, prevAt: number | undefined): boolean {
  if (prevAt === undefined) return false
  // ⚠️ 3 s of slack: agy writes whole seconds, and its status line reaches us up to ~1 s later (codex)
  const since = (t: number | undefined): boolean => t !== undefined && t >= prevAt - NEW_SINCE_SLACK_MS
  return since(end.erroredAt) || since(end.turnAt)
}

export class AgyNotifier {
  readonly #deps: AgyNotifyDeps
  /** session → its status and turn at the last look */
  #last: Map<string, { status: string; turn: number | undefined; card?: string; idleAnswer?: number; answer?: number; missingSince?: number }> | undefined
  #sent = new Map<string, Sent>()
  /** Rule 4b: session → the push still owed for its current state */
  #owed = new Map<string, Owed>()
  #chain: Promise<void> = Promise.resolve()
  /** The newest look asked for (rule 6) */
  #newest: Promise<Snapshot> | undefined
  /** When the previous applied look was taken (rule 7) */
  #lastAt: number | undefined
  /** Rule 11: session → the request to ring again (its number) */
  #ringAgain = new Map<string, { seq: number; nextAt: number; card: string | undefined; once?: true }>()
  #ringSeq = 0
  /** The newest snapshot's states, as soon as it is read (rule 6, the sender's guard) */
  #seen = new Map<string, { status: string; turn: number | undefined; card?: string; answer?: number }>()
  #seenAt = -Infinity

  constructor(deps: AgyNotifyDeps) {
    this.#deps = deps
  }

  /**
   * Rule 11: ring "needs you" again for this conversation (its card came back after a key that did not land). Sent on a
   * look that sees it waiting, past the "same turn, same words" rule; dropped once it is not waiting.
   */
  owe(sessionId: string, card: string, once = false): void {
    // ★ For that card (its own state write, as `cardOf`): another card is told in its own right (codex review)
    // ★ `once`: only if that card has not rung yet (an auto-answer that failed: a "needs you" already sent or on its
    //   way for it is enough / codex review: it rang twice)
    this.#ringAgain.set(sessionId, { seq: ++this.#ringSeq, nextAt: 0, card, ...(once ? { once: true } : {}) })
  }

  /**
   * Look once. ⚠️ The rows and transcripts are read **now**, and the looks are then handled one at a time in order
   * (codex review: read when the queue got to them, a slow push let two looks of a `done → working → done` both see
   * `done`, and the second turn's "done" was never sent).
   */
  look(): Promise<void> {
    const snap = this.#snapshot()
    this.#newest = snap
    const next = this.#chain.then(async () => this.#apply(await snap)).catch((err: unknown) => {
      this.#deps.log?.(`[agy] notify failed: ${err instanceof Error ? err.message : String(err)}`)
    })
    this.#chain = next
    return next
  }

  async #snapshot(): Promise<Snapshot> {
    const at = (this.#deps.now ?? Date.now)()
    const rows = await this.#deps.rows()
    const snap: Snapshot = {
      at,
      items: rows.map((row) => {
        const conv = conversationOf(row.sessionId)
        let end: TurnEnd = conv ? turnEnd((this.#deps.tail ?? readTailRecords)(transcriptPathOf(conv, this.#deps.home))) : { answered: false }
        // Rule 10: a long turn's prompt out of the tail ⇒ looked for further back (cached by the file's size)
        if (end.turn === undefined) {
          const deep = this.#deps.turnStart?.(row.sessionId)
          if (deep) end = { ...end, turn: deep.turn, turnAt: deep.at }
        }
        return { row, end }
      }),
    }
    // ★ The newest state seen, for the sender's guard (rule 6: a push already on its way stops when it moved on)
    if (at >= this.#seenAt) {
      this.#seenAt = at
      this.#seen = new Map(snap.items.map((x) => [x.row.sessionId, { status: x.row.status, turn: x.end.turn, card: cardOf(x.row), ...answerOf(x.row, x.end) }]))
    }
    return snap
  }

  async #apply(snap: Snapshot): Promise<void> {
    const rows = snap.items.map((x) => x.row)
    const ends = new Map(snap.items.map((x) => [x.row.sessionId, x.end]))
    const before = this.#last
    // ★ The turn a state belongs to: the new prompt's only when the state was written after it (else the previous
    //   look's turn is kept, so the real change of that new turn is still news later)
    const now = new Map(
      rows.map((r) => {
        const e = ends.get(r.sessionId)
        const after = stateOfTurn(r, e)
        const card = cardOf(r)
        // ★ The answer an `idle` row stands on (rule 7b), only when it was held there at the end of a turn seen running
        //   (or kept from such a look): an old turn's answer read `idle` at the start or after it was `done` is not
        //   armed (agy review: it rang an old turn's "done")
        const was = before?.get(r.sessionId)
        const armed =
          r.status === 'idle' &&
          e?.answered === true &&
          e.answeredAt !== undefined &&
          before !== undefined &&
          ((was !== undefined && ACTIVE.has(was.status)) ||
            // ★ another answer of the same prompt after a `done` (agy went on by itself; its children outlive it / codex)
            (was?.answer !== undefined && was.turn === e.turn && e.answeredStep !== undefined && e.answeredStep !== was.answer && after) ||
            (was?.status === 'idle' && was.idleAnswer === e.answeredAt) ||
            // ★ a recent answer after a `done` look that read none (as `answerNowRead` / codex review: an unreadable
            //   start-up look, then the answer held `idle` for a child's closing record, rang nothing)
            (was?.status === 'done' &&
              was.answer === undefined &&
              (was.turn === undefined || was.turn === e.turn) &&
              e.answeredStep !== undefined &&
              after &&
              this.#lastAt !== undefined &&
              e.answeredAt >= this.#lastAt - 1000) ||
            // ★ a new turn already over when first seen (its running looks fell between two looks / codex review)
            (was !== undefined && was.turn !== undefined && e.turn !== undefined && e.turn !== was.turn && after) ||
            // ★ a conversation's first turn seen already over (no row, or an `idle` row with no turn before): only one
            //   whose prompt or answer came after the previous look (the start-up baseline stays quiet / codex · agy)
            ((was === undefined || (was.status === 'idle' && was.turn === undefined)) &&
              after &&
              this.#lastAt !== undefined &&
              ((e.turnAt !== undefined && e.turnAt >= this.#lastAt - 1000) || e.answeredAt >= this.#lastAt - 1000)))
        // ⚠️ A transcript not read at all (no turn): the turn and its answer are kept too (codex review: done(A) →
        //    unreadable → done(B) lost B; an armed rule 7b was lost the same way)
        const unread = e?.turn === undefined && was?.turn !== undefined
        //    ★ Also when the read finds the same turn but no answer (a failed tail, the prompt found deeper / codex review)
        const keepArmed =
          r.status === 'idle' && was?.status === 'idle' && was.idleAnswer !== undefined && e?.answeredAt === undefined && (unread || e?.turn === was.turn)
        const held = armed ? { idleAnswer: e.answeredAt! } : keepArmed ? { idleAnswer: was.idleAnswer } : {}
        // ★ The answer a `done` stands on (rule 4: a second answer of the same prompt is news). ⚠️ Kept from the previous
        //   look for the same turn when this read has none (a look between the row and its continuation's first call
        //   forgot it, and the second answer then seen `done` was not news / codex review)
        // ⚠️ Only a `done` look's answer (codex review: an answer read while the row still said `working` was taken as
        //    told, and the `done` after one unreadable look was no longer news)
        //    ⚠️ And only with its turn read (codex review: an answer whose prompt lookup failed replaced A unmatched)
        const read = r.status === 'done' && after && e?.answered === true && e.turn !== undefined ? e.answeredStep : undefined
        const keptAnswer = read ?? (was?.answer !== undefined && (unread || was.turn === (after ? e?.turn : was.turn)) ? was.answer : undefined)
        const answer = keptAnswer === undefined ? {} : { answer: keptAnswer }
        return [r.sessionId, { status: r.status, turn: unread ? was.turn : after ? e?.turn : before !== undefined ? before.get(r.sessionId)?.turn : e?.turn, ...(card !== undefined ? { card } : {}), ...held, ...answer }] as const
      }),
    )
    // ★ A conversation missing from this look (a lock probe that failed, a file being rewritten) is carried over for a
    //   while instead of read as gone: otherwise its "working" was forgotten and the completion seen after it was not
    //   news, and owed pushes were dropped (codex review). Gone for `MISSING_KEEP_MS` ⇒ forgotten.
    const seenAt = (this.#deps.now ?? Date.now)()
    const kept = new Map<string, { status: string; turn: number | undefined; card?: string; idleAnswer?: number; answer?: number; missingSince?: number }>(now)
    for (const [id, was] of before ?? []) {
      if (now.has(id)) continue
      const since = was.missingSince ?? seenAt
      if (seenAt - since < MISSING_KEEP_MS) kept.set(id, { ...was, missingSince: since })
    }
    this.#last = kept
    const prevAt = this.#lastAt
    this.#lastAt = snap.at
    // Rule 3: the baseline tells only the cards waiting now
    const baseline = before === undefined
    const prior = before ?? new Map<string, { status: string; turn: number | undefined; card?: string; idleAnswer?: number; answer?: number }>()
    const nowMs = (this.#deps.now ?? Date.now)()
    // a push owed for a state or turn that is over is dropped (codex review: an old turn's "done" was retried after the
    // next turn had been stopped)
    for (const [id, o] of this.#owed) {
      // a conversation only missing for now keeps what it is owed
      if (!now.has(id) && kept.has(id)) continue
      const n = now.get(id)
      // ★ "needs you" by its card (a second agy's prompt can change the turn of the same card / codex review)
      const same = o.status === 'waiting' && o.card !== undefined ? n?.card === o.card : n?.turn === o.turn
      // ★ "done" for another answer of the same prompt (codex review)
      if (n?.status !== o.status || !same || !answerMatches(n?.answer, o.answer, o.status)) this.#owed.delete(id)
    }
    // ⚠️ By the newest look, not this one (a queued older look must not drop a ring asked for since / codex review)
    for (const [id, ring] of this.#ringAgain) {
      const seen = this.#seen.get(id)
      // (a look not yet showing that card keeps it: the request can come before the look that sees the card)
      if (seen && (seen.status !== 'waiting' || seen.card !== ring.card) && seen.status !== 'working') this.#ringAgain.delete(id)
    }
    const latestOf = async (id: string): Promise<{ status: string; turn: number | undefined; card?: string; answer?: number } | undefined> => {
      const x = (this.#newest ? await this.#newest : snap).items.find((y) => y.row.sessionId === id)
      return x && { status: x.row.status, turn: x.end.turn, card: cardOf(x.row), ...answerOf(x.row, x.end) }
    }
    // ★ For "needs you", the same card too (a queued alert for a card already answered is not sent for the next one)
    const sameCard = (a: string | undefined, b: string | undefined, to: string): boolean => to !== 'waiting' || a === b
    // ★ For "needs you" the card alone decides, not the turn (a look that could not read the transcript had another turn
    //   for the same card, and its push was dropped for good / codex review)
    const sameTurn = (a: number | undefined, b: number | undefined, to: string): boolean => to === 'waiting' || a === b
    for (const row of rows) {
      if (baseline && row.status !== 'waiting') continue
      const from = prior.get(row.sessionId)
      const to = row.status
      const end = ends.get(row.sessionId)
      if (!end || !conversationOf(row.sessionId)) continue
      const owed = this.#owed.get(row.sessionId)
      // ★ A new turn counts as news even when the state looks the same (codex review: a turn that started and ended
      //   between two looks — a missed file event, then the 5 s timer — showed `done` both times and was never told)
      //   ⚠️ Only when the state was written after the turn's prompt: a look between agy writing a new prompt and
      //      rewriting its state would pair the new turn with the old state (an old error told as the new turn's /
      //      codex review)
      const stateAfterTurn = stateOfTurn(row, end)
      const newTurn = from !== undefined && from.turn !== undefined && end.turn !== undefined && end.turn !== from.turn && stateAfterTurn
      // ★ The same prompt answered again (2026-12-11): agy went on by itself after a background task of its own ended, and
      //   that second part began and ended between two looks (`done` both times). Same turn, another answer step
      const newAnswer =
        to === 'done' &&
        from?.status === 'done' &&
        !newTurn &&
        from.turn === end.turn &&
        from.answer !== undefined &&
        end.answered &&
        end.answeredStep !== undefined &&
        end.answeredStep !== from.answer &&
        stateAfterTurn
      const cardKey = cardOf(row)
      // ★ Another card while it still waits (the `working` between two cards was not seen / codex review)
      //   ⚠️ A name going back is an older wait still up after a newer one ended: not new when a "needs you" reached the
      //      phone since it began (codex · agy review: a subagent's approval left behind an answered question rang
      //      again). ⚠️ One that never reached it is (codex · agy review: a failed push for both left the older silent)
      const lastSent = this.#sent.get(row.sessionId)?.card
      const covered = cardKey !== undefined && lastSent !== undefined && !laterCard(cardKey, lastSent)
      const newCard = to === 'waiting' && from?.status === 'waiting' && cardKey !== undefined && cardKey !== from.card && (laterCard(cardKey, from.card) || !covered)
      // ★ For "needs you" the card alone decides (a second agy's prompt can make the same card look like a new turn's /
      //   codex review); other states go by turn
      // ★ A `done` whose answer was not read, now with a recent one (codex review: a start-up look with a failed tail,
      //   then the second answer written before the next look). An older answer stays quiet
      const answerNowRead =
        to === 'done' &&
        from?.status === 'done' &&
        from.answer === undefined &&
        // (or a look that read neither its turn: the file not readable then / codex review)
        (from.turn === end.turn || from.turn === undefined) &&
        end.answered &&
        // ⚠️ A step read now: an answer whose step is never read cannot be told apart from the one the look before
        //    missed (codex review: the same record rang on the next look)
        end.answeredStep !== undefined &&
        end.answeredAt !== undefined &&
        prevAt !== undefined &&
        end.answeredAt >= prevAt - 1000
      const fresh = from === undefined || from.status !== to || (to === 'waiting' ? newCard : newTurn || newAnswer || answerNowRead)
      // Rule 11
      let ring = to === 'waiting' ? this.#ringAgain.get(row.sessionId) : undefined
      if (ring?.once && ring.card !== undefined && this.#sent.get(row.sessionId)?.card === ring.card) {
        this.#ringAgain.delete(row.sessionId)
        ring = undefined
      }
      // ⚠️ A failed ring waits like any owed push (`RETRY_MS`), not every look; meanwhile the usual rules apply
      const again = ring && ring.nextAt <= nowMs && ring.card === now.get(row.sessionId)?.card ? ring : undefined
      if (again !== undefined) {
        // rings whatever was sent before
      } else if (!fresh) {
        // Rule 4b: the same state, with a push still owed for it
        if (!owed || owed.nextAt > nowMs) continue
        // ★ A "done" owed for one answer: retried only once a read shows that answer (codex review: a read with no answer
        //   matched the earlier answer by turn, and the owed one was dropped for good); another answer drops it
        if (owed.answer !== undefined && to === 'done') {
          const a = end.answered ? end.answeredStep : undefined
          if (a === undefined) {
            owed.nextAt = nowMs + RETRY_MS
            continue
          }
          if (a !== owed.answer) {
            this.#owed.delete(row.sessionId)
            continue
          }
        }
      } else if (to === 'rate-limited' && (from === undefined || from.status === 'idle') && !newSince(end, prevAt)) {
        // ★ A row seen for the first time at a limit, or coming from idle, rings only when its turn or its error is
        //   newer than the last look (as rule 7 for "done"): reopening an old conversation whose last turn stopped at a
        //   limit stays quiet, also when agy says `authenticating` first (codex · agy review). A turn that hit the limit
        //   between two looks still rings.
        continue
      } else if (to === 'error' && from?.status === 'rate-limited' && !stateAfterTurn) {
        // ★ A new prompt reached the transcript before agy rewrote its old `error` state: the limit's error is no longer
        //   last, so the row reads "failed" for a moment. Not news (agy review); the new turn speaks for itself.
        continue
      } else if (to === 'waiting' || to === 'error' || to === 'rate-limited') {
        // fall through to send
      } else if (to === 'done' && from !== undefined && (ACTIVE.has(from.status) || newTurn || newAnswer)) {
        // Rule 2
        if (!end.answered) continue
      } else if (
        to === 'done' &&
        // ★ also a `done` whose answer was not read (codex review: a start-up look with a failed tail, then the second
        //   answer written before the next look, was never told); an older answer stays quiet (the time below)
        (from === undefined || from.status === 'idle' || (from.status === 'done' && from.answer === undefined && (from.turn === end.turn || from.turn === undefined))) &&
        end.answered &&
        end.answeredAt !== undefined &&
        prevAt !== undefined &&
        end.answeredAt >= prevAt - 1000
      ) {
        // Rule 7 (★ also from `idle`: a parent whose children outlived its answer is idle, and its next answer can
        //   come before a look sees it working / codex review)
      } else if (
        to === 'done' &&
        from?.status === 'idle' &&
        from.idleAnswer !== undefined &&
        end.answered &&
        end.answeredAt === from.idleAnswer &&
        from.turn === end.turn &&
        this.#deps.childrenSettled?.(row.sessionId) === true
      ) {
        // Rule 7b: the same answer, held as `idle` while a child's closing record was not readable yet (it reported and
        //   finished well: `agyChildrenOutlived`), is now this turn's end (codex review: working → idle → done rang
        //   nothing). ⚠️ Only when the children are confirmed to have reported and finished well now
        //   (`childrenSettled`): any other change on the same answer (a failed child missing from the index) does not
        //   ring. Rule 4 still keeps one "done" per turn.
      } else {
        continue
      }
      // Rule 12 (asked only for a "needs you" about to go out)
      if (to === 'waiting' && cardKey !== undefined && again === undefined && this.#deps.quiet) {
        const q = await this.#deps.quiet(row.sessionId, cardKey)
        const l = statusLabel(row.status)
        if (q === true) {
          // ★ Asked again on every look while the card waits: an auto-answer that fails without telling (its record
          //   dropped by a look that could not read the transcript) is then rung (codex review: it stayed silent)
          if (l) this.#owed.set(row.sessionId, { status: to, turn: now.get(row.sessionId)?.turn, card: cardKey, label: l, nextAt: nowMs })
          continue
        }
        // ⚠️ Cannot tell (the cards' lock probe failed): held back for the next looks, then rung (codex review: it rang
        //    for a card the next look auto-answered)
        if (q === undefined) {
          const was = this.#owed.get(row.sessionId)
          const n = (was?.card === cardKey ? (was.unsure ?? 0) : 0) + 1
          if (n <= QUIET_UNSURE_MAX && l) {
            this.#owed.set(row.sessionId, { status: to, turn: now.get(row.sessionId)?.turn, card: cardKey, label: l, nextAt: nowMs, unsure: n })
            continue
          }
        }
      }
      // Rule 9: a "done" read from a transcript another agy wrote into during this turn may be the other one's answer
      if (to === 'done') {
        if (end.turnAt === undefined) continue
        const others = this.#deps.othersWrote ? await this.#deps.othersWrote(row.sessionId, end.turnAt) : false
        if (others === true) continue
        if (others === undefined) {
          // ⚠️ Cannot tell now (a lock probe failed): tried again later, not dropped (codex review)
          const l = statusLabel(row.status)
          const a = end.answered ? end.answeredStep : undefined
          if (l) this.#owed.set(row.sessionId, { status: to, turn: now.get(row.sessionId)?.turn, ...(a !== undefined ? { answer: a } : {}), label: l, nextAt: nowMs + RETRY_MS })
          continue
        }
      }
      const label = statusLabel(row.status)
      if (!label) continue
      // ⚠️ Only with a stable name for the stop (its turn, else its error record's time): a status file's time moves
      if (to === 'rate-limited') {
        // ★ Only the error record that ended the turn names the stop (the same while the status file catches up, and
        //   on a retry after a read that missed it / codex review). Without its time the stop is not counted: one
        //   missing stop is accepted, a stop counted under two names is not (user decision 2026-11-27).
        const stop = end.erroredAt !== undefined ? `e${end.erroredAt}` : undefined
        if (stop !== undefined) this.#deps.onLimit?.(row.sessionId, stop)
      }
      // Rule 6
      const l = await latestOf(row.sessionId)
      const doneAnswer = to === 'done' && end.answered ? end.answeredStep : undefined
      const owedFor = { ...(cardKey !== undefined ? { card: cardKey } : {}), ...(doneAnswer !== undefined ? { answer: doneAnswer } : {}) }
      // ⚠️ The newest look lacks it (a probe that failed), or (for "done") cannot read the turn or the answer the state
      //    stands on: cannot tell ⇒ owed, tried again (not dropped / codex review: a second answer seen by a look that
      //    waited, while the newer look could not read the transcript, was lost)
      const unsure = !l || (to === 'done' && l.status === to && ((l.turn === undefined && end.turn !== undefined) || (l.answer === undefined && doneAnswer !== undefined)))
      if (unsure) {
        this.#owed.set(row.sessionId, { status: to, turn: now.get(row.sessionId)?.turn, ...owedFor, label, nextAt: nowMs + RETRY_MS })
        continue
      }
      if (l.status !== to || !sameTurn(l.turn, end.turn, to) || !sameCard(l.card, cardKey, to) || !answerMatches(l.answer, end.answeredStep, to)) continue
      // ★ The turn this state belongs to (not merely the newest prompt: a state written before it is the previous
      //   turn's, and is remembered under that turn / codex review)
      const turn = now.get(row.sessionId)?.turn
      const prev = this.#sent.get(row.sessionId)
      // ★ A card is told once; another card of the same turn is news (codex review: the open app closes a "needs you"
      //   that is over, so a second card deduplicated by turn was left without any alert)
      const card = to === 'waiting' ? cardKey : undefined
      // ★ "Done" once per answer (2026-12-11: a prompt answered again after a background task of its own ended was never
      //   told — the lead waited for a report that had been written). Either answer not known ⇒ by turn, as before
      const answer = to === 'done' && end.answered ? end.answeredStep : undefined
      const sameAnswer = prev?.answer === undefined || answer === undefined || prev.answer === answer
      const same = to === 'waiting' && card !== undefined ? prev?.card === card : prev?.turn === turn && prev?.card === card && sameAnswer
      if (again === undefined && prev && prev.label === label && same) {
        this.#owed.delete(row.sessionId)
        continue
      }
      // ⚠️ What was owed when this send started: only that is settled by it (a newer `owe` made meanwhile stays)
      const owedAtStart = this.#owed.get(row.sessionId)

      let direct: { at: number; cur: ReturnType<NonNullable<AgyNotifyDeps['statusNow']>> } | undefined
      // ⚠️ A send that throws (a key file unreadable for a moment) counts as reaching nobody: it is owed (rule 4b)
      //    and the other rows of this look still go (codex review)
      const sent = await this.#deps
        .send(row, {
          title: row.title,
          titleSource: row.titleSource,
          sessionId: row.sessionId,
          project: row.project,
          machine: row.machine,
          account: row.account,
          label,
        }, () => {
          const n = this.#seen.get(row.sessionId)
          if (n?.status !== to || !sameTurn(n.turn, end.turn, to) || !sameCard(n.card, cardKey, to) || !answerMatches(n.answer, end.answeredStep, to)) return false
          if (!this.#deps.statusNow) return true
          // ⚠️ The direct read once per send, reused for its devices for a second (a Mac's `lsof` per device stalled
          //    the agent / codex review)
          const t0 = (this.#deps.now ?? Date.now)()
          if (!direct || t0 - direct.at > 1000) direct = { at: t0, cur: this.#deps.statusNow(row.sessionId) }
          const cur = direct.cur
          return cur?.status === to && sameTurn(cur.turn, end.turn, to) && sameCard(cur.card, cardKey, to)
        }, turn !== undefined && turn === end.turn && end.turnAt !== undefined ? { turn, at: end.turnAt, ...(answer !== undefined ? { answer } : {}) } : undefined)
        .catch((err: unknown) => {
          this.#deps.log?.(`[agy] notify failed: ${err instanceof Error ? err.message : String(err)}`)
          return 0
        })
      this.#deps.log?.(`[agy] ${row.project} — ${label} (push=${sent})`)
      if (sent > 0) {
        if (this.#owed.get(row.sessionId) === owedAtStart) this.#owed.delete(row.sessionId)
        // ⚠️ Only the ring asked for before this send started is done (an `owe` made meanwhile stays)
        if (again !== undefined && this.#ringAgain.get(row.sessionId) === again) this.#ringAgain.delete(row.sessionId)
        this.#sent.delete(row.sessionId)
        this.#sent.set(row.sessionId, { turn, label, ...(card ? { card } : {}), ...(answer !== undefined ? { answer } : {}) })
        if (this.#sent.size > MAX_REMEMBERED) this.#sent.delete(this.#sent.keys().next().value as string)
      } else {
        this.#owed.set(row.sessionId, { status: to, turn, ...(card !== undefined ? { card } : {}), ...(answer !== undefined ? { answer } : {}), label, nextAt: nowMs + RETRY_MS })
        if (again !== undefined && this.#ringAgain.get(row.sessionId) === again) again.nextAt = nowMs + RETRY_MS
      }
    }
  }
}
