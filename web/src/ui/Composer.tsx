// Input box for sending instructions from the phone (M4-2 / ARCHITECTURE.md §9.10).
//
// ★ **Always present** at the bottom of the thread (user's choice, 2026-08-14). Same
//   "thumb-reachable position" as the approval cards. Not needing an open step is fastest.
//
// ⚠️ Drafts live in **localStorage** (no server-side state / CLAUDE.md §2, §7.3).
//    The app crashing or a phone call arriving mid-typing is common, so losing drafts hurts.
// ⚠️ Sending is **button only**. Enter inserts a newline (a mis-send on a phone cannot be undone).
//    For the PC, only Ctrl/⌘+Enter is accepted.

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { isTwoPanes, WIDE_QUERY } from './layout.ts'

import { commandLikeMessage, MAX_ATTACHMENTS, sendTooLong, type UploadFinishResult } from '../../../shared/types.ts'
import { acceptAttr, type UploadControl } from './attach.ts'

import { t } from '../../../shared/i18n.ts'
import { perMessageNote } from './sendMark.ts'
import { Nyan } from './Nyan.tsx'

/** One file next to the input box */
interface AttachItem {
  key: number
  name: string
  state: 'uploading' | 'ready' | 'failed'
  progress: number
  id?: string
  error?: string
  control: UploadControl
}

const DRAFT_PREFIX = 'tmux-agent.draft.'
/** Maximum height the input grows to (px). Keep in sync with the CSS max-height */
const MAX_HEIGHT = 120

/**
 * ★ Sends still on their way, per session (module level = outlives the composer).
 *   Switching threads rebuilds the composer (`key` in `main.tsx`); without this, coming back to the thread mid-send
 *   restored the draft with Send enabled, so the same instruction could go twice (codex review 2026-12-03).
 *   A rebuilt composer waits for that send instead, and clears the draft only if it is still the text that was sent.
 */
const inFlight = new Map<string, { done: Promise<unknown>; text: string; files: number }>()

/** ★ Resolves when no send is on its way (a reload in the middle could send the same instruction twice) */
export function sendsPending(): boolean {
  return inFlight.size > 0
}

export async function afterSends(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight.values()].map((f) => f.done))
}
/**
 * ★ Two panes only: how many finished attachments a composer dropped when its thread was switched away
 *   (switching is one click there, and the text draft came back without its files). The rebuilt composer says so once.
 *   ⚠️ The files themselves are not kept (they belong to that composer, that machine, and expire on the agent),
 *   and the phone keeps its old behaviour (`isTwoPanes`).
 */
const droppedFiles = new Map<string, number>()
/** ★ A send that failed after its composer was gone (the thread was left mid-send): the next composer of that session says it */
const lostErrors = new Map<string, string>()

function failedText(err: unknown, files: number): string {
  const why = err instanceof Error ? err.message : String(err)
  return files > 0 ? `${why} ${droppedText(files)}` : why
}

function droppedText(n: number): string {
  return t(`添付していたファイル ${n} 個は外れました。送るならもう一度添付してください。`, `${n} attached file(s) were dropped. Attach them again before sending.`)
}

export function draftKey(sessionId: string): string {
  return `${DRAFT_PREFIX}${sessionId}`
}

function readDraft(sessionId: string): string {
  try {
    return localStorage.getItem(draftKey(sessionId)) ?? ''
  } catch {
    return ''
  }
}

function saveDraft(sessionId: string, text: string): void {
  try {
    if (text) localStorage.setItem(draftKey(sessionId), text)
    else localStorage.removeItem(draftKey(sessionId))
  } catch {
    // Typing still works even if storage is unwritable (private mode, etc.)
  }
}

export function Composer({
  sessionId,
  disabled,
  hint,
  result,
  busy,
  ctx,
  model,
  maxBytes,
  asKeys = true,
  attach,
  onSend,
}: {
  sessionId: string
  /** Cannot send to a session that is not running (the agent also rejects with 409) */
  disabled?: boolean
  /**
   * ★ Caution when sending to this session (currently "an English wrapper is added" / `ui/sendMark.ts`).
   * ⚠️ Shows text **already completed by the caller** (not assembled here).
   */
  hint?: string
  /**
   * ★★ **Result of an action** (right after sending / stopping). Added 2026-08-24.
   *
   * ⚠️⚠️ This used to be shown at the **top** of the thread, so a user near the input box
   *    **never saw it** (reported on a real device as "nothing shows after sending").
   *    Stop's success/failure lived there too, so **the most important text was invisible**.
   * ⇒ The input box is `position: fixed`, so **showing it here guarantees it is seen**.
   */
  result?: { bad: boolean; text: string }
  /**
   * ★★ The line above the input box (where the CLI shows `✢ Cooking…`). User's choice, 2026-08-28.
   *
   * ⚠️⚠️ **Do not decide here.** The input comes from `composerBusy` in `ui/status.ts`
   *    (running/stopped is decided only in `showNyan`. Copying the condition makes state and picture disagree).
   * ⚠️⚠️ **Do not make this `?`** (if optional, a caller could drop it and still type-check,
   *    and it would silently vanish from the screen. Same reason as `waitingFor` / `lastEvent`).
   * ⚠️ It goes **above the input box**. Inline (left of the input) makes the input 56px narrower
   *    on a 320px device, and showing it only while busy **makes the width jump mid-typing**, so rejected.
   */
  busy: { label: string; cls: string; running: boolean } | null
  /**
   * ★ Amount of context currently in use (e.g. `ctx 1.2M · 21%` / user request 2026-09-24). Shown at the right end of the
   *   cat line. ⚠️ undefined if unknown (not shown). The same `ctxText` as the list (built by the caller).
   */
  ctx: string | undefined
  /** ★ The model and effort (`Opus 5.5 · high` / 2026-11-17), the same `modelText` as the list. undefined ⇒ not shown */
  model: string | undefined
  /**
   * ★ The longest instruction this agent takes (`sendLimitBytes` / 2026-11-17: 64 KB with `long-send`, else 4 KB).
   * ⚠️ Required: a caller that forgot it must not get either limit by default
   */
  maxBytes: number
  /** ★ Whether the text goes as keystrokes (tabs become spaces, `sendTooLong`). A Codex row takes it as is */
  asKeys?: boolean
  /**
   * ★ Files (2026-11-17 / `ui/attach.ts`): absent ⇒ no 📎 (an agent without `uploads`, or a session it cannot take).
   *   `upload` prepares and sends one file and resolves with the agent's id for it.
   */
  attach?: {
    upload(file: File, onProgress: (fraction: number) => void, control: UploadControl): Promise<UploadFinishResult>
  }
  /** `attachments`: ids of files already uploaded (only finished ones) */
  onSend: (text: string, attachments: string[]) => Promise<void>
}) {
  // ★ From storage at once: the first save (an effect) must not delete the stored draft before it is read back
  //   (a thread rebuilt right after opening — its owner PC found — would then open empty)
  const [text, setText] = useState(() => readDraft(sessionId))
  // ★ From the in-flight map at once: a composer rebuilt mid-send must not take a Send before its effect disables it
  const [sending, setSending] = useState(() => inFlight.has(sessionId))
  const [files, setFiles] = useState<AttachItem[]>([])
  const filesRef = useRef(files)
  filesRef.current = files
  const mounted = useRef(true)
  useEffect(
    () => () => {
      mounted.current = false
      // Uploads still on their way have no composer to land in any more: stop them (the agent drops what arrived)
      for (const f of filesRef.current) if (f.state === 'uploading') f.control.cancelled = true
    },
    [],
  )
  const fileSeq = useRef(0)
  const [error, setError] = useState<string>()
  /** ★ Two panes only: "N attached file(s) were dropped" (`droppedFiles`). Its own state, gone when the window leaves two panes */
  const [droppedNote, setDroppedNote] = useState<string>()
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const mq = matchMedia(WIDE_QUERY)
    // The note belongs to two panes: the phone screen never shows it
    const on = () => {
      if (!mq.matches) setDroppedNote(undefined)
    }
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  const area = useRef<HTMLTextAreaElement | null>(null)
  const box = useRef<HTMLDivElement | null>(null)

  /**
   * ★★★ **Measure and publish** the padding for the fixed input box (`--pad-h`) (codex 2026-08-28, medium #5 and #7).
   *
   * ⚠️⚠️ It used to be a **hard-coded** `calc(58px + …)` on `:root`. It is used by
   *    `.composerpad` (the slot at the end of the thread) and by `.permswrap`'s `scroll-margin-bottom`
   *    (where approval buttons land), so **if it differs from the real height, the text and approval
   *    buttons hide behind the input box**. ⚠️ There are more ways for a hard-coded value to lie than expected:
   *      - **typing multiple lines grows the textarea from 42 → 120px** (+78px)
   *      - one line each for `error` / `result` / `tooLong` / `hint` / the slash warning
   *      - the "responding" line (`busy`)
   *      - the device notch (`env(safe-area-inset-bottom)`)
   *    I wrote "reserved room for just the responding line (1.87px spare)", but **missed the multi-line
   *    paths above** (codex medium #7). ⇒ **Stop computing it with a formula; measure it.**
   *
   * ★ Copied straight from the technique established after tripping three times on `--bar-h` (the sticky bar) (CLAUDE.md §5).
   * ⚠️ Measurement is **two-layered**: (1) every render (height changes almost always come with a render)
   *    (2) `ResizeObserver` (changes without a render, e.g. rotation). Without (1), **tracking stops in
   *    environments where observation doesn't work** (codex round 2, low #4).
   *
   * ★★ **This only reserves space; it does not chase the scroll position** (confirmed on a real device 2026-08-28).
   *    Growth only lengthens the document, so while typing the last message is **covered**.
   *    ⚠️ But **it can be revealed by swiping** (before the fix there wasn't enough room and it **couldn't be**).
   * ⚠️⚠️ **Do not add automatic scrolling to the bottom.** The reasons are in CLAUDE.md
   *    (auto-scroll sites are fixed at three = scar from the incident where approval cards stopped showing /
   *    moving while typing fights the iOS keyboard offset). By user decision **the behavior stays as is**.
   * ⚠️⚠️ **Do not add `env(safe-area-inset-bottom)`.** `.composer`'s `padding-bottom` is already
   *    `calc(8px + env(...))`, so the measured size already includes it (**double counting** is exactly
   *    what we tripped on with `--bar-h`).
   * ⚠️⚠️ **Observe with `border-box`.** The default (content-box) **doesn't fire on padding changes**,
   *    so a stale height remains when the notch changes on device rotation.
   * ⚠️ Written in `useLayoutEffect` (before paint; `useEffect` shows padding that is one frame stale).
   */
  const writePad = () => {
    const el = box.current
    if (!el) return
    document.documentElement.style.setProperty(
      '--pad-h',
      `${el.getBoundingClientRect().height}px`,
    )
  }

  /**
   * ★★ **Re-measure on every render** (codex 2026-08-28 round 2, low #4).
   *
   * ⚠️⚠️ It relied solely on the `ResizeObserver` below, so **where observation doesn't work** it measured
   *    once at first and then **stopped tracking** (open with one line and type eight: measured 164px while
   *    `--pad-h` stayed at 87px = about 77px hidden behind it).
   * ★ Height changes **almost always come with a render** (text grows, a notice appears,
   *   the cat line comes and goes), so measuring here keeps up even without observation.
   * ⚠️ No dependency list (= runs every time). `useLayoutEffect`, so before paint.
   */
  useLayoutEffect(writePad)

  /**
   * ★ Changes without a render (**device rotation** changing the notch, split view) are tracked by observation.
   *
   * ⚠️⚠️ **Watch with `border-box`.** The default (content-box) **doesn't fire on padding changes**,
   *    and since `.composer` reserves the notch with `padding-bottom`, rotation would leave a stale value
   *    (the same thing we actually tripped on and fixed with `--bar-h`).
   * ⚠️ Cleanup removes it and falls back to the `:root` safety value (no stale measurement after returning to the list).
   */
  useLayoutEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    // ★ A width change (rotation, the two-pane breakpoint) rewraps the draft: grow it again (a keystroke used to be needed)
    let width = el.offsetWidth
    let split = isTwoPanes()
    const ro = new ResizeObserver(() => {
      // Grow first, so the measurement below already has the rewrapped height.
      // ⚠️ Only in two panes, or when leaving them (the box gains the list's width). A phone rotation keeps its old
      //    behaviour (the height changes on the next keystroke)
      const changed = el.offsetWidth !== width
      const now = isTwoPanes()
      // ⚠️ Remembered at every width (a narrow stop in between must not hide the next wide change)
      width = el.offsetWidth
      if (changed && (now || split)) grow()
      split = now
      writePad()
    })
    ro.observe(el, { box: 'border-box' })
    return () => ro.disconnect()
  }, [])

  useLayoutEffect(() => () => document.documentElement.style.removeProperty('--pad-h'), [])

  // Read/write the draft (per session)
  useEffect(() => {
    setText(readDraft(sessionId))
    setError(undefined)
    const dropped = droppedFiles.get(sessionId)
    droppedFiles.delete(sessionId)
    // ⚠️ Said in two panes only (left there, then the window was made narrow: the phone screen stays as it was)
    setDroppedNote(dropped && isTwoPanes() ? droppedText(dropped) : undefined)
    const lost = lostErrors.get(sessionId)
    if (lost !== undefined) {
      lostErrors.delete(sessionId)
      setError(lost)
    }
    const keep = () => {
      // ⚠️ Not while a send is on its way: those files are being sent with it
      // Failed ones too: their chip was the only sign the draft goes without them
      const ready = filesRef.current.length
      if (ready > 0 && !inFlight.has(sessionId) && isTwoPanes()) droppedFiles.set(sessionId, ready)
    }
    // ★ A send from an earlier composer of this session is still on its way: wait for it (no second Send)
    const pending = inFlight.get(sessionId)
    if (!pending) {
      // ⚠️ It may have settled between the first render (which started disabled) and this effect
      setSending(false)
      return keep
    }
    let alive = true
    setSending(true)
    pending.done.then(
      () => {
        if (alive) setText((now) => (now === pending.text ? '' : now))
      },
      // ⚠️ The composer that sent it is gone: say it here, or the failure is silent
      (err: unknown) => {
        // The files went with the failed send and are not here any more: say so, or a retry goes without them
        if (!alive) return
        setError(failedText(err, pending.files))
        // Said here: the sending composer (gone) left it for the next one too
        lostErrors.delete(sessionId)
      },
    ).finally(() => {
      if (alive) setSending(false)
    })
    return () => {
      alive = false
      keep()
    }
  }, [sessionId])

  // ★ The draft is written where it changes, not by an effect on `text`: by the input handler (each edit) and by the
  //   send (cleared when it went through). ⚠️ An effect also ran on mount and after sends settled, and in a composer
  //   rebuilt mid-send it could write a sent text back or delete a newer one (codex rounds 20–27)

  // Grow the height with the input (capped)
  const grow = () => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    // ⚠️ With `box-sizing: border-box`, **it is 2px short unless the border is added**.
    //    When short, a vertical scrollbar (▲▼) appears even with a single line
    //    (noticed in a Playwright screenshot, confirmed with clientHeight 38 / scrollHeight 40).
    const border = el.offsetHeight - el.clientHeight
    const full = el.scrollHeight + border
    el.style.height = `${Math.min(full, MAX_HEIGHT)}px`
    // No scrollbar until fully grown (with one line it looks cramped)
    el.style.overflowY = full > MAX_HEIGHT ? 'auto' : 'hidden'
  }
  useEffect(grow, [text])

  const tooLong = sendTooLong(text, maxBytes, asKeys)
  /**
   * ★★★ Text starting with `/` `!` **cannot be sent** (2026-11-10 / security audit).
   *    Free text never runs a command; the table commands are in the menu (`commands.ts`).
   */
  // ★ Decided in one place, `ui/sendMark.ts` (⚠️ same shape as the agent = strip control chars, then look at the start)
  const note = perMessageNote(text)
  // ⚠️⚠️ `/` `!` at the start: never sendable (the agent refuses it too / `commandLikeMessage`)
  const ready = files.filter((f) => f.state === 'ready' && f.id !== undefined)
  // ★ Files alone may go (with a short line); never while one is still on its way or failed (remove it first)
  const filesOk = files.every((f) => f.state === 'ready')
  const canSend = !disabled && !sending && (text.trim().length > 0 || ready.length > 0) && filesOk && !tooLong && note === null

  const pick = (list: FileList | null): void => {
    if (!attach || !list) return
    const room = MAX_ATTACHMENTS - files.length
    if (list.length > room) setError(t(`添付は ${MAX_ATTACHMENTS} 個までです`, `Up to ${MAX_ATTACHMENTS} attachments.`))
    for (const file of [...list].slice(0, Math.max(0, room))) {
      const item: AttachItem = { key: ++fileSeq.current, name: file.name || 'file', state: 'uploading', progress: 0, control: { cancelled: false } }
      setFiles((prev) => [...prev, item])
      const update = (patch: Partial<AttachItem>): void => setFiles((prev) => prev.map((f) => (f.key === item.key ? { ...f, ...patch } : f)))
      attach
        .upload(file, (progress) => update({ progress }), item.control)
        .then((done) => update({ state: 'ready', progress: 1, id: done.id, name: done.name }))
        .catch((err: unknown) => {
          if (!item.control.cancelled) update({ state: 'failed', error: err instanceof Error ? err.message : String(err) })
        })
    }
  }

  const unpick = (key: number): void => {
    // ⚠️ Stops one on its way (the agent drops what arrived); a finished one is just not attached
    const f = files.find((x) => x.key === key)
    if (f) f.control.cancelled = true
    setFiles((prev) => prev.filter((x) => x.key !== key))
  }

  const send = async () => {
    // ⚠️ The map too: the previous composer's send of this session may still be on its way
    if (!canSend || inFlight.has(sessionId)) return
    setSending(true)
    setError(undefined)
    setDroppedNote(undefined)
    const sent = text
    let done: Promise<unknown> | undefined
    try {
      const ids = ready.map((f) => f.id as string)
      done = onSend(text.trim() === '' && ids.length > 0 ? t('添付したファイルを見てください。', 'Please look at the attached files.') : text, ids)
      inFlight.set(sessionId, { done, text: sent, files: ids.length })
      await done
      setFiles([])
      setText('')
      setDroppedNote(undefined)
      try {
        // Still on screen: the box was just emptied, so is the draft (as before: text typed during the send goes too).
        // ⚠️ Gone: only the text that was sent (a newer draft typed in a rebuilt composer stays)
        if (mounted.current || (localStorage.getItem(draftKey(sessionId)) ?? '') === sent) localStorage.removeItem(draftKey(sessionId))
      } catch {
        // The send succeeded even if the draft can't be removed
      }
    } catch (err) {
      // ⚠️ **Don't clear the input** on failure (retyping is the worst experience)
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
      // The thread was left mid-send: the next composer of this session says it (with the files it no longer has)
      else lostErrors.set(sessionId, failedText(err, ready.length))
    } finally {
      if (done && inFlight.get(sessionId)?.done === done) inFlight.delete(sessionId)
      setSending(false)
    }
  }

  return (
    <div class="composer" ref={box}>
      {/* ⚠️ The reason sending is unavailable goes **in the placeholder**. A separate line would say it twice
             and occupy the bottom of the screen the whole time you read the history */}
      {error ?? droppedNote ? <p class="notice bad composererr">{error ?? droppedNote}</p> : null}
      {/* ★★ Cat and status (where the CLI shows `✢ Cooking…`).
             ⚠️ This line coming and going changes the input's height, but **`--pad-h` is measured and published above**,
                so no formula needs recounting (a hard-coded value hides the text and approval buttons).
             ⚠️ Shown even when stopped (the cat rests).
             ⚠️ The meaning is **carried by the text** (not by the picture alone). Wording, color and running
                all come from `composerBusy` = no state decision here */}
      {busy ? (
        <p class="composerbusy">
          <Nyan running={busy.running} />
          <span class={`state ${busy.cls}`}>{busy.label}</span>
          {model ? <span class="chip model composermodel">{model}</span> : null}
          {ctx ? (
            <span class="chip ctx composerctx" title={t('いま使っているコンテキストの量（最後の応答時点）', 'Context currently in use (as of the last response)')}>
              {ctx}
            </span>
          ) : null}
        </p>
      ) : null}
      {/* ★ Files waiting to go with the next instruction (name, progress, ×). The name is shown as text only */}
      {files.length > 0 ? (
        <ul class="attachlist">
          {files.map((f) => (
            <li key={f.key} class={`attachitem ${f.state}`}>
              <span class="attachname">{f.name}</span>
              <span class="attachstate">
                {f.state === 'uploading' ? `${Math.round(f.progress * 100)}%` : f.state === 'ready' ? '✓' : f.error}
              </span>
              <button type="button" class="attachremove" aria-label={t('外す', 'Remove')} onClick={() => unpick(f.key)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div class="composerrow">
        {attach ? (
          <label class={`composerattach${disabled || sending || files.length >= MAX_ATTACHMENTS ? ' off' : ''}`} aria-label={t('ファイルを添付', 'Attach files')}>
            📎
            <input
              type="file"
              multiple
              accept={acceptAttr()}
              disabled={disabled || sending || files.length >= MAX_ATTACHMENTS}
              onChange={(e) => {
                const input = e.currentTarget as HTMLInputElement
                pick(input.files)
                // ⚠️ Cleared so the same file can be picked again
                input.value = ''
              }}
            />
          </label>
        ) : null}
        <textarea
          ref={area}
          class="composerinput"
          rows={1}
          value={text}
          disabled={disabled}
          // ⚠️ The input is only one line tall (it grows for **typed text** only).
          //    A long placeholder gets **its second line cut off** (confirmed in a Playwright screenshot). Keep it short
          placeholder={
            disabled
              ? t('動いていないので送れません', 'Not running, can’t send')
              : t('指示を送る…', 'Send an instruction…')
          }
          onInput={(e) => {
            const v = (e.currentTarget as HTMLTextAreaElement).value
            setText(v)
            saveDraft(sessionId, v)
          }}
          onKeyDown={(e) => {
            // ⚠️ Plain Enter does not send (a mis-send on a phone cannot be undone)
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <button class="composersend" disabled={!canSend} onClick={() => void send()}>
          {sending ? '…' : t('送信', 'Send')}
        </button>
      </div>
      {/* ★ Action results go **here** (the input box is fixed on screen, so it is always visible) */}
      {result ? (
        <p class={`notice composerhint${result.bad ? ' bad' : ''}`}>{result.text}</p>
      ) : null}
      {tooLong ? <p class="notice bad composererr">
          {t(`長すぎます（${maxBytes} バイトまで）`, `Too long (max ${maxBytes} bytes)`)}
        </p> : null}
      {/* ★ The point is to know before sending (previously you only noticed afterwards via the "from phone" tag) */}
      {hint ? <p class="notice warn composerhint">{hint}</p> : null}
      {/* ★★★ 2026-11-10: text starting with `/` `!` is refused (Send is disabled). Say why and how to fix it */}
      {note !== null && !tooLong ? <p class="notice warn composerhint">{commandLikeMessage()}</p> : null}
    </div>
  )
}
