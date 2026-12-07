// ★★ What may reach the public repository (scripts/publish-public.mjs / codex round 33).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AUTHOR, classify, forbiddenPatterns, releaseNumberProblem, releaseTags, RELEASED_BEFORE_TAGS, scan, SECRET_SHAPES } from './publish-public.mjs'

test('★★★ only listed places and file types are public; anything else stops the publish', () => {
  assert.equal(classify('agent/src/index.ts'), 'keep')
  assert.equal(classify('web/public/cats/mochi-cat.png'), 'keep')
  assert.equal(classify('landing/public/shots/handover.mp4'), 'keep', 'the landing clip (2026-12-07)')
  assert.equal(classify('README.md'), 'keep')
  assert.equal(classify('SECURITY.md'), 'keep')
  // ★ The skills we install ship; other Markdown under skills/ does not
  assert.equal(classify('skills/nyan-team/SKILL.md'), 'keep')
  assert.equal(classify('skills/nyan-team/NOTES.md'), 'drop')
  assert.equal(classify('.github/ISSUE_TEMPLATE/bug_report.yml'), 'keep')
  assert.equal(classify('docs/HANDOFF.md'), 'drop')
  assert.equal(classify('CLAUDE.md'), 'drop')
  // ★ Marketing material (demo rig, recordings, the launch video) stays in the private tree (2026-10-04)
  assert.equal(classify('marketing/demo-video/output/nyan-remote-launch-v1.mp4'), 'drop')
  assert.equal(classify('marketing/demo-video/rig/up.sh'), 'drop')
  assert.equal(classify('relay/README.md'), 'drop', '⚠️ only the root README is public')
  assert.equal(classify('account/INTERNAL.md'), 'drop', '⚠️⚠️ a new internal note was published')
  assert.notEqual(classify('notes/plan.ts'), 'keep', '⚠️⚠️ a new top-level folder was published without being listed')
  assert.notEqual(classify('account/notes.txt'), 'keep', '⚠️ an unknown file type was published')
  assert.notEqual(classify('agent/src/dump.bin'), 'keep')
  // ★ Cloudflare's headers file for the landing site (no extension; scanned as text / #42)
  assert.equal(classify('landing/public/_headers'), 'keep')
  assert.notEqual(classify('landing/public/_redirects'), 'keep', 'only the file we use')
})

test('★★★ nothing is skipped by the scan: NUL in a text file stops, secrets inside images are found', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nyan-publish-test-'))
  try {
    mkdirSync(join(dir, 'a'))
    writeFileSync(join(dir, 'a', 'x.ts'), Buffer.concat([Buffer.from('\0'), Buffer.from('sk_live_' + 'A'.repeat(24))]))
    writeFileSync(join(dir, 'a', 'y.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]), Buffer.from('whsec_' + 'B'.repeat(24))]))
    writeFileSync(join(dir, 'a', 'z.ts'), 'export const ok = 1\n')
    writeFileSync(join(dir, 'a', 'clean.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1, 2]))
    const hits = scan(dir, SECRET_SHAPES)
    assert.ok(hits.some((h) => h.startsWith('a/x.ts') && /NUL/.test(h)), '⚠️⚠️ a NUL byte let a text file skip the scan')
    assert.ok(hits.some((h) => h.startsWith('a/y.png') && /whsec/.test(h)), '⚠️⚠️ a secret inside an image was not found')
    assert.ok(!hits.some((h) => h.startsWith('a/z.ts')))
    assert.ok(!hits.some((h) => h.startsWith('a/clean.png')), '⚠️ an ordinary image (NUL bytes, no secret) was refused')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('★★ the path is checked too, and an empty personal-value list stops (codex round 34)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nyan-publish-test-'))
  try {
    mkdirSync(join(dir, 'docs'))
    writeFileSync(join(dir, 'docs', 'publish-forbidden.txt'), '# only comments\n\n')
    assert.throws(() => forbiddenPatterns(dir), /no patterns/, '⚠️⚠️ an empty list turned the check off silently')
    writeFileSync(join(dir, 'docs', 'publish-forbidden.txt'), 'secretbox\n')
    mkdirSync(join(dir, 'agent'))
    writeFileSync(join(dir, 'agent', 'secretbox.ts'), 'export const ok = true\n')
    const hits = scan(join(dir, 'agent'), forbiddenPatterns(dir))
    assert.ok(hits.some((h) => /path matches/.test(h)), '⚠️⚠️ a forbidden value in a file name was not caught')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('★ lenient scan (bundled dependencies): a binary file of any name is read byte for byte, and a secret in it is still caught', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nyan-scan-lenient-'))
  try {
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'pkg', 'native'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(` ${['sk', 'live', 'ABCDEFGHIJKLMNOP'].join('_')} `)]))
    writeFileSync(join(dir, 'node_modules', 'pkg', 'clean'), Buffer.from([0, 1, 2, 3]))
    const hits = scan(dir, SECRET_SHAPES, { lenient: (rel) => rel.startsWith('node_modules/') })
    assert.ok(hits.length > 0 && hits.every((h) => h.includes('node_modules/pkg/native')), hits.join('\n'))
    // ⚠️ Without leniency the same files are refused (NUL in a text file)
    assert.equal(scan(dir, SECRET_SHAPES).filter((h) => /NUL byte/.test(h)).length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('★ lenient scan also reads UTF-16 text (NULs between ASCII characters) and, with keepGit, looks inside .git (codex)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nyan-scan-utf16-'))
  try {
    const secret = ['sk', 'live', 'ABCDEFGHIJKLMNOP'].join('_')
    mkdirSync(join(dir, 'node_modules', 'pkg', '.git'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'pkg', 'notes.txt'), Buffer.from(`token ${secret}\n`, 'utf16le'))
    // ⚠️ With a BOM and a non-ASCII neighbour (dropping NULs turned U+3000 into ASCII '0' and broke \b / codex), both byte orders
    writeFileSync(join(dir, 'node_modules', 'pkg', 'le.txt'), Buffer.from(`\ufefftoken\u3000${secret}\n`, 'utf16le'))
    writeFileSync(join(dir, 'node_modules', 'pkg', 'be.txt'), Buffer.from(`\ufefftoken\u3000${secret}\n`, 'utf16le').swap16())
    // ⚠️ Embedded at an odd byte offset (codex)
    writeFileSync(join(dir, 'node_modules', 'pkg', 'odd.bin'), Buffer.concat([Buffer.from([0xff]), Buffer.from(`\ufefftoken\u3000${secret}\n`, 'utf16le')]))
    writeFileSync(join(dir, 'node_modules', 'pkg', 'oddbe.bin'), Buffer.concat([Buffer.from([0xff]), Buffer.from(`\ufefftoken\u3000${secret}\n`, 'utf16le').swap16()]))
    writeFileSync(join(dir, 'node_modules', 'pkg', '.git', 'config'), `[remote]\n url = https://x:${secret}@example.com/\n`)
    const lenient = (rel) => rel.startsWith('node_modules/')
    const hits = scan(dir, SECRET_SHAPES, { lenient, keepGit: true })
    assert.ok(hits.some((h) => h.includes('notes.txt')), `UTF-16 secret missed: ${hits.join(' | ')}`)
    for (const f of ['le.txt', 'be.txt', 'odd.bin', 'oddbe.bin']) assert.ok(hits.some((h) => h.includes(f)), `${f} missed: ${hits.join(' | ')}`)
    assert.ok(hits.some((h) => h.includes('.git/config')), `.git secret missed: ${hits.join(' | ')}`)
    // ★ The public checkout still skips its own .git
    assert.ok(!scan(dir, SECRET_SHAPES, { lenient }).some((h) => h.includes('.git/config')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('★ directory names are scanned too, even empty ones (codex)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nyan-scan-dirs-'))
  try {
    mkdirSync(join(dir, 'web', 'public', 'pc-secret-host'), { recursive: true })
    const hits = scan(dir, [/pc-secret-host/])
    assert.ok(hits.some((h) => h.includes('web/public/pc-secret-host/')), hits.join(' | '))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('★★ release tags: read from ls-remote, the number must be new and above every tag and 1.0.0 (2026-12-07)', () => {
  const ls = ['a\trefs/tags/v1.0.1', 'b\trefs/tags/v1.0.1^{}', 'c\trefs/tags/v1.0.10', 'd\trefs/tags/nightly', 'e\trefs/tags/v01.0.0', 'f\trefs/heads/main', ''].join('\n')
  assert.deepEqual(releaseTags(ls).sort(), ['1.0.1', '1.0.10'], 'peeled lines are the same tag; non-release tags are ignored')
  assert.equal(RELEASED_BEFORE_TAGS, '1.0.0')
  assert.equal(releaseNumberProblem('1.0.0', []), '1.0.0 is not above the latest release 1.0.0 — npm run version:bump -- patch', '⚠️ 1.0.0 was released before tags')
  assert.equal(releaseNumberProblem('1.0.1', []), undefined)
  assert.match(releaseNumberProblem('1.0.1', ['1.0.1']) ?? '', /already published/)
  assert.match(releaseNumberProblem('1.0.9', ['1.0.10']) ?? '', /not above the latest release 1\.0\.10/, '⚠️ numeric order, not text order')
  assert.equal(releaseNumberProblem('1.0.11', ['1.0.10', '1.0.2']), undefined)
  assert.match(releaseNumberProblem(undefined, []) ?? '', /no valid version/)
})

test("★ the release commit's author is a GitHub account's no-reply address (else the Contributors list stays empty)", () => {
  assert.match(AUTHOR.email, /^\d+\+[A-Za-z0-9-]+@users\.noreply\.github\.com$/)
  assert.equal(AUTHOR.email.split('+')[1].split('@')[0], AUTHOR.name)
})
