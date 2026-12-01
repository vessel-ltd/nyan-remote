// ★★ The phone's team controls (2026-11-29 / docs/TEAM.md §11 / user decisions).
//
// - A team is **made on the PC**: the lead session's "⋯" → "Make a team" sends it an ordinary message asking it to run
//   the nyan-team skill. The lead then shows its numbered table in the thread, the user answers with numbers, and the
//   lead's `create` approval card appears on the phone as usual. (The user chose this over a phone-side picker: nothing
//   new on the way, the same steps as on the PC.)
// - The lead's "⋯": disband the team. A member's "⋯": leave the team. (Only what the PC can do too.)
// - Rows show their place in a team; a member's card under a delegation says who answers it.
// ⚠️ Every item needs the agent's `team-controls` mark (fail-closed: no mark, no item).

import type { AgentFeature, PermissionRequest, SessionSummary } from '../../../shared/types.ts'
import { t } from '../../../shared/i18n.ts'
import type { TeamAction } from '../transport/index.ts'
import { canSendTo, isAgy, isCodex } from './tool.ts'

/** ★ `add-peer`: add sessions on another PC (docs/TEAM.md §12 / beta) — opens a picker, never acts at once */
export type TeamMenuKind = 'create' | TeamAction | 'add-peer'

export interface TeamMenuItem {
  kind: TeamMenuKind
  label: string
  /** A confirmation before it is done */
  confirm?: { title: string; body: string; ok: string; danger?: boolean }
}

type Row = Pick<SessionSummary, 'tool' | 'sendRoute' | 'live' | 'team' | 'sessionId'>

/** The team items of a session's "⋯" menu */
export function teamMenu(
  session: Row | undefined,
  features: readonly AgentFeature[] | undefined,
  /** ★ The message box may send here (a real, running row: not an approval-only placeholder) */
  canSend = true,
  /** ★ Another PC can host members for this lead (`ui/teamPeer.ts` `peerHosts` found one) */
  peerAdd = false,
): TeamMenuItem[] {
  if (!session || !(features?.includes('team-controls') ?? false)) return []
  const team = session.team
  if (team?.role === 'lead') {
    return [
      ...(peerAdd ? [{ kind: 'add-peer' as const, label: t('👥 ほかの PC のメンバーを足す（ベータ）', '👥 Add members on another PC (beta)') }] : []),
      {
        kind: 'disband',
        label: t('👥 チームを解散', '👥 Disband the team'),
        confirm: {
          title: t('チームを解散しますか？', 'Disband the team?'),
          body: t(
            'メンバーはそのまま動き続けますが、リーダーからは頼めなくなり、承認は人に戻ります。リーダーにも知らせます。',
            'The members keep running, but the lead can no longer direct them, and their approvals go back to you. The lead is told.',
          ),
          ok: t('解散', 'Disband'),
          danger: true,
        },
      },
    ]
  }
  if (team?.role === 'member') {
    return [
      {
        kind: 'leave',
        label: t('👥 チームから抜ける', '👥 Leave the team'),
        confirm: {
          title: t(`${team.name ?? ''} をチームから外しますか？`, `Take ${team.name ?? 'it'} out of the team?`),
          body: t(
            'このセッションはそのまま動き続けますが、リーダーからは頼めなくなり、承認はあなたに戻ります。リーダーにも知らせます。',
            'This session keeps running, but the lead can no longer direct it, and its approvals come back to you. The lead is told.',
          ),
          ok: t('外す', 'Take out'),
          danger: true,
        },
      },
    ]
  }
  // ★ Not in a team: it can lead one, when it is running and the box may send to it
  if (!canSend || !session.live || !canSendTo(session, features)) return []
  return [
    {
      kind: 'create',
      label: t('👥 チームを作る', '👥 Make a team'),
      confirm: {
        title: t('このセッションをリーダーにしてチームを作りますか？', 'Make a team with this session as its lead?'),
        body: t(
          'このセッションに、nyan-team のスキルでチームを作るよう頼みます。候補の表がこの画面に出るので、番号で答えてください（例: 2 5 B）。チームを作るときの承認もここに出ます。',
          'This session is asked to make a team with the nyan-team skill. Its table of candidates appears here: answer with numbers (e.g. 2 5 B). The approval for making the team appears here too.',
        ),
        ok: t('頼む', 'Ask it'),
      },
    },
  ]
}

/**
 * ★ The request "Make a team" sends (an ordinary message). ⚠️ Never starts with `/` or `!` (the agent refuses those):
 *   Claude and agy find the skill by its description; Codex is named its skill with `$`.
 */
export function teamCreateText(session: Pick<SessionSummary, 'tool'> | undefined): string {
  if (isCodex(session)) return t('$nyan-team でチームを作って', '$nyan-team Make a team')
  if (isAgy(session)) return t('nyan-team のスキルを使って、チームを作って', 'Use the nyan-team skill to make a team')
  return t('nyan-team のスキル（/nyan-team）を使って、チームを作って', 'Use the nyan-team skill (/nyan-team) to make a team')
}

/** ★ A row's team chip text: `👥 リーダー · 1f0f` / `👥 m1 · 1f0f` (the team's short id) */
export function teamChip(team: SessionSummary['team']): string | undefined {
  if (!team) return undefined
  const id = team.id.slice(0, 4)
  // ★ Teams across PCs (docs/TEAM.md §12): the other PC is named
  if (team.role === 'lead') return t(`👥 リーダー · ${id}`, `👥 Lead · ${id}`) + (team.remoteOn?.length ? ` · +${team.remoteOn.join(', ')}` : '')
  return `👥 ${team.name ?? t('メンバー', 'Member')} · ${id}` + (team.leadOn ? t(` · リーダーは ${team.leadOn}`, ` · lead on ${team.leadOn}`) : '')
}

/** ★ A card's "who answers" chip (only under a delegation) */
export function teamAnswerChip(p: Pick<PermissionRequest, 'teamAnswer'>): { text: string; mine: boolean } | undefined {
  if (p.teamAnswer === 'leader') return { text: t('🤝 リーダーが答えます', '🤝 The lead answers'), mine: false }
  if (p.teamAnswer === 'human') return { text: t('✋ あなたが答えてください', '✋ You answer this'), mine: true }
  return undefined
}
