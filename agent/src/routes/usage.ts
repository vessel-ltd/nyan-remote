import type { ToolUsage, UsageHistoryResponse, UsageLimitResult, UsageResponse } from '../../../shared/types.ts'
import { t } from '../../../shared/i18n.ts'
import { actorOf } from '../auth.ts'
import { HttpError, readJsonBody, type Ctx } from '../router.ts'
import { limitMark, mayDrawLimit, notInTeamText, setUsageLimit, teamChangedText, usageLimits } from '../usageLimits.ts'
import { isLimitPercent } from '../../../shared/usageLimit.ts'
import { discoverConfigDirs } from '../claude/configDirs.ts'
import { codexLabelShared, codexUsage } from '../codex/run.ts'
import { agyDir, agyUsage, readAgyFiles } from '../agy/sessions.ts'
import { config } from '../config.ts'
import { accountKeyOf, claudeUsage } from '../usage.ts'
import { agyAccount } from '../agy/account.ts'
import { usageHistory } from '../usageHistory.ts'

/**
 * ★ This PC's readings, for the given tools only (a lead's note reads just the tools it needs: a Claude-only team never
 * waits on Codex / codex · agy review). `GET /usage` reads all three.
 */
export async function usageRows(tools: ReadonlySet<ToolUsage['tool']> = ALL_TOOLS): Promise<ToolUsage[]> {
  const [claude, codex, agyFiles] = await Promise.all([
    tools.has('claude') ? discoverConfigDirs(config().configDirs).then((dirs) => claudeUsage(dirs)) : Promise.resolve([]),
    tools.has('codex') ? codexUsage() : Promise.resolve([]),
    tools.has('agy') ? readAgyFiles(agyDir()) : Promise.resolve(undefined),
  ])
  // ★ agy: the newest status line reading of any conversation (live or not: the quota is the account's / docs/AGY.md)
  const agy = agyFiles ? agyUsage(agyFiles, Date.now()) : undefined
  // ★ Who agy was signed in as when the reading was taken (its own log's sign-in lines / `agy/account.ts`): shown like
  //   Claude's and Codex's, and the key that makes the phone show one agy login on two PCs once
  //   ⚠️ The latest sign-in **before the reading** (codex review: after a switch to another login, the last reading is
  //      still the old login's — never another one's). ★ Not the latest sign-in overall: agy writes one at every start,
  //      so any later agy (a review's `agy -p`) took the account away from the reading (2026-12-07)
  //   ⚠️ None when any sign-in after it names another account (`signInForReading`)
  const signIn = agy ? await agyAccount(undefined, undefined, Date.parse(agy.at)) : undefined
  const agyRow = agy && signIn ? { ...agy, email: signIn.email, accountKey: accountKeyOf(`agy:${signIn.email.toLowerCase()}`) } : agy
  return [...claude, ...codex, ...(agyRow ? [agyRow] : [])]
}

const ALL_TOOLS: ReadonlySet<ToolUsage['tool']> = new Set(['claude', 'codex', 'agy'])

/**
 * ★ A profile label that names exactly one profile on this PC (two Codex homes or two Claude profile folders can share
 * a label: then which one a line is for cannot be told, so none is drawn / codex · agy review)
 */
export function oneProfile(rows: readonly ToolUsage[], tool: ToolUsage['tool'], account: string): boolean {
  if (tool === 'codex' && codexLabelShared(account)) return false
  return rows.filter((u) => u.tool === tool && u.account === account).length === 1
}

/** ★ `GET /usage`: each Claude profile's and Codex home's plan limits, as last read (`usage.ts`), and the lines */
export async function usage(): Promise<UsageResponse> {
  const rows = await usageRows()
  return {
    usage: rows,
    limits: usageLimits(),
    drawable: rows.filter((u) => oneProfile(rows, u.tool, u.account) && mayDrawLimit(u.tool, u.account)).map((u) => ({ tool: u.tool, account: u.account })),
    mark: limitMark(),
  }
}

/** The cap the phone showed: `null`, or whole percents per window. ⚠️ Anything else is refused */
function expectOf(v: unknown): { week?: number; five?: number } | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, t('expect が不正です', '`expect` is not valid.'))
  const o = v as Record<string, unknown>
  const out: { week?: number; five?: number } = {}
  for (const k of ['week', 'five'] as const) {
    if (o[k] === undefined) continue
    if (!isLimitPercent(o[k])) throw new HttpError(400, t('expect が不正です', '`expect` is not valid.'))
    out[k] = o[k] as number
  }
  return out
}

interface LimitBody {
  tool?: unknown
  account?: unknown
  week?: unknown
  five?: unknown
  /** ★ The mark the phone read with the cap it edits (`UsageResponse.mark`). Absent (an older phone) = now */
  since?: unknown
  /** ★ The cap the phone showed (`null` = none). Absent (an older phone) = not checked */
  expect?: unknown
}

/** A line from the phone: a whole percent 1–100, or `null` / absent for no line. ⚠️ Anything else is refused */
function lineOf(v: unknown, name: string): number | undefined {
  if (v === undefined || v === null) return undefined
  if (isLimitPercent(v)) return v
  throw new HttpError(400, t(`${name} は 1〜100 の整数か null です`, `\`${name}\` must be a whole number 1–100 or null.`))
}

/**
 * ★ `POST /usage/limit`: set one profile's usage limit lines (`usageLimits.ts`). The whole entry is replaced.
 * ⚠️ POST only (a link must not move a line). ⚠️ Drawing needs a profile this PC reports now that is in a team here
 *    (clearing is always allowed).
 */
export async function usageLimitRoute(
  ctx: Ctx,
  /** ★ Injected in tests: the profiles this PC reports now */
  profiles?: () => Promise<readonly ToolUsage[]>,
): Promise<UsageLimitResult> {
  const body = await readJsonBody<LimitBody>(ctx.req)
  const tool = body.tool
  const account = body.account
  if (tool !== 'claude' && tool !== 'codex' && tool !== 'agy') throw new HttpError(400, t('tool が不正です', '`tool` is not valid.'))
  if (typeof account !== 'string' || account === '') throw new HttpError(400, t('account が必要です', '`account` is required.'))
  const week = lineOf(body.week, 'week')
  const five = lineOf(body.five, 'five')
  const drawing = week !== undefined || five !== undefined
  // ★ Taken before the read below: a team that ends or loses a member meanwhile makes the phone ask again (codex r2–r3)
  // ★ The phone's mark when it read the usage it edited (codex: a profile that left and rejoined between two refreshes
  //   looked the same to the phone, and an open draft landed on the new team). Without one (an older phone), the mark
  //   now: a team change during the read below still refuses.
  if (body.since !== undefined && (typeof body.since !== 'string' || body.since === '' || body.since.length > 64)) {
    throw new HttpError(400, t('since が不正です', '`since` is not valid.'))
  }
  const since = typeof body.since === 'string' ? body.since : limitMark()
  const expect = expectOf(body.expect)
  if (drawing && !mayDrawLimit(tool, account)) throw new HttpError(409, notInTeamText())
  if (drawing) {
    // ★ Only this tool is read (drawing a Claude line never waits on Codex / agy review)
    const rows = await (profiles ?? (() => usageRows(new Set([tool]))))()
    if (!rows.some((u) => u.tool === tool && u.account === account)) {
      throw new HttpError(404, t('このプロファイルはこの PC にありません', 'This PC has no such profile.'))
    }
    if (!oneProfile(rows, tool, account)) {
      throw new HttpError(409, t('同じ名前のプロファイルがこの PC に2つあるので、使う上限を設定できません。', 'Two profiles on this PC have this name, so no cap can be set.'))
    }
  }
  const res = setUsageLimit(tool, account, { ...(week !== undefined ? { week } : {}), ...(five !== undefined ? { five } : {}) }, since, expect)
  if (!res.ok) throw new HttpError(409, res.reason === 'changed' ? teamChangedText() : notInTeamText())
  console.log(
    `[usage] limit ${tool} ${JSON.stringify(account.slice(0, 80))} week=${week ?? '-'} five=${five ?? '-'} by=${actorOf(ctx.identity)}`,
  )
  return { ok: true, limits: usageLimits() }
}

/** ★ `GET /usage/history`: the summary of this PC's usage history (numbers only / `usageHistory.ts`) */
export async function usageHistoryRoute(): Promise<UsageHistoryResponse> {
  return usageHistory().summary()
}
