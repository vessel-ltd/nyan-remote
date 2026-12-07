#!/usr/bin/env node
// ★★★ Publish a snapshot of this private repository to the public one as a single commit (2026-09-25).
//
//   node scripts/publish-public.mjs            # build, check, commit and push
//   node scripts/publish-public.mjs --dry-run  # build and check only (prints where the tree is)
//   node scripts/publish-public.mjs --approve-new  # publish including files that were never public before (listed first)
//   node scripts/publish-public.mjs --skip-audit   # only when the npm registry is down and the release cannot wait
//   node scripts/publish-public.mjs --closes 12,15 # the release commit says "Closes #12" etc. (GitHub closes them)
//
// ★ The public history is one commit per release; the private history (work notes, machine names, old diffs)
//   never leaves this repository.
// ⚠️⚠️ Stops (exit 1) on any personal value or secret-looking string in the exported tree — fix it here first.
// ⚠️ Needs a clean, pushed tree (what is published must match a commit in the private repository).
// ★ Author: kosawap with GitHub's no-reply address (2026-12-07 / user decision): the repository's Contributors list counts
//   commit authors linked to an account, and `Vessel Ltd. <noreply@nyan-team.app>` left it empty. The address receives
//   nothing (commit emails get harvested); the number is the account id, so it survives a rename. Rights stay with
//   Vessel Ltd. (LICENSE): the author field does not move copyright. Past releases keep the old author (no rewrite).

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { isMain } from './lib/isMain.mjs'
import { requireAudit } from './lib/audit.mjs'
import { compareVersions, VERSION_RE } from '../shared/release.ts'
import { packageVersion } from '../agent/src/version.ts'

const PUBLIC_REPO = 'vessel-ltd/nyan-team'
export const PUBLIC_URL = `https://github.com/${PUBLIC_REPO}.git`
export const AUTHOR = { name: 'kosawap', email: '15623109+kosawap@users.noreply.github.com' }

/**
 * ★★ What may be public is **listed**, not what must stay private (codex round 33: anything added later was published
 *   automatically). A file outside these rules **stops** the publish — add it here on purpose, or move it under `docs/`.
 *   ①top-level entries ②file types ③Markdown only as the root README ④binary files only as images/fonts.
 */
export const PUBLIC_TOP = ['.github', '.gitignore', 'LICENSE', 'README.md', 'SECURITY.md', 'account', 'agent', 'hooks', 'install.sh', 'landing', 'legacy', 'package-lock.json', 'package.json', 'relay', 'scripts', 'shared', 'site', 'skills', 'web']
/** ★ Kept private on purpose (dropped quietly — everything else not allowed stops the publish) */
export const PRIVATE = ['CLAUDE.md', 'docs', '.claude', 'marketing']
const TEXT_EXT = /\.(ts|tsx|mjs|cjs|js|json|jsonc|sql|sh|py|css|html|svg|webmanifest|gitignore|ya?ml)$|(^|\/)(LICENSE|\.gitignore|_headers)$/
const BINARY_EXT = /\.(png|jpg|jpeg|gif|webp|ico|woff2?|mp4)$/  // ★ mp4: the landing's handover clip (2026-12-07); scanned byte for byte like the images

/** ★ Decide each exported path: 'keep' / 'drop' (private) / a reason to stop. */
export function classify(path) {
  const top = path.split('/')[0]
  if (PRIVATE.includes(top)) return 'drop'
  if (!PUBLIC_TOP.includes(top)) return `not in the public list (${top})`
  // ★ Public Markdown: the root README and SECURITY, and GitHub's own files under .github/ (everything else is a work note)
  // ★ Skills we install (`skills/<name>/SKILL.md` / `install-skill.mjs`): shipped, the installers copy them into the profiles
  if (/^skills\/[a-z0-9-]+\/SKILL\.md$/.test(path)) return 'keep'
  if (/\.md$/i.test(path)) return path === 'README.md' || path === 'SECURITY.md' || path.startsWith('.github/') ? 'keep' : 'drop'
  if (TEXT_EXT.test(path) || BINARY_EXT.test(path)) return 'keep'
  return 'unknown file type'
}

/**
 * ⚠️ Values that must never appear in the public tree.
 *   ★ Personal values (names, hosts, addresses) live in `docs/publish-forbidden.txt` — one regex per line — which is
 *   itself excluded, so the list never ships. ⚠️ If that file is missing, stop (do not publish unchecked).
 */
export const SECRET_SHAPES = [
  /\b(sk|rk)_(live|test)_[A-Za-z0-9]{10,}/,
  /whsec_[A-Za-z0-9]{10,}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
]

export function forbiddenPatterns(root) {
  const file = join(root, 'docs', 'publish-forbidden.txt')
  if (!existsSync(file)) throw new Error('docs/publish-forbidden.txt is missing (the personal-value list).')
  const personal = readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => new RegExp(l, 'i'))
  // ⚠️⚠️ An empty list would silently turn the personal-value check off (codex round 34)
  if (personal.length === 0) throw new Error('docs/publish-forbidden.txt has no patterns (the personal-value check would be off).')
  return [...personal, ...SECRET_SHAPES]
}

/**
 * ★ Release numbers: each publish tags the public commit `v<number>` (the root package.json "version").
 *   ⚠️ 1.0.0 is the 2026-12-07 release (1188b13), published before tags existed ⇒ the first tagged number must be above it.
 */
export const RELEASED_BEFORE_TAGS = '1.0.0'

/** ★ The release numbers among `git ls-remote --tags` lines (`<sha>\trefs/tags/v1.0.1`; peeled `^{}` lines are the same tag). */
export function releaseTags(lsRemote) {
  const out = new Set()
  for (const line of String(lsRemote).split('\n')) {
    const m = /\trefs\/tags\/v([0-9.]+)(?:\^\{\})?\s*$/.exec(line)
    if (m && VERSION_RE.test(m[1])) out.add(m[1])
  }
  return [...out]
}

/**
 * ★ Why this number cannot be published (undefined = it can): it must be a valid number, not tagged yet, and higher
 *   than every tag and than RELEASED_BEFORE_TAGS. ⚠️ Lower-than-latest is refused too (a tag out of order confuses
 *   "which is newer" for people reading the tags and for `isBehind`).
 */
export function releaseNumberProblem(version, tags) {
  if (!VERSION_RE.test(version ?? '')) return 'package.json has no valid version (npm run version:bump -- patch)'
  if (tags.includes(version)) return `v${version} is already published — raise the number first: npm run version:bump -- patch`
  const top = [RELEASED_BEFORE_TAGS, ...tags].reduce((a, b) => (compareVersions(b, a) === 1 ? b : a))
  if (compareVersions(version, top) !== 1) return `${version} is not above the latest release ${top} — npm run version:bump -- patch`
  return undefined
}

const git = (args, o = {}) => execFileSync('git', args, { encoding: 'utf8', ...o }).trim()

/**
 * ★ The UTF-16 readings of a buffer: both byte orders, **from both byte alignments** (text embedded at an odd offset
 *   was missed / codex). A trailing odd byte is ignored.
 */
function utf16Readings(buf) {
  const out = []
  for (const start of [0, 1]) {
    const part = buf.subarray(start)
    const even = part.subarray(0, part.length - (part.length % 2))
    out.push(even.toString('utf16le'), Buffer.from(even).swap16().toString('utf16le'))
  }
  return out
}

function* dirs(dir, o = {}) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (name === '.git' && !o.keepGit) continue
    if (lstatSync(p).isDirectory()) {
      yield p
      yield* dirs(p, o)
    }
  }
}

function* files(dir, o = {}) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    // ⚠️ `.git` is skipped only at the top of the public checkout (`o.keepGit` = the package: scanned like anything else / codex)
    if (name === '.git' && !o.keepGit) continue
    // ⚠️ lstat: a symlink is never followed (a link out of the tree could pull outside files in)
    if (lstatSync(p).isDirectory()) yield* files(p, o)
    else yield p
  }
}

/**
 * ★ Every forbidden hit as `path:line: pattern`.
 *   ⚠️⚠️ Nothing is skipped (codex round 33, high: one NUL byte made a file "binary" and let a secret through).
 *   Text is read as UTF-8; image/font files are read byte for byte (latin1) so an embedded secret still matches.
 *   ⚠️ A NUL in a text-type file stops the publish (UTF-16 and the like cannot be checked reliably).
 */
export function scan(root, patterns, o = {}) {
  const hits = []
  // ★ Directory names are public too, even empty ones (a folder named after a machine / codex)
  for (const d of dirs(root, { keepGit: o.keepGit === true })) {
    const rel = relative(root, d)
    for (const re of patterns) if (re.test(rel)) hits.push(`${rel}/: path matches ${re}`)
  }
  for (const f of files(root, { keepGit: o.keepGit === true })) {
    const rel = relative(root, f)
    // ★ The path itself is public too (a file named after a machine leaks it / codex round 34)
    for (const re of patterns) if (re.test(rel)) hits.push(`${rel}: path matches ${re}`)
    const buf = readFileSync(f)
    // ★ `lenient(rel)`: third-party files (bundled dependencies) may be binary with any name ⇒ scanned byte for byte instead of refused
    const binary = BINARY_EXT.test(rel) || (o.lenient?.(rel) === true && buf.includes(0))
    if (!binary && buf.includes(0)) {
      hits.push(`${rel}: NUL byte in a text file (cannot be checked)`)
      continue
    }
    // ⚠️ A file with NULs is also **decoded as UTF-16** (little and big endian): UTF-16 text hides an ASCII secret between
    //    NULs, and merely dropping the NULs turned other characters into ASCII that broke the patterns (codex)
    const text = binary && buf.includes(0) ? [buf.toString('latin1'), ...utf16Readings(buf)].join('\n') : buf.toString(binary ? 'latin1' : 'utf8')
    const lines = text.split('\n')
    lines.forEach((line, i) => {
      for (const re of patterns) if (re.test(line)) hits.push(`${rel}:${i + 1}: ${re}`)
    })
  }
  return hits
}

function main() {
  const dry = process.argv.includes('--dry-run')
  const approveNew = process.argv.includes('--approve-new')
  // ★ `--closes 12,15`: put "Closes #12" lines in the release commit ⇒ GitHub closes those issues/PRs when it lands
  const ci = process.argv.indexOf('--closes')
  const closes = ci > 0 ? (process.argv[ci + 1] ?? '').split(',').map((x) => x.trim().replace(/^#/, '')) : []
  if (closes.some((x) => !/^\d{1,7}$/.test(x))) throw new Error('--closes takes issue numbers, e.g. --closes 12,15')
  const root = git(['rev-parse', '--show-toplevel'])
  if (git(['status', '--porcelain'], { cwd: root })) throw new Error('The working tree is not clean. Commit first.')
  git(['fetch', '-q', 'origin'], { cwd: root })
  const head = git(['rev-parse', 'HEAD'], { cwd: root })
  if (head !== git(['rev-parse', 'origin/main'], { cwd: root })) throw new Error('HEAD is not pushed to origin/main.')
  // ★ Never publish (and then ship) a runtime dependency with a known vulnerability (`scripts/lib/audit.mjs`)
  //   ⚠️ `installed: false`: publishing ships the git tree, not node_modules (the installed-tree check belongs to site:stage)
  requireAudit(root, { skip: process.argv.includes('--skip-audit'), installed: false })
  // ★ The release number and its tag are checked before any work (a forgotten bump stops here, dry run included)
  const version = packageVersion(root)
  let tags
  try {
    tags = releaseTags(git(['ls-remote', '--tags', PUBLIC_URL]))
  } catch {
    throw new Error(`Cannot read the tags of ${PUBLIC_URL}.`)
  }
  const problem = releaseNumberProblem(version, tags)
  if (problem) throw new Error(problem)

  const work = mkdtempSync(join(tmpdir(), 'nyan-publish-'))
  const tree = join(work, 'tree')
  execFileSync('bash', ['-c', `mkdir -p "${tree}" && git archive HEAD | tar -x -C "${tree}"`], { cwd: root })
  // ★ Apply the public list; anything it does not know stops here
  const refused = []
  for (const f of [...files(tree)]) {
    const rel = relative(tree, f)
    // ⚠️⚠️ No symlinks at all (codex round 33: cpSync rewrote relative links to absolute temp paths that do not exist)
    if (lstatSync(f).isSymbolicLink()) {
      refused.push(`${rel}: symlink`)
      continue
    }
    const c = classify(rel)
    if (c === 'drop') rmSync(f, { force: true })
    else if (c !== 'keep') refused.push(`${rel}: ${c}`)
  }
  for (const p of PRIVATE) rmSync(join(tree, p), { recursive: true, force: true })
  if (refused.length) {
    console.error(`✗ ${refused.length} file(s) are not allowed in the public tree (edit PUBLIC_TOP / the file types in scripts/publish-public.mjs, or move them under docs/):\n${refused.slice(0, 50).join('\n')}`)
    process.exit(1)
  }

  const hits = scan(tree, forbiddenPatterns(root))
  if (hits.length) {
    console.error(`✗ ${hits.length} forbidden value(s) in the public tree:\n${hits.slice(0, 50).join('\n')}`)
    process.exit(1)
  }
  const count = [...files(tree)].length
  console.log(`✓ ${count} files, no forbidden values — release ${version} (${head.slice(0, 7)})`)
  if (dry) {
    console.log(`(dry run) tree: ${tree}`)
    return
  }
  // ⚠️ Never publish into the private repository itself
  if (git(['remote', 'get-url', 'origin'], { cwd: root }).replace(/\.git$/, '').endsWith(PUBLIC_REPO)) {
    throw new Error(`origin is ${PUBLIC_REPO} — rename the private repository first.`)
  }

  const pub = join(work, 'public')
  try {
    git(['clone', '-q', '--depth', '1', PUBLIC_URL, pub])
  } catch {
    throw new Error(`Cannot clone ${PUBLIC_URL} (create the public repository first).`)
  }
  // ★ Also against what public `main` holds now (a publish that landed after the tag check above: committing this tree on
  //   top of it would roll main back / codex). The push below is a fast-forward of this clone, so a later one fails there.
  let onMain
  try {
    onMain = JSON.parse(readFileSync(join(pub, 'package.json'), 'utf8')).version
  } catch {
    // no package.json on public main ⇒ nothing to compare
  }
  if (VERSION_RE.test(onMain ?? '') && compareVersions(version, onMain) !== 1) {
    throw new Error(`public main already has ${onMain} (not below ${version}) — raise the number first: npm run version:bump -- patch`)
  }
  // ★★ Files that were not public before must be approved by name (codex round 34: a private JSON/HTML in an allowed
  //   folder would otherwise ship). ⇒ list them and stop unless --approve-new.
  const before = new Set([...files(pub)].map((f) => relative(pub, f)))
  const added = [...files(tree)].map((f) => relative(tree, f)).filter((f) => !before.has(f))
  if (added.length && before.size > 0 && !approveNew) {
    console.error(`✗ ${added.length} file(s) would be public for the first time. Check them, then run again with --approve-new:\n${added.map((f) => `  ${f}`).join('\n')}`)
    process.exit(1)
  }
  for (const name of readdirSync(pub)) if (name !== '.git') rmSync(join(pub, name), { recursive: true, force: true })
  cpSync(tree, pub, { recursive: true })
  git(['add', '-A'], { cwd: pub })
  if (!git(['status', '--porcelain'], { cwd: pub })) {
    console.log('Nothing changed since the last publish.')
    return
  }
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: AUTHOR.name,
    GIT_AUTHOR_EMAIL: AUTHOR.email,
    GIT_COMMITTER_NAME: AUTHOR.name,
    GIT_COMMITTER_EMAIL: AUTHOR.email,
  }
  const date = new Date().toISOString().slice(0, 10)
  const message = [`Release ${version} (${head.slice(0, 7)}, ${date})`, ...(closes.length ? ['', ...closes.map((n) => `Closes #${n}`)] : [])].join('\n')
  git(['commit', '-q', '-m', message], { cwd: pub, env })
  const tag = `v${version}`
  git(['tag', '-a', tag, '-m', `Release ${version}`], { cwd: pub, env })
  // ★ The commit and its tag land together or not at all (`--atomic`): a tag without its commit, or the reverse, never shows
  git(['push', '-q', '--atomic', 'origin', 'HEAD:main', `refs/tags/${tag}`], { cwd: pub })
  console.log(`✓ Published ${tag} to https://github.com/${PUBLIC_REPO}`)
  rmSync(work, { recursive: true, force: true })
}

if (isMain(process.argv[1], import.meta.url)) {
  try {
    main()
  } catch (err) {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
