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
  assert.match(read('landing/public/legal/privacy/index.html'), /This website \(nyan-remote\.app\) uses Cloudflare Web Analytics/)
  assert.match(read('landing/public/legal/privacy/index.html'), /The app \(app\.nyan-remote\.app\) and the account pages use no analytics scripts/)
  // …in the built page and in the builder (a builder-only revert would otherwise hide until the next build)
  for (const f of ['landing/public/legal/privacy/index.html', 'landing/build.mjs']) {
    assert.match(read(f), /Your browser sends Cloudflare the address of the page viewed/, f)
    assert.match(read(f), /The app \(app\.nyan-remote\.app\) and the account pages use no analytics scripts/, f)
  }
})
