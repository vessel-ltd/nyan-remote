// ★★ Version stamp and the "is it older" decision (2026-09-24 / update prompts). The agent, the PWA and distribution all use this one file.
//
// A version has the shape of `RELEASE` (line 1 = short commit hash, line 2 = build time, line 3 = commit time,
//   line 4 = the release number `1.0.1`).
//   ⚠️ Line 3 was added on 2026-09-24 (older RELEASE files lack it ⇒ compare by line 2).
// ★★ The release number (2026-12-07 / user decision): `MAJOR.MINOR.PATCH`, kept in the root `package.json` only, raised
//   with `npm run version:bump` before `publish:public` (which tags the public repository `v<number>`). Shown **next to**
//   the short hash, never instead of it (between releases a development tree keeps the last number: the hash tells).
//   ⚠️ Line 4 is new (RELEASE files before it have none ⇒ no number shown, comparison as before).
//
// ⚠️⚠️ **Decide by "older", not by "different"**: a development machine (a git working tree) is often **newer** than the release.
//    Saying "please update" just because the version strings differ would be false.
// ⚠️⚠️ **If unsure, do not prompt** (unreadable dates, or not enough to compare ⇒ false). A wrong nag only erodes trust,
//    and not showing it leaves things as before (fail-quiet).
// ⚠️ These values come from outside (the distribution's RELEASE, the agent's /health), so **never throw, never fall back to defaults**.

export interface BuildInfo {
  /** Short commit hash (⚠️ ends with `+` if the working tree is dirty) */
  commit: string
  /** Commit time (ISO). ⚠️ May be missing */
  committedAt?: string
  /** Build time (ISO / when the tarball was made). ⚠️ Absent in a git working tree */
  builtAt?: string
  /** ★ The release number (`1.0.1`). ⚠️ Absent before 2026-12-07 */
  version?: string
}

/** ★ A release number: three numbers, no leading zeros, nothing else (no `v`, no pre-release) */
export const VERSION_RE = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/

/** ★ `a` vs `b` as release numbers (-1 / 0 / 1), or undefined when either is not one */
export function compareVersions(a: unknown, b: unknown): -1 | 0 | 1 | undefined {
  if (typeof a !== 'string' || typeof b !== 'string') return undefined
  const x = VERSION_RE.exec(a)
  const y = VERSION_RE.exec(b)
  if (!x || !y) return undefined
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i])
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}

/** ★★ How a version is shown everywhere (the app, `nyan version`, the installer's words): `1.0.1 (caf0cb0)`, or the hash alone */
export function versionText(b: Pick<BuildInfo, 'commit' | 'version'>): string {
  return b.version ? `${b.version} (${b.commit})` : b.commit
}

const COMMIT = /^[0-9a-f]{7,40}\+?$/
const validDate = (s: unknown): s is string => typeof s === 'string' && s.length <= 40 && !Number.isNaN(Date.parse(s))

/** ★ Accept an outside value as a version stamp (undefined if the shape is wrong) */
export function asBuildInfo(v: unknown): BuildInfo | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const o = v as Record<string, unknown>
  if (typeof o['commit'] !== 'string' || !COMMIT.test(o['commit'])) return undefined
  return {
    commit: o['commit'],
    ...(validDate(o['committedAt']) ? { committedAt: o['committedAt'] } : {}),
    ...(validDate(o['builtAt']) ? { builtAt: o['builtAt'] } : {}),
    ...(typeof o['version'] === 'string' && VERSION_RE.test(o['version']) ? { version: o['version'] } : {}),
  }
}

/** ★ Parse the contents of `RELEASE` */
export function parseRelease(text: unknown): BuildInfo | undefined {
  if (typeof text !== 'string' || text.length > 400) return undefined
  const [commit, builtAt, committedAt, version] = text.split('\n').map((l) => l.trim())
  return asBuildInfo({ commit, builtAt, committedAt, version })
}

/** ★ Write the contents of `RELEASE` (`scripts/pack.mjs`) */
export function formatRelease(b: Required<BuildInfo>): string {
  if (!VERSION_RE.test(b.version)) throw new Error(`not a release number: ${b.version}`)
  return `${b.commit}\n${b.builtAt}\n${b.committedAt}\n${b.version}\n`
}

const bare = (c: string) => c.replace(/\+$/, '')

/**
 * ★★ Is `mine` older than `latest` (= should we prompt an update)?
 *   ★ Both with a release number and different numbers: the numbers decide (2026-12-07). Otherwise compares the
 *   **commit time** (if both have it), otherwise the **build time** (if both have it). If neither, false.
 *   ⚠️ The same commit is not older (differing short-hash lengths still count as the same by prefix match).
 *   ⚠️ Equal numbers say nothing (a development tree keeps the last number between releases) ⇒ the times decide.
 */
export function isBehind(mine: BuildInfo | undefined, latest: BuildInfo | undefined): boolean {
  if (!mine || !latest) return false
  const a = bare(mine.commit)
  const b = bare(latest.commit)
  const byNumber = compareVersions(mine.version, latest.version)
  if (byNumber === -1) return true
  if (byNumber === 1) return false
  if (a.startsWith(b) || b.startsWith(a)) return false
  const key: 'committedAt' | 'builtAt' | undefined =
    mine.committedAt && latest.committedAt ? 'committedAt' : mine.builtAt && latest.builtAt ? 'builtAt' : undefined
  if (!key) return false
  return Date.parse(mine[key]!) < Date.parse(latest[key]!)
}
