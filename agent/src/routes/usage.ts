import type { UsageHistoryResponse, UsageResponse } from '../../../shared/types.ts'
import { discoverConfigDirs } from '../claude/configDirs.ts'
import { codexUsage } from '../codex/run.ts'
import { agyDir, agyUsage, readAgyFiles } from '../agy/sessions.ts'
import { config } from '../config.ts'
import { accountKeyOf, claudeUsage } from '../usage.ts'
import { agyAccount } from '../agy/account.ts'
import { usageHistory } from '../usageHistory.ts'

/** ★ `GET /usage`: each Claude profile's and Codex home's plan limits, as last read (`usage.ts`) */
export async function usage(): Promise<UsageResponse> {
  const dirs = await discoverConfigDirs(config().configDirs)
  const [claude, codex, agyFiles] = await Promise.all([claudeUsage(dirs), codexUsage(), readAgyFiles(agyDir())])
  // ★ agy: the newest status line reading of any conversation (live or not: the quota is the account's / docs/AGY.md)
  const agy = agyUsage(agyFiles, Date.now())
  // ★ Who agy is signed in as (its own log's sign-in line / `agy/account.ts`): shown like Claude's and Codex's, and the
  //   key that makes the phone show one agy login on two PCs once
  //   ⚠️ Only when that sign-in came before the reading (codex review: after a switch to another login, the last reading
  //      may still be the old login's — then the row stays without an account, never another one's)
  const signIn = agy ? await agyAccount() : undefined
  const agyRow =
    // (a whole second after the sign-in: a status write in that second may still be the old login's / codex review)
    agy && signIn && Date.parse(agy.at) - signIn.atMs >= 1000
      ? { ...agy, email: signIn.email, accountKey: accountKeyOf(`agy:${signIn.email.toLowerCase()}`) }
      : agy
  return { usage: [...claude, ...codex, ...(agyRow ? [agyRow] : [])] }
}

/** ★ `GET /usage/history`: the summary of this PC's usage history (numbers only / `usageHistory.ts`) */
export async function usageHistoryRoute(): Promise<UsageHistoryResponse> {
  return usageHistory().summary()
}
