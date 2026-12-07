import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { asBuildInfo, parseRelease, VERSION_RE, type BuildInfo } from '../../shared/release.ts'

/**
 * ★ The release number in the root `package.json` (2026-12-07 / the one place it is kept; `npm run version:bump`
 *   raises it). undefined when missing or not `MAJOR.MINOR.PATCH`.
 */
export function packageVersion(root: string): string | undefined {
  try {
    const v = (JSON.parse(readFileSync(`${root}/package.json`, 'utf8')) as { version?: unknown }).version
    return typeof v === 'string' && VERSION_RE.test(v) ? v : undefined
  } catch {
    return undefined
  }
}

/**
 * ★ This agent's release number for logs and for the name it gives Codex (`1.0.1`; `0.0.0` when unknown).
 *   ⚠️ Never a reason to turn a feature on or off: features are told by `/health` `features` (CLAUDE.md §2).
 */
export function agentVersion(): string {
  return agentBuild()?.version ?? '0.0.0'
}

/**
 * ★★ This agent's version (2026-09-24 / what the screen uses to show "this machine is outdated ⇒ nyan update").
 *   Installer-based machines read `RELEASE` in the tree; git working trees use `git`. ⚠️ **Read only once, at startup**
 *   (the version of the code that is running now ⇒ a machine that ran `git pull` but did not restart is correctly reported as old).
 * ⚠️ undefined if it cannot be read (the screen shows no hint ⇒ fail-quiet).
 */
let cached: BuildInfo | undefined | null = null

// ⚠️ `.pathname` keeps `%20` (RELEASE cannot be read under paths with spaces or Japanese) ⇒ `fileURLToPath`
export function agentBuild(root = fileURLToPath(new URL('../..', import.meta.url))): BuildInfo | undefined {
  if (cached !== null) return cached
  cached = readBuild(root)
  return cached
}

function readBuild(root: string): BuildInfo | undefined {
  try {
    const rel = parseRelease(readFileSync(`${root}/RELEASE`, 'utf8'))
    if (rel) return rel
  } catch {
    // no RELEASE ⇒ a git working tree
  }
  try {
    const out = execFileSync('git', ['-C', root, 'log', '-1', '--format=%h%n%cI'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
    const [commit, committedAt] = out.trim().split('\n')
    // ★ A git working tree: the number in package.json (the last release, or the one about to be published)
    return asBuildInfo({ commit, committedAt, version: packageVersion(root) })
  } catch {
    return undefined
  }
}
