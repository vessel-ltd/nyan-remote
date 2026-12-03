// ★ Two panes on a wide screen (2026-12-03). The promise: the phone screen does not change.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { splitLayout, WIDE_MIN_PX, WIDE_QUERY } from './layout.ts'

const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
const MAIN = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8')
/** Code lines only (comments dropped, so a comment can't satisfy a check) */
const MAIN_CODE = MAIN.replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((l) => !/^\s*\/\//.test(l))
  .join('\n')

test('two panes only when wide and there is something to list', () => {
  assert.equal(splitLayout(true, false), true)
  assert.equal(splitLayout(false, false), false, 'narrow = the phone screen')
  assert.equal(splitLayout(true, true), false, 'first run (no connection) stays one column')
  assert.equal(splitLayout(false, true), false)
})

test('★ the breakpoint is above a phone held sideways (widest about 932px)', () => {
  assert.ok(WIDE_MIN_PX >= 1000, `WIDE_MIN_PX ${WIDE_MIN_PX} would split a phone in landscape`)
  assert.equal(WIDE_QUERY, `(min-width: ${WIDE_MIN_PX}px)`)
})

/** Top-level rules of a CSS text: [prelude, body] (comments dropped) */
function rules(css: string): [string, string][] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: [string, string][] = []
  let i = 0
  while (i < text.length) {
    const open = text.indexOf('{', i)
    if (open < 0) break
    let depth = 0
    let j = open
    for (; j < text.length; j++) {
      if (text[j] === '{') depth++
      else if (text[j] === '}' && --depth === 0) break
    }
    out.push([text.slice(i, open).trim(), text.slice(open + 1, j)])
    i = j + 1
  }
  return out
}

test('★★ every two-pane CSS rule is keyed on .split (the phone never matches them)', () => {
  const start = CSS.indexOf('/* ---- Two panes on a wide screen')
  assert.ok(start > 0, 'two-pane section not found (this check would run empty)')
  const section = rules(CSS.slice(start))
  assert.ok(section.length >= 10, `only ${section.length} rules read`)
  const bad: string[] = []
  for (const [prelude, body] of section) {
    if (prelude === ':root') {
      // Only the two new sizes; nothing the phone already uses
      const names = [...body.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1])
      if (names.join(',') !== '--side-w,--pane-w') bad.push(`:root sets ${names.join(',')}`)
      continue
    }
    if (prelude.split(',').every((sel) => /^\.single( > \.pane( > \.paneinner)?)?$/.test(sel.trim()))) {
      // The one-column wrappers: no box at all, nothing else
      if (body.replace(/\s+/g, '') !== 'display:contents;') bad.push(`${prelude} sets ${body.trim()}`)
      continue
    }
    if (prelude.startsWith('@media')) {
      if (/min-width|max-width|orientation/.test(prelude)) bad.push(`width/orientation query: ${prelude}`)
      for (const [inner] of rules(body)) {
        for (const sel of inner.split(',')) if (!sel.includes('.split')) bad.push(`${prelude} ${sel.trim()}`)
      }
      continue
    }
    for (const sel of prelude.split(',')) if (!sel.includes('.split')) bad.push(sel.trim())
  }
  assert.deepEqual(bad, [])
})

test('★★ the two-pane rules mutate: dropping .split from one is caught', () => {
  const start = CSS.indexOf('/* ---- Two panes on a wide screen')
  const mutated = CSS.slice(start).replace('.split .composer {', '.composer {')
  assert.notEqual(mutated, CSS.slice(start), 'mutation did not apply')
  const leaks = rules(mutated).filter(([p]) => p !== ':root' && !p.startsWith('@media') && !p.includes('.split') && !p.startsWith('.single'))
  assert.equal(leaks.length, 1)
})

test('★★ main.tsx: one tree, the detail always in the same slot, one column = the list or the detail alone', () => {
  assert.match(MAIN_CODE, /const split = splitLayout\(wide, endpoints\.length === 0 \|\| Boolean\(guide\)\)/)
  assert.match(MAIN_CODE, /<div class=\{split \? 'split' : 'single'\}>/)
  // The list joins only in two panes; the detail keeps its slot (keyed) so a resize doesn't rebuild it
  assert.match(MAIN_CODE, /\{split \? \(\s*<aside key="side"/)
  assert.match(MAIN_CODE, /<div\s+key="pane"\s+class="pane"/)
  // ⚠️ The phone gets no new landmark or focus stop: both exist only in two panes
  assert.match(MAIN_CODE, /role=\{split \? 'main' : undefined\}/)
  assert.match(MAIN_CODE, /tabIndex=\{split \? -1 : undefined\}/)
  assert.doesNotMatch(MAIN_CODE, /<main[\s>]/)
  assert.match(MAIN_CODE, /\{main \?\? \(split \? <p class="panehint">[\s\S]*?: list\)\}/)
  // The open-row mark and the focus/dialog handling exist only in two panes
  assert.match(MAIN_CODE, /if \(split && session\) currentRow =/)
  assert.match(MAIN_CODE, /if \(split && moved\) followRoute\(/)
  // Settings' own PushPanel and the list's never run side by side
  assert.match(MAIN_CODE, /\{split && route\.kind === 'endpoints' \? null : \(\s*<PushPanel transports=\{transports\} mode="list"/)
  assert.match(MAIN_CODE, /\(split \? watchDialogs\(/)
  // The Settings button's badge follows Settings' own panel only in two panes (the phone's list isn't on screen then)
  assert.match(MAIN_CODE, /onPushSummary=\{split \? setPushInfo : undefined\}/)
  // Picking what is already open focuses it (the aside exists only in two panes)
  assert.match(MAIN_CODE, /<aside key="side"[^>]*onClick=\{\(e\) => focusOpenView\(e, paneRef\.current\)\}/)
})

test('the open row is the shown row: same id on another PC is not marked', async () => {
  const { isCurrentRow } = await import('./layout.ts')
  const cur = { sessionId: 's1', machine: 'pc-b', account: '.claude' }
  assert.equal(isCurrentRow({ sessionId: 's1', machine: 'pc-b', account: '.claude' }, cur), true)
  assert.equal(isCurrentRow({ sessionId: 's1', machine: 'pc-a', account: '.claude' }, cur), false)
  assert.equal(isCurrentRow({ sessionId: 's1', machine: 'pc-b', account: '.claude-r' }, cur), false)
  assert.equal(isCurrentRow({ sessionId: 's1', machine: 'pc-b', account: '.claude' }, undefined), false)
})
