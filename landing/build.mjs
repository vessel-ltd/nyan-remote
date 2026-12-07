#!/usr/bin/env node
// ★ Build the landing and legal pages (2026-09-24 / item 6 of docs/BILLING.md §5). `node landing/build.mjs` ⇒ `landing/public/`
//   ★ 2026-12-06 (user decision): no paid plan at relaunch ⇒ no price table and no Plus here. The billing base stays dormant
//     (account pages, Stripe, `PLAN_LIMITS.plus`); the limits shown are the free row of `PLAN_LIMITS`.
//   ★★ **The site is English only** (2026-09-25 / user decision: show no trace of Japanese to foreign users).
//   ⚠️ The only exception is **the Japanese version of the Specified Commercial Transactions Act notice**, `/ja/legal/law/` (Japanese consumers need it in Japanese).
//      It is linked only from the English notice page (nowhere else).
// ⚠️ Pages that hold no secrets (a different origin from the PWA = apex / CLAUDE.md §1).
//   ⚠️ No scripts of our own. The one exception is the Cloudflare Web Analytics beacon (`ANALYTICS`, 2026-12-04).
// ⚠️ Prices and limits are built from `PLAN_LIMITS` in `shared/license.ts` (never copied by hand).

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLAN_LIMITS } from '../shared/license.ts'
import { ROADMAP } from './roadmap.mjs'

// ★ `LANDING_OUT` (empty = the default, never the current folder / codex): the tests build into a temp folder and compare with the checked-in output (a builder-only change
//   would otherwise hide until the next build / codex)
const OUT = process.env.LANDING_OUT || join(dirname(fileURLToPath(import.meta.url)), 'public')

/** ★ Business information (for the Specified Commercial Transactions Act notice / same wording as the operator's other sites) */
const COMPANY = {
  ja: { name: 'Vessel合同会社', manager: '大澤 広輔', address: '〒142-0062 東京都品川区小山5-3-10' },
  en: { name: 'Vessel Ltd.', manager: 'Kosuke Osawa', address: '5-3-10 Koyama, Shinagawa-ku, Tokyo 142-0062, Japan' },
}
const UPDATED = '2026-12-07'
/** The terms alone were updated later (the email address for people without an account 2026-12-06 / pre-release review polish 5) */
const TERMS_UPDATED = '2026-12-06'
/** The privacy policy alone was updated later (Codex sessions 2026-11-15; support form, Stripe, phone ledger, logs and retention 2026-11-26 / review ACC-2 and ACC-3; Cloudflare Web Analytics on this site 2026-12-04;
 *  the email address for people without an account 2026-12-06 / pre-release review polish 5) */
const PRIVACY_UPDATED = '2026-12-06'
/** The README's Codex section (what turning it on changes, and how to turn it off) */
const README_CODEX = 'https://github.com/vessel-ltd/nyan-team#codex-sessions'
/** ★ The 46 s launch video (2026-12-07) */
const VIDEO = 'https://youtu.be/7JP7fkLqhaI'
/** ★ The README's list of what the installer changes (pre-release review B-1 / 2026-12-04) */
const README_HOSTING = 'https://github.com/vessel-ltd/nyan-team#hosting-the-relay'
const README_ROADMAP = 'https://github.com/vessel-ltd/nyan-team#roadmap'
const README_CHANGES = 'https://github.com/vessel-ltd/nyan-team#what-the-installer-changes-on-your-pc'
const APP = 'https://app.nyan-team.app'
const ACCOUNT = 'https://account.nyan-team.app'
const REPO = 'https://github.com/vessel-ltd/nyan-team'
/**
 * ★ Contacting the operator (2026-09-25 / user decision: avoid spam).
 *   - paying or signed-in users ⇒ the form on the account page (`SUPPORT_FORM`)
 *   - the email address appears in the legal notice (required by law / forwarded to the operator's mailbox via Email Routing)
 *     ★ 2026-12-06 (pre-release review polish 5): also in the terms and the privacy policy, for people **without an account**.
 *       The free plan needs no account, so the form alone left them no way to write about their data without signing in.
 *       ⚠️ The address is not spread further: the footer's Support links to the privacy policy's Contact (form or address,
 *          2026-12-07: the form alone is a dead end for visitors without an account).
 */
const SUPPORT = 'support@nyan-team.app'
const SUPPORT_FORM = `${ACCOUNT}/#support`
const FREE = PLAN_LIMITS.free

const SITE = 'https://nyan-team.app'

/**
 * ★ Visitor counts for this site only (2026-12-04 / user decision): Cloudflare Web Analytics, no cookies.
 *   ⚠️ Installed by hand here, not injected by Cloudflare: injection was zone-wide and also reached the PWA and the
 *   account pages (their CSP blocked it, but the privacy policy said we use no analytics scripts).
 *   ⚠️⚠️ Never on the PWA's origin (it holds the phone's private key) or the account pages. The privacy policy (§3) says so.
 *   The token is public by design (every visitor's browser sees it).
 */
const ANALYTICS = `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "eeb8a902067d4bb4bc74f9273de6ab07"}'></script>`

/**
 * ★★ Response headers for every page (2026-12-06 / pre-release review L-6, #42): `app.` and `account.` had them, this
 *   site did not, and it shows the `curl | bash` line. Cloudflare reads `public/_headers` and does not serve it.
 *   ⚠️ The CSP lets in only our own CSS and images and the analytics beacon: its script, and where it sends
 *      (Cloudflare's documented pair). ⚠️⚠️ A new script, style attribute, font or embed is blocked until added here:
 *      check the live page after a change (docs/ANALYTICS.md: the beacon's request must still go out).
 */
const LANDING_CSP = [
  "default-src 'none'",
  'script-src https://static.cloudflareinsights.com',
  'connect-src https://cloudflareinsights.com',
  "style-src 'self'",
  "img-src 'self'",
  // ★ The handover clip on the home page is a video with controls (2026-12-07: a GIF cannot be paused)
  "media-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')
const LANDING_HEADERS = {
  'content-security-policy': LANDING_CSP,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
}

/**
 * ★ Link previews (X, Slack, LINE, Discord …). The image is the same as the GitHub social preview
 *   (`landing/public/og.png`, 1280×640 — made from `docs/brand/social-preview.html`). ⚠️ Absolute URLs only.
 */
function ogTags(url, title, description, lang) {
  return [
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="nyan-team">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:image" content="${SITE}/og.png">`,
    `<meta property="og:image:width" content="1280">`,
    `<meta property="og:image:height" content="640">`,
    `<meta property="og:image:alt" content="nyan-team — Claude Code, Codex and agy as one team, with plan limits and approvals on your phone">`,
    `<meta property="og:locale" content="${lang === 'ja' ? 'ja_JP' : 'en_US'}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
  ].join('\n')
}

/** ★ The page description (search results and link previews) — the README's promise (2026-12-07) */
const DESCRIPTION = {
  ja: 'Claude Code・Codex・agy のセッションを1つのチームに。上限で止まったら誰に引き継ぐかをリーダーが聞き、決めた上限を超えたら聞かずに移します。',
  en: 'Run your Claude Code, Codex and agy sessions as one team. At a plan limit the lead asks who takes over; past a cap you set, it moves the work itself.',
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function page(lang, path, title, body) {
  const t = (ja, en) => (lang === 'ja' ? ja : en)
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(DESCRIPTION[lang])}">
${ogTags(`${SITE}${path}`, title, DESCRIPTION[lang], lang)}
<link rel="canonical" href="${SITE}${path}">
<link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/style.css">
</head><body>
<header class="top"><a class="brand" href="/"><img src="/icon.png" width="36" height="36" alt=""><strong>nyan-team</strong></a><a class="navlink" href="${REPO}">GitHub</a></header>
<main>${body}</main>
<footer>
<a href="/legal/terms/">Terms</a> ·
<a href="/legal/privacy/">Privacy</a> ·
<a href="/legal/law/">Legal notice</a> ·
<a href="${REPO}">GitHub</a> ·
<a href="/legal/privacy/#contact">Support</a><br>© 2026 ${esc(COMPANY.en.name)}
</footer>
${ANALYTICS}
</body></html>
`
}

function home(lang) {
  const t = (ja, en) => (lang === 'ja' ? ja : en)
  return page(
    lang,
    lang === 'ja' ? '/ja/' : '/',
    t('nyan-team — もうレート制限で止まらない（Claude Code・Codex・agy を1つのチームに）', 'nyan-team — Never stop at a rate limit again (Claude Code, Codex and agy as one team)'),
    `<section class="hero">
<div class="text">
<h1>${t('もうレート制限で止まらない。', 'Never stop at a rate limit again.')}</h1>
<p class="lead">${t('Claude Code・Codex・agy（Google Antigravity CLI）のセッションが、いま払っているプランのまま、いつものターミナルで1つのチームとして動きます。Claude Code か Codex のメンバーがプランの上限で止まったら、リーダーが誰に引き継ぐかをあなたに聞きます。スマホから5時間・週の上限を決めておけば、超えたときは聞かずに仕事を移します。', 'Your Claude Code, Codex and agy (Google Antigravity CLI) sessions work as one team, on the plans you already pay for, in the terminals you already use. When a Claude Code or Codex member stops at its plan limit, the lead asks you who takes over. Set a 5-hour or weekly cap from your phone, and past it the lead moves the work without asking.')}</p>
<p class="cta"><a class="btn" href="#install">${t('はじめる', 'Get started')}</a><a class="btn ghost" href="#demo">${t('<span aria-hidden="true">&#x25B6;&#xFE0E;</span> 引き継ぎを見る', '<span aria-hidden="true">&#x25B6;&#xFE0E;</span> Watch a handover')}</a></p>
<pre class="hero-cmd"><code>curl -fsSL ${APP}/install.sh | bash</code></pre>
<p class="small dim">${t(`無料・アカウント不要・<a href="${REPO}">オープンソース（MIT）</a>・E2E で暗号化`, `Free · No account · <a href="${REPO}">Open source (MIT)</a> · End-to-end encrypted`)}</p>
</div>
<figure class="shot hero-shot"><a href="/shots/hero.png"><img src="/shots/hero.png" width="1358" height="1026" fetchpriority="high" alt="${esc(t('本物のターミナルの画面: 1. Claude Code で /nyan-team と打つ 2. Claude Code のリーダーが仕事を分け、Claude Code（m1）・Codex（m2）・agy（m3）に送る。3つが同時に動いて報告を返す', 'Real terminal captures: 1. typing /nyan-team in Claude Code; 2. the Claude Code lead has split the work and sends tasks to Claude Code (m1), Codex (m2) and agy (m3), which work at once and report back'))}"></a><img class="peek" src="/icon.png" width="512" height="512" alt=""></figure>
</section>

<h2 id="demo">${t('引き継ぎを見る', 'Watch a handover')}</h2>
<figure class="shot demo"><video src="/shots/handover.mp4" poster="/shots/handover-poster.jpg" width="1200" height="675" controls autoplay muted loop playsinline preload="metadata" aria-label="${esc(t('本物の録画: Claude Code・Codex・agy が1つのチームとして動く。スマホで Codex に週10%の上限を決める。上限を超えたので、リーダーが ?status の絞り込みの仕事を Codex（m2）から Claude Code（m1）に移す。コミットの表に、3つのツールで5コミット', 'Real recordings: Claude Code, Codex and agy work as one team; a weekly cap of 10% is set for Codex from the phone; over the cap, the lead moves the ?status filter task from Codex (m2) to Claude Code (m1); the commit table shows 5 commits from 3 tools'))}"></video>
<figcaption>${t('スマホで Codex に週10%の上限を決めます。Codex はもう18%なので、リーダーは次の仕事を Claude Code に移します。', 'A weekly cap of 10% is set for Codex from the phone. Codex is already at 18%, so the lead moves the next task to Claude Code.')} <a href="${VIDEO}">${t('46秒の動画で全体を見る（YouTube）', 'The whole story in 46 seconds (YouTube)')}</a></figcaption></figure>

<h2>${t('ほかと違うところ', 'Why it is different')}</h2>
<div class="pillars four">
<div class="card"><h3>${t('上限が来ても仕事は進む', 'At the limit, the work moves on')}</h3><p>${t('Claude Code か Codex のメンバーがプランの上限で止まると、リーダーが誰に引き継ぐかをあなたに聞きます。ログインごとに5時間・週の上限をスマホから決めておけば、メンバーの報告で超えたと分かったとき、リーダーが聞かずに仕事を移します。リーダー自身は引き継げないので、いちばん余裕のあるログインに置きます。', 'When a Claude Code or Codex member stops at its plan limit, the lead asks you who takes over. Set a 5-hour or weekly cap on a login from your phone, and once a member’s report shows it past the cap, the lead moves the work without asking. The lead cannot hand itself over, so put it on the login with the most room.')}</p></div>
<div class="card"><h3>${t('ツールもログインも混ぜて', 'Mix tools and logins')}</h3><p>${t('Claude Code・Codex・agy のどれもリーダーにもメンバーにもなれます。同じツールの2つのログインも、別々のメンバーにできます。引き継ぐメンバーには、リーダーが引き継ぎ書を渡すので、前のメンバーが止まった所から始めます。', 'Claude Code, Codex and agy can each lead or be a member, and so can two logins of the same tool. The member that takes over gets a handover brief, so it starts where the last one stopped.')}</p></div>
<div class="card"><h3>${t('始めてあるセッションのまま', 'Your sessions, as they are')}</h3><p>${t('新しい起動コマンドも SSH も要りません。どの端末でも（tmux でもそうでなくても）<code>claude</code>・<code>codex</code>・<code>agy</code> をいつもどおりに。メンバーの承認はそれぞれの PC の決まりのままで、リーダーが代わりに答えるのは、あなたが許した3時間か24時間だけです。', 'Nothing new to launch and no SSH: keep typing <code>claude</code>, <code>codex</code> and <code>agy</code> in any terminal, tmux or not. Each member keeps its own approval rules; the lead answers the member’s command approvals only for the 3 or 24 hours you allow.')}</p></div>
<div class="card"><h3>${t('オープンソースで、中身は見せない', 'Open source and private')}</h3><p>${t(`PC の agent・Web アプリ・relay は全部 MIT のオープンソースで、<a href="${REPO}">GitHub</a> で読めます。PC はポートを開けません。セッションの中身はスマホと PC の間で E2E で暗号化され、relay には読めません。Tailscale や自分の relay でも使えます。`, `The agent on your PC, the web app and the relay are open source (MIT) — <a href="${REPO}">read them on GitHub</a>. Your PC opens no port, and session content is end-to-end encrypted between your phone and your PC, so the relay cannot read it. Or use Tailscale or your own relay.`)}</p></div>
</div>

<h2>${t('スマホでできること', 'On your phone')}</h2>
<div class="phones">
<figure class="phone"><a href="/shots/approval.png"><img src="/shots/approval.png" width="390" height="780" loading="lazy" alt="${esc(t('スマホで承認に答える: 「Allow Bash to run?」に許可か拒否', 'Answering an approval on the phone: "Allow Bash to run?" with Allow and Deny'))}"></a><figcaption>${t('承認に答える', 'Answer approvals')}</figcaption></figure>
<figure class="phone"><a href="/shots/usage.png"><img src="/shots/usage.png" width="362" height="702" loading="lazy" alt="${esc(t('スマホに Claude・Codex・agy のプランの上限。Codex には週80%の上限、Claude には上限を設定しているところ', 'Plan limits of Claude, Codex and agy on the phone, with a weekly cap of 80% on Codex and a cap being set for Claude'))}"></a><figcaption>${t('プランの上限と、決めた上限', 'Plan limits and caps')}</figcaption></figure>
</div>
<ul class="also" role="list">
<li><strong>${t('承認と質問', 'Approvals and questions')}</strong> ${t('許可も、選択肢への回答も、その場で（Codex の一部の選択は PC だけ）。', 'Allow, deny, or pick an answer right there (a few Codex choices stay on the PC).')}</li>
<li><strong>${t('プランの上限と、決めた上限', 'Plan limits and caps')}</strong> ${t('ログインごとの5時間と週の使用量（各ツールが報告するとおり）。チームの上限もここで決めます。', 'Each login’s 5-hour and weekly use, as each tool reports it. Set the team’s caps here.')}</li>
<li><strong>${t('全部のセッションを1つの一覧に', 'Every session in one list')}</strong> ${t('ペアリングしたマシンと、その全部のプロファイルの Claude Code・Codex・agy のセッション。承認待ちが先頭に来ます。', 'Claude Code, Codex and agy sessions from your paired machines and all their profiles. Pending approvals come first.')}</li>
<li><strong>${t('通知', 'Notifications')}</strong> ${t('ターンが終わったとき、セッションが呼んでいるとき（iPhone はホーム画面に追加したアプリで・Android）。', 'When a turn ends or a session needs you, on Android and on iPhone (from the Home Screen app).')}</li>
<li><strong>${t('返事と停止', 'Reply and stop')}</strong> ${t('セッションにメッセージを送ったり、動いているターンを止めたり。', 'Send a session a message, or stop a running turn.')}</li>
<li><strong>${t('条件つきの自動承認', 'Auto-approve, on your terms')}</strong> ${t('1つのセッションを3時間か24時間だけ。オンの間はずっと見えていて、1タップで止まります。', 'One session, for 3 or 24 hours. Always visible, one tap to turn off.')}</li>
<li><strong>${t('ストアは要らない', 'No app store')}</strong> ${t('ホーム画面に追加する Web アプリ（iOS 16.4 以降の Safari・Android の Chrome）。PC のブラウザでも使えます。', 'A web app for your home screen (Safari on iOS 16.4+, Chrome on Android), or a PC browser.')}</li>
<li><strong>${t('ねこ', 'A cat')}</strong> ${t('7匹から選べて、セッションが動いている間だけ走ります。', 'Pick one of seven. It runs while a session is working.')}</li>
</ul>

<h2 id="install">${t('はじめかた', 'Get started')}</h2>
<h3>${t('1. PC に入れる', '1. Install')}</h3>
<p>${t('PC（Linux・macOS・Windows の WSL）に Node.js 24 以上・Python 3 と、一度は使った Claude Code があれば（Codex と agy は任意）:', 'On your PC (Linux, macOS or Windows with WSL), with Node.js 24+, Python 3 and Claude Code run at least once (Codex and agy are optional):')}</p>
<pre><code>curl -fsSL ${APP}/install.sh | bash</code></pre>
<p class="dim">${t(`ホームの下に入り、常駐のサービス・Claude Code のフックとステータス行・<code>claude</code> と <code>agy</code> の入口（スマホから打てるように）・<code>/nyan-team</code> のスキルを足します（Codex と agy があればそちらにも）。<code>nyan uninstall</code> で外せます。<a href="${APP}/install.sh">install.sh を読む</a>・<a href="${README_CHANGES}">変わるものの一覧</a>`, `It installs under your home directory and adds a background service, Claude Code hooks and a status line wrapper, small <code>claude</code> and <code>agy</code> entry points (so the phone can type into them) and the <code>/nyan-team</code> skill (to Codex and agy too, when they are installed). <code>nyan uninstall</code> takes them back out. <a href="${APP}/install.sh">Read install.sh</a> · <a href="${README_CHANGES}">everything it changes</a>.`)}</p>
<h3>${t('2. チームを作る', '2. Start a team')}</h3>
<p>${t('新しい端末で、いつもどおりセッションを2つ以上起動します（<code>claude</code>・<code>codex</code>・<code>agy</code>）。Claude Code と agy のセッションは、最初のメッセージを送ってから選べるようになります。リーダーにしたいセッションで <code>/nyan-team</code>（Codex では <code>$nyan-team</code>）と打ち、メンバーを選びます。', 'In new terminals, start two or more sessions the way you always do: <code>claude</code>, <code>codex</code> or <code>agy</code>. A Claude Code or agy session can be picked once it has had its first message. In the one you want as the lead, type <code>/nyan-team</code> (<code>$nyan-team</code> in Codex) and pick the members.')}</p>
<h3>${t('3. スマホを足す（任意）', '3. Add your phone (optional)')}</h3>
<p>${t('PC で次を打ちます（アカウントは要りません）:', 'On the PC, run (no account needed):')}</p>
<pre><code>nyan pair</code></pre>
<p>${t(`スマホで <a href="${APP}">${APP.replace('https://', '')}</a> を開いてホーム画面に追加し、<strong>ホーム画面から開いてから</strong> QR を読みます。`, `On your phone, open <a href="${APP}">${APP.replace('https://', '')}</a> and add it to your home screen, then <strong>open it from there</strong> and scan the QR code.`)}</p>
<p class="dim">${t('iPhone ではこの順番が大事です（ホーム画面のアプリは Safari とデータが別なので、Safari のタブでペアリングしても引き継がれません）。ブラウザのまま使うなら、そのブラウザでペアリングします。', 'On iPhone the order matters: the Home Screen app keeps its data apart from Safari, so a pairing done in a Safari tab does not carry over. To use a browser instead, pair in that browser.')}</p>

<p id="codex" class="dim">${t(`<strong>Codex のセッション</strong>は、Codex が動いている PC では既定で一覧に出ます。そのため Codex の通信の User-Agent に <code>nyan-team</code> の名前が載り、Codex が「実験的」としている daemon を使い（codex-cli 0.169.0・Linux で確認）、まれに daemon を再起動するまで Codex の機能が一部 外れます。オフにするには <code>~/.nyan-remote/config.json</code> に <code>"codex": { "enabled": false }</code>。<a href="${README_CODEX}">詳しく</a>`, `<strong>Codex sessions</strong> show up by default on a PC where Codex runs. That puts <code>nyan-team</code> in the User-Agent of your Codex requests, relies on a daemon Codex calls experimental (tested with codex-cli 0.169.0 on Linux), and in rare cases loses some Codex features until the daemon restarts. To turn it off, put <code>"codex": { "enabled": false }</code> in <code>~/.nyan-remote/config.json</code>. <a href="${README_CODEX}">Details</a>`)}</p>

<h2 id="pricing">${t('料金', 'Cost')}</h2>
<p>${t(`<strong>無料です。</strong>nyan-team relay はアカウント不要・機能は全部使えて、スマホ1台につきマシン ${FREE.maxMachines}台・マシン1台につきスマホ ${FREE.maxDevices}台まで。Tailscale か<a href="${README_HOSTING}">自分の Cloudflare の relay</a> なら台数の制限もありません。`, `<strong>Free.</strong> The nyan-team relay needs no account and has every feature, for ${FREE.maxMachines} machines per phone and ${FREE.maxDevices} phones per machine. With Tailscale or <a href="${README_HOSTING}">your own Cloudflare relay</a> there is no machine limit either.`)}</p>
<p class="dim">${t('relay の運用にはお金がかかっています。いまは常識的な範囲の利用なら無料で、費用が増えたら制限を設けるか、たくさん使う人向けに有料のプランを足すかもしれません。自分の relay や Tailscale には、こちらからお金はかかりません。', 'Our relay costs money to run. It’s free within fair use for now; if costs grow, we may set limits or add a paid plan for heavy use. We charge nothing for your own relay or Tailscale.')}</p>
<h2 id="soon">${t('これから', 'Roadmap')}</h2>
<ul class="roadmap" role="list">
${ROADMAP.map((r) => `<li><strong>${esc(r.title)}</strong></li>`).join('\n')}
</ul>
<p class="small dim">${t(`<a href="${README_ROADMAP}">README に詳しく</a>`, `<a href="${README_ROADMAP}">Details in the README</a>`)}</p>
<p class="dim">${t('nyan-team は Anthropic・OpenAI・Google のどの公式製品でもありません。Claude と Claude Code は Anthropic の商標です。OpenAI と Codex は OpenAI の商標です。Google と Antigravity は Google LLC の商標です。', 'nyan-team is not an official product of Anthropic, OpenAI or Google. Claude and Claude Code are trademarks of Anthropic. OpenAI and Codex are trademarks of OpenAI. Google and Antigravity are trademarks of Google LLC.')}</p>`,
  )
}

function law(lang) {
  const t = (ja, en) => (lang === 'ja' ? ja : en)
  const c = COMPANY[lang]
  const rows = [
    [t('販売業者', 'Seller'), c.name],
    [t('運営統括責任者', 'Operations manager'), c.manager],
    [t('所在地', 'Address'), c.address],
    [t('電話番号', 'Phone'), t(`請求があった場合は遅滞なく開示いたします（${SUPPORT} までご連絡ください）`, `Disclosed without delay upon request (write to ${SUPPORT}).`)],
    [t('メールアドレス', 'Email'), SUPPORT],
    // ★ 2026-12-06: no paid plan at relaunch ⇒ no payment, cancellation or refund rows (they would describe nothing on sale).
    //   ⚠️ If a paid plan comes back, put those rows back here (git history before 2026-12-06 has the wording) before selling.
    [t('販売価格', 'Price'), t('現在、有料のプランはありません（本サービスは無料でご利用いただけます）', 'There is no paid plan at present (the Service is free of charge).')],
    [t('商品代金以外の必要料金', 'Additional fees'), t('インターネットの通信料金はお客様のご負担です', 'Internet connection fees are borne by the customer.')],
    [t('有料のプランについて', 'Paid plans'), t('有料のプランを始めるときは、その前に支払方法・支払時期・提供時期・解約・返金の条件をこのページに載せます', 'If we add a paid plan, we will list its payment method and timing, delivery, cancellation and refund terms on this page before selling it.')],
    [t('動作環境', 'Requirements'), t('PC: WSL・macOS・Linux（Node.js 24 以上・Python 3・一度は使った Claude Code）／スマホ: iOS 16.4 以降の Safari、または Android の Chrome', 'PC: WSL, macOS or Linux (Node.js 24 or later, Python 3, Claude Code used at least once) / Phone: Safari on iOS 16.4 or later, or Chrome on Android')],
  ]
  return page(
    lang,
    lang === 'ja' ? '/ja/legal/law/' : '/legal/law/',
    t('特定商取引法に基づく表記 — nyan-team', 'Legal notice (Specified Commercial Transactions Act) — nyan-team'),
    `<h1>${t('特定商取引法に基づく表記', 'Legal notice under the Specified Commercial Transactions Act')}</h1>
<table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
${lang === 'en' ? '<p class="dim">For customers in Japan: <a href="/ja/legal/law/" hreflang="ja" lang="ja">特定商取引法に基づく表記</a></p>' : ''}
<p class="dim">${t('最終更新', 'Last updated')}: ${UPDATED}</p>`,
  )
}

function terms(lang) {
  const t = (ja, en) => (lang === 'ja' ? ja : en)
  const c = COMPANY[lang].name
  const s = (h, ...ps) => `<h2>${h}</h2>${ps.map((p) => `<p>${p}</p>`).join('')}`
  return page(
    lang,
    lang === 'ja' ? '/ja/legal/terms/' : '/legal/terms/',
    t('利用規約 — nyan-team', 'Terms of Service — nyan-team'),
    `<h1>${t('利用規約', 'Terms of Service')}</h1>
<p>${t(`この規約は、${c}（以下「当社」）が提供する nyan-team のホスティングサービス（こちらの relay とアカウント。以下「本サービス」）の利用条件を定めます。`, `These terms govern your use of the hosted services for nyan-team (our relay and accounts; the "Service") provided by ${c} ("we").`)}</p>
${s(t('1. 本サービスとソフトウェア', '1. The Service and the software'),
  t('nyan-team のソフトウェア（agent・アプリ・relay のコード）は MIT ライセンスで公開されており、その利用にはそのライセンスが適用されます。この規約は、当社が運営するホスティングサービスの利用に適用されます。', 'The nyan-team software (agent, app and relay code) is published under the MIT License, which governs its use. These terms apply to the hosted services we operate.'))}
${s(t('2. アカウント', '2. Accounts'),
  t('本サービスの一部は GitHub のアカウントでのログインが必要です。アカウントとマシンの合言葉の管理はお客様の責任で行ってください。', 'Parts of the Service require signing in with a GitHub account. You are responsible for keeping your account and machine credentials secure.'))}
${s(t('3. 料金', '3. Fees'),
  t(`本サービスは現在無料です。こちらの relay では、スマホ1台につきマシン ${FREE.maxMachines}台・マシン1台につきスマホ ${FREE.maxDevices}台まで、常識的な範囲でご利用いただけます。`, `The Service is currently free of charge. On our relay you can use up to ${FREE.maxMachines} machines per phone and ${FREE.maxDevices} phones per machine, within fair use.`),
  t('relay の運用には費用がかかります。費用が増えた場合、当社は、30日前までに通知することで、利用の制限を設けたり、たくさん使う方向けの有料プランを追加したりすることがあります。', 'Our relay costs money to run. If costs grow, we may set usage limits or add a paid plan for heavy use, with 30 days’ notice.'))}
${s(t('4. 禁止事項', '4. Prohibited use'),
  t('本サービスを、法令に反する目的、他人の権利を侵害する目的、relay を大容量のファイル転送や本来の目的以外の中継に使う目的、または本サービスの運営を妨げる方法で利用してはなりません。当社は、これに当たると判断した場合、事前の通知なく利用を制限または停止できます。', 'You may not use the Service for unlawful purposes, to infringe others’ rights, to use the relay for bulk file transfer or relaying unrelated to its purpose, or in any way that disrupts its operation. We may restrict or suspend use without notice if we determine this applies.'))}
${s(t('5. 保証の否認', '5. No warranty'),
  t('本サービスは現状のまま提供され、当社は、中断しないこと、誤りがないこと、特定の目的に適合することを保証しません。本サービスは Cloudflare などの第三者の基盤の上で動いており、その障害の影響を受けることがあります。', 'The Service is provided "as is". We do not warrant that it will be uninterrupted, error-free or fit for a particular purpose. It runs on third-party infrastructure such as Cloudflare and may be affected by their outages.'))}
${s(t('6. 責任の制限', '6. Limitation of liability'),
  t('当社の故意または重大な過失による場合を除き、本サービスに関して当社が負う責任は、直前の12か月にお客様が当社に支払った金額を上限とします。', 'Except in cases of our wilful misconduct or gross negligence, our liability in connection with the Service is limited to the amount you paid us in the preceding 12 months.'))}
${s(t('7. 規約の変更', '7. Changes'),
  t('当社は、必要に応じてこの規約を変更できます。重要な変更は本サイトでお知らせします。変更後に本サービスを利用した場合、変更後の規約に同意したものとみなします。', 'We may change these terms as needed and will announce material changes on this site. Continued use after a change means you accept the updated terms.'))}
${s(t('8. 準拠法と裁判所', '8. Governing law and jurisdiction'),
  t('この規約は日本法に準拠し、本サービスに関する紛争は東京地方裁判所を第一審の専属的合意管轄裁判所とします。', 'These terms are governed by the laws of Japan, and the Tokyo District Court has exclusive jurisdiction in the first instance over disputes relating to the Service.'))}
${s(t('9. お問い合わせ', '9. Contact'), `Use the contact form on your <a href="${SUPPORT_FORM}">account page</a>. Without an account, write to <a href="mailto:${SUPPORT}">${SUPPORT}</a>.`)}
<p class="dim">${t('最終更新', 'Last updated')}: ${TERMS_UPDATED}</p>`,
  )
}

function privacy(lang) {
  const t = (ja, en) => (lang === 'ja' ? ja : en)
  const c = COMPANY[lang].name
  const s = (h, ...ps) => `<h2>${h}</h2>${ps.map((p) => `<p>${p}</p>`).join('')}`
  const li = (items) => `<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>`
  return page(
    lang,
    lang === 'ja' ? '/ja/legal/privacy/' : '/legal/privacy/',
    t('プライバシーポリシー — nyan-team', 'Privacy Policy — nyan-team'),
    `<h1>${t('プライバシーポリシー', 'Privacy Policy')}</h1>
<p>${t(`${c}（以下「当社」）は、nyan-team のホスティングサービスで取り扱う情報を、次のとおり扱います。`, `This policy explains how ${c} ("we") handles information in the nyan-team hosted services.`)}</p>
${s(t('1. 取り扱わないもの', '1. What we do not handle'),
  t('Claude Code と Codex の会話・プロンプト・コード・ファイルの中身は、スマホと PC の間で端から端まで暗号化されており、当社の relay を通っても当社には読めません。当社はそれを保存しません。', 'Your Claude Code and Codex conversations, prompts, code and file contents are end-to-end encrypted between your phone and PC. They pass through our relay but we cannot read them, and we do not store them.'),
  t('PC の agent は Codex の常駐サーバーに PC の中で繋ぎます。その接続から当社に届くものはありません（Codex が OpenAI に送る通信に <code>nyan-team</code> の名前が載ることは、<a href="/#codex">トップページ</a>に書いてあります）。', 'The agent on your PC connects to the Codex background server on that PC. Nothing from that connection reaches us. (That your Codex requests to OpenAI carry the name <code>nyan-team</code> is explained on the <a href="/#codex">home page</a>.)'))}
<h2>${t('2. 取り扱う情報', '2. Information we handle')}</h2>
${li([
  t('GitHub のアカウントの id と表示名（ログインのため）。GitHub のトークンは確認に一度使うだけで保存しません。パスワードは受け取りません', 'Your GitHub account id and username (for sign-in). GitHub tokens are used once for verification and not stored. We do not receive your password'),
  t('登録したマシンの名前・公開鍵・最後に使った日時（台数の管理のため）。マシンの合言葉はハッシュだけを保存します', 'Names, public keys and last-used times of your registered machines (to manage limits). Machine credentials are stored only as hashes'),
  t('Stripe の顧客 id と契約の状態（お支払いのため）。Stripe の顧客を作るときに、お支払いとアカウントを結び付けるため GitHub のユーザー名とアカウントの id を Stripe に渡します。お支払いの際に入力された情報（カード・メールアドレス・名前・請求先の住所）は Stripe が当社に代わって処理し、当社の Stripe のアカウントに保持されます。当社はそれを自社のデータベースには写しません。Stripe から届く決済の通知にそれが含まれることがありますが、契約の状態を読み直すためだけに使い、保存しません', 'Your Stripe customer id and subscription status (for billing). When we create your Stripe customer, we give Stripe your GitHub username and account id so payments can be matched to your account. The details you enter at checkout (card, email address, name and billing address) are processed by Stripe on our behalf and kept in our Stripe account; we do not copy them into our own database. Payment notifications from Stripe may include them; we use them only to re-read your subscription status and do not store them'),
  t('当社の relay の無料プランを使うスマホについて: スマホの公開鍵と、そのスマホが無料で使ったマシンの公開鍵、最初と最後に使った日時（1台のスマホで無料で使えるマシンの台数を数えるため）。名前やアカウントは記録しませんが、<code>nyan login</code> したマシンなら、その公開鍵はアカウントのマシンの公開鍵と同じです', 'For phones that use our relay on the free plan: the phone’s public key, the public keys of the machines it used for free, and when it first and last used each (to count the free machines of each phone). No name or account is recorded with it, but a machine signed in with <code>nyan login</code> has the same public key in your account'),
  t('アカウントの画面のお問い合わせフォームを使った場合: 本文と、入力された名前と返信先のメールアドレス（どちらも任意）に、GitHub のユーザー名と id・アカウントの id・プラン・マシンの台数を添えて、Cloudflare Email Routing を通じて当社のサポート用のメールボックスへメールで送ります（お問い合わせに答えるため）。メールは当社のやり取りの記録としてそのメールボックスに残ります', 'If you use the contact form on the account page: your message and the name and reply address you enter (both optional), together with your GitHub username and id, account id, plan and number of machines. They are emailed to our support mailbox through Cloudflare Email Routing so we can answer you, and the email stays in that mailbox as our record of the conversation'),
  t('当社にメールを送った場合: 本文・送信元のアドレス・名前（メールに含まれていれば）。Cloudflare Email Routing を通じて当社のサポート用のメールボックスに届き、お問い合わせに答えるため、やり取りの記録としてそこに残ります', 'If you email us: your message, your address and your name (if the email includes it). It reaches our support mailbox through Cloudflare Email Routing and stays there as our record of the conversation, so we can answer you'),
  t('当社のすべてのサービス（relay・アプリの配布元・アカウント・このサイト）への接続と要求の記録（時刻・要求先・送受信の量・IP アドレスなど。障害の調査と不正な利用の防止のため。Cloudflare の記録として短期間だけ残ります）。ログインの試行は不正を防ぐため IP アドレスごとに数えますが、その数は保存しません', 'Connection and request logs for all our services (the relay, the app, the account service and this website): times, addresses requested, traffic volume, IP addresses and similar; for troubleshooting and abuse prevention; kept briefly in Cloudflare’s logs. Sign-in attempts are counted per IP address to limit abuse; those counts are not stored'),
])}
${s(t('3. 第三者', '3. Third parties'),
  t('本サービスは Cloudflare（基盤・記録・メールの転送）・Stripe（決済）・GitHub（ログイン）と、サポート用のメールボックスを提供するメールの事業者を利用しています。当社は、法令に基づく場合を除き、お客様の情報をこれら以外の第三者に提供しません。このサイト（nyan-team.app）は、訪問の数とページの速さを知るために Cloudflare, Inc. の Cloudflare Web Analytics を使っています。お使いのブラウザは、見たページのアドレス・参照元のページ・そのページの表示ごとの無作為な ID・表示と操作の速さの計測値（Core Web Vitals など。遅かった要素や読み込んだファイルのアドレスを含むことがあります）を Cloudflare に送ります。Cloudflare はクエリ文字列を記録しません。Cloudflare はブラウザと OS の種類と国も集計します。Cookie などブラウザへの保存は使いません。IP アドレスは通信の都合で Cloudflare に届きますが、Cloudflare は最寄りのデータセンターで捨て、解析のためには保存しません。当社が見るのは集計した数字だけで、Cloudflare が最長6か月保持します。アプリ（app.nyan-team.app）とアカウントの画面では、解析のためのスクリプトを使っていません。広告のためのスクリプトはどこでも使っていません。', 'The Service uses Cloudflare (infrastructure, logs and email forwarding), Stripe (payments), GitHub (sign-in) and the email provider that hosts our support mailbox. Except as required by law, we do not share your information with other third parties. This website (nyan-team.app) uses Cloudflare Web Analytics, from Cloudflare, Inc., to count visits and measure how fast pages load. Your browser sends Cloudflare the address of the page viewed, the referring page, a random ID for that page view and measurements of loading and responsiveness (such as Core Web Vitals, which can include the page element or file address involved); Cloudflare does not record the query string; it also counts the browser, operating system and country. It uses no cookies or other storage in your browser. Cloudflare receives your IP address as part of the request but discards it at its nearest data center and does not store it for analytics. We see only aggregated statistics, which Cloudflare keeps for up to six months. The app (app.nyan-team.app) and the account pages use no analytics scripts. We use no advertising scripts anywhere.'))}
${s(t('4. 削除', '4. Deletion'),
  t('アカウントの画面でマシンを外すと、そのマシンのすべてのログイン（合言葉のハッシュを含む）が削除されます。<code>nyan logout</code> はそのログインを削除します。90日使われなかったマシンの情報も自動で削除します。relay の台数の記録は、マシンを外したときか、30日使われなかったときに消えます。スマホが無料で使ったマシンの記録は、30日使われなかったときに消えます。アカウント全体の削除はお問い合わせフォームからご依頼ください。アカウント・マシンと Stripe の顧客を削除します。relay の記録は上のとおり30日使われなければ消えます。決済の記録は、法令で求められる期間だけ Stripe と当社が保持します。', 'Removing a machine on the account page deletes all its sign-ins (including the credential hashes); <code>nyan logout</code> deletes that sign-in. Machines unused for 90 days are also deleted automatically. The relay’s machine count forgets a machine when you remove it or after 30 days unused, and its record of the machines a phone used for free forgets each machine after 30 days unused. To delete your whole account, ask through the contact form: we delete your account, its machines and your Stripe customer; the relay’s records are forgotten after 30 days unused, as above. Payment records are kept by Stripe and by us only for as long as the law requires.'))}
${s(t('5. お問い合わせ', '<span id="contact">5. Contact</span>'),
  t(`${c}（アカウントの画面のお問い合わせフォーム。アカウントが無い場合は <a href="mailto:${SUPPORT}">${SUPPORT}</a>）`, `${c} — use the contact form on your <a href="${SUPPORT_FORM}">account page</a>, or, without an account, write to <a href="mailto:${SUPPORT}">${SUPPORT}</a>.`))}
<p class="dim">${t('最終更新', 'Last updated')}: ${PRIVACY_UPDATED}</p>`,
  )
}

const pages = {
  '/index.html': home('en'),
  '/legal/law/index.html': law('en'),
  // ⚠️ Japanese only on this one page (explained above)
  '/ja/legal/law/index.html': law('ja'),
  '/legal/terms/index.html': terms('en'),
  '/legal/privacy/index.html': privacy('en'),
}
// ⚠️ Remove Japanese pages built earlier (left behind, old versions would keep being served)
rmSync(join(OUT, 'ja'), { recursive: true, force: true })
for (const [p, html] of Object.entries(pages)) {
  const to = join(OUT, p)
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, html)
}
writeFileSync(join(OUT, '_headers'), ['/*', ...Object.entries(LANDING_HEADERS).map(([k, v]) => `  ${k}: ${v}`), ''].join('\n'))
console.log(`landing: ${Object.keys(pages).length} pages → ${OUT}`)
