// ★ The roadmap is said in two places — the README and the landing page — from one list (`landing/roadmap.mjs`).
//   They had drifted (an item twice, a shipped one still listed / 2026-11-15). These tests keep them equal.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ROADMAP, readmeRoadmap } from '../landing/roadmap.mjs'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('the roadmap has no item twice', () => {
  const titles = ROADMAP.map((r) => r.title)
  assert.equal(new Set(titles).size, titles.length)
})

test("the README's roadmap is exactly the list", () => {
  const readme = read('README.md')
  const block = readme.slice(readme.indexOf('## Roadmap\n'), readme.indexOf('\n---', readme.indexOf('## Roadmap\n')))
  const lines = block.split('\n').filter((l) => l.startsWith('- '))
  assert.deepEqual(lines, readmeRoadmap())
})

test('the built landing page lists each roadmap item once (rebuild with `node landing/build.mjs`)', () => {
  const html = read('landing/public/index.html')
  const block = html.slice(html.indexOf('<ul class="roadmap">'), html.indexOf('</ul>', html.indexOf('<ul class="roadmap">')))
  for (const r of ROADMAP) assert.equal(block.split(`<strong>${r.title}</strong>`).length - 1, 1, r.title)
  assert.equal(block.split('<li>').length - 1, ROADMAP.length)
})

test('★ Codex is on by default, so both pages say what it changes and how to turn it off', () => {
  for (const [name, text] of [['README.md', read('README.md')], ['landing', read('landing/public/index.html')]]) {
    assert.match(text, /"codex": \{ "enabled": false \}/, name)
    assert.match(text, /User-Agent/, name)
    assert.match(text, /experimental/i, name)
  }
})

test('★ the analytics beacon is on every landing page, and never on the PWA or the account pages (2026-12-04)', async () => {
  const { readdirSync } = await import('node:fs')
  const pages = ['index.html', 'legal/privacy/index.html', 'legal/terms/index.html', 'legal/law/index.html', 'ja/legal/law/index.html']
  for (const p of pages) {
    const html = read(`landing/public/${p}`)
    // Exactly one beacon tag, whatever its attributes, and it carries a token
    assert.equal(html.match(/<script\b[^>]*static\.cloudflareinsights\.com\/beacon\.min\.js/g)?.length, 1, p)
    assert.match(html, /<script type="module" src="https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js" data-cf-beacon='\{"token": "[0-9a-f]{32}"\}'><\/script>/, p)
  }
  // ⚠️ The PWA's origin holds the phone's private key: no third-party script there (its CSP would block it anyway)
  const files = (dir) => readdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true }).map((f) => `${dir}/${f}`)
  const sources = [...files('web/src'), ...files('web/public'), ...files('account/src'), ...files('shared'), 'web/index.html', 'web/vite.config.ts']
  for (const f of sources.filter((f) => /\.(ts|tsx|html|mjs|js|json|webmanifest)$/.test(f))) {
    assert.ok(!read(f).includes('cloudflareinsights'), f)
  }
  // The builder still puts it on every page (the HTML above is checked in, so a builder-only revert would hide until the next build)
  assert.match(read('landing/build.mjs'), /^\$\{ANALYTICS\}$/m)
  // The privacy policy says where it runs
  assert.match(read('landing/public/legal/privacy/index.html'), /This website \(nyan-team\.app\) uses Cloudflare Web Analytics/)
  assert.match(read('landing/public/legal/privacy/index.html'), /The app \(app\.nyan-team\.app\) and the account pages use no analytics scripts/)
  // …in the built page and in the builder (a builder-only revert would otherwise hide until the next build)
  for (const f of ['landing/public/legal/privacy/index.html', 'landing/build.mjs']) {
    assert.match(read(f), /Your browser sends Cloudflare the address of the page viewed/, f)
    assert.match(read(f), /The app \(app\.nyan-team\.app\) and the account pages use no analytics scripts/, f)
  }
})

test('★★ the site sends security headers, and every page fits its CSP (#42 / pre-release review L-6)', () => {
  const file = read('landing/public/_headers')
  assert.match(file, /^\/\*$/m, 'not applied to every path')
  const header = (name) => file.match(new RegExp(`^  ${name}: (.+)$`, 'm'))?.[1]
  assert.equal(header('x-content-type-options'), 'nosniff')
  assert.equal(header('x-frame-options'), 'DENY')
  const csp = Object.fromEntries((header('content-security-policy') ?? '').split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1)]))
  assert.deepEqual(csp['default-src'], ["'none'"])
  assert.deepEqual(csp['frame-ancestors'], ["'none'"])
  // ★ The beacon's documented pair, and nothing else from outside
  assert.deepEqual(csp['script-src'], ['https://static.cloudflareinsights.com'])
  assert.deepEqual(csp['connect-src'], ['https://cloudflareinsights.com'])
  // ⚠️ What the pages load must fit (a blocked style or script fails silently on the live site)
  const pages = ['index.html', 'legal/privacy/index.html', 'legal/terms/index.html', 'legal/law/index.html', 'ja/legal/law/index.html']
  const allowed = (dir, url) => (url.startsWith('/') && !url.startsWith('//') ? csp[dir].includes("'self'") : csp[dir].includes(new URL(url).origin))
  for (const p of pages) {
    const html = read(`landing/public/${p}`)
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/, `${p}: an inline script`)
    assert.doesNotMatch(html, /<style\b|\sstyle="|\son[a-z]+=/, `${p}: an inline style or handler`)
    for (const [, url] of html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"/g)) assert.ok(allowed('script-src', url), `${p}: script ${url}`)
    for (const [, url] of html.matchAll(/<img\b[^>]*\ssrc="([^"]+)"/g)) assert.ok(allowed('img-src', url), `${p}: image ${url}`)
    for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) {
      const url = tag.match(/\shref="([^"]+)"/)?.[1] ?? ''
      if (/rel="stylesheet"/.test(tag)) assert.ok(allowed('style-src', url), `${p}: stylesheet ${url}`)
      if (/rel="icon"/.test(tag)) assert.ok(allowed('img-src', url), `${p}: icon ${url}`)
    }
    // ★ The home page's handover clip is a <video> with controls (2026-12-07: a GIF cannot be paused): its file and poster must be ours
    for (const [tag] of html.matchAll(/<video\b[^>]*>/g)) {
      assert.ok(allowed('media-src', tag.match(/\ssrc="([^"]+)"/)?.[1] ?? ''), `${p}: video ${tag}`)
      assert.ok(allowed('img-src', tag.match(/\sposter="([^"]+)"/)?.[1] ?? ''), `${p}: poster ${tag}`)
      assert.match(tag, /\scontrols\b/, `${p}: a video without controls cannot be paused`)
    }
    assert.doesNotMatch(html, /<(iframe|audio|object|embed|form|source)\b/, `${p}: an element the CSP does not allow`)
  }
  assert.doesNotMatch(read('landing/public/style.css'), /@import|url\(\s*["']?https?:/, 'the stylesheet loads something from outside')
  // The builder writes it (the file above is checked in, so a builder-only revert would hide until the next build)
  assert.match(read('landing/build.mjs'), /writeFileSync\(join\(OUT, '_headers'\)/)
})

test('★★ the checked-in landing output is what the builder makes now (rebuild with `node landing/build.mjs`)', async () => {
  const { spawnSync } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const { mkdtempSync, rmSync, readFileSync: readRaw } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const out = mkdtempSync(join(tmpdir(), 'nyan-landing-'))
  try {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../landing/build.mjs', import.meta.url))], { env: { ...process.env, LANDING_OUT: out }, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    for (const f of ['_headers', 'index.html', 'legal/privacy/index.html', 'legal/terms/index.html', 'legal/law/index.html', 'ja/legal/law/index.html']) {
      assert.ok(readRaw(join(out, f)).equals(readRaw(new URL(`../landing/public/${f}`, import.meta.url))), `landing/public/${f} is not what the builder makes`)
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
