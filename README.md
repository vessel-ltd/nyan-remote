# nyan-team

**Never stop at a rate limit again.**<br>
Your AI agents. Your subscriptions. One team.

Your Claude Code, Codex and agy (Google Antigravity CLI) sessions work as one team, right in the terminals you already
use. You tell a lead session how to split the work; it briefs the others and reads their reports. When a Claude Code
or Codex member stops at its plan limit, the lead asks you who takes over and hands the work to another tool. Set a
5-hour or weekly cap on a login from your phone, and once a report shows it past the cap, the lead moves the work off
it without asking. Follow along and approve from your phone or a PC browser.

<p align="center">
  <img src=".github/readme/hero.png" alt="Real tmux captures: 1. typing /nyan-team in Claude Code; 2. the Claude Code lead has split the work and sends tasks to Claude Code (m1), Codex (m2) and agy (m3), which work at once and report back">
</p>

**Start in a minute:**

1. Install (needs Node.js 24+, Python 3, and Claude Code run once on this PC):
   ```bash
   curl -fsSL https://app.nyan-team.app/install.sh | bash
   ```
2. In new terminals, start two or more sessions the way you always do: `claude`, `codex` or `agy`. In the one you
   want as the lead, type `/nyan-team` (`$nyan-team` in Codex) and pick the members.
3. For your phone: open **https://app.nyan-team.app** (on iPhone, add it to the Home Screen first and open it from
   there), run `nyan pair` on the PC and scan the QR code.

Runs on Linux, macOS and Windows (through WSL). Open source (MIT); the hosted relay is free and needs no account, or
run your own relay or use Tailscale.

**Watch a handover in 10 seconds:**

<p align="center">
  <a href="https://youtu.be/7JP7fkLqhaI"><img src=".github/readme/team-handover.gif" alt="Real recordings: Claude Code, Codex and agy (Google Antigravity CLI) work as one team; a weekly cap of 10% is set for Codex from the phone; over the cap, the lead moves the ?status filter task from Codex (m2) to Claude Code (m1); the commit table shows 5 commits from 3 tools"></a><br>
  <a href="https://youtu.be/7JP7fkLqhaI">▶ The whole story in 46 seconds</a>
</p>

---

## Why

Many of us pay for more than one AI coding plan: Claude, ChatGPT for Codex, Google AI for agy. We still use one at a
time, and when it hits its 5-hour or weekly limit, the work stops until the reset while the other plans sit unused.

nyan-team connects the sessions you already started:

- **Mix tools and profiles.** Claude Code, Codex and agy can each be the lead or a member, in any mix, and so can two
  profiles of the same tool when they are different logins. When a member hits its limit, the lead writes the next one
  a handover brief, so it starts where the last one stopped.
- **See your plan limits.** Each login's 5-hour and weekly use, as each tool reports it (some plans have no 5-hour
  window, and an API-key login reports none), on your phone and in the lead's view. The history is kept on each PC;
  only a summary goes to your paired phone when it asks.
- **Keep typing `claude`, `codex` and `agy`.** No new launcher command, no tmux, no SSH. (Claude Code and agy start
  through a small entry point on `PATH` so the phone can type into them; see
  [what the installer changes](#what-the-installer-changes-on-your-pc).)

---

## Run the team your way

Type `/nyan-team` in the session you want as the lead. It shows your live sessions in a numbered table with each
login's limits; you answer with the numbers of the members you want. A Claude Code or agy session you just opened
does not show up there, or on your phone, until you have sent it its first message.

<p align="center">
  <img src=".github/readme/team.png" alt="The lead after /nyan-team: your live sessions in a numbered table, each login's limits, and the answer 2 4 5 A">
</p>

Then talk to the lead the way you would talk to a teammate:

```text
Codex refactors orders.js and cart.js, the Claude member writes the tests,
agy updates the changelog. Use Codex first and save Claude's weekly quota for the review.
```

- **The lead does the coordination.** It writes each member's task to a file and sends it, reads the report each
  member ends its turn with, and tells you what happened. Members do not talk to each other unless the lead relays it.
- **Members keep their own rules.** Each member's approvals stay where they are: on its PC and on your phone. Answer
  `A` (3 hours) or `B` (24 hours) after the numbers to let the lead answer the members' command approvals for that
  time; plan approvals stay with you.
- **At the limit, it asks you.** When a Claude or Codex member stops at its plan limit, the agent notices it (no model
  involved) and tells the lead. The lead asks you who should take over, a member on another tool first, then hands the
  work over with a brief that says what is done, what is left and how to check it. (An agy member's stop is reported
  too, but the lead's notice does not yet tell a limit apart from other stops; `nyan team status` shows it when it
  recognizes agy's quota error.)
- **Or at a cap you set, without asking.** From your phone, set a cap on a profile in the team (say, week 80%). Once a
  member's report shows its profile over the cap, the lead gives it no new work, has it stop at a good point with a
  handover report, and gives the rest to a member under its cap. The 10-second demo above shows a weekly cap moving
  the next task from Codex to Claude Code.
- **The lead is the one that cannot hand itself over.** If the lead stops at its own plan limit, the team waits for its
  reset. Put the lead on the login with the most room, or set a cap on its profile: at its cap, the lead has every
  member hand over and then stops itself.
- **Members on your other PCs (experimental).** From your phone, add Claude Code, Codex or agy sessions on another of
  your PCs to the team (the phone must be paired with both PCs, and both must use a relay and run the current version:
  `nyan update`). The lead reaches them the same way; that PC's own rules apply, and their files stay on that PC. If
  that PC goes offline, the lead is told, and after about 3 minutes its members are dropped from the team;
  restarting the lead PC's agent ends the team, and restarting a member PC's agent drops its members. On the free relay, the link takes one of the 3 phone slots on each of
  the two PCs while the team lasts.

Use each tool under its own terms. nyan-team does not share, pool or resell accounts; the team works best with one
login per tool.

---

## Security at a glance

nyan-team can type into your sessions and answer their approvals, so it is built to be boring to attack:

- **No open port on your PC.** The agent only dials out to the relay; your phone does the same.
- **The relay cannot read your sessions.** Phone and PC encrypt end to end; the relay carries ciphertext and some
  metadata. You can run your own relay or use Tailscale instead.
- **A phone joins only through the PC.** Pairing needs a QR code shown on that PC (one-time, 5 minutes). Revoke a phone
  from the phone or with `nyan devices`.
- **Each PC keeps its own rules in a team.** Approvals, and refusing messages that start with `/` or `!`, are checked
  on the member's own PC. The lead can answer members' command approvals only for the 3 or 24 hours you allowed.
- **You trust the app you load.** As with any web app, your phone runs the code that `app.nyan-team.app` serves; with
  the Tailscale route, your own PC serves the app instead.
- **No account needed.** The agent has one direct runtime dependency, `web-push`. Meant for a PC that only you use.

Details, assumptions and how to report a problem: [Security model](#security-model) and [SECURITY.md](SECURITY.md).

---

## How it compares

Claude Code has an official way to reach a session from your phone, [Remote Control](https://code.claude.com/docs/en/remote-control),
and there are good open-source apps such as [Happier](https://happier.dev/), which also has sessions that start and
direct other sessions, usage meters and account switching. If one of them fits you, use it. nyan-team is for the
cases they leave out:

- **Moving the work to another tool at the limit.** At a limit, Happier waits for the reset or switches to another
  account; you can also switch an idle Happier-hosted session to another agent by hand, which carries a summary of the conversation.
  Remote Control has no limit handling. In nyan-team the agent notices the limit, and the lead hands the work, with a
  brief, to another session already open on another tool, or moves it off a member at a cap you set without asking.
- **The sessions you already have open.** Remote Control is turned on per session or in a setting; Happier starts
  sessions with `happier claude` (it can follow existing ones). With nyan-team you start `claude`, `codex` or `agy` the
  way you always do, and those same sessions become the team. (A small entry point on `PATH` starts the real `claude`
  for you; it does not take over the session. [What the installer changes](#what-the-installer-changes-on-your-pc).)
- **API keys.** Remote Control needs a Pro, Max, Ultra, Team or Enterprise sign-in; it does not run with an API key,
  a cloud provider (Bedrock and others) or a custom `ANTHROPIC_BASE_URL`. nyan-team reads the session files and hooks
  that Claude Code writes, so it does not care how you sign in (tested with an API key; Bedrock and Vertex not tested
  yet).

| | Remote Control (official) | Happier | nyan-team |
|---|---|---|---|
| Start a session | `claude --remote-control`, `/remote-control`, or on for all sessions | `happier claude` or from the app; follow existing Claude Code, Codex and OpenCode sessions with *Direct sessions* | plain `claude`, `codex`, `agy` |
| A session directing others | — | ✓ (start other sessions, send them messages, read their transcripts) | ✓ (Claude Code, Codex or agy as lead or member) |
| When a plan limit hits | — | wait for the reset, switch account, or switch an idle session to another agent by hand | the lead hands over to another tool or profile (asks you, or at a cap you set) |
| Plan limits shown | not documented | ✓ (Claude, Codex, Gemini) | ✓ (Claude, Codex, agy; history on each PC) |
| API key | ✗ | ✓ | ✓ (tested) |
| Cloud providers / gateway | ✗ | not documented | not tested |
| Several accounts | one account per sign-in | ✓ | ✓ |
| Approve from the phone | ✓ | ✓ | ✓ |
| Notified when a turn ends | when Claude decides | ✓ | every turn end and failure |
| Auto-approve | Claude Code's auto mode (Claude judges each call) | ✓ (approval modes per session) | ✓ (3 h or 24 h from the phone; or the lead answers members) |
| Send images and files | ✓ | ✓ | ✓ (images, PDFs and text, up to 10 MB each) |
| Agents other than Claude Code | — | 13 built in | Codex, agy |
| Phone app | Claude app | iOS / Android apps | web app (add to Home Screen) |
| Self-host the relay | — | ✓ | ✓ (your Cloudflare account, or Tailscale) |
| Price | included in your plan | free; paid plans keep history longer | free (nyan-team relay within fair use; Tailscale or your own relay) |

<sub>From their public docs as of 2026-12-07. "Not documented" means we could not find it in their docs, not that it
is missing. If something here is wrong or out of date, please [open an issue](https://github.com/vessel-ltd/nyan-team/issues).</sub>

---

## On your phone

Your agents run in terminals on machines you are not always sitting at. When one finishes, hits an error, or asks
for permission to run a command, you only find out when you come back. Pair a phone with `nyan pair` and those moments
reach you:

- **See every session** across machines and accounts in one list, with its current state.
- **Get notified** when a turn ends, a run fails, or a tool needs approval.
- **Approve or deny** permission prompts from your phone — including ones that would otherwise be auto-denied for
  background agents.
- **Reply, stop, or run a slash command** in a running session, and send images, PDFs and text files (up to 10 MB each).
- **Auto-approve for 3 or 24 hours**, per session, when you will be away for a while.
- **See your plan limits**, and set the usage caps your team's lead follows.
- **Codex and agy too**: their sessions in the same list. Codex support is on by default; read
  [what it changes on your PC](#codex-sessions) and how to turn it off.

**To start**, open **https://app.nyan-team.app** on your phone (on iPhone, add it to the Home Screen first and open it
from there), run `nyan pair` on the PC and scan the QR code.

**On a PC browser too.** The same app works in any modern browser on a PC, with two panes on a wide screen: paste the
`nyan://…` link that `nyan pair` prints instead of scanning. On the free tier, each browser you pair counts as a
phone: it can use up to 3 machines, and each machine takes up to 3 phones or browser tabs connected at once.

<p align="center">
  <img src=".github/readme/list.png" width="260" alt="All sessions on every machine in one list">
  <img src=".github/readme/approval.png" width="260" alt="Answering a permission prompt from the phone">
  <img src=".github/readme/usage.png" width="260" alt="Plan limits of Claude, Codex and agy on the phone, with a weekly cap of 80% on Codex and a cap being set for Claude">
</p>

---

## Requirements

| What | Needs |
|---|---|
| **Agent (your PC)** | **Node.js 24+** ([download](https://nodejs.org/en/download)), plus **Python 3** for typing into Claude Code and agy sessions (from the phone, and for agy as a team member; already on most Linux and macOS machines). No npm, no git, no build step. Linux (systemd), macOS (launchd), or Windows through WSL. |
| **Claude Code** | Run at least once on this PC (the installer sets up its hooks in each `~/.claude*` profile and stops without one). Codex and agy are optional. |
| **Phone** | Safari on iOS 16.4+ (add to Home Screen for notifications) or Chrome on Android. A browser on a PC works too (it counts as a phone). |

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

No account is needed: the hosted relay is free for up to 3 machines per phone (see [Hosting the relay](#hosting-the-relay)).

On iPhone, add the app to the Home Screen first and scan from the Home Screen app: it keeps its data apart
from Safari, so a pairing done in a Safari tab does not carry over. (The app shows these steps on first launch.)

Everyday commands (`nyan help` lists them all):

| Command | What it does |
|---|---|
| `nyan update` | update in place (pending approvals are checked first) |
| `nyan status` / `nyan logs` | service state and logs |
| `nyan devices` | registered phones (`--revoke` to remove one) |
| `nyan uninstall` | remove it from this machine (see [Uninstall](#uninstall)) |

> An update keeps your keys and phone pairings in `~/.nyan-remote`, and the previous tree is
> kept as `~/nyan-remote.old-<timestamp>` so you can go back.

To show this machine on your phone under a name other than its hostname (say `laptop`), add
`"machineName": "laptop"` to `~/.nyan-remote/config.json` (keep the other keys) and restart the agent.
Give each machine its own name. A phone that paired before keeps the old name for that machine while it is
unreachable; to update it in the app at `app.nyan-team.app`, remove the machine there and scan a new
`nyan pair` QR.

### What the installer changes on your PC

Each change below is marked as ours. `nyan update` sets them up again, and `nyan uninstall` takes them back out and
keeps your own entries in the files it edited. A Claude Code `settings.json` that is a symlink is replaced by a regular
file; agy's `settings.json` is edited where the link points, so if it lives in synced dotfiles, the changes sync too. `nyan uninstall` keeps `~/.nyan-remote` and the files you sent from the phone unless you pass
`--purge`, and it leaves linger on and the backups it made of the settings files it edited (see [Uninstall](#uninstall)).


- **The app and its state**: the installed tree in `~/nyan-remote`, and `~/.nyan-remote` (this machine's keys,
  registered phones and settings).
- **A background service**: `~/.config/systemd/user/nyan-remote.service` on Linux and WSL (with
  `loginctl enable-linger`, so it keeps running when you close the terminal), or a LaunchAgent on macOS.
- **Claude Code**, in each profile (`~/.claude`, `~/.claude-*`):
  - hooks in `settings.json` that tell the local agent about approvals, turn ends and stops and pass it the text
    shown before an approval, plus the script they call (`~/.claude/hooks/notify.sh`);
  - `statusLine`: if you have one, a relay goes in front of it so the agent can read Claude's limits and the
    session's state (what you see stays the same); if you don't, a one-line status line is added (model · context % ·
    5-hour % · 7-day %), so Claude's limits and caps work. Remove it and it stays removed; `nyan uninstall` takes it
    out;
  - the `/nyan-team` skill (`skills/nyan-team/`).
- **Your shell**: a block in `~/.bashrc` and bash's login file (`~/.bash_profile`, `~/.bash_login` or `~/.profile`,
  whichever it reads), or in `~/.zshrc`, that puts `~/.nyan-remote/bin` first on `PATH`. It holds the `nyan` command and a `claude` entry point that starts the real `claude` through a small relay,
  so the phone can type into the session. Set `NYAN_REMOTE_NO_RELAY=1` to start `claude` without it.
- **Codex**, if `~/.codex` exists: the `nyan-team` skill, a copy of the `nyan team` command with its launcher
  (`~/.codex/.codex/nyan-remote/`), and `~/.codex/rules/nyan-remote.rules`, which lets Codex run that exact copy's `team`
  commands outside its sandbox without asking (so a lead session can reach the agent). Making a team (`create`) still
  asks you every time.
- **agy (Antigravity CLI)**, if it is installed: a status-line relay in `~/.gemini/antigravity-cli/settings.json`
  (what agy shows stays the same, with or without your own status line); the `nyan-team` skill in
  `~/.gemini/config/skills/nyan-team/`; for an agy that leads a team, two copies of the `nyan team` command and permission lines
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

This checks for pending approvals, stops and removes the background service, removes the Claude Code hooks, `notify.sh`, the `claude` entry
point on `PATH` and the `nyan` command, and deletes the installed tree (a git checkout is left in
place). If you signed in with `nyan login` on an older version, it also signs this machine out. Your own settings and shell
files are kept; only the parts we added are removed.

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

> `local` needs the agent to have a **real HTTPS name**, not just a LAN address: the web app is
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
- **A team keeps each PC's rules.** A lead sends members text through `nyan team`; each member's approvals, and
  the refusal of messages that start with `/` or `!`, are checked on the member's own PC. The lead answers members'
  command approvals only for the 3 or 24 hours you allowed, never plan approvals, and the team lives in the agent's
  memory only: it ends when you disband it, when the lead's session ends or when the agent restarts, and the
  approvals you handed over come back to you.
- **One direct runtime dependency** in the agent, `web-push` (so we do not hand-roll RFC 8291).

> We deliberately **do not** claim "zero third parties" or "no server". Strictly speaking that only
> holds for a private CA on a LAN, which a PWA cannot use. The honest claim is: *with `local`, your
> code and prompts never pass through anyone else; with `relay`, only ciphertext and metadata do.*

### What we ask of Claude Code

nyan-team does **not** take ownership of the CLI. You keep starting sessions the way you already do; the `claude`
entry point on `PATH` only runs the real `claude` behind a small pty relay (set `NYAN_REMOTE_NO_RELAY=1` to skip it).
It observes through Claude Code's documented hooks and status line input, plus the undocumented `MessageDisplay` hook
for the text shown before an approval. It types into a session only through that relay; a team lead's messages to a
Claude Code member go to that session's inbox (the socket Claude Code's own messaging uses).

---

## Hosting the relay

The default relay is operated by us. It needs no account and has no paid plan: it is free for up to **3 machines per
phone and 3 phones per machine** (phones or browser tabs connected at once), and every feature works on it.

Our relay costs money to run. It's free within fair use for now; if costs grow, we may set limits or add a paid plan
for heavy use. Running your own relay or using Tailscale stays free.

The machines are counted per phone: the phone proves its key to the relay, which remembers that phone key and the
machines it used until 30 days after their last use (see the [privacy policy](https://nyan-team.app/legal/privacy/)).
Pairing a fourth machine (or moving a slot on the connections page) frees the slot of the machine this phone connected
to least recently, and you can move a slot back with one tap.

If you would rather not depend on our relay, there are two alternatives, both free and without a nyan-team account or
its machine limits. Both are set **per machine** in `~/.nyan-remote/config.json`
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
A self-hosted relay has no free-tier limits (up to 8 phones per machine, any number of machines).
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

(Nothing is accepted automatically: any web page served from any machine on your tailnet would otherwise be able to
use your Tailscale identity against the agent.)

nyan-team assumes you are the only OS user on the PC, on every route: do not run it on a shared PC
(see [Assumptions and known limitations](SECURITY.md#assumptions-and-known-limitations)).

Measured on the author's setup (3 machines, a full working day): the Durable Object was awake for
**69 seconds per day** — the hibernation design is what keeps self-hosting essentially free.

---

## Codex sessions

nyan-team also shows your [OpenAI Codex CLI](https://github.com/openai/codex) sessions in the same list. You see each
session's state and conversation, get notified when a turn finishes, needs you, or fails, answer command approvals,
send a message to an idle session, and stop a running turn — from the phone.

**This is on by default** on every machine where Codex runs. On a machine without Codex nothing happens (there is no
Codex socket to connect to). To turn it off, put this in `~/.nyan-remote/config.json` and restart the agent
(`systemctl --user restart nyan-remote`, or `launchctl kickstart -k gui/$(id -u)/app.nyan-remote.agent` on macOS):

```json
{ "codex": { "enabled": false } }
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
3. **Codex calls its daemon experimental.** This was built and tested against `codex-cli` 0.169.0 on Linux (macOS is
   not tested yet). A Codex update can change the daemon and break this until we catch up.

How it works:

- You keep starting `codex` the way you always do. nyan-team installs **no hooks and no wrapper** for Codex. Under
  `~/.codex` it adds only what the `nyan-team` skill needs ([the list](#what-the-installer-changes-on-your-pc)).
  The agent never starts the Codex daemon; it connects over its local socket, lists
  the sessions it has loaded, and reads their turns.
- **Approvals**: a command approval, a file change (when its diff can be shown) and a question appear on the phone as
  cards. The PC prompt stays; answer in either place. **Allow** runs that one command or change. **Deny** does what
  "No" does in the Codex TUI: it is refused and the turn stops. The longer-lasting choices ("don't ask again for…"),
  network access and extra permissions are answered on the PC only.
- **Auto-approve** works for Codex sessions too: while it is on for a session, commands and file changes are allowed
  without asking. Questions and the PC-only prompts still wait for you. It ends when the session is closed.
- **Sending**: type in the phone's message box to start a new turn in a Codex session that is idle. It shows up in
  the Codex TUI as your message. While Codex is working or waiting for an approval, sending is refused.
- **Stopping**: "⏹ Stop" in the thread stops the turn that is running when you press it (the Codex TUI shows
  "Conversation interrupted"). It never stops a turn that started after the press, and it waits for you to answer an
  approval or a question first. Nothing is cleared on the PC.
- Sessions that do not use the daemon are not shown (for example `codex --no-daemon` and `codex exec`).
- A closed session stays in the list as history: its conversation can still be read, but not sent to.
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

- **Codex, more of it** — the remaining kinds of Codex approval from the phone (network access, extra permissions, and the "don't ask again" choices).
- **Post-quantum end-to-end encryption** — a hybrid handshake (P-256 plus ML-KEM) as a new protocol version, first against recording, then for device identity.
- **Phone apps** — native apps for iPhone and Android.
- **Desktop** — installable desktop apps for Windows, macOS and Linux (the web app already shows two panes on a wide screen).
- **Windows without WSL** — run the agent on Windows directly.
- **Homebrew** — install and update with Homebrew on macOS.
- **Voice** — talk to a session and hear its replies read aloud, hands-free.
- **More CLIs** — more coding agents as team members, beyond Claude Code, Codex and agy.
- **Start sessions from the phone** — open a new Claude Code, Codex or agy session on a PC from the phone.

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

`node scripts/demo-serve.mjs` serves the built app with sample data (used for the phone screenshots above).

## Support

- **Bugs and feature requests:** [open an issue](https://github.com/vessel-ltd/nyan-team/issues/new/choose)
- **Questions and ideas:** [Discussions](https://github.com/vessel-ltd/nyan-team/discussions)
- **Security problems:** please report privately — see [SECURITY.md](SECURITY.md)

## License

MIT © Vessel Ltd. (Vessel合同会社). See [LICENSE](LICENSE). Built by KO ([@kosawap](https://x.com/kosawap)).

nyan-team is not an official product of Anthropic, OpenAI or Google. Claude and Claude Code are trademarks of Anthropic.
OpenAI and Codex are trademarks of OpenAI. Google and Antigravity are trademarks of Google LLC.

The cat sprites in `web/public/cats/` and `web/public/manul-cat.svg` are original artwork made for
this project and are covered by the same license.
