// ★★ The free tier without sign-in: N machines per phone (`relay/src/phoneLedger.ts` / 2026-09-27; N = 3 from 2026-12-06).
//   ⚠️ The scenarios pass `max` = 1 where they were written as "a second machine is refused"; the real N has its own tests.
//
// ★★ Mutations targeted by name here:
//   ① a second machine passes on the free tier (the limit is not applied)
//   ② a room with a plan ticket is counted against the phone (a signed-in machine would use up the free slot)
//   ③ a room with a ticket does not release the slot (a machine that signs in later keeps holding it)
//   ④ idle rooms never drop out (a replaced PC holds the slot forever)
//   ⑤ broken input inflates the ledger / throws

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PLAN_LIMITS } from '../../shared/license.ts'
import { FREE_MACHINES_PER_PHONE, PHONE_IDLE_MS, PHONE_ROOMS_MAX, claimRoom, phoneSweepAt, prunePhoneLedger, readPhoneLedger, type PhoneLedger } from './phoneLedger.ts'

const EMPTY: PhoneLedger = { rooms: {} }
const T0 = 1_700_000_000_000

test('★ the free tier per phone is the plan table (never written by hand)', () => {
  assert.equal(FREE_MACHINES_PER_PHONE, PLAN_LIMITS.free.maxMachines)
  assert.equal(FREE_MACHINES_PER_PHONE, 3)
})

test('★★ with the real limit, N machines pass and the next one is refused (2026-12-06: 3 machines per phone)', () => {
  let l: PhoneLedger = EMPTY
  for (let i = 0; i < FREE_MACHINES_PER_PHONE; i++) {
    const r = claimRoom(l, `M${i}`, false, T0 + i)
    assert.equal(r.ok, true, `machine ${i + 1} was refused`)
    l = r.ledger
  }
  const next = claimRoom(l, 'extra', false, T0 + 10)
  assert.equal(next.ok, false, '⚠️⚠️ one machine more than the free tier passed')
  assert.deepEqual(next.ledger.rooms, l.rooms)
  for (let i = 0; i < FREE_MACHINES_PER_PHONE; i++) assert.equal(claimRoom(l, `M${i}`, false, T0 + 20).ok, true)
})

test('★★ takeover with room to spare moves nothing; when full it drops only the least recently used one (2026-12-06)', () => {
  let l = claimRoom(EMPTY, 'A', false, T0, 3).ledger
  l = claimRoom(l, 'B', false, T0 + 1, 3).ledger
  // ⚠️ A free slot is left: pairing C takes it without moving anyone (the mutation "drop every other room" fails here)
  const c = claimRoom(l, 'C', false, T0 + 2, 3, true)
  assert.deepEqual(c.moved, [], '⚠️⚠️ a takeover with a free slot took a machine away')
  assert.deepEqual(Object.keys(c.ledger.rooms).sort(), ['A', 'B', 'C'])
  // A was used again after B ⇒ B is the least recently used
  l = claimRoom(c.ledger, 'A', false, T0 + 3, 3).ledger
  const d = claimRoom(l, 'D', false, T0 + 4, 3, true)
  assert.equal(d.ok, true)
  assert.deepEqual(d.moved, ['B'], '⚠️⚠️ the takeover dropped a machine other than the least recently used one')
  assert.deepEqual(Object.keys(d.ledger.rooms).sort(), ['A', 'C', 'D'])
  // ★ Every machine left still passes (the ranks by first claim stay within the limit)
  for (const k of ['A', 'C', 'D']) assert.equal(claimRoom(d.ledger, k, false, T0 + 5, 3).ok, true, k)
})

test('★★ with one slot, one machine passes and is remembered; a second machine is refused (①)', () => {
  const a = claimRoom(EMPTY, 'A', false, T0, 1)
  assert.equal(a.ok, true)
  assert.deepEqual(a.ledger.rooms, { A: { first: T0, last: T0 } })
  const b = claimRoom(a.ledger, 'B', false, T0 + 1, 1)
  assert.equal(b.ok, false, '⚠️⚠️ a second machine passed on the free tier')
  assert.deepEqual(b.ledger.rooms, a.ledger.rooms, '⚠️ a refusal changed the ledger')
  // ★ The same machine keeps passing (and its time moves on)
  const again = claimRoom(b.ledger, 'A', false, T0 + 5, 1)
  assert.equal(again.ok, true)
  assert.deepEqual(again.ledger.rooms, { A: { first: T0, last: T0 + 5 } })
})

test('★★ a room with a plan ticket always passes, is not counted, and releases the slot it held (② ③)', () => {
  const a = claimRoom(EMPTY, 'A', false, T0)
  // A signed-in machine B: passes without touching the slot A holds
  const b = claimRoom(a.ledger, 'B', true, T0 + 1)
  assert.equal(b.ok, true, '⚠️⚠️ a signed-in machine was refused')
  assert.deepEqual(b.ledger.rooms, { A: { first: T0, last: T0 } }, '⚠️⚠️ a licensed room was counted against the phone')
  // ★ A signs in later and the phone connects to it again ⇒ the slot is released, so a new machine C may take it
  const aLicensed = claimRoom(b.ledger, 'A', true, T0 + 2)
  assert.deepEqual(aLicensed.ledger.rooms, {}, '⚠️⚠️ a machine that signed in kept holding the free slot')
  assert.equal(claimRoom(aLicensed.ledger, 'C', false, T0 + 3).ok, true)
})

test('★★ rooms not used for a long time drop out (④)', () => {
  const a = claimRoom(EMPTY, 'A', false, T0, 1)
  assert.equal(claimRoom(a.ledger, 'B', false, T0 + PHONE_IDLE_MS, 1).ok, false, 'dropped out too early')
  const b = claimRoom(a.ledger, 'B', false, T0 + PHONE_IDLE_MS + 1, 1)
  assert.equal(b.ok, true, '⚠️⚠️ an idle room still holds the slot')
  assert.deepEqual(Object.keys(b.ledger.rooms), ['B'])
  assert.deepEqual(prunePhoneLedger(a.ledger, T0 + PHONE_IDLE_MS + 1).rooms, {})
})

test('★★ over the limit, only the oldest claims pass (a raised-then-lowered limit does not keep extra machines)', () => {
  let l = claimRoom(EMPTY, 'A', false, T0, 2).ledger
  l = claimRoom(l, 'B', false, T0 + 1, 2).ledger
  assert.equal(claimRoom(l, 'B', false, T0 + 2, 1).ok, false, '⚠️ a later claim passed after the limit went down')
  assert.equal(claimRoom(l, 'A', false, T0 + 2, 1).ok, true)
})

test('★★ broken input is dropped, never throws, and the ledger is capped (⑤)', () => {
  assert.deepEqual(readPhoneLedger(null), EMPTY)
  assert.deepEqual(readPhoneLedger({ rooms: [] }), EMPTY)
  assert.deepEqual(readPhoneLedger({ rooms: { A: { first: 'x', last: 1 }, B: { first: 1, last: 2 }, C: 5 } }), { rooms: { B: { first: 1, last: 2 } } })
  const big: PhoneLedger = { rooms: {} }
  for (let i = 0; i < PHONE_ROOMS_MAX; i++) big.rooms[`k${i}`] = { first: T0, last: T0 }
  assert.equal(claimRoom(big, 'new', false, T0, 1000).ok, false)
})

test('★★ takeover (one slot) moves the free slot here and names the rooms it left (the DO tells them first); a licensed room ignores it', () => {
  const a = claimRoom(EMPTY, 'A', false, T0, 1)
  const b = claimRoom(a.ledger, 'B', false, T0 + 1, 1, true)
  assert.equal(b.ok, true, '⚠️⚠️ the takeover was refused')
  assert.deepEqual(b.moved, ['A'])
  assert.deepEqual(b.ledger.rooms, { B: { first: T0 + 1, last: T0 + 1 } })
  // ★ Taking over the room already held keeps its first claim and moves nothing
  const again = claimRoom(b.ledger, 'B', false, T0 + 2, 1, true)
  assert.deepEqual(again.moved, [])
  assert.deepEqual(again.ledger.rooms, { B: { first: T0 + 1, last: T0 + 2 } })
  // ★ A licensed room is released as usual, never a takeover
  const lic = claimRoom(again.ledger, 'C', true, T0 + 3, 1, true)
  assert.deepEqual(lic.moved, [])
  assert.deepEqual(lic.ledger.rooms, { B: { first: T0 + 1, last: T0 + 2 } })
  // ⚠️ Without takeover, B is refused while A holds the slot (the mutation "takeover by default" must fail here)
  assert.equal(claimRoom(a.ledger, 'B', false, T0 + 1, 1).ok, false)
})

test('★★ ACC-3: the phone ledger sweeps at the first room expiry; nothing left = undefined (the DO deletes its storage)', () => {
  const T = 1_800_000_000_000
  assert.equal(phoneSweepAt({ rooms: {} }), undefined)
  const l: PhoneLedger = { rooms: { A: { first: T, last: T + 9 }, B: { first: T, last: T + 2 } } }
  assert.equal(phoneSweepAt(l), T + 2 + PHONE_IDLE_MS + 1)
  assert.deepEqual(Object.keys(prunePhoneLedger(l, T + 2 + PHONE_IDLE_MS).rooms), ['A', 'B'])
  assert.deepEqual(Object.keys(prunePhoneLedger(l, T + 2 + PHONE_IDLE_MS + 1).rooms), ['A'])
  assert.equal(phoneSweepAt(prunePhoneLedger(l, T + 10 + PHONE_IDLE_MS)), undefined)
})
