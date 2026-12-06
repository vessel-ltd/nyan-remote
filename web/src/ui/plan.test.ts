import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setLang } from '../../../shared/i18n.ts'
import { planRows } from './plan.ts'

test('★★ plan rows: free, Plus, not signed in (no row since 2026-12-06), machine limit, old agent', () => {
  setLang('ja')
  const rows = planRows([
    { name: 'pc-b', account: { signedIn: true, plan: 'free', maxMachines: 1, maxDevices: 2, login: 'nyan', relay: 'ok' } },
    { name: 'pc-a', account: { signedIn: true, plan: 'free', maxMachines: 1, maxDevices: 2, relay: 'machine-limit' } },
    { name: 'pc-c', account: { signedIn: false } },
    { name: 'old', account: undefined },
    { name: 'mac', account: { signedIn: true, plan: 'plus', maxMachines: 5, maxDevices: 5 } },
  ])
  // ★ 2026-12-06 (no paid plan): a machine without sign-in has no plan to show (and no upsell)
  assert.deepEqual(rows.map((r) => r.machine), ['pc-b', 'pc-a', 'mac'], '⚠️ showed an old agent, or a row for a machine without sign-in')
  assert.match(rows[0]!.text, /Free · マシン1台・スマホ2台まで/)
  assert.equal(rows[0]!.warn, false)
  assert.equal(rows[1]!.warn, true)
  assert.match(rows[1]!.text, /上限/)
  assert.doesNotMatch(rows[1]!.text, /Plus/, '⚠️ the limit warning points to a paid plan that is not sold')
  assert.match(rows[2]!.text, /Plus/)
  setLang('en')
  assert.match(planRows([{ name: 'x', account: { signedIn: true, plan: 'plus', maxMachines: 5, maxDevices: 5 } }])[0]!.text, /Plus · up to 5 machines, 5 phones/)
  setLang('ja')
})
