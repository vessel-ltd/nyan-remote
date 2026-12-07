#!/usr/bin/env node
/**
 * ★ Raise the release number before a release (`npm run version:bump -- patch|minor|major|X.Y.Z`).
 *   The number lives in one place: the root package.json "version" (the lockfile's root entries follow it).
 *   It ends up in RELEASE (line 4), the agent's /health, the app's build info, `nyan version`, and the public tag `v<number>`.
 *   ⚠️ It does not commit (commit it with the rest, then `npm run publish:public`).
 *   ⚠️ The number only goes up (`publish:public` also refuses a number the public repository already has).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { isMain } from './lib/isMain.mjs'
import { compareVersions, VERSION_RE } from '../shared/release.ts'

/** ★ The number after `current`: `patch` / `minor` / `major`, or an explicit `X.Y.Z` that must be higher. Throws otherwise. */
export function nextVersion(current, how) {
  const m = VERSION_RE.exec(current ?? '')
  if (!m) throw new Error(`package.json has no valid version (${JSON.stringify(current)})`)
  const [maj, min, pat] = m.slice(1).map(Number)
  const next =
    how === 'patch' ? `${maj}.${min}.${pat + 1}`
    : how === 'minor' ? `${maj}.${min + 1}.0`
    : how === 'major' ? `${maj + 1}.0.0`
    : how
  if (!VERSION_RE.test(next ?? '')) throw new Error('Usage: npm run version:bump -- patch | minor | major | X.Y.Z')
  if (compareVersions(next, current) !== 1) throw new Error(`${next} is not higher than ${current}`)
  return next
}

/** ★ package.json with only its top-level "version" line changed (the file's own layout is kept). */
export function setPackageVersion(text, version) {
  const re = /^ {2}"version": "[^"]*",$/m
  if (!re.test(text)) throw new Error('package.json: no top-level "version" line')
  return text.replace(re, `  "version": "${version}",`)
}

/** ★ package-lock.json with the root entries changed (npm writes it as 2-space JSON). */
export function setLockVersion(text, version) {
  const lock = JSON.parse(text)
  if (!lock.packages?.['']) throw new Error('package-lock.json: no root package entry')
  lock.version = version
  lock.packages[''].version = version
  return `${JSON.stringify(lock, null, 2)}\n`
}

function main() {
  const how = process.argv[2]
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const pkgPath = join(root, 'package.json')
  const lockPath = join(root, 'package-lock.json')
  const pkgText = readFileSync(pkgPath, 'utf8')
  const current = JSON.parse(pkgText).version
  const next = nextVersion(current, how)
  const pkgOut = setPackageVersion(pkgText, next)
  if (JSON.parse(pkgOut).version !== next) throw new Error('package.json: the version did not change as expected')
  const lockOut = setLockVersion(readFileSync(lockPath, 'utf8'), next)
  writeFileSync(pkgPath, pkgOut)
  writeFileSync(lockPath, lockOut)
  console.log(`✓ ${current} → ${next} (package.json, package-lock.json). Commit it, push, then npm run publish:public.`)
}

if (isMain(process.argv[1], import.meta.url)) {
  try {
    main()
  } catch (err) {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
