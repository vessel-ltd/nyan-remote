// ★ The Worker on the names before the 2026-12-06 rename. ⚠️ Wiring only: every decision is in `legacy.ts` (tested in Node).
import { respond } from './legacy.ts'

export default {
  fetch(req: Request): Promise<Response> {
    return respond(req, (url, init) => fetch(url, init))
  },
}
