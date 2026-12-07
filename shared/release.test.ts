import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asBuildInfo, compareVersions, formatRelease, isBehind, parseRelease, versionText } from './release.ts'

const OLD = { commit: 'aaaaaaa', committedAt: '2026-09-20T10:00:00+09:00', builtAt: '2026-09-20T02:00:00.000Z' }
const NEW = { commit: 'bbbbbbb', committedAt: '2026-09-24T10:00:00+09:00', builtAt: '2026-09-24T02:00:00.000Z' }

test('★★ isBehind: true only when older (not just different, and not when unsure)', () => {
  assert.equal(isBehind(OLD, NEW), true)
  assert.equal(isBehind(NEW, OLD), false, '⚠️⚠️ told a dev machine newer than the release to "update"')
  assert.equal(isBehind(NEW, NEW), false)
  assert.equal(isBehind({ commit: 'bbbbbbb+' }, NEW), false, 'same commit (dirty working tree)')
  assert.equal(isBehind({ commit: 'bbbbbbb+', version: '1.0.1' }, { ...NEW, version: '1.0.2' }), true, 'numbers decide before the same-commit check (codex)')
  assert.equal(isBehind({ commit: 'bbbbbbbcc' }, NEW), false, 'same commit even with a different short-hash length')
  assert.equal(isBehind(undefined, NEW), false)
  assert.equal(isBehind(OLD, undefined), false)
  // ★ If one side lacks the commit time, compare by build time (RELEASE files before 2026-09-24)
  assert.equal(isBehind({ commit: 'aaaaaaa', builtAt: OLD.builtAt }, NEW), true)
  // ⚠️ Not enough to compare (git machine = no builtAt / old RELEASE = no committedAt) ⇒ do not prompt
  assert.equal(isBehind({ commit: 'aaaaaaa', committedAt: OLD.committedAt }, { commit: 'bbbbbbb', builtAt: NEW.builtAt }), false)
})

test('★ reading and writing RELEASE (the old 2-line form is readable, broken input gives undefined)', () => {
  const full = { commit: 'abc1234', builtAt: '2026-09-24T07:06:38.794Z', committedAt: '2026-09-24T16:00:00+09:00', version: '1.0.1' }
  assert.deepEqual(parseRelease(formatRelease(full)), full)
  // ★ the 3-line form (before release numbers) is still read, without a number
  assert.deepEqual(parseRelease('abc1234\n2026-09-24T07:06:38.794Z\n2026-09-24T16:00:00+09:00\n'), { commit: 'abc1234', builtAt: full.builtAt, committedAt: full.committedAt })
  assert.throws(() => formatRelease({ ...full, version: 'v1.0.1' }), /release number/)
  assert.deepEqual(parseRelease('5ae9ca6\n2026-09-24T07:06:38.794Z\n'), { commit: '5ae9ca6', builtAt: '2026-09-24T07:06:38.794Z' })
  assert.equal(parseRelease('<html>'), undefined, '⚠️ do not read a 404 page as a version')
  assert.equal(parseRelease(undefined), undefined)
  assert.equal(asBuildInfo({ commit: 'abc1234', committedAt: 'きのう' })?.committedAt, undefined)
  assert.equal(asBuildInfo(null), undefined)
})

test('★★ release numbers (2026-12-07): the shape, the order, how they are shown, and when they decide', () => {
  for (const ok of ['0.0.0', '1.0.1', '10.20.300']) assert.equal(asBuildInfo({ commit: 'abc1234', version: ok })?.version, ok)
  for (const bad of ['v1.0.1', '1.0', '1.0.1-beta', '01.0.1', '1.0.1 ', '1.0.1\n', 1]) assert.equal(asBuildInfo({ commit: 'abc1234', version: bad })?.version, undefined, String(bad))
  assert.equal(compareVersions('1.0.9', '1.0.10'), -1, 'by number, not by text')
  assert.equal(compareVersions('1.1.0', '1.0.99'), 1)
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0)
  assert.equal(compareVersions('1.0.0', undefined), undefined)
  assert.equal(versionText({ commit: 'caf0cb0', version: '1.0.1' }), '1.0.1 (caf0cb0)')
  assert.equal(versionText({ commit: 'caf0cb0' }), 'caf0cb0', 'no number: the hash alone (older RELEASE, older agent)')
  // a lower number is behind even when its commit time says otherwise (a clock or a rebase cannot hide it)
  assert.equal(isBehind({ ...NEW, version: '1.0.1' }, { ...OLD, version: '1.0.2' }), true)
  assert.equal(isBehind({ ...OLD, version: '1.0.3' }, { ...NEW, version: '1.0.2' }), false, 'a bumped, unpublished tree is not told to update')
  // equal numbers: the times decide (a development tree keeps the last number between releases)
  assert.equal(isBehind({ ...OLD, version: '1.0.2' }, { ...NEW, version: '1.0.2' }), true)
  assert.equal(isBehind({ ...NEW, version: '1.0.2' }, { ...OLD, version: '1.0.2' }), false)
  // only one side numbered (an older agent): the times decide, as before
  assert.equal(isBehind(OLD, { ...NEW, version: '1.0.2' }), true)
  assert.equal(isBehind({ ...NEW, version: '1.0.2' }, OLD), false)
})
