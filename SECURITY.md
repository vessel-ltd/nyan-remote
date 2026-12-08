# Security policy

nyan-team lets a phone send keystrokes and approvals to Claude Code, Codex and agy (Antigravity CLI)
sessions on your computers, and lets one session lead others as a team, so we treat security reports
as our top priority.

## Reporting a vulnerability

**Please do not open a public issue.** Report privately through GitHub:

**[Report a vulnerability](https://github.com/vessel-ltd/nyan-team/security/advisories/new)**

Include what you found, how to reproduce it, and what an attacker could do with it.
We aim to reply within 5 business days and will keep you updated until it is fixed.
We are happy to credit you in the release notes if you wish.

## Scope

- the agent that runs on your computer (`agent/`, `scripts/`, `hooks/`, `install.sh`)
- the web app (`web/`) served at `app.nyan-team.app`
- the relay (`relay/`) at `relay.nyan-team.app`
- the account and billing service (`account/`) at `account.nyan-team.app`
- the end-to-end encryption and pairing (`shared/`)
- the Codex and agy integrations, and `/nyan-team` (a session leading other sessions, including on your other PCs)

Especially interesting: anything that lets someone other than the owner read a session,
type into it, answer an approval, pair a device, or use a paid plan without paying; and anything that lets
one member of a team do more on another PC than that PC's own rules allow.

## Assumptions and known limitations

What each route relies on, so you can pick the one that fits your machine:

- **The nyan-team relay (the default)** carries only end-to-end encrypted traffic between your phone and your PC.
  It sees which machine and which phone connect, when, and how much, but not what is sent. Each phone proves it holds
  its key, and a registered phone can be revoked from the phone or with `nyan devices`. Revoking a phone also turns off
  the auto-approve it switched on and ends the cross-PC team links it set up on that machine.
  The relay cannot read or forge a request, but it can **delay** one: it can hold a request your phone has already shown
  as failed and pass it on later, while that phone's connection to the machine is still open on the agent's side. The
  request then runs once, late. Restarting the agent or revoking the phone ends any such held request.
- **The Tailscale route** (self-hosting with `tailscale serve`) trusts the identity headers that `tailscale serve`
  adds, and assumes **you are the only OS user on that PC**: anyone logged in to the same PC can reach
  `127.0.0.1:7777` and send those headers.
  Planned: device keys on the Tailscale route too, which removes this assumption.
- **One person per PC, on every route.** Your hooks and the `nyan` commands send the hook token to the agent's local
  port (`127.0.0.1:7777` by default) without checking who is listening there. Another OS user on the same PC who takes
  that port while the agent is not running (a restart, an update, a crash) receives the token, and receives the approval
  requests sent meanwhile and can answer them. The token is enough to pair a phone, which then controls your sessions.
  Do not run nyan-team on a PC where other people have accounts.
  The hooks are installed for one port: if you move the agent to another port, hooks left pointing at the old one
  keep sending the token there while the agent runs elsewhere (`hooks/notify.sh` defaults to 7777 unless
  `NYAN_REMOTE_HOOK_URL` is set).
- **Anything running as your own OS user is trusted.** It can already run Claude Code and read your sessions.
  The hook token in `~/.nyan-remote/` (readable only by you) can pair a phone, so treat it like a key to your sessions.

Reports that go beyond these limits are especially welcome.

## Cryptography and post-quantum status

As of 2026-12-06:

- **Transport (TLS).** The relay, the web app, the account service and this website are served by Cloudflare over
  TLS 1.3. Between your device and Cloudflare, a client that offers the hybrid post-quantum key exchange
  `X25519MLKEM768` gets it: we measured it from OpenSSL 3.5 (the TLS library of current Node 24, which the agent
  uses) to all four hosts and to the older relay address `nyan-relay.nyan-remote-relay.workers.dev`. Current Chrome
  and, per Apple's documentation, Apple's systems from iOS and macOS 26 offer it by default. Older clients get an
  older key exchange. Only connections that use it are protected against someone who records traffic on the network
  today and decrypts it later with a quantum computer. Traffic inside Cloudflare's own network is up to Cloudflare.
- **End-to-end layer (relay route).** Inside TLS, your phone and your PC (and PCs in a team) encrypt to each other
  with P-256 ECDH (static and ephemeral keys), HKDF-SHA256 and AES-256-GCM, through WebCrypto (`shared/crypto.ts`).
  This keeps the contents of your sessions from the relay: from Cloudflare, which runs the servers, and from us,
  who deploy the relay's code. What the relay does see is listed under "Assumptions and known limitations" above;
  besides that, it keeps the phone's first handshake message (public values only) until the phone has proved its key,
  stores which machines and phones use it and, for signed-in machines, which machines belong to the same account (to count plan
  limits; the plan ticket a machine presents is readable by the relay), and Cloudflare's request logs include connection
  details such as the machine's public key. The relay's code does not store or log the encrypted session traffic.
  The protection assumes the app you run is genuine: code served from `app.nyan-team.app` runs with your phone's key.
- **This layer is not yet post-quantum.** Someone who recorded the handshake and the encrypted traffic at the relay
  could, in principle, decrypt it with a future quantum computer.
- **The findings announced on 2026-12-05.** Anthropic and OpenAI said that, while testing unreleased models, they had
  found weaknesses in the mathematics of some widely used cryptography. They did not say which algorithms, said the
  findings are not an immediate threat to the public, and said NIST's post-quantum standards are not affected. What it
  means here, as far as we can tell:
  - On the network: traffic recorded from a connection that actually negotiated the hybrid key exchange above stays
    confidential through its ML-KEM half even if the classical half were broken. This covers recording only, not the
    authentication of the server, and not connections from older clients or to a relay you host yourself that did
    not negotiate it.
  - Inside TLS, the end-to-end layer, the device and machine keys, the relay's key-ownership proofs and the keys PCs
    in a team use rest on P-256 alone. If P-256 turned out to be affected, two different things follow. Reading a
    recorded session would take its handshake and its ciphertext as seen inside TLS at the relay (by Cloudflare or
    us) and a break that recovers the session's key-exchange secrets, the per-connection ones included. Recovering a
    long-lived private key, which can be done offline from its public key, would let someone pose as that phone,
    machine or team PC on a live connection, to the relay and to its peers. Revoking a phone's key ends that on each
    machine you revoke it on (`nyan devices`, or from another phone); a machine's key ends only when you replace it,
    which means pairing its phones again.
  - We are not moving the long-lived keys to P-384 or another curve in the meantime: the affected algorithms are not
    public, so a larger curve of the same kind may not help, and replacing the keys that pairing pins means pairing
    every phone again. We would rather make that change once, for the post-quantum version.
- **Plan.** Add a hybrid handshake (P-256 plus ML-KEM) as a new protocol version; the handshake already carries a
  version byte. This waits for ML-KEM in the WebCrypto of the browsers we support, Safari on iPhone in particular,
  so that the phone's private key stays non-extractable and we don't ship an unaudited cryptography library.
  Because of the findings above, we are also evaluating a faster path: keep the long-lived keys as they are (the
  phone's stays non-extractable P-256) and add ML-KEM only for the keys made fresh for each connection, from a reviewed
  JavaScript or WebAssembly implementation, until Safari has ML-KEM. That would protect new sessions against
  recording without pairing again, but proving who is on the other end would still rest on P-256 until the
  long-lived keys move too. Not decided yet.
  Later: device identity (P-256 keys), the relay key-ownership proofs (P-256 ECDH with HKDF-SHA256) and plan tickets
  (Ed25519 signatures).
- **Push notifications** use the Web Push encryption standard (RFC 8291, P-256), which we cannot change on our side.
  The push service of your browser's vendor delivers them but cannot read them. They carry the machine, account and
  project names, the session title (which may be generated from the conversation), its state, the context size and,
  for an approval, the tool's name, which can appear on your lock screen, plus identifiers the app uses to open the
  right session.
- **The Tailscale route** does not use our end-to-end layer: it relies on Tailscale's tunnel and on the TLS of
  `tailscale serve`, which ends on your PC and forwards to the agent over the loopback interface.

If you run your own relay, you take the place of "us" for the session traffic above. A self-hosted relay asks phones
for no key proof and counts no plans; your PC still checks every phone in the end-to-end handshake.

## Please do not

- access, change or delete data that is not yours
- run load or denial-of-service tests against the hosted relay or account service
- use social engineering against us or our users

Testing against your own machines, your own account and a relay you deploy yourself is welcome.

## Supported versions

The hosted services always run the latest release. For the agent, please test with the latest release
(`nyan update`); fixes are not backported.
