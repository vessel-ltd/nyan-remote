// ★★ Pick sessions on another PC to add to a team (2026-11-30 / docs/TEAM.md §12 / beta). The decisions live in
//   `ui/teamPeer.ts` (who may host, the invite → add flow); this only shows them and collects the ticks.
import { useState } from 'preact/hooks'
import { t } from '../../../shared/i18n.ts'
import { addPeersExplain, approvalsChoices, type PeerHost } from './teamPeer.ts'

export function TeamPeerPicker({
  hosts,
  busy,
  onCancel,
  onAdd,
}: {
  hosts: PeerHost[]
  busy: boolean
  onCancel: () => void
  onAdd: (host: PeerHost, sessions: string[], approvals: '3h' | '24h' | undefined) => void
}) {
  const [hostId, setHostId] = useState(hosts[0]?.endpointId)
  const [picked, setPicked] = useState<string[]>([])
  // ★ Off by default: delegating is a choice the person makes here, every time
  const [approvals, setApprovals] = useState<'' | '3h' | '24h'>('')
  // ⚠️ Never another PC in place of the one picked from (its ticks and choice were for that PC / codex review)
  const host = hosts.find((h) => h.endpointId === hostId)
  if (!host) {
    return (
      <div
        class="confirmwrap"
        role="dialog"
        aria-modal="true"
        aria-label={t('ほかの PC のメンバーを足す', 'Add members on another PC')}
        aria-describedby="peerpick-gone"
        onClick={onCancel}
      >
        <div class="confirmbox" onClick={(e) => e.stopPropagation()}>
          <p class="confirmbody" id="peerpick-gone">{t('その PC はいま選べません（繋がっていないか、空いているセッションがありません）', 'That PC cannot be picked now (not connected, or no free session).')}</p>
          <div class="confirmbtns">
            <button class="plain" onClick={onCancel}>
              {t('閉じる', 'Close')}
            </button>
          </div>
        </div>
      </div>
    )
  }
  // ⚠️ Only what is still offered on this PC goes out
  const offered = picked.filter((id) => host.sessions.some((s) => s.sessionId === id))
  const toggle = (id: string): void => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  // ⚠️ Not closed while adding (closing looked like a cancel, but the add went on / codex review)
  return (
    <div class="confirmwrap" role="dialog" aria-modal="true" aria-label={t('ほかの PC のメンバーを足す', 'Add members on another PC')} onClick={busy ? undefined : onCancel}>
      <div class="confirmbox peerpick" onClick={(e) => e.stopPropagation()}>
        <h2 class="confirmtitle">{t('ほかの PC のメンバーを足す（ベータ）', 'Add members on another PC (beta)')}</h2>
        {hosts.length > 1 ? (
          <div class="peerpickpcs">
            {hosts.map((h) => (
              <button
                key={h.endpointId}
                class={h.endpointId === host.endpointId ? 'primary' : 'plain'}
                onClick={() => {
                  setHostId(h.endpointId)
                  setPicked([])
                }}
              >
                {h.machine}
              </button>
            ))}
          </div>
        ) : null}
        <p class="confirmnote">{addPeersExplain(host.machine)}</p>
        <ul class="peerpicklist">
          {host.sessions.map((s) => (
            <li key={s.sessionId}>
              <label>
                <input type="checkbox" checked={picked.includes(s.sessionId)} onChange={() => toggle(s.sessionId)} />
                <span class="peerpicktitle">{s.title || s.sessionId.slice(0, 8)}</span>
                <span class="peerpickmeta">
                  {s.tool === 'codex' ? 'Codex' : s.tool === 'agy' ? 'agy' : 'Claude'} · {s.account} · {s.project}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <fieldset class="peerpickappr">
          {approvalsChoices().map((c) => (
            <label key={c.value}>
              <input type="radio" name="peerappr" checked={approvals === c.value} onChange={() => setApprovals(c.value)} />
              <span>{c.label}</span>
            </label>
          ))}
        </fieldset>
        <div class="confirmbtns">
          <button class="plain" disabled={busy} onClick={onCancel}>
            {t('やめる', 'Cancel')}
          </button>
          <button class="primary" disabled={busy || offered.length === 0} onClick={() => onAdd(host, offered, approvals || undefined)}>
            {busy ? t('足しています…', 'Adding…') : t(`${offered.length} 件を足す`, `Add ${offered.length}`)}
          </button>
        </div>
      </div>
    </div>
  )
}
