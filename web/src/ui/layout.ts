// ★ Two panes on a wide screen (2026-12-03 / user decision): the list stays on the left,
//   the thread or the settings open on the right. Narrower than the breakpoint = the phone screen, unchanged.
//
// ⚠️⚠️ The phone must not change. Below the breakpoint `main.tsx` returns exactly the tree it returned before,
//    and every rule for the two panes is keyed on `.split` (a class only the wide tree carries).
// ⚠️ The breakpoint sits above a phone held sideways (the widest is about 930px), so a phone stays one column.
//    A tablet held sideways and a PC get two panes; a PC window made narrow goes back to one column.
// ★ The right pane still scrolls with the page (only the list is a fixed box on the left), so the thread's
//   window-based scrolling (sticky bar, fixed input box, ↓ button, approval jumps) works as it does on the phone.

import { useEffect, useRef, useState } from 'preact/hooks'
import type { SessionSummary } from '../../../shared/types.ts'
import { sessionHash } from '../route.ts'
import type { RouteKind } from '../route.ts'

export const WIDE_MIN_PX = 1100
export const WIDE_QUERY = `(min-width: ${WIDE_MIN_PX}px)`

/**
 * Whether to draw two panes.
 * ⚠️ Not while the first-run guide shows (no connection yet = nothing to list on the left): one column, as before.
 */
export function splitLayout(wide: boolean, guide: boolean): boolean {
  return wide && !guide
}

/** ★ Whether two panes are on screen now (for parts deep in the tree that must keep the phone's behaviour otherwise) */
export function isTwoPanes(): boolean {
  return typeof document !== 'undefined' && document.querySelector('.split') !== null
}

/** Whether the window is at least `WIDE_MIN_PX` wide (follows resizing) */
export function useWide(): boolean {
  const [wide, setWide] = useState(() => matches())
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const mq = matchMedia(WIDE_QUERY)
    const on = () => setWide(mq.matches)
    mq.addEventListener('change', on)
    on()
    return () => mq.removeEventListener('change', on)
  }, [])
  return wide
}

function matches(): boolean {
  return typeof matchMedia === 'function' && matchMedia(WIDE_QUERY).matches
}

/** ★ The row whose thread is open on the right. ⚠️ The same session can be listed by two PCs: match the shown row, not the id */
export type CurrentRow = Pick<SessionSummary, 'sessionId' | 'machine' | 'account'>

export function isCurrentRow(row: CurrentRow, current: CurrentRow | undefined): boolean {
  return (
    current !== undefined &&
    row.sessionId === current.sessionId &&
    row.machine === current.machine &&
    row.account === current.account
  )
}

/** What was open on the right before the route moved */
export type OpenView = { kind: 'session'; id: string } | { kind: 'endpoints' }

/**
 * ★ Two panes only, when the route moved: focus and scroll follow what opened on the right (codex / agy review 2026-12-03).
 * - A detail opened from the list, or one whose opener vanished with the old view (Safari doesn't focus a clicked link;
 *   the banner's jump unmounts its button): focus moves to the right pane, else Tab walks the list or the page top first.
 * - Settings and the bare list start at the top (the page scroll belonged to the long thread before).
 * - Back to the bare list: focus returns to what was open (its row, or the Settings button), unless the user is elsewhere.
 * ⚠️ `preventScroll`: the thread places itself (bottom / approvals); focusing must not move it.
 */
export function followRoute(
  kind: RouteKind,
  side: HTMLElement | null,
  pane: HTMLElement | null,
  last: OpenView | undefined,
): void {
  if (!side || !pane) return
  const active = document.activeElement
  if (kind !== 'session') window.scrollTo(0, 0)
  if (kind !== 'list') {
    if (!active || active === document.body || side.contains(active)) pane.focus({ preventScroll: true })
    return
  }
  if (last === undefined) return
  if (active && active !== document.body && !pane.contains(active)) return
  const settings = side.querySelector<HTMLElement>('.settingsbtn')
  const row =
    last.kind === 'session'
      ? [...side.querySelectorAll<HTMLAnchorElement>('a.row')].find((a) => a.getAttribute('href') === sessionHash(last.id))
      : undefined
  // The row may be gone (ended, or folded into the collapsed history): the Settings button is always there
  ;(row ?? settings)?.focus()
}

/**
 * ★ Two panes only: picking what is already open on the right (its row, or Settings while Settings is open) moves
 *   focus there. The route doesn't change, so nothing else would (keyboard users would Tab through the whole list).
 *   ⚠️ No navigation and no scrolling: the right pane stays where it is.
 */
export function focusOpenView(e: MouseEvent, pane: HTMLElement | null): void {
  // ⚠️ A plain click only: Ctrl/⌘/Shift/middle click keeps the browser's own action (new tab, new window)
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
  const target = e.target instanceof Element ? e.target : null
  if (!pane || !target?.closest('a.row[aria-current="page"], .settingsbtn[aria-current="page"]')) return
  e.preventDefault()
  pane.focus({ preventScroll: true })
}

/**
 * ★ Two panes only: a dialog opened on the right (confirmation, team picker) is modal for the list on the left too.
 *   While one is open the list is `inert` (no click, no Tab, so switching threads can't drop a dialog mid-action)
 *   and focus moves into the dialog; when it closes, focus goes back where it was.
 * ⚠️ The phone keeps its behaviour: this is only wired when the list is a separate pane.
 * Returns the cleanup.
 */
export function watchDialogs(pane: HTMLElement | null, side: HTMLElement | null): (() => void) | undefined {
  if (!pane || !side || typeof MutationObserver !== 'function') return undefined
  let open: Element | null = null
  let before: Element | null = null
  const focusables = (d: Element): HTMLElement[] =>
    [...d.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0 && tabStop(el, d))
  // ★ Tab stays inside the dialog (the thread behind it — the composer's Send — must not be reachable)
  const onKey = (e: KeyboardEvent) => {
    if (!open || e.key !== 'Tab') return
    const list = focusables(open)
    if (list.length === 0) return
    // ★ Every Tab is moved here, not only the wrap: macOS Safari (full keyboard access off) skips buttons, so its own
    //   Tab from Cancel would leave the page for the toolbar, where focus cannot be pulled back
    e.preventDefault()
    const at = document.activeElement
    // A radio of a group stands for its group's stop (the checked one)
    const i = list.findIndex((el) => el === at || (at instanceof HTMLInputElement && at.type === 'radio' && el instanceof HTMLInputElement && el.type === 'radio' && el.name === at.name))
    const n = list.length
    const next = i < 0 ? (e.shiftKey ? n - 1 : 0) : (i + (e.shiftKey ? n - 1 : 1)) % n
    // ⚠️ No `preventScroll` here: in a long picker the wrapped-to button is below the fold and must come into view
    list[next]!.focus()
  }
  // Anything else that moves focus out (a click behind the backdrop is caught by the backdrop itself)
  /** The control focused last inside the open dialog */
  let inside: Element | null = null
  /**
   * ★ The control focused last in the right pane, and the view's first box at that time (a thread is a fragment, so
   *   the view is all of `.paneinner`'s children; when it is rebuilt — its owner PC found later — the first box goes too)
   * ⚠️ Not a `focusout` listener: Firefox fires none when the focused element is removed
   */
  let lastIn: Element | null = null
  let lastView: Element | null = null
  // Two panes may begin with focus already in the view (widened while it was open)
  if (document.activeElement !== pane && pane.contains(document.activeElement)) {
    lastIn = document.activeElement
    lastView = pane.querySelector('.paneinner')?.firstElementChild ?? null
  }
  const onFocus = (e: FocusEvent) => {
    if (e.target instanceof Element && pane.contains(e.target) && e.target !== pane) {
      lastIn = e.target
      lastView = pane.querySelector('.paneinner')?.firstElementChild ?? null
    } else lastIn = null
    if (!open || !(e.target instanceof Node)) return
    if (open.contains(e.target)) inside = e.target instanceof Element ? e.target : null
    else focusables(open)[0]?.focus({ preventScroll: true })
  }
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('focusin', onFocus)
  const check = () => {
    const dialog = pane.querySelector('[role="dialog"][aria-modal="true"]')
    if (dialog && !open) {
      open = dialog
      // Focus may already be inside (two panes began while the dialog was open)
      inside = dialog.contains(document.activeElement) ? document.activeElement : null
      before = document.activeElement
      side.inert = true
      if (!dialog.contains(document.activeElement)) focusables(dialog)[0]?.focus({ preventScroll: true })
    } else if (!dialog && open) {
      open = null
      side.inert = false
      const back = before
      before = null
      if (document.activeElement === document.body || document.activeElement === null) {
        // The opener is often a menu item that closed with its menu: fall back to the right pane, not the page
        if (back instanceof HTMLElement && back.isConnected && back !== document.body) back.focus({ preventScroll: true })
        // Opened from the ⋯ menu (its item left with the menu): back to the ⋯ button
        else if (back === document.body || back === null) pane.querySelector<HTMLElement>('.threadbar [aria-haspopup]')?.focus({ preventScroll: true })
        // ⚠️ The opener may refuse focus (disabled by the action the dialog confirmed): then the right pane
        if (document.activeElement === document.body || document.activeElement === null) pane.focus({ preventScroll: true })
      }
    } else if (dialog && dialog !== open) {
      // One dialog replaced by another: focus follows into it
      open = dialog
      if (!dialog.contains(document.activeElement)) focusables(dialog)[0]?.focus({ preventScroll: true })
    } else if (dialog) {
      // The same dialog re-rendered and the focused control went away or was disabled (the team picker's
      // "that PC can't be picked now" reuses its element; "Add" disables itself). ⚠️ Only then: a click on the dialog's
      // text also leaves focus on <body>, and pulling focus there would drop the user's text selection
      const lost = inside !== null && (!inside.isConnected || (inside as HTMLButtonElement).disabled === true)
      // ⚠️ No `preventScroll`: in a scrolled picker the first control may be above the visible part
      // ⚠️ Or still on that disabled control: the browser moves focus off it only at the next rendering step,
      //    with no mutation after it to bring us back here
      if (lost && (!dialog.contains(document.activeElement) || document.activeElement === inside)) focusables(dialog)[0]?.focus()
    } else if (lastIn !== null && !lastIn.isConnected) {
      // ★ No dialog, and the focused control went: if the whole view went with it, keep the keyboard in the right pane,
      //   not at the top of the page. ⚠️ A control that goes on its own (the approval jump once the card is in view)
      //   leaves focus on <body>, and the browser's next Tab continues from where it was (measured in Chromium).
      //   ⚠️ The ⋯ menu gives focus back to ⋯ in a layout effect, before this (an observer callback)
      const whole = lastView !== null && !lastView.isConnected
      lastIn = null
      if (whole && (document.activeElement === document.body || document.activeElement === null)) pane.focus({ preventScroll: true })
    }
  }
  const mo = new MutationObserver(check)
  // `disabled` too: a dialog's button that disables itself while it works drops focus to <body>
  mo.observe(pane, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] })
  check()
  return () => {
    mo.disconnect()
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('focusin', onFocus)
    side.inert = false
  }
}

/** A radio is a Tab stop only as its group's checked one (or the first, when none is checked), as browsers do */
function tabStop(el: HTMLElement, root: Element): boolean {
  if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || el.name === '' || el.checked) return true
  const group = [...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((r) => r.name === el.name && !r.disabled)
  return !group.some((r) => r.checked) && group[0] === el
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'

/**
 * ★ Two panes only: bring the open thread's row into view in the list (opened from a notification, the banner, Back,
 *   or a reload — then the row appears only when the list arrives, and rows from other PCs keep arriving above it;
 *   an answered approval also moves it from "Waiting for you" to "Running").
 *   It follows the list as it changes (and as the list box resizes) until the user moves the list themselves (wheel, touch, a click or a key in it),
 *   then leaves it alone until another thread opens.
 * ⚠️ Scrolls the list box itself, never `scrollIntoView` (that may move the window too, and the window belongs to the thread).
 */
export function useRevealCurrentRow(
  side: { current: HTMLElement | null },
  split: boolean,
  currentKey: string,
  /** What was opened (the route): a new one starts revealing again. ⚠️ Not the row's key: that appears only when the
   *  row arrives, and a late row must not undo the user's own scrolling or focus in the list */
  openKey: string,
): void {
  const shownFor = useRef('')
  const userMoved = useRef(false)
  useEffect(() => {
    const el = side.current
    if (!split || !el) return
    const stop = () => {
      userMoved.current = true
    }
    for (const ev of STOP_EVENTS) el.addEventListener(ev, stop, { passive: true })
    // ★ A control focused under the sticky heading comes out from under it. `scroll-padding-top` does this in Chromium
    //   and Firefox; Safari before 27 ignores it when focus scrolls (WebKit bug). A no-op where it already worked
    // ⚠️ Not for a click: moving the row under the pointer between press and release could lose the click
    let pressing = false
    const press = () => {
      pressing = true
      setTimeout(() => (pressing = false), 0)
    }
    el.addEventListener('pointerdown', press, { passive: true })
    const unhide = (e: FocusEvent) => {
      if (pressing) return
      const t = e.target
      const h = el.querySelector('header.top')
      if (!(t instanceof HTMLElement) || !h || h.contains(t)) return
      const under = h.getBoundingClientRect().bottom - t.getBoundingClientRect().top
      if (under > 0) el.scrollTop -= under + 8
    }
    el.addEventListener('focusin', unhide)
    // The list box gets shorter (a lower window): keep the row in view, until the user takes over.
    // ★ Also measure the sticky heading: `scroll-padding-top` keeps rows focused by the keyboard or Back from under it
    const head = el.querySelector<HTMLElement>('header.top')
    const ro =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            if (head) el.style.setProperty('--side-head', `${head.getBoundingClientRect().height}px`)
            if (!userMoved.current) revealCurrentRow(el)
          })
        : undefined
    ro?.observe(el)
    if (head) ro?.observe(head, { box: 'border-box' })
    // ★ A row above the open one can grow (an away summary arrives) without moving it to another section or
    //   resizing the list box: watch the sections themselves too (they come and go, so follow the children)
    const watched = new Set<Element>()
    const follow = () => {
      for (const c of watched) {
        if (c.parentElement === el) continue
        ro?.unobserve(c)
        watched.delete(c)
      }
      for (const c of el.children) {
        if (c === head || watched.has(c)) continue
        ro?.observe(c)
        watched.add(c)
      }
    }
    follow()
    const mo = ro && typeof MutationObserver === 'function' ? new MutationObserver(follow) : undefined
    mo?.observe(el, { childList: true })
    return () => {
      for (const ev of STOP_EVENTS) el.removeEventListener(ev, stop)
      el.removeEventListener('focusin', unhide)
      el.removeEventListener('pointerdown', press)
      ro?.disconnect()
      mo?.disconnect()
    }
  }, [split])
  useEffect(() => {
    // Entering two panes counts as a new start too (`split` in the key)
    const start = `${split}:${openKey}`
    if (shownFor.current !== start) {
      shownFor.current = start
      userMoved.current = false
    }
    // ★ After every render (no dependency list): rows that swap places can leave the open row's index and the
    //   sections' heights as they were, so no key catches every move. Cheap: it scrolls only when the row is out of view
    if (split && currentKey && !userMoved.current) revealCurrentRow(side.current)
  })
}

// `focusin`: Tab / Shift+Tab into the list starts outside it, so its keydown is not seen here
const STOP_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin'] as const

export function revealCurrentRow(side: HTMLElement | null): void {
  const row = side?.querySelector<HTMLElement>('a.row[aria-current="page"]')
  if (!side || !row) return
  const box = side.getBoundingClientRect()
  // The sticky heading covers the top of the list box
  const top = Math.max(box.top, side.querySelector('header.top')?.getBoundingClientRect().bottom ?? box.top)
  const at = row.getBoundingClientRect()
  if (at.top < top) side.scrollTop -= top - at.top + 8
  else if (at.bottom > box.bottom) side.scrollTop += at.bottom - box.bottom + 8
}
