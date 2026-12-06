// ★★ The "Plan" row in settings (2026-09-24 / billing / docs/BILLING.md §2.4). The decision is here; the screen (Endpoints.tsx) only renders it.
//   Input is each machine's `/health` `account` (⚠️ an external value ⇒ its shape is checked here).
// ⚠️ Having no account is the normal state (no paid plan from 2026-12-06; Tailscale, your own relay) ⇒ such machines get no row.
// ⚠️ Old agents (that do not return `account`) are not shown.

import { t } from '../../../shared/i18n.ts'

export interface PlanRow {
  machine: string
  text: string
  /** ★ Needs fixing (machine limit, licence not accepted, unreadable) */
  warn: boolean
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= 200 ? v : undefined)

export function planRows(machines: readonly { name: string; account: unknown }[]): PlanRow[] {
  const out: PlanRow[] = []
  for (const m of machines) {
    const a = m.account
    if (typeof a !== 'object' || a === null) continue
    const o = a as Record<string, unknown>
    // ★ 2026-12-06 (no paid plan at relaunch): a machine without sign-in has no plan to show ⇒ no row
    //   (the free tier needs no account; the billing base stays dormant, so signed-in machines still get their row).
    if (o['signedIn'] !== true) continue
    const plan = o['plan'] === 'plus' ? 'Plus' : o['plan'] === 'free' ? 'Free' : t('プラン不明', 'Unknown plan')
    const machinesMax = num(o['maxMachines'])
    const phones = num(o['maxDevices'])
    const limits =
      machinesMax !== undefined && phones !== undefined
        ? t(`マシン${machinesMax}台・スマホ${phones}台まで`, `up to ${machinesMax} machines, ${phones} phones`)
        : ''
    const relay = str(o['relay'])
    const warnText =
      relay === 'machine-limit'
        ? t('⚠️ マシンの台数の上限です（アカウントの画面で外してください）', '⚠️ Machine limit reached (remove one on the account page)')
        : relay === 'invalid' || relay === 'expired'
          ? t('⚠️ relay が受け付けていません（PC で nyan account）', '⚠️ The relay did not accept this machine (run nyan account on the PC)')
          : str(o['problem'])
    out.push({
      machine: m.name,
      text: [`${plan}${limits ? ` · ${limits}` : ''}`, str(o['login']) ? `(${str(o['login'])})` : '', warnText ?? ''].filter(Boolean).join(' '),
      warn: warnText !== undefined,
    })
  }
  return out
}
