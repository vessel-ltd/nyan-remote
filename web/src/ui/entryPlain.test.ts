import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LogEntry } from '../../../shared/types.ts'
import { plainTextOf } from './entryPlain.ts'

test('★★ a message that cannot be drawn falls back to its own text, for every kind (#33)', () => {
  const fold = { summary: 'ls -la', lines: 1, truncated: false }
  const cases: [LogEntry, string][] = [
    [{ kind: 'user', text: '| a |\n|---|' }, '| a |\n|---|'],
    [{ kind: 'assistant', text: '**x**' }, '**x**'],
    [{ kind: 'thinking', text: 'hmm' }, 'hmm'],
    [{ kind: 'system', text: 'stopped' }, 'stopped'],
    [{ kind: 'tool_use', name: 'Bash', ...fold }, 'Bash: ls -la'],
    [{ kind: 'tool_result', ok: true, ...fold }, 'ls -la'],
    [{ kind: 'meta', label: '/compact', ...fold }, '/compact: ls -la'],
  ]
  for (const [entry, want] of cases) assert.equal(plainTextOf(entry), want, entry.kind)
  // ⚠️ HTML stays text (it is put in as a JSX child; this only shows it is not rewritten)
  assert.equal(plainTextOf({ kind: 'assistant', text: '<img src=x onerror=alert(1)>' }), '<img src=x onerror=alert(1)>')
})
