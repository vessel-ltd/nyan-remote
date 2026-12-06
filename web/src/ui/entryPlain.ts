// ★★ What a thread message falls back to when drawing it throws (2026-12-06 / pre-release review H-1 · PWA-4, #33).
//
// ⚠️⚠️ Preact has no boundary by default: one message whose markdown throws took down the whole tree, so the thread
//    and the approval cards below it vanished (the phone could no longer answer; the PC still could).
//    ⇒ Thread.tsx wraps each message in a boundary (`useErrorBoundary`) that shows this text as is.
// ⚠️ Plain text only (JSX children = escaped by Preact): never HTML, never the markdown again (CLAUDE.md §2).
// ⚠️ Every kind has an answer (a new kind fails the type check here, not silently on the phone).
import type { LogEntry } from '../../../shared/types.ts'

/** ★ The message's own text, unformatted */
export function plainTextOf(entry: LogEntry): string {
  switch (entry.kind) {
    case 'user':
    case 'assistant':
    case 'thinking':
    case 'system':
      return entry.text
    case 'tool_use':
      return `${entry.name}: ${entry.summary}`
    case 'tool_result':
      return entry.summary
    case 'meta':
      return `${entry.label}: ${entry.summary}`
    default: {
      const never: never = entry
      return String((never as { kind?: unknown }).kind ?? '')
    }
  }
}
