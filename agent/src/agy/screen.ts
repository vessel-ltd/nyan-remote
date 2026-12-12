// ★★ What an agy shows on the PC, read from its relay (2026-11-21 / docs/AGY.md §14).
//
// The relay keeps the screen of an agy it started (`Screen` in scripts/relay.py) and answers a connection that starts
// with 0x02 with its text (only a relay whose registration says `screen: true`; an older one would type the byte).
// The agent reads it before and after every key of an answer to a question: which question is open, how far a batch
// went, which options are ticked, where the cursor is, a subagent's banner, a subagent's view. Shapes measured on agy
// 1.5.13 (the relay's screen matched tmux's at every checkpoint of several recorded sessions):
//
//   Question 1/2: Which fruit?            ← the open question (k of n)
//   > 1. apple                             ← the cursor
//     2. [x] red                           ← a multi-select option, ticked
//     3. Write-in...                       ← the write-in row (the number after the options)
//     Your answer:                         ← the write-in field, open
//     ↑/↓ Navigate · → Next · enter Select · esc Skip
//
//    ┃ self has a question                 ← a subagent asks (on the parent's view)
//    ┃ ? Which hill?
//    ┃ ctrl+k answer · alt+j manage
//
//   … shift+k kill · esc back              ← a subagent's view (its footer)
//
// ⚠️ Text is compared, never trusted beyond that: a screen that does not show exactly what is expected stops the answer.

import { connect } from 'node:net'

/** The byte that asks the relay for the screen (`SCREEN_REQUEST` in scripts/relay.py) */
export const SCREEN_REQUEST = 0x02
const SCREEN_MAX = 1024 * 1024
export const SCREEN_TIMEOUT_MS = 1500

/** ★ The screen of the agy behind this relay socket; undefined = cannot be read now */
export function readAgyScreen(socketPath: string, timeoutMs = SCREEN_TIMEOUT_MS): Promise<string | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const finish = (v: string | undefined): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      sock.destroy()
      resolve(v)
    }
    const sock = connect(socketPath)
    const timer = setTimeout(() => finish(undefined), timeoutMs)
    sock.on('connect', () => sock.write(Buffer.from([SCREEN_REQUEST])))
    sock.on('data', (d: Buffer) => {
      size += d.length
      if (size > SCREEN_MAX) return finish(undefined)
      chunks.push(d)
    })
    // ⚠️ Nothing at all is "not readable", never a blank screen: the relay answers so when its screen broke, and closes a
    //    connection it does not admit the same way (agy review: a blank read as "the dialog is gone" ⇒ a false success)
    sock.on('end', () => finish(size === 0 ? undefined : Buffer.concat(chunks).toString('utf8')))
    sock.on('error', () => finish(undefined))
  })
}

export interface ScreenOption {
  /** Its number on the screen (1-based) */
  n: number
  label: string
  cursor: boolean
  /** A multi-select option: ticked or not; undefined for a single-select one */
  checked?: boolean
  /** ★ A single-select option already picked earlier in this batch ("✓ north", seen after going back with ←) */
  picked?: true
}

export interface ScreenDialog {
  k: number
  of: number
  /** The question as shown (its first line; a long one can be cut) */
  question: string
  options: ScreenOption[]
  /** The write-in field is open ("Your answer:") */
  writing: boolean
  /**
   * What the field shows, when open: its rows joined by a space (a long text wraps; ⚠️ a longer one scrolls, so the
   * field shows its end only — measured: about 4 rows)
   */
  written?: string
  /** How many rows of the field hold text (a full field may show only the end of a long text) */
  writtenRows?: number
  /** ★ The field's rows as shown (trimmed): a row boundary is a space for words, nothing inside CJK text */
  writtenLines?: string[]
  /** ★ What ESC means here, from the footer ("esc Skip" / "esc Back"); a dialog saying anything else is not read */
  esc: 'skip' | 'back'
  /** ★ The footer's hints ("enter Select", "space Toggle", "→ Next" …), all of them known (`FOOTER_HINTS`) */
  hints: Set<FooterHint>
}

/**
 * ★ Every hint the footers of agy 1.5.13 were seen to give (2026-11-21). A footer with any other is not read: a key's
 * meaning may have changed (codex review: "enter Toggle · ctrl+enter Submit All" would make Enter tick a box).
 */
export const FOOTER_HINTS = ['↑/↓ Navigate', '→ Next', '← Back', 'space Toggle', 'enter Select', 'enter Submit', 'enter Submit All', 'enter Write-in', 'esc Skip', 'esc Back'] as const
export type FooterHint = (typeof FOOTER_HINTS)[number]

const QUESTION = /^Question (\d+)\/(\d+): (.*)$/
const OPTION = /^(>| ) (\d+)\. (?:\[( |x)\] )?(.*)$/

/** ★ The question open on the screen, or undefined (none, or not readable as one) */
export function parseDialog(screen: string): ScreenDialog | undefined {
  const lines = screen.split('\n').map((l) => l.replace(/\s+$/, ''))
  let at = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (QUESTION.test(lines[i]!)) {
      at = i
      break
    }
  }
  if (at < 0) return undefined
  const m = QUESTION.exec(lines[at]!)!
  // ★ A long question wraps onto the next rows (up to the blank line): read whole (codex review: two questions with the
  //   same first row were told apart only by their wrapped rest)
  let question = m[3]!
  let i = at + 1
  for (; i < lines.length && lines[i] !== '' && !OPTION.test(lines[i]!); i++) question += lines[i]
  const options: ScreenOption[] = []
  let writing = false
  let written: string | undefined
  let esc: ScreenDialog['esc'] | undefined
  let hints = new Set<FooterHint>()
  let last: 'option' | 'other' = 'other'
  const field: string[] = []
  for (; i < lines.length; i++) {
    const l = lines[i]!
    // ★ The footer: this row, or this row and the next one (a narrow terminal wraps it / codex review)
    const footer = footerOf(l) ?? (i + 1 < lines.length ? footerAcross(l, lines[i + 1]!) : undefined)
    if (footer) {
      esc = footer.esc
      hints = footer.hints
      break
    }
    const o = OPTION.exec(l)
    if (o && !writing) {
      const raw = o[4]!.trim()
      const picked = raw.startsWith('✓ ')
      options.push({
        n: Number(o[2]),
        label: picked ? raw.slice(2).trim() : raw,
        cursor: o[1] === '>',
        ...(o[3] !== undefined ? { checked: o[3] === 'x' } : {}),
        ...(picked ? { picked: true as const } : {}),
      })
      last = 'option'
      continue
    }
    if (/^\s*Your answer:\s*$/.test(l)) {
      writing = true
      last = 'other'
      continue
    }
    // ⚠️ Inside the open field every row is the typed text (a note may say "esc": never a footer / codex review)
    if (writing) {
      if (l.trim() !== '') field.push(l.trim())
      continue
    }
    // ★ A footer that is not the known one (an ESC meaning not measured — "esc Cancel turn" in some future version), or
    //   a row of key hints that is not part of it (a wrapped footer with an unknown hint): the dialog is not read, so
    //   no key is typed (codex review)
    if (/\besc\b/.test(l) || hintRow(l)) return undefined
    // a long option wraps onto the next row
    if (last === 'option' && l.trim() !== '' && /^\s/.test(l)) options[options.length - 1]!.label += l.trim()
    else if (l.trim() !== '') last = 'other'
  }
  if (writing) written = field.join(' ')
  const writtenRows = writing ? field.length : undefined
  // ⚠️ A dialog drawn only in part (its footer not reached) is not read
  if (esc === undefined || options.length === 0) return undefined
  // the field open ⇔ ESC goes back (and not open ⇔ it skips)
  if ((esc === 'back') !== writing) return undefined
  // the options must be numbered 1, 2, 3 … (a list scrolled out of view is not read)
  if (options.some((o, n) => o.n !== n + 1)) return undefined
  return { k: Number(m[1]), of: Number(m[2]), question: question.trim(), options, writing, ...(written !== undefined ? { written, writtenRows, writtenLines: field } : {}), esc, hints }
}

/** ★ A footer line: only known hints, the last one giving ESC's meaning; undefined for any other line */
function footerOf(l: string): { esc: ScreenDialog['esc']; hints: Set<FooterHint> } | undefined {
  const parts = l.trim().split(/\s+·\s+/)
  const end = parts[parts.length - 1]
  if (end !== 'esc Skip' && end !== 'esc Back') return undefined
  if (!parts.every((x) => (FOOTER_HINTS as readonly string[]).includes(x))) return undefined
  return { esc: end === 'esc Skip' ? 'skip' : 'back', hints: new Set(parts as FooterHint[]) }
}

/** A row that reads as key hints ("enter Select · ctrl+enter Submit"): every part a key, then what it does */
function hintRow(l: string): boolean {
  const parts = l.trim().split(/\s+·\s+/)
  return parts[0] !== '' && parts.every((p) => /^(?:[↑↓←→/]+|enter|esc|space|tab|backspace|pgup\/pgdown|(?:ctrl|alt|shift|cmd)\+\S+)\s+\S/i.test(p))
}

/**
 * ★ A footer wrapped onto two rows: agy breaks it between hints (dropping the " · "), a terminal anywhere (the rest at
 * the start of the next row). Only a join that reads as a whole known footer counts.
 */
function footerAcross(a: string, b: string): ReturnType<typeof footerOf> {
  if (a.trim() === '' || b.trim() === '') return undefined
  return footerOf(`${a.trim()} · ${b.trim()}`) ?? footerOf(`${a.trim()}${b.trimEnd()}`) ?? footerOf(`${a.trim()} ${b.trim()}`)
}

/** ★ Whether the screen still shows a dialog line "Question k/n: …" for any of these questions (after the last key) */
export function showsQuestion(screen: string, questions: readonly string[], of: number): boolean {
  const lines = screen.split('\n').map((l) => l.replace(/\s+$/, ''))
  for (let i = 0; i < lines.length; i++) {
    const m = QUESTION.exec(lines[i]!)
    if (!m || Number(m[2]) !== of) continue
    // ⚠️ Every join of the wrapped rows is tried: a row under it that is not part of it (a footer) must not hide it
    let q = m[3]!
    if (questions.some((x) => sameQuestionText(q, x))) return true
    for (let j = i + 1; j < lines.length && lines[j] !== '' && !OPTION.test(lines[j]!); j++) {
      q += lines[j]
      if (questions.some((x) => sameQuestionText(q, x))) return true
    }
  }
  return false
}

/** ★ The question a subagent's banner shows on the parent's view ("┃ ? …"), or undefined */
export function parseBanner(screen: string): string | undefined {
  const lines = screen.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/┃\s*.+ has a question\s*$/.test(lines[i]!)) continue
    // ★ The banner must still say ctrl+k answers it (a changed shortcut ⇒ not read / codex review). Its rows are the
    //   "┃" ones under the heading (a batch lists every question there: 8 questions and wrapped ones too / agy review)
    const block: string[] = []
    for (let j = i + 1; j < lines.length && j <= i + 40 && /^\s*┃/.test(lines[j]!); j++) block.push(lines[j]!)
    if (!block.some((l) => /┃\s*ctrl\+k answer\b/.test(l))) return undefined
    for (let j = 0; j < block.length; j++) {
      const q = /┃\s*\?\s+(.*\S)\s*$/.exec(block[j]!)
      if (!q) continue
      // a long question wraps onto the next banner rows (up to the empty one, or the batch's next question "? …" —
      // agy 1.5.14 lists every question of a batch there)
      let text = q[1]!
      for (let k = j + 1; k < block.length; k++) {
        const more = /┃\s*(.*\S)\s*$/.exec(block[k]!)
        if (!more || /ctrl\+k answer\b/.test(more[1]!) || /^\?\s/.test(more[1]!)) break
        text += more[1]
      }
      return text
    }
    return undefined
  }
  return undefined
}

/**
 * ★★ agy's feedback survey in place of the input box (2026-12-12, seen on a team's agy, 1.5.29): " How's the CLI
 * experience so far? Help us improve:" then " [1] Good  [2] Fine  [3] Bad  [0] Skip" a row or two below. No input box
 * shows until it is answered, so a team's send was refused as "no box" and a redraw key went onto it. ⚠️ Flush left
 * or one space in, as agy draws it (an answer quoting it is indented two); the question text is agy's own (its binary).
 * It can be turned off in agy's /settings ("Show Feedback Survey").
 */
export function surveyShown(screen: string): boolean {
  const rows = screen.split('\n').map((l) => l.replace(/\s+$/, ''))
  return rows.some((row, i) => {
    if (!/^ ?How's the CLI experience so far\?/.test(row)) return false
    const c = rows.slice(i + 1, i + 4).findIndex((r) => /^ ?\[1\] .*\[0\] Skip$/.test(r))
    // ⚠️ Below every rule and every prompt row: one left above a box (in a copy out of step, its rule cut short) is not
    //    in its place (agy · codex review)
    return c >= 0 && !rows.slice(i + 2 + c).some((r) => RULE_LIKE.test(r) || /^>/.test(r))
  })
}

/**
 * ★ The screen shows a subagent's view, not the parent's: its footer is the last row (but the status line under it)
 * and says "shift+k kill · esc back" (codex review: the parent's output saying "kill" and "esc back" near the bottom
 * was read as a child's view)
 */
export function inChildView(screen: string): boolean {
  const rows = screen.split('\n').map((l) => l.trim()).filter((l) => l !== '')
  const footer = /(?:^|·\s)shift\+k kill · esc back$/
  // ★ agy wraps the footer between hints (dropping the " · "): "… shift+k kill" / "esc back" at 104 columns with
  //   "auto" in the status line (measured 2026-11-22: a send was refused as "not back to the parent's view")
  for (let i = Math.max(0, rows.length - 2); i < rows.length; i++) {
    if (footer.test(rows[i]!) || (i > 0 && footer.test(`${rows[i - 1]} · ${rows[i]}`))) return true
  }
  return false
}

/**
 * ★★ Whose view the screen shows: a subagent's view starts with its header ("main › self", then "ID: <id>" — measured
 * at 80×24 with a dialog of 11 options open, and at 104 columns); the parent's has none. undefined = a header whose id
 * is not on the screen (a tall dialog squeezed it), or none to read (codex / agy review: a dialog is told apart by its
 * owner, not by its text only).
 */
export function viewOwnerOf(screen: string): { child: string } | 'parent' | undefined {
  const rows = screen.split('\n').map((l) => l.trim())
  const head = rows.findIndex((l) => l !== '')
  if (head < 0) return undefined
  if (!/^\S.* › \S/.test(rows[head]!)) return 'parent'
  for (const l of rows.slice(head + 1, head + 4)) {
    const m = /^ID: ([0-9a-fA-F-]{8,})$/.exec(l)
    if (m) return { child: m[1]!.toLowerCase() }
  }
  // ★ A top row that only looks like a header ("docs › guide" scrolled up from the parent's output) on the parent's own
  //   view: its last row is the parent's footer — "? for shortcuts" (idle) or "esc to cancel" (working, or its own
  //   approval open). A subagent's view or dialog ends otherwise (measured 1.5.16 / 1.5.17). (Review AGY-1: every phone
  //   action on that agy stopped until a key was pressed on the PC.)
  const last = rows.filter((l) => l !== '').pop() ?? ''
  if (/^(?:\? for shortcuts|esc to cancel)(?:\s|$)/.test(last)) return 'parent'
  return undefined
}

/**
 * ★ Which subagent's view the screen shows (its footer says it is one, its header names it). undefined = not a child's
 * view, or not known whose (codex review: the PC person may have opened another child's view; an ESC meant for one
 * must not close another's).
 */
export function childViewOf(screen: string): string | undefined {
  if (!inChildView(screen)) return undefined
  const owner = viewOwnerOf(screen)
  return typeof owner === 'object' ? owner.child : undefined
}

/**
 * ★ The dialog shows this question as the card did: its options (text, the order), the write-in row after them, ticks
 * exactly when it is a multi-select. The cards and the answer check the same (agy review: a card the answer would
 * always refuse came back after each try).
 */
export function dialogFits(d: ScreenDialog, item: { question: string; options: readonly string[]; multi: boolean }): boolean {
  if (!sameQuestionText(d.question, item.question)) return false
  // (the write-in row: "Write-in...", or what was written there earlier in the batch, shown picked — "✓ pear" / codex review)
  const w = d.options[item.options.length]
  // ⚠️ Only on a single-select (a pick there is replaced by the next one); a multi-select's written text would stay in
  //    its answer, which the phone did not choose (agy review)
  //    The row itself reads exactly "Write-in..." (codex review: a written answer that starts with "Write-in" is text)
  if (d.options.length !== item.options.length + 1 || !((!w!.picked && /^Write-in(?:\.\.\.|…)$/.test(w!.label)) || (w!.picked && !item.multi))) return false
  for (let j = 0; j < item.options.length; j++) {
    if (!sameQuestionText(d.options[j]!.label, item.options[j]!)) return false
    if ((d.options[j]!.checked !== undefined) !== item.multi) return false
  }
  return true
}

/**
 * Compared without any whitespace (a wrapped row is joined without the space the wrap took), in one Unicode form (an
 * accent written combined or apart is the same text)
 */
const flat = (s: string): string => s.normalize('NFC').replace(/\s+/g, '')

/**
 * ★ Whether a question shown on the screen is this question's text, whitespace aside (a wrapped question is read whole);
 * one cut short with "…" matches when it is the start of the question. ⚠️ At least 8 characters must match.
 */
export function sameQuestionText(shown: string, question: string): boolean {
  const cut = /…\s*$/.test(shown)
  const s = flat(shown.replace(/…\s*$/, ''))
  const q = flat(question)
  if (s.length === 0) return false
  if (s === q) return true
  return cut && s.length >= Math.min(8, q.length) && q.startsWith(s)
}

const RULE = /^─{8,}$/
/** A rule as an out-of-step copy of the screen may show it: "─" with blanks among them, at least 8 (2026-12-12) */
const RULE_LIKE = /^(?=(?:[^─]*─){8})[─ ]+$/
/**
 * A rule, also one broken in the copy. ⚠️ Not one with text at its end: agy's context indicator ("──── ctx 25.4k/1M")
 * is not measured, and taking such a row as the box's rule made a status line shaped like a box read as the box (codex
 * review: a team's text then went onto the real draft). A box with that indicator is not read (as before).
 */
const divider = (row: string | undefined): boolean => row !== undefined && RULE_LIKE.test(row)

/**
 * ★★ Whether a prompt row closed by a rule lies below `end` (2026-12-12, measured with the relay before its fix):
 * agy draws every past message as rule / "> message" / … / the next one's rule — the shape of an input box with a
 * draft. The input box is the lowest one, so a "box" with such a row under it is a past message: in a copy out of step
 * (the real box's rule broken), it was read as a box with text, and a team's send was refused as "not-empty" without
 * the redraw that would have brought the box back. ⚠️ A broken rule counts as one here (`RULE_LIKE`); the slash list
 * under the box and a subagent list's focused row are not prompts (not closed by a rule / `inSubagentList`).
 */
function promptBelow(rows: readonly string[], end: number): boolean {
  for (let k = end + 1; k < rows.length; k++) {
    // ⚠️ With a rule right above it, as agy draws a message (codex review: a status line's own "> main" over a rule
    //    is not one; agy review: nor a subagent list's focused row under a wrapped row)
    if (!/^>(?: |$)/.test(rows[k]!) || !divider(rows[k - 1]) || inSubagentList(rows, k)) continue
    let j = k + 1
    while (j < rows.length && (rows[j] === '' || rows[j]!.startsWith('  '))) j++
    if (divider(rows[j])) return true
  }
  return false
}

/**
 * ★ The grey hint agy draws in an empty input box while a mode other than the default one is on (measured 1.5.27):
 * "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)". The relay's screen keeps no colours, so it
 * read as a draft, and a team's send (typed only into an empty box) was refused as "not-empty" (2026-12-09).
 * ⚠️ Only agy's own hints, whole (a draft of the same shape with other words stays a draft / codex review).
 * ⚠️ A narrow pane cuts it short with "..." at its right edge ("> Plan mode: research & plan only (shift+tab t...":
 *    49 characters under 50-column rules, measured): a cut counts only when it reaches that edge (`width` = the rule's
 *    length) and is the start of a hint too long for the row, so a short draft such as "Auto mode: ..." stays a draft,
 *    and so does a whole hint with "..." after it where the hint would fit (codex review).
 * ⚠️ `row` as drawn after "> " (not trimmed): an indented copy of a hint stays a draft (codex review).
 * ⚠️ Accepted: a draft that is exactly such a hint (or fills the row with the start of one) reads as empty — the text
 *    typed after it would be sent joined to it. The screen keeps no colours to tell them apart.
 */
const MODE_HINTS = [
  'Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  'Plan mode: research & plan only (shift+tab to cycle)',
  'Accept-edits mode: file edits auto-approved (shift+tab to cycle)',
  'Best-of-N mode: parallel arms, /model to pick models (shift+tab to cycle)',
] as const

export function modeHint(row: string, width: number): boolean {
  if ((MODE_HINTS as readonly string[]).includes(row)) return true
  if (!row.endsWith('...') || [...`> ${row}`].length < width - 1) return false
  const head = row.slice(0, -3)
  return head.includes(' mode: ') && MODE_HINTS.some((h) => h.startsWith(head) && [...`> ${h}`].length > width - 1)
}

/**
 * ★ What agy's input box holds on the parent's view: the row "> …" between two rules (measured 1.5.14:
 * "────" / "> abc" / "────"); '' when empty, undefined when no input box is on the screen (a dialog, a subagent's view).
 */
export function inputRowOf(screen: string): string | undefined {
  // ⚠️ The survey in the box's place: a past message above it is not the box (agy review: a phone's text went onto it)
  if (surveyShown(screen)) return undefined
  const rows = screen.split('\n').map((l) => l.replace(/\s+$/, ''))
  for (let i = rows.length - 2; i >= 1; i--) {
    // ⚠️ Not the subagent list's focused row ("> ● Agent(…)", agy 1.5.16 — also between two rules / docs/AGY.md §19.2),
    //    also one wrapped or cut short (agy review)
    if (inSubagentList(rows, i)) continue
    const m = /^>(?: (.*))?$/.exec(rows[i]!)
    if (m && RULE.test(rows[i - 1]!.trim()) && RULE.test(rows[i + 1]!.trim())) {
      // ⚠️ Also here (agy review: a past message with an indented rule on its second row read as the box, and a phone's
      //    text went onto a "/exit" draft in the real box under a broken rule)
      if (promptBelow(rows, i + 1)) return undefined
      const row = (m[1] ?? '').trim()
      // ⚠️ The hint only above the box's own closing rule (flush left): not a draft whose own indented "────" follows it
      return RULE.test(rows[i + 1]!) && modeHint(m[1] ?? '', [...rows[i - 1]!.trim()].length) ? '' : row
    }
  }
  return undefined
}

/**
 * ★ The rows of agy's input box on the parent's view, also a draft of several lines (measured 1.5.14: "────" /
 * "> line one" / "  line two" / "────"): the first row without its "> ", the others without their two-space indent;
 * `['']` when empty, undefined when no input box is on the screen. ⚠️ Ends only at a rule: the slash list below the box
 * ("> /codesearch …" / "  /config …" / "  ↑/↓ Navigate …") is followed by the footer, not by a rule.
 */
export function inputBoxOf(screen: string): string[] | undefined {
  if (surveyShown(screen)) return undefined
  const rows = screen.split('\n').map((l) => l.replace(/\s+$/, ''))
  for (let i = rows.length - 2; i >= 1; i--) {
    if (inSubagentList(rows, i)) continue
    const m = /^>(?: (.*))?$/.exec(rows[i]!)
    // ⚠️ The rules as drawn (flush left): a draft's own "────" line is indented, never one of them (codex review)
    if (!m || !RULE.test(rows[i - 1]!)) continue
    const box = [(m[1] ?? '').trim()]
    for (let j = i + 1; j < rows.length; j++) {
      // (the mode hint shows only in an empty box: one row)
      if (RULE.test(rows[j]!)) {
        if (promptBelow(rows, j)) return undefined
        return box.length === 1 && modeHint(m[1] ?? '', [...rows[i - 1]!].length) ? [''] : box
      }
      if (rows[j] !== '' && !rows[j]!.startsWith('  ')) break
      box.push(rows[j]!.trim())
    }
  }
  return undefined
}

/**
 * ★ The slash command list shows this command picked (the cursor on its row, its description after it) and Enter
 * selects it: "> /compact  Compact the conversation now (…)" then "↑/↓ Navigate · enter Select · tab Complete" (1.5.14)
 */
export function slashPicked(screen: string, command: string, about: string): boolean {
  const rows = screen.split('\n').map((l) => l.replace(/\s+$/, ''))
  const at = rows.findIndex((l) => l.startsWith(`> ${command}  `) && l.slice(command.length + 2).trim().startsWith(about))
  if (at < 0) return false
  return rows.slice(at + 1, at + 4).some((l) => /(?:^|·\s)enter Select(?:\s·|$)/.test(l.trim()))
}

/**
 * ★ A subagent in the parent's list (agy 1.5.16 / docs/AGY.md §19.2): every running subagent, children and deeper,
 *   flat, under the input box — `> ● Agent(self: <name>) · <model>  <state> · <time>`. `focused`: the list has the
 *   keyboard's focus on it (the down arrow from an empty input box moves it there).
 */
export interface SubagentRow {
  focused: boolean
  /** What agy names it (the part inside "Agent(…)"): not unique, and not its id */
  name: string
  /** What it does: "Blocked · Bash", "Blocked · AskQuestion", a running step's words … */
  state: string
  /** The tool it waits on when blocked ("Bash", "AskQuestion", …) */
  blockedOn?: string
}

const SUBAGENT_ROW = /^(>\s)?\s*● Agent\((.+?)\) · .+?\s{2,}(.+?) · \S+$/
/** The list's focused row, whole or wrapped/cut short */
const LIST_FOCUS = /^>\s*● Agent\(/

/** ★ agy 1.5.16: the subagent list has the keyboard's focus (a key goes to the list, not the input box) */
export function listFocused(screen: string): boolean {
  const rows = screen.split('\n').map((l) => l.replace(/\s+$/, ''))
  return rows.some((l, i) => LIST_FOCUS.test(l) && inSubagentList(rows, i))
}

/**
 * ★ Row `i` is the subagent list's focused row (whole, wrapped or cut short): a "> ● Agent(" row under a rule that closes
 *   the input box ("────" / "> …" / "────"), with only list rows between. ⚠️ By its place, not its text alone: a draft in
 *   the box may itself start "● Agent(" (codex review: on 1.5.13 such a draft was taken for the list)
 */
function inSubagentList(rows: readonly string[], i: number): boolean {
  if (!LIST_FOCUS.test(rows[i]!)) return false
  let r = i - 1
  while (r >= 0 && !RULE.test(rows[r]!)) {
    if (!SUBAGENT_ROW.test(rows[r]!) && !/^ {2}\S/.test(rows[r]!)) return false
    r--
  }
  if (r < 1) return false
  let q = r - 1
  while (q >= 0 && !RULE.test(rows[q]!)) q--
  return q >= 0 && q < r - 1 && /^>(?: |$)/.test(rows[q + 1] ?? '')
}

/**
 * ★ The parent view's subagent list, top to bottom; undefined = none shown (no subagent running, or another view, or a
 *   list that cannot be read whole). ⚠️ Only the block between two flush-left rules right under the input box, made of
 *   list rows only (codex · agy review: a matching line of output elsewhere on the screen was read as a row)
 */
export function parseSubagentList(screen: string): SubagentRow[] | undefined {
  const lines = screen.split('\n').map((l) => l.trimEnd())
  const rules = lines.map((l, i) => (RULE.test(l) ? i : -1)).filter((i) => i >= 0)
  for (let r = rules.length - 1; r >= 2; r--) {
    const top = rules[r - 1]!
    const end = rules[r]!
    if (end - top < 2) continue
    const block = lines.slice(top + 1, end)
    if (!block.every((l) => SUBAGENT_ROW.test(l))) continue
    // the input box right above: "────" / "> …" (or ">") / … / "────"
    const above = rules[r - 2]!
    if (!/^>(?: |$)/.test(lines[above + 1] ?? '')) continue
    return block.map((l) => {
      const m = SUBAGENT_ROW.exec(l)!
      const state = m[3]!.trim()
      const b = /^Blocked · (\S+)$/.exec(state)
      return { focused: m[1] !== undefined, name: m[2]!, state, ...(b ? { blockedOn: b[1]! } : {}) }
    })
  }
  return undefined
}

/** A list entry's first row (the focused one starts "> ") */
const LIST_ENTRY = /^(?:>\s)?\s*● Agent\(/

/**
 * ★ The parent's subagent list read for what each entry waits on, also with wrapped rows (a long name or step folds onto
 *   the next row, indented): each entry's rows joined. For telling only (`blocked.ts`), never for picking a row to open
 *   (that is `parseSubagentList`, whole rows only). undefined = no list right under the input box (another view, a menu
 *   or dialog in its place, or a row that is neither an entry nor its continuation). `cut`: a row cut short (what it
 *   waits on cannot be told).
 */
export function readSubagentEntries(screen: string): { name: string; blockedOn?: string; cut?: true }[] | undefined {
  const lines = screen.split('\n').map((l) => l.trimEnd())
  const rules = lines.map((l, i) => (RULE.test(l) ? i : -1)).filter((i) => i >= 0)
  for (let r = rules.length - 1; r >= 2; r--) {
    const top = rules[r - 1]!
    const end = rules[r]!
    if (end - top < 2) continue
    const block = lines.slice(top + 1, end)
    if (!LIST_ENTRY.test(block[0]!)) continue
    // the input box right above: "────" / "> …" (or ">") / … / "────"
    if (!/^>(?: |$)/.test(lines[rules[r - 2]! + 1] ?? '')) continue
    const entries: string[] = []
    for (const l of block) {
      if (LIST_ENTRY.test(l)) entries.push(l)
      // (a wrapped row's rest: kept apart by a gap, as agy sets the state apart from the model)
      else if (/^\s+\S/.test(l) && entries.length > 0) entries[entries.length - 1] += `  ${l.trim()}`
      else return undefined
    }
    return entries.map((e) => {
      const t = e.replace(/\s+/g, ' ').trim()
      // ★ The state comes after a gap of two spaces ("<model>  Blocked · Bash · 37s"), at the row's end (before its time,
      //   or cut short): not words inside a running step (codex review: "Searching for Blocked · Bash · 6s" read as a wait)
      const gapped = e.trim().replace(/ {2,}/g, '\t').replace(/ +/g, ' ')
      const b = /\tBlocked[\t ]·[\t ](\S+?)(?:[\t ]·[\t ]\S+)?$/.exec(gapped)
      // (the name is for reading only: waits are counted, not named / `sessions.ts` `noteAgyBlocked`)
      const name = /● Agent\((.+?)\) · /.exec(t)?.[1] ?? t
      // ★ Read whole only when it ends in its time (" · 37s", " · 1m6s"): a row cut short anywhere ("· Gemi…", "Blo…",
      //   "Blocked · …") cannot say what it waits on (codex · agy review, rounds 8–9: each cut was read as running)
      const whole = / · \d+[hms](?:\d+[ms])*$/.test(t)
      return { name, ...(whole && b ? { blockedOn: b[1]! } : {}), ...(whole ? {} : { cut: true as const }) }
    })
  }
  return undefined
}

/** ★ agy 1.5.16 or later (its subagent list, and ctrl+k approving a subagent's command at once): never ctrl+k there */
export function listAgy(version: string | undefined): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')
  if (!m) return true
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])]
  return a > 1 || (a === 1 && (b > 5 || (b === 5 && c >= 16)))
}

/**
 * ★ A subagent's view offers to open its pending question or approval ("a respond" in its footer): it waits, and no
 *   dialog is open over it (agy 1.5.16: opening the view from the list leaves the dialog closed / docs/AGY.md §19.2)
 */
export function respondOffered(screen: string): boolean {
  if (!inChildView(screen)) return false
  const rows = screen.split('\n').map((l) => l.trim()).filter((l) => l !== '')
  const last = rows.slice(-3).join(' · ')
  return /(?:^|·\s)a respond\s·/.test(last)
}

/**
 * ★ What a subagent's view says it waits for ("⚠ Approval Required", then the tool, then its details), with the
 *   approval's choices when that dialog is open ("> 1. Yes, approve" / "2. No, deny", footer "esc cancel").
 *   undefined = no such block on the screen.
 */
export interface ApprovalShown {
  tool: string
  /** The detail rows under the tool (a command, a question "? …"), trimmed */
  details: string[]
  /** The open dialog's choices, or undefined when it is closed */
  choices?: { n: number; label: string; cursor: boolean }[]
}

export function parseApproval(screen: string): ApprovalShown | undefined {
  const lines = screen.split('\n')
  const at = lines.findIndex((l) => /^\s*⚠ Approval Required\s*$/.test(l))
  if (at < 0) return undefined
  const tool = /^\s*(?:>\s)?(\S.*?)\s*$/.exec(lines[at + 1] ?? '')
  if (!tool || /^─/.test(tool[1]!)) return undefined
  const details: string[] = []
  const choices: { n: number; label: string; cursor: boolean }[] = []
  const rows = screen.split('\n').map((l) => l.trim()).filter((l) => l !== '')
  // ★ Numbered rows are the dialog's choices only while it is open (its footer "esc cancel"); in a closed preview they
  //   are the question's own wrapped text ("… 1. canary or 2. all at once?" / codex review)
  const open = rows.slice(-3).some((l) => /(?:^|·\s)esc cancel$/.test(l))
  for (let i = at + 2; i < lines.length && i <= at + 40; i++) {
    const l = lines[i]!.trim()
    if (l === '' || /^─{8,}/.test(l)) break
    const c = open ? /^(>\s)?(\d+)\.\s+(.+)$/.exec(l) : null
    if (c) choices.push({ n: Number(c[2]), label: c[3]!.trim(), cursor: c[1] !== undefined })
    else if (choices.length === 0) details.push(l)
    else break
  }
  return { tool: tool[1]!, details, ...(open && choices.length > 0 ? { choices } : {}) }
}

/**
 * ★ The approval shown is this command's (docs/AGY.md §19, case 8): a Bash approval whose shown command is the card's,
 *   compared without whitespace (agy wraps a long one over rows), or its start when cut short ("…").
 */
export function approvalShows(screen: string, command: string): boolean {
  const a = parseApproval(screen)
  if (!a || a.tool !== 'Bash' || a.details.length === 0) return false
  return rowsShowCommand(a.details, command)
}

/**
 * ★ Rows show this command: each row's spaces exactly as they are, a row boundary any whitespace or none (agy wraps
 *   at spaces, or inside a long word; a command of several lines breaks there too); or its start when the last row is cut short ("…"). ⚠️ Spaces inside a row
 *   count (codex review: compared without any, `release draft` matched `releasedraft`; runs collapsed, it matched
 *   `release  draft`).
 */
export function rowsShowCommand(rows: readonly string[], command: string): boolean {
  // (only the ends trimmed: spaces inside a row count, every one of them / codex review: "release  draft")
  const parts = rows.map((x) => x.trim()).filter((r) => r !== '')
  const want = command.trim()
  if (parts.length === 0 || want === '') return false
  const esc = (x: string): string => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const last = parts[parts.length - 1]!
  const cut = last.endsWith('…') && last.length > 1
  const body = [...parts.slice(0, -1), cut ? last.slice(0, -1) : last].map(esc).join('\\s*')
  return new RegExp(cut ? `^${body}` : `^${body}$`).test(want)
}

/**
 * ★★ The parent's own command approval open on the parent's view (agy 1.5.16, measured 2026-11-25 with a subagent
 *   running: "Command / Requesting permission for: / <command> / Run this command? / > 1. Yes, run command / … /
 *   4. No, cancel", footer "esc to cancel"), showing this command (compared as `approvalShows`). The child's banner may
 *   be drawn above it. Where `1` approves this very command, and ESC cancels it.
 */
export function ownApprovalShows(screen: string, command: string): boolean {
  if (inChildView(screen) || viewOwnerOf(screen) !== 'parent') return false
  const rows = screen.split('\n').map((l) => l.trim())
  const at = rows.lastIndexOf('Requesting permission for:')
  if (at < 0) return false
  const q = rows.findIndex((l, i) => i > at && l === 'Run this command?')
  if (q < 0) return false
  if (!/^(?:>\s)?1\. Yes, run command$/.test(rows[q + 1] ?? '')) return false
  const last = rows.filter((l) => l !== '').slice(-2)
  if (!last.some((l) => /^esc to cancel(?:\s|$)/.test(l))) return false
  return rowsShowCommand(rows.slice(at + 1, q), command)
}

/** ★ The approval dialog is open with exactly the two measured choices: 1 approves, 2 denies (agy 1.5.16) */
export function approvalChoicesShown(screen: string): boolean {
  const c = parseApproval(screen)?.choices
  return c !== undefined && c.length === 2 && c[0]!.n === 1 && c[0]!.label === 'Yes, approve' && c[1]!.n === 2 && c[1]!.label === 'No, deny'
}

/** A subagent's question call (`AgyQuestionMark`'s fields) */
type UnlistedMark = { pid: number; child?: string; step: number; index: number; callAt: number }

/**
 * ★ Subagent questions the list was walked for whole without finding them (agy 1.5.16 / docs/AGY.md §19.3): their cards
 *   are not raised again (`cards.ts`) while that very call stays. Bounded, oldest out.
 */
const unlisted = new Set<string>()
const unlistedId = (m: UnlistedMark): string => `${m.pid}:${m.child ?? ''}:${m.step}:${m.index}:${m.callAt}`
export function noteUnlisted(m: UnlistedMark): void {
  unlisted.add(unlistedId(m))
  while (unlisted.size > 256) unlisted.delete(unlisted.values().next().value as string)
}
/** Whether this subagent's call was found missing from the list (`openFromList`) */
export function agyUnlisted(m: UnlistedMark): boolean {
  return unlisted.has(unlistedId(m))
}
/** Tests only */
export function resetAgyUnlistedForTest(): void {
  unlisted.clear()
}


/**
 * ★ A closed question preview on a subagent's view ("⚠ Approval Required" / "AskQuestion" / "? …") asks this question:
 *   its first "? " row and the rows after it (up to the next "? " row, or all of them — a "? " can be in the question's
 *   own text), or the first row alone (cut short). Shared by the card and the answer (codex review: they differed).
 */
export function previewAsks(screen: string, question: string): boolean {
  const a = parseApproval(screen)
  if (!a || a.tool !== 'AskQuestion' || a.choices !== undefined) return false
  const k = a.details.findIndex((d) => /^\?\s/.test(d))
  if (k < 0) return false
  const head = a.details[k]!.replace(/^\?\s+/, '')
  const next = a.details.findIndex((d, j) => j > k && /^\?\s/.test(d))
  const upTo = [head, ...a.details.slice(k + 1, next < 0 ? undefined : next)].join(' ')
  const rest = [head, ...a.details.slice(k + 1)].join(' ')
  return [upTo, rest, head].some((x) => sameQuestionText(x, question))
}
