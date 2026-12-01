import { attach } from '../events.ts'
import { phoneTeamDisband, phoneTeamLeave } from './teamPhone.ts'
import { peerAliveRoute, peerApprove, peerEnd, peerInvite, peerInviteCancel, peerJoin, peerLeft, peerPending, peerRead, peerRemove, peerSend, peerState, peerTellRoute, phoneTeamPeers } from './teamPeer.ts'
import { Router } from '../router.ts'
import { serveStatic } from '../static.ts'
import { health } from './health.ts'
import { usage, usageHistoryRoute, usageLimitRoute } from './usage.ts'
import { refreshAccountNow } from '../account.ts'
import { sessionAutoApprove } from './autoApprove.ts'
import { hook } from './hook.ts'
import { sessionCommand } from './command.ts'
import { sessionClear, sessionInterrupt } from './interrupt.ts'
import { sessionMessage } from './message.ts'
import { deviceRevoke, devicesList, pairDevice, pairToken, pairTokenCancel, pairTokenStatus } from './devices.ts'
import { deviceHandshake } from './handshake.ts'
import { peers } from './peers.ts'
import { permissionAnswer, permissionRequest, permissions } from './permission.ts'
import { pushStatus, pushSubscribe, pushTest, pushUnsubscribe } from './push.ts'
import { sessionFollow, sessionLog, sessions } from './sessions.ts'
import { uploadRoutes } from './uploads.ts'

export function buildRouter(): Router {
  const router = new Router()

  router.get('/health', health)
  // ★ Plan limits per profile (2026-11-17 / `usage.ts`)
  router.get('/usage', usage)
  // ★ Usage history kept on this PC (2026-11-27 / `usageHistory.ts`)
  router.get('/usage/history', usageHistoryRoute)
  // ★ Usage limit lines per profile (2026-12-01 / `usageLimits.ts`). ⚠️ POST only (a link must not move a line)
  router.post('/usage/limit', usageLimitRoute)
  // ★ Refetch the license right now (`nyan account` / 2026-09-24). ⚠️ This machine only (`isLocalOnlyPath` in `auth.ts`)
  router.post('/account/refresh', () => refreshAccountNow())
  router.get('/sessions', sessions)
  router.get('/sessions/:id/log', sessionLog)
  // ★★ Follow a thread via notifications (⚠️ only devices viewing that session open it / 2026-09-23)
  router.get('/sessions/:id/follow', sessionFollow)
  // ★ Send an instruction from the phone (M4-2). It is an internal feature, so it is isolated in inbox.ts
  router.post('/sessions/:id/message', sessionMessage)
  // ★ "Stop" (ESC). ⚠️ **POST only** (with GET, merely getting someone to follow a link could stop it).
  //   ⚠️⚠️ Takes no body (the bytes sent are fixed in an agent-side table / routes/interrupt.ts)
  router.post('/sessions/:id/interrupt', sessionInterrupt)
  // ★ Clear the PC's input box (Ctrl-U). ⚠️ Takes no body (the key sent is fixed in the handler)
  //   ⚠️⚠️ The endpoints are separate so there is no "endpoint that can fire anything in the table"
  router.post('/sessions/:id/clear', sessionClear)
  // ★ Slash commands from the table (`/compact` / `/exit`). ⚠️ Only the **id** is taken from the body.
  //   ⚠️⚠️ Free text never runs them (text starting with `/` `!` is refused / keys.ts `sanitizeForKeys`)
  // ★ agy rows are handled inside (`agyCommand`: compact only, never the Claude route / docs/AGY.md §12)
  router.post('/sessions/:id/command', sessionCommand)
  // ★ Toggle auto-approve mode (per session, with an expiry / autoApprove.ts).
  //   ⚠️⚠️ **POST only** (with GET, merely getting someone to follow a link could enable auto-approve)
  //   ★ agy too since 2026-11-20 (its cards are answered with keys / `agy/cards.ts` rule 5b; "on" needs a relayed agy)
  router.post('/sessions/:id/auto-approve', sessionAutoApprove)
  // ★ The phone's team controls (2026-11-29 / docs/TEAM.md §11): the lead's team ends; a member leaves (as on the PC).
  //   ⚠️ POST only (a link must not end a team); the session names the team, checked against the one the screen showed
  router.post('/sessions/:id/team/disband', phoneTeamDisband)
  router.post('/sessions/:id/team/leave', phoneTeamLeave)
  // ★★ Teams across PCs (2026-11-30 / docs/TEAM.md §12 / beta, Plus). From the phone: the member PC's invite, and the
  //    lead's PC adding the invited sessions. ⚠️ POST only (a link must not reach another PC's sessions)
  router.post('/peer-invite', peerInvite)
  router.post('/peer-invite/cancel', peerInviteCancel)
  router.post('/sessions/:id/team/peers', phoneTeamPeers)
  // ★★ Between two agents only (`via:'peer'` / `auth.ts` `isPeerPath`): each names its team, checked against the grant.
  //    On the member PC (asked by the lead's PC):
  router.post('/peer/team/join', peerJoin)
  router.post('/peer/team/send', peerSend)
  router.post('/peer/team/read', peerRead)
  router.post('/peer/team/pending', peerPending)
  router.post('/peer/team/approve', peerApprove)
  router.post('/peer/team/remove', peerRemove)
  router.post('/peer/team/end', peerEnd)
  router.post('/peer/team/state', peerState)
  //    On the lead's PC (asked by a member PC):
  router.post('/peer/team/tell', peerTellRoute)
  router.post('/peer/team/left', peerLeft)
  router.post('/peer/team/alive', peerAliveRoute)
  router.post('/hook', hook)
  // ★ Files from the phone (2026-11-17 / `uploads.ts`): start → chunks in order → finish (checked) → attached by id
  //   with the next instruction. ⚠️ POST only; bound to the device that started it
  const up = uploadRoutes()
  router.post('/uploads', up.start)
  router.post('/uploads/:id/chunk', up.chunk)
  router.post('/uploads/:id/finish', up.finish)
  router.post('/uploads/:id/cancel', up.cancel)

  router.get('/peers', peers)

  // ★★ The device key for ③ (ARCHITECTURE §14.1.2.5 / routes/devices.ts).
  //   ⚠️⚠️ **Registration and revocation are POST only** (with GET, following a link could add / remove a device).
  //   ⚠️⚠️ `/pair/token` is **this machine only** via `isLocalOnlyPath` in `auth.ts`
  //      (issuing over the network would break "registration requires the PC's screen").
  router.get('/devices', devicesList)
  router.post('/pair/token', pairToken)
  // ★★ Status and cancellation of an issued one-time token (`npm run pair` / 2026-09-23).
  //   ⚠️⚠️ **Both are this machine only** (added to `isLocalOnlyPath` in `auth.ts` in the same shape)
  router.get('/pair/token/:id', pairTokenStatus)
  router.post('/pair/token/:id/cancel', pairTokenCancel)
  router.post('/pair', pairDevice)
  router.post('/devices/revoke', deviceRevoke)
  // ★★ Handshake (exactly the first message of the step-6 tunnel). ⚠️ POST only (the body carries the first message)
  router.post('/handshake', deviceHandshake)

  // ★ Pending approvals (M4-1). /permission is hit by Claude Code's PermissionRequest hook
  //    with type:"http", which **waits without a response** (read the explanation in routes/permission.ts)
  router.post('/permission', permissionRequest)
  router.get('/permissions', permissions)
  router.post('/permission/answer', permissionAnswer)

  router.get('/push/status', pushStatus)
  router.post('/push/subscribe', pushSubscribe)
  router.post('/push/unsubscribe', pushUnsubscribe)
  router.post('/push/test', pushTest)
  router.get('/events', (ctx) => {
    attach(ctx.res)
    return undefined // attach keeps holding the response
  })

  // ★ Serving the PWA itself (= X. ARCHITECTURE.md §14.3)
  // "The agent itself can serve it" is what backs Y's reliability, so this must not be removed.
  router.fallback = serveStatic

  return router
}
