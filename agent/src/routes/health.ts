import { toBase64Url } from '../../../shared/crypto.ts'
import { agentKeyProblem, agentPublicRaw } from '../deviceKey.ts'
import { relayHealth } from '../relayRun.ts'
import type { AgentFeature, AgentHealth } from '../../../shared/types.ts'
import { agentBuild, agentVersion } from '../version.ts'
import { accountHealth } from '../account.ts'
import { config } from '../config.ts'
import { devMode } from '../auth.ts'
import { discoverConfigDirs } from '../claude/configDirs.ts'
import { describeAccounts } from '../claude/sessions.ts'
import { machineName } from '../machine.ts'
import { codexEnabled, codexHealth } from '../codex/run.ts'
import { peerPlan } from '../teamPeer.ts'

/**
 * ★★ Features this agent has. **When you add an endpoint, add it here too.**
 *
 * ⚠️⚠️ The UI looks at this to decide which buttons to show (`web/src/ui/commands.ts`). Forget to add it and
 *    **the new endpoint exists but no button appears** (conversely, forget to remove it and a button that 404s appears).
 * ★ `agent/src/routes/routes.test.ts` checks that registered endpoints and feature flags correspond.
 */
export const AGENT_FEATURES: AgentFeature[] = [
  'slash-commands',
  'clear-input',
  'auto-approve',
  // ★ The device-key endpoints for ③ (`GET /devices` / `POST /pair` / `POST /devices/revoke`).
  //   ⚠️ The UI does not offer pairing on an agent without this flag (fail-closed / CLAUDE.md §2)
  'device-pairing',
  // ★ The handshake endpoint. ⚠️ **Kept separate from `device-pairing`** (an agent may support
  //   registration without the handshake = sharing one flag would make "verify connection" 404)
  'device-handshake',
  // ★ Endpoint for following a thread via notifications (`GET /sessions/:id/follow`). ⚠️ Agents without it get 3-second polling
  'log-follow',
  // ★ 24 hours can be chosen as the auto-approve duration (`AUTO_APPROVE_DURATIONS` in `autoApprove.ts`)
  'auto-approve-24h',
  // ★ `GET /usage` (plan limits per Claude profile / Codex home / 2026-11-17)
  'usage',
  // ★ `GET /usage/history` (finished week windows and limit stops per login, kept on this PC / 2026-11-27)
  'usage-history',
  // ★ Instructions up to 64 KB (`MAX_SEND_BYTES` / long ones as a bracketed paste / 2026-11-17)
  'long-send',
  // ★ Files from the phone (`POST /uploads` … / 2026-11-17)
  'uploads',
  // ★ The phone's team controls (`POST /sessions/:id/team/…` / 2026-11-29 / docs/TEAM.md §11)
  'team-controls',
  // ★ Usage limit lines per profile (`POST /usage/limit` / 2026-12-01 / `usageLimits.ts`)
  'usage-limit',
]

export async function health(): Promise<AgentHealth> {
  const cfg = config()
  const dirs = await discoverConfigDirs(cfg.configDirs)
  return {
    machine: machineName(),
    agentVersion: agentVersion(),
    nodeVersion: process.version,
    uptimeSec: Math.round(process.uptime()),
    devMode: devMode(),
    accounts: await describeAccounts(dirs),
    // ★ `codex-sessions` is not in the constant: it is present only while the user has Codex support turned on
    // ★ `agy-log-follow`: agy rows are listed and followed (always on: there is nothing to start; no agy ⇒ no rows)
    features: [
      ...AGENT_FEATURES,
      ...(codexEnabled() ? (['codex-sessions', 'codex-log-follow', 'codex-send', 'codex-auto-approve', 'codex-interrupt', 'codex-compact'] as const) : []),
      'agy-log-follow',
      'agy-send',
      'agy-interrupt',
      'agy-question',
      'agy-question-answer',
      'agy-child-approve',
      'agy-compact',
      'agy-clear',
      'agy-files',
      'agy-approve',
      'agy-auto-approve',
      // ★ Teams across PCs (docs/TEAM.md §12 / beta): only while this PC may link (it uses a relay; no Plus check since 2026-12-06)
      ...(peerPlan() === 'ok' ? (['team-peer'] as const) : []),
    ],
    // ★ The device key for ③. ⚠️ **Omitted** when unusable (the PWA then fails to match and
    //   says "the machine that showed this QR is not among your endpoints" = never send to a false destination)
    ...(agentKeyProblem() ? {} : { agentPublicKey: toBase64Url(agentPublicRaw()) }),
    // ★ State of the relay link (③ step 6 / ⚠️ **for diagnostics only**; never used for decisions / §14.1.2.28)
    relay: relayHealth(),
    // ★ This agent's build (the UI shows "outdated, run nyan update" / `shared/release.ts`). ⚠️ Omitted when unknown
    ...(agentBuild() ? { build: agentBuild() } : {}),
    // ★ Account and plan (⚠️ never exposes the passphrase or the license itself)
    account: accountHealth(),
    ...(codexHealth() ? { codex: codexHealth() } : {}),
  }
}
