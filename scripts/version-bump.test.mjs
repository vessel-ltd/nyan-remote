import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { nextVersion, setLockVersion, setPackageVersion } from './version-bump.mjs'

test('★ nextVersion: patch / minor / major, or a higher X.Y.Z; never down or sideways', () => {
  assert.equal(nextVersion('1.0.9', 'patch'), '1.0.10')
  assert.equal(nextVersion('1.2.3', 'minor'), '1.3.0')
  assert.equal(nextVersion('1.2.3', 'major'), '2.0.0')
  assert.equal(nextVersion('1.2.3', '1.10.0'), '1.10.0')
  assert.throws(() => nextVersion('1.2.3', '1.2.3'), /not higher/)
  assert.throws(() => nextVersion('1.2.3', '1.1.9'), /not higher/)
  assert.throws(() => nextVersion('1.2.3', undefined), /Usage/)
  assert.throws(() => nextVersion('1.2.3', 'v1.3.0'), /Usage/)
  assert.throws(() => nextVersion('latest', 'patch'), /no valid version/)
})

test('★ the files: only the top-level version of package.json changes; the lockfile root entries follow', () => {
  const pkg = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  const out = setPackageVersion(pkg, '9.8.7')
  assert.equal(JSON.parse(out).version, '9.8.7')
  assert.equal(out.split('\n').filter((l, i) => l !== pkg.split('\n')[i]).length, 1, 'one line changes (the layout is kept)')
  const before = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  const lock = JSON.parse(setLockVersion(JSON.stringify(before, null, 2), '9.8.7'))
  assert.equal(lock.version, '9.8.7')
  assert.equal(lock.packages[''].version, '9.8.7')
  // ★ Everything else is identical (dependencies are not touched)
  assert.deepEqual({ ...lock, version: before.version, packages: { ...lock.packages, '': { ...lock.packages[''], version: before.packages[''].version } } }, before)
})
