# nyan-team

**Keep running `claude` and `codex`. Use them from your phone.**

<p align="center">
  <a href="https://www.youtube.com/watch?v=Qup2GjWCeoo"><img src=".github/readme/teaser.gif" width="560" alt="A session stuck on a permission prompt; approving it from the phone; every account and machine in one list"></a>
  <br>
  <a href="https://www.youtube.com/watch?v=Qup2GjWCeoo">▶ Watch the full video (1 min)</a>
</p>

The Claude Code and Codex sessions you already started — on every machine, in every account — in one
list on your phone. No tmux, no SSH, no relaunching under another command. `nyan-team` runs one small agent
on each PC and gives you a phone web app with push notifications when a session finishes, fails,
or needs your approval, and lets you answer, reply, or stop it from there.

<p align="center">
  <img src=".github/readme/list.png" width="260" alt="All sessions on every machine in one list">
  <img src=".github/readme/approval.png" width="260" alt="Answering a permission prompt from the phone">
  <img src=".github/readme/thread.png" width="260" alt="Following a running session">
</p>

---

## Why

Claude Code runs in a terminal on a machine you are not always sitting at. When it finishes,
hits an error, or asks for permission to run a command, you only find out when you come back.

nyan-team makes those moments reach your phone, and lets you answer:

- **Keep typing `claude`.** Nothing to prepare before you leave: no wrapper command, no tmux, no SSH.
- **See every session** across machines and accounts in one list, with its current state.
- **Get notified** when a turn ends, a run fails, or a tool needs approval.
- **Approve or deny** permission prompts from your phone — including ones that would otherwise
  be auto-denied for background agents.
- **Reply, stop, or run a slash command** in a running session.
- **Codex too** (experimental): your OpenAI Codex CLI sessions in the same list — state, notifications, command
  approvals, sending and stopping. On by default where Codex runs; read
  [what it changes on your PC](#codex-sessions-experimental) and how to turn it off.

---

## How it compares

Claude Code has an official way to do this, [Remote Control](https://code.claude.com/docs/en/remote-control),
and there are good open-source apps such as [Happier](https://happier.dev/). If one of them fits you, use it.
nyan-team is for the cases they leave out:

- **API keys.** Remote Control needs a Pro, Max, Team or Enterprise sign-in; it does not run with an API key,
  Bedrock, Vertex or a custom `ANTHROPIC_BASE_URL`. nyan-team reads the session files and hooks that
  Claude Code writes, so it does not care how you sign in (tested with an API key; Bedrock and Vertex not tested yet).
- **Several Claude accounts on one machine** (`~/.claude`, `~/.claude-work`, …) in one list on one phone.
- **Nothing to turn on.** Start `claude` the way you always do. The session is already on your
  phone, and what you type there goes into that same terminal. (A small entry point on `PATH` starts the real
  `claude` for you; it does not take over the session. [What the installer changes](#what-the-installer-changes-on-your-pc).)

| | Remote Control (official) | Happier | nyan-team |
|---|---|---|---|
| Start a session | `claude --rc`, `/remote-control`, or on for all sessions | `happier claude`; plain `claude` sessions can be followed with *Direct sessions* (experimental) | plain `claude` |
| API key | ✗ | ✓ | ✓ (tested) |
| Bedrock / Vertex / gateway | ✗ | not documented | not tested |
| Several accounts in one list | one account per app sign-in | not documented | ✓ |
| Approve from the phone | ✓ | ✓ | ✓ |
| Notified when a turn ends | when Claude decides | ✓ | every turn end and failure |
| Auto-approve for a few hours | Claude Code's auto mode (Claude judges each call) | not documented | ✓ (3 h or 24 h, from the phone) |
| Send images and files | ✓ | not documented | ✓ (images, PDFs and text, up to 10 MB each) |
| Agents other than Claude Code | — | 13 agents | Codex (experimental) |
| Phone app | Claude app | iOS / Android apps | web app (add to Home Screen) |
| Self-host the relay | — | ✓ | ✓ (your Cloudflare account, or Tailscale) |
| Price | included in your plan | free | nyan-team relay: free for 1 machine, Plus $2.99/month or $24/year; Tailscale or your own relay: free |

<sub>From their public docs as of 2026-09-29 (our column as of 2026-12-04). "Not documented" means we could not find it in their docs, not that it is
missing. If something here is wrong or out of date, please [open an issue](https://github.com/vessel-ltd/nyan-team/issues).</sub>

---

## Requirements

| | |
|---|---|
| **Agent (your PC)** | **Node.js 24+ only** ([download](https://nodejs.org/en/download)). No npm, no git, no build step. Linux (systemd), macOS (launchd), or Windows through WSL. |
| **Claude Code** | Run at least once on this PC (the installer sets up its hooks in each `~/.claude*` profile and stops without one). Codex and agy are optional. |
| **Phone** | Safari on iOS 16.4+ (add to Home Screen for notifications) or Chrome on Android. |

## Install

```bash
curl -fsSL https://app.nyan-team.app/install.sh | bash
```

This downloads a tarball (sources, a prebuilt web app, and the runtime dependencies),
installs it under `~/nyan-remote`, registers a background service (`systemd --user` or launchd),
and wires up the Claude Code hooks ([everything it changes](#what-the-installer-changes-on-your-pc)).
(nyan-team was called nyan-remote until December 2026; the files and the service on your PC keep that name.)
Then, in a new terminal:

```bash
nyan pair      # shows a QR code; scan it with https://app.nyan-team.app on your phone
```

No account is needed: the hosted relay is free for one machine per phone (see [Hosting the relay](#hosting-the-relay)).

On iPhone, add the app to the Home Screen first and scan from the Home Screen app: it keeps its data apart
from Safari, so a pairing done in a Safari tab does not carry over. (The app shows these steps on first launch.)

Everyday commands (`nyan help` lists them all):

| | |
|---|---|
| `nyan update` | update in place (pending approvals are checked first) |
| `nyan status` / `nyan logs` | service state and logs |
| `nyan devices` | registered phones (`--revoke` to remove one) |
| `nyan account` | your plan and limits on the hosted relay |
| `nyan uninstall` | remove it from this machine (see [Uninstall](#uninstall)) |

> Your state directory (`~/.nyan-remote`) is never touched by an update, and the previous tree is
> kept as `~/nyan-remote.old-<timestamp>` so you can go back.

To show this machine on your phone under another name than its hostname (say `laptop`), add
`"machineName": "laptop"` to `~/.nyan-remote/config.json` (keep the other keys) and restart the agent.
Give each machine its own name. A phone that paired before keeps the old name for that machine while it is
unreachable; to update it in the app at `app.nyan-team.app`, remove the machine there and scan a new
`nyan pair` QR.

### What the installer changes on your PC

Each change below is marked as ours. `nyan update` sets them up again, and `nyan uninstall` takes them back out and
keeps your own entries in the files it edited. A Claude Code `settings.json` that is a symlink is replaced by a regular
file; agy's `settings.json` is edited where the link points, so if it lives in synced dotfiles, the changes sync too. It keeps `~/.nyan-remote` and the files you sent from the phone unless you pass
`--purge`, and it leaves linger on and the backups it made of the settings files it edited (see [Uninstall](#uninstall)).


- **The app and its state**: the installed tree in `~/nyan-remote`, and `~/.nyan-remote` (this machine's keys,
  registered phones and settings).
- **A background service**: `~/.config/systemd/user/nyan-remote.service` on Linux and WSL (with
  `loginctl enable-linger`, so it keeps running when you close the terminal), or a LaunchAgent on macOS.
- **Claude Code**, in each profile (`~/.claude`, `~/.claude-*`):
  - hooks in `settings.json` that tell the local agent about approvals, turn ends and stops and pass it the text
    shown before an approval, plus the script they call (`~/.claude/hooks/notify.sh`);
  - your `statusLine` command, if you have one, wrapped so the agent can read the session's state (your status line
    shows as before);
  - the `/nyan-team` skill (`skills/nyan-team/`).
- **Your shell**: a block in `~/.bashrc` and bash's login file (`~/.bash_profile`, `~/.bash_login` or `~/.profile`,
  whichever it reads), or in `~/.zshrc`, that puts `~/.nyan-remote/bin` first on `PATH`. It holds the `nyan` command and a `claude` entry point that starts the real `claude` through a small relay,
  so the phone can type into the session. Set `NYAN_REMOTE_NO_RELAY=1` to start `claude` without it.
- **Codex**, if `~/.codex` exists: the `/nyan-team` skill, a copy of the `nyan team` command with its launcher
  (`~/.codex/.codex/nyan-remote/`), and `~/.codex/rules/nyan-remote.rules`, which lets Codex run that exact copy's `team`
  commands outside its sandbox without asking (so a lead session can reach the agent). Making a team (`create`) still
  asks you every time.
- **agy (Antigravity CLI)**, if it is installed: its status line in `~/.gemini/antigravity-cli/settings.json` is
  wrapped the same way; for an agy that leads a team, two copies of the `nyan team` command and permission lines
  in that settings file: a read-only copy in `~/.nyan-remote/agy-team/cli/` that agy may read and run inside its
  sandbox, and one in `~/.gemini/antigravity-cli/nyan-remote/` that makes a team, run outside the sandbox only after
  you approve it each time; and an `agy` entry point in `~/.nyan-remote/bin`.
- **Files you send from the phone** are kept in `~/.local/share/nyan-remote/uploads` by default.

### Adding a second machine

Run the same installer and pair your phone with it. That is all — there is no key to copy and
nothing to keep in sync. Each machine keeps its own notification key, and your phone holds a
separate push subscription per machine.

### Uninstall

```bash
nyan uninstall
```

This checks for pending approvals, signs the machine out of your account (freeing its slot), stops
and removes the background service, removes the Claude Code hooks, `notify.sh`, the `claude` entry
point on `PATH` and the `nyan` command, and deletes the installed tree (a git checkout is left in
place). Your own settings and shell files are kept; only the parts we added are removed.

The state directory (`~/.nyan-remote`: this machine's keys and registered phones) is **kept**, so
reinstalling later needs no re-pairing. `nyan uninstall --purge` deletes it too.

On the phone, remove the machine under **Connections**, and remove the app from the home screen if
you no longer use it.

---

## How it connects

Each agent dials **out** over WSS to a rendezvous relay; your phone connects to the same relay.
Neither side needs an inbound port, a certificate, or a fixed address.

```
 phone  ──WSS──▶  relay (Cloudflare Worker + Durable Object)  ◀──WSS──  agent (your PC)
            └──────────── end-to-end encrypted ─────────────┘
```

Three ways to connect, chosen **per machine**, so a mesh of several PCs can mix them:

| Route | What it needs | Notes |
|---|---|---|
| **`relay`** (default) | nothing | The agent only makes outbound connections. |
| **`relay`, self-hosted** | a Cloudflare account | Deploy `relay/` yourself, then set `relayUrl` in `config.json` ([steps](#run-the-relay-in-your-own-cloudflare-account)). |
| **`local`** | Tailscale | Direct; nothing goes through a relay ([steps](#use-tailscale-local)). Notifications still go through your browser's push service, encrypted. |

> `local` needs the agent to have a **real HTTPS name**, not just a LAN address: this page is
> served over HTTPS, so browsers refuse to talk to `http://192.168.x.x`, and a LAN address cannot
> get a certificate. Tailscale is what gives the agent that name, and it is the supported way.

## Security model

- **Every device has its own key pair.** Pairing exchanges public keys through a QR code shown on
  the machine itself; a one-time code (5 minutes, single use, memory only) authorises exactly one
  registration. Revoking a device takes effect on connections that are already open.
- **Over `relay`, traffic is end-to-end encrypted** between the phone and the agent (ECDH P-256 +
  AES-GCM, with per-direction keys, transcript-bound key derivation, and replay protection). The
  whole implementation is one file, `shared/crypto.ts`, shared by both sides. This layer is not
  post-quantum yet (on our hosts, the TLS around it uses a hybrid post-quantum key exchange on connections
  that negotiate it); where it stands and the plan are in [SECURITY.md](SECURITY.md#cryptography-and-post-quantum-status).
  **Over `local` there is no second layer**: requests go straight to your agent over HTTPS, so you
  are trusting TLS and your own network — which is the point of that route, since nothing goes
  through a relay. (Notifications go through your browser's push service on every route, encrypted.)
- **The phone's private key is non-extractable** and stays in IndexedDB; it cannot be exported.
- **Notifications are per-machine too.** Your phone registers one service worker per paired
  machine and subscribes with *that machine's* key, so nothing is shared between agents. They travel
  through your browser vendor's push service, encrypted so it cannot read them
  ([what they carry](SECURITY.md#cryptography-and-post-quantum-status)).
- **The relay carries ciphertext.** It can see which public key talks to which, message sizes and
  timing, and the metadata listed in [SECURITY.md](SECURITY.md#cryptography-and-post-quantum-status).
  It cannot read your code, prompts, or output.
- **No runtime dependencies** except `web-push` (so we do not hand-roll RFC 8291).

> We deliberately **do not** claim "zero third parties" or "no server". Strictly speaking that only
> holds for a private CA on a LAN, which a PWA cannot use. The honest claim is: *with `local`, your
> code and prompts never pass through anyone else; with `relay`, only ciphertext and metadata do.*

### What we ask of Claude Code

nyan-team does **not** wrap or take ownership of the CLI. You keep starting sessions the way you
already do. It observes through the documented hook points, and sends input through a pty relay
only for sessions you started through its shim.

---

## Hosting the relay

The default relay is operated by us:

| Plan | Price | Limits |
|---|---|---|
| **Free** | $0, no account | 1 machine per phone, 2 phones per machine |
| **Plus** | $2.99/month or $24/year | 5 machines, 5 phones |

Free is counted per phone: each phone can use one machine through our relay without signing in (the phone proves its
key to the relay, which remembers that phone key and the machine it used for free until 30 days after their last use;
see the [privacy policy](https://nyan-team.app/legal/privacy/)). Pairing another machine moves your free machine to it, and the
connections page can move it back with one tap. For several machines on one phone, sign in on each PC with `nyan login`
and manage your plan at <https://account.nyan-team.app>. Every feature works on the free plan.
If you would rather not depend on our relay, there are two alternatives, both free,
without an account and without limits. Both are set **per machine** in `~/.nyan-remote/config.json`
(`relayUrl`); restart the agent after changing it
(`systemctl --user restart nyan-remote`, or `launchctl kickstart -k gui/$(id -u)/app.nyan-remote.agent` on macOS).

### Run the relay in your own Cloudflare account

It is a single Worker plus a Durable Object; a personal deployment fits inside Cloudflare's free tier
with room to spare.

```bash
git clone https://github.com/vessel-ltd/nyan-team.git
cd nyan-team/relay
npm install                                    # wrangler (only needed here)
npx wrangler login
npx wrangler deploy -c wrangler.selfhost.jsonc # ⚠️ not the plain `wrangler.jsonc` (that one is our production relay)
```

Wrangler prints the address, e.g. `https://nyan-relay.<your-subdomain>.workers.dev`. On each PC, set

```json
{ "relayUrl": "wss://nyan-relay.<your-subdomain>.workers.dev" }
```

in `~/.nyan-remote/config.json` (keep the other keys), restart the agent, then run `nyan pair`.
A self-hosted relay has no plans at all (up to 8 phones per machine, any number of machines).
Phones already paired over our relay need to scan the new QR code.

### Use Tailscale (`local`)

The phone talks to the agent directly over your tailnet; nothing goes through a relay.

1. Install Tailscale on the PC and on the phone, signed in to the same tailnet. In the admin console,
   turn on **MagicDNS** and **HTTPS certificates**. (On WSL, use Tailscale on the Windows side.)
2. Turn our relay off: `"relayUrl": ""` in `~/.nyan-remote/config.json` (restart after the next step).
   ⚠️ While a relay is configured, the QR code carries it and the phone pairs only through it.
3. Publish the agent on the tailnet (it listens on `127.0.0.1:7777` only):
   ```bash
   tailscale cert <machine>.<tailnet>.ts.net   # once, so the first visit does not time out waiting for the certificate
   tailscale serve --bg 7777
   ```
   (On WSL run both with `tailscale.exe` from Windows; run `cert` from PowerShell.) Then restart the agent: it accepts
   Tailscale identities only while `tailscale serve` forwards to it (checked at start and every 30 seconds).
4. On the phone, open **`https://<machine>.<tailnet>.ts.net/`** — the agent serves the app itself — and add it
   to the Home Screen. ⚠️ Use this address, not `app.nyan-team.app`: the public app cannot reach an agent
   that has no relay.
5. Run `nyan pair` on the PC and scan the QR code from that app.

With several PCs, open the app from one of them (say `pc-a`) and pair the others from it. Each of the
**other** PCs has to accept that app's origin — add it to their `~/.nyan-remote/config.json` and restart:

```json
{ "allowedOrigins": ["https://pc-a.<tailnet>.ts.net"] }
```

(Nothing is accepted automatically: any web page served from any machine of your tailnet would otherwise be able to
use your Tailscale identity against the agent.)

nyan-team assumes you are the only OS user on the PC, on every route: do not run it on a shared PC
(see [Assumptions and known limitations](SECURITY.md#assumptions-and-known-limitations)).

Measured on the author's setup (3 machines, a full working day): the Durable Object was awake for
**69 seconds per day** — the hibernation design is what keeps self-hosting essentially free.

---

## Codex sessions (experimental)

nyan-team also shows your [OpenAI Codex CLI](https://github.com/openai/codex) sessions in the same list. You see each
session's state and conversation, get notified when a turn finishes, needs you, or fails, answer command approvals,
send a message to an idle session, and stop a running turn — from the phone.

**This is on by default** on every machine where Codex runs. On a machine without Codex nothing happens (there is no
Codex socket to connect to). To turn it off, put this in `~/.nyan-remote/config.json` and restart the agent
(`systemctl --user restart nyan-remote`, or `launchctl kickstart -k gui/$(id -u)/app.nyan-remote.agent` on macOS):

```json
"codex": { "enabled": false }
```

`nyan status` shows whether it is on, and the agent's log says it once when it first connects.

**What it changes on your machine — please read before using Codex with nyan-team:**

1. **Your Codex requests carry the name `nyan-team`.** The agent connects to the Codex background server (the
   app-server daemon that `codex` starts for itself) and must say who it is. Codex puts the name of the last client that
   connected at the end of the `User-Agent` it sends to OpenAI, so your Codex requests — on your own OpenAI account —
   carry `nyan-team` there.
2. **If the agent connects first, some Codex features can be lost until the daemon restarts.** When a Codex daemon has
   just started and the agent talks to it before your `codex` does, Codex treats the daemon as started by an unofficial
   client, and the MCP dependencies that skills rely on are not handled for the sessions it then runs. The agent waits a
   few seconds before talking to a daemon that has just started, which makes this unlikely, but it cannot rule it out.
3. **Codex calls its daemon experimental.** This was built and measured against `codex-cli` 0.169.0 on Linux (macOS is
   not measured yet). A Codex update can change the daemon and break this until we catch up.

How it works:

- You keep starting `codex` the way you always do. nyan-team installs **no hooks and no wrapper** for Codex. Under
  `~/.codex` it adds only what the `/nyan-team` skill needs ([the list](#what-the-installer-changes-on-your-pc)).
  The agent never starts the Codex daemon; it connects over its local socket, lists
  the sessions it has loaded, and reads their turns.
- **Approvals**: when a session waits on a plain command approval, the same prompt appears on the phone as a card. The
  PC prompt stays; answer in either place. **Allow** runs that one command. **Deny** does what "No" does in the Codex
  TUI: the command is refused and the turn stops. The longer-lasting choices ("don't ask again for…") and every other
  kind of prompt (file changes, network access, extra permissions, questions) are answered on the PC only.
- **Auto-approve** works for Codex sessions too: while it is on for a session, plain command approvals are allowed
  without asking. The other kinds of prompt still wait for you on the PC. It ends when the session is closed.
- **Sending**: type in the phone's message box to start a new turn in a Codex session that is idle. It shows up in
  the Codex TUI as your message. While Codex is working or waiting for an approval, sending is refused.
- **Stopping**: "⏹ Stop" in the thread stops the turn that is running when you press it (the Codex TUI shows
  "Conversation interrupted"). It never stops a turn that started after the press, and it waits for you to answer an
  approval or a question first. Nothing is cleared on the PC.
- Sessions that do not use the daemon are not shown (for example `codex --no-daemon` and `codex exec`).
- A session stays in the list for about a minute after you close it; that is how long Codex keeps it loaded.
- Other Codex homes can be listed with `"homes": ["/path/to/home"]` (default: `$CODEX_HOME` or `~/.codex`).

---

## Limits worth knowing

- **Accounts are `~/.claude` and `~/.claude-<name>`** (letters, digits, `.`, `_` and `-` in the name), once Claude Code
  has used them. Those are found automatically on every PC; config directories kept elsewhere are not set up for you.
- **Notifications and approvals work right away; typing into a session needs a fresh start.**
  The hooks apply to sessions that are already running. Typing, stopping and slash commands go through the
  `claude` entry point that the installer puts on `PATH`, so they work for sessions started in a new shell after
  installing. For older sessions, a reply is handed to Claude Code's inbox when that (experimental) CLI feature is
  available: Claude sees it with a short English note saying it came from another process, and messages that start
  with `/` or `!` are not sent that way.
- **Closing the terminal ends the session**, just like plain `claude`. nyan-team keeps nothing
  alive on its own; if you want that, you can still run `claude` inside tmux yourself.
- **Windows needs WSL** for now.
- **iOS notification stacking.** iOS ignores notification `tag` replacement, so repeated updates
  pile up instead of replacing each other. Android replaces them as intended.
- **The web app is not served from the relay.** It is served over HTTPS from a public origin; the relay
  only carries traffic once the app is running.
- **One person, several machines.** There are no accounts for other people, roles, or sharing.
  (`/nyan-team` lets one of your own sessions direct your other sessions; it is still you.)

## Roadmap

- **Codex, more of it** — closed Codex sessions as history, and the other kinds of Codex approval (file changes, network access, questions).
- **Post-quantum end-to-end encryption** — a hybrid handshake (P-256 plus ML-KEM) as a new protocol version, first against recording, then for device identity.
- **Phone apps** — native apps for iPhone and Android.
- **Desktop** — installable desktop apps for Windows, macOS and Linux (the web app already shows two panes on a wide screen).
- **Windows without WSL** — run the agent on Windows directly.
- **Homebrew** — install and update with Homebrew on macOS.
- **Voice** — talk to a session and hear its replies read aloud, hands-free.

---

## Development

```bash
npm install
npm test                # node:test, no watch mode magic
npm run typecheck
NYAN_REMOTE_DEV=1 npm run dev
```

Several rules are enforced by tests rather than by convention — if `npm test` fails on a
discipline test, the fix is to change the code, not the test. The comments next to each rule explain
why it exists.

`node scripts/demo-serve.mjs` serves the built app with sample data (used for the screenshots above).

## Support

- **Bugs and feature requests:** [open an issue](https://github.com/vessel-ltd/nyan-team/issues/new/choose)
- **Questions and ideas:** [Discussions](https://github.com/vessel-ltd/nyan-team/discussions)
- **Billing and your account:** the contact form on [your account page](https://account.nyan-team.app/#support)
- **Security problems:** please report privately — see [SECURITY.md](SECURITY.md)

## License

MIT © Vessel Ltd. (Vessel合同会社). See [LICENSE](LICENSE).

nyan-team is not an official product of Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic.
OpenAI and Codex are trademarks of OpenAI.

The cat sprites in `web/public/cats/` and `web/public/manul-cat.svg` are original artwork made for
this project and are covered by the same license.
