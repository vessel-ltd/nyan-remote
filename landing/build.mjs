#!/usr/bin/env node
// ★ Build the landing, pricing and legal pages (2026-09-24 / item 6 of docs/BILLING.md §5). `node landing/build.mjs` ⇒ `landing/public/`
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
const UPDATED = '2026-09-25'
/** The terms alone were updated later (the email address for people without an account 2026-12-06 / pre-release review polish 5) */
const TERMS_UPDATED = '2026-12-06'
/** The privacy policy alone was updated later (Codex sessions 2026-11-15; support form, Stripe, phone ledger, logs and retention 2026-11-26 / review ACC-2 and ACC-3; Cloudflare Web Analytics on this site 2026-12-04;
 *  the email address for people without an account 2026-12-06 / pre-release review polish 5) */
const PRIVACY_UPDATED = '2026-12-06'
/** The README's Codex section (what turning it on changes, and how to turn it off) */
const README_CODEX = 'https://github.com/vessel-ltd/nyan-remote#codex-sessions-experimental'
/** ★ The README's list of what the installer changes (pre-release review B-1 / 2026-12-04) */
const README_CHANGES = 'https://github.com/vessel-ltd/nyan-remote#what-the-installer-changes-on-your-pc'
const APP = 'https://app.nyan-remote.app'
const ACCOUNT = 'https://account.nyan-remote.app'
const REPO = 'https://github.com/vessel-ltd/nyan-remote'
/**
 * ★ Contacting the operator (2026-09-25 / user decision: avoid spam).
 *   - paying or signed-in users ⇒ the form on the account page (`SUPPORT_FORM`)
 *   - the email address appears in the legal notice (required by law / forwarded to the operator's mailbox via Email Routing)
 *     ★ 2026-12-06 (pre-release review polish 5): also in the terms and the privacy policy, for people **without an account**.
 *       The free plan needs no account, so the form alone left them no way to write about their data without signing in.
 *       ⚠️ The site's header and footer still show only the form (the address is not spread further).
 */
const SUPPORT = 'support@nyan-remote.app'
const SUPPORT_FORM = `${ACCOUNT}/#support`
const FREE = PLAN_LIMITS.free
const PLUS = PLAN_LIMITS.plus

const SITE = 'https://nyan-remote.app'

/**
 * ★ Visitor counts for this site only (2026-12-04 / user decision): Cloudflare Web Analytics, no cookies.
 *   ⚠️ Installed by hand here, not injected by Cloudflare: injection was zone-wide and also reached the PWA and the
 *   account pages (their CSP blocked it, but the privacy policy said we use no analytics scripts).
 *   ⚠️⚠️ Never on the PWA's origin (it holds the phone's private key) or the account pages. The privacy policy (§3) says so.
 *   The token is public by design (every visitor's browser sees it).
 */
const ANALYTICS = `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "484b7e64c0d3471b9ca4f96e2cd95f5c"}'></script>`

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
    `<meta property="og:site_name" content="nyan-remote">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:image" content="${SITE}/og.png">`,
    `<meta property="og:image:width" content="1280">`,
    `<meta property="og:image:height" content="640">`,
    `<meta property="og:image:alt" content="nyan-remote — Claude Code and Codex sessions on your phone">`,
    `<meta property="og:locale" content="${lang === 'ja' ? 'ja_JP' : 'en_US'}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
  ].join('\n')
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function page(lang, path, title, body) {
  const t = (ja, en) => (lang === 'ja' ? ja : en)
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(t('いつもの claude と codex のまま、全部のマシンと全部のアカウントのセッションを、ねこと一緒にスマホで。', 'Your Claude Code and Codex sessions on every machine and every account, on your phone — keep starting claude and codex as usual.'))}">
${ogTags(`${SITE}${path}`, title, t('いつもの claude と codex のまま、全部のマシンと全部のアカウントのセッションを、ねこと一緒にスマホで。', 'Your Claude Code and Codex sessions on every machine and every account, on your phone — keep starting claude and codex as usual.'), lang)}
<link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/style.css">
</head><body>
<header class="top"><a href="/"><img src="/icon.png" alt=""></a><a class="grow" href="/"><strong>nyan-remote</strong></a><a class="navlink" href="${REPO}">GitHub</a><a class="btn ghost" href="${ACCOUNT}">Account</a></header>
<main>${body}</main>
<footer>
<a href="/legal/terms/">Terms</a> ·
<a href="/legal/privacy/">Privacy</a> ·
<a href="/legal/law/">Legal notice</a> ·
<a href="${REPO}">GitHub</a> ·
<a href="${SUPPORT_FORM}">Support</a><br>© 2026 ${esc(COMPANY.en.name)}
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
    t('nyan-remote — Claude Code と Codex をスマホで', 'nyan-remote — Claude Code and Codex on your phone'),
    `<section class="hero">
<div class="text">
<h1>${t('<span>いつもの claude と codex のまま、</span><span>スマホから。</span>', '<span>Keep running claude&nbsp;and&nbsp;codex.</span> <span>Use them from your phone.</span>')}</h1>
<p class="lead">${t('もう始めてある Claude Code と Codex のセッションを、全部のアカウント・全部のマシンから、1つの画面に。', 'The Claude Code and Codex sessions you already started, from every account and every machine, in one place.')}</p>
<p class="chips"><span>${t('tmux なし', 'No tmux')}</span><span>${t('SSH なし', 'No SSH')}</span><span>${t('起動し直しなし', 'No relaunching')}</span></p>
<p><a class="btn" href="#install">${t('はじめる', 'Get started')}</a> <a class="btn ghost" href="#pricing">${t('料金', 'Pricing')}</a></p>
<p class="small dim">${t(`無料から始められます・<a href="${REPO}">オープンソース（MIT）</a>・E2E で暗号化`, `Free to start · <a href="${REPO}">Open source (MIT)</a> · End-to-end encrypted`)}</p>
</div>
<figure class="phone hero-shot"><img class="peek" src="/icon.png" width="512" height="512" alt=""><img src="/shots/list.png" width="390" height="780" alt="${t('2台のマシンと2つのアカウントのセッションが1つの一覧に', 'Sessions from two machines and two accounts in one list')}"></figure>
</section>

<h2>${t('しくみ', 'How it works')}</h2>
<ol class="steps">
<li><strong>${t('PC に入れる', 'Install on your PC')}</strong><span>${t('1行のコマンドで。WSL・macOS・Linux。', 'One command. WSL, macOS or Linux.')}</span></li>
<li><strong>${t('いつもどおり <code>claude</code> と <code>codex</code>', 'Use <code>claude</code> and <code>codex</code> as usual')}</strong><span>${t('起動のしかたも、アカウントの分け方もそのまま。', 'Same command, same accounts, nothing to relaunch.')}</span></li>
<li><strong>${t('スマホを開く', 'Open your phone')}</strong><span>${t('リンクを開いてホーム画面に追加するだけ（ストアは要りません）。始めたセッションが全部並び、承認も返事もそこから。', 'Open a link and add it to your home screen, no app store. The sessions you start are all there, ready for you to answer and reply.')}</span></li>
</ol>

<h2>${t('ほかと違うところ', 'Why it is different')}</h2>
<div class="pillars">
<div class="card"><h3>${t('始めてあるセッションのまま', 'Your sessions, as they are')}</h3><p>${t('専用のコマンドで起動し直したり、tmux の中で動かしたりする必要はありません。出かける前に何も準備しなくていい。', 'No wrapper command to start under, no tmux, no SSH. Nothing to prepare before you leave.')}</p></div>
<div class="card"><h3>${t('全部のアカウント・全部のマシン', 'Every account, every machine')}</h3><p>${t('どの PC の <code>~/.claude</code> と <code>~/.claude-&lt;名前&gt;</code> のアカウントも自動で見つけて、1つの一覧に。承認待ちが先頭に来ます。', '<code>~/.claude</code> and <code>~/.claude-&lt;name&gt;</code> accounts on every PC, found automatically and merged into one list. Waiting approvals come first.')}</p></div>
<div class="card"><h3>${t('オープンソースで、中身は見せない', 'Open source and private')}</h3><p>${t(`PC で動く agent も、Web アプリも、relay も、全部 MIT のオープンソースで <a href="${REPO}">GitHub</a> で読めます。セッションの中身はスマホと PC の間で E2E で暗号化され、relay には読めません。Tailscale や自分の relay でも使えます。`, `The agent on your PC, the web app and the relay are all open source (MIT) — <a href="${REPO}">read them on GitHub</a>. Session content is end-to-end encrypted between your phone and your PC; the relay cannot read it. Or run it over Tailscale or your own relay.`)}</p></div>
</div>

<div class="split">
<figure class="phone"><img src="/shots/thread.png" width="390" height="780" loading="lazy" alt="${t('スマホからセッションに返事をしている画面', 'Replying to a running session from the phone')}"></figure>
<div>
<h2>${t('スマホでできること', 'On your phone')}</h2>
<ul class="also">
<li><strong>${t('通知', 'Notifications')}</strong> ${t('ターンが終わったとき、Claude が呼んでいるとき（iPhone・Android）。', 'When a turn ends or Claude needs you, on iPhone and Android.')}</li>
<li><strong>${t('承認と質問', 'Approvals and questions')}</strong> ${t('許可も、選択肢への回答も、その場で。', 'Allow, deny, or pick an answer right there.')}</li>
<li><strong>${t('返事と停止', 'Reply and stop')}</strong> ${t('動いているセッションに打ち込んだり、止めたり。', 'Type into a running session, or stop it.')}</li>
<li><strong>${t('条件つきの自動承認', 'Auto-approve, on your terms')}</strong> ${t('1つのセッションを3時間か24時間だけ。オンの間はずっと見えていて、1タップで止まります。', 'One session, for 3 or 24 hours. Always visible, one tap to turn off.')}</li>
<li><strong>Codex <span class="badge">${t('実験的', 'Experimental')}</span></strong> ${t('Codex のセッションも同じ一覧に。状態・会話・通知・コマンドの承認・送信・停止。<a href="#codex">PC で何が変わるか</a>。', 'Codex sessions in the same list: state, conversation, notifications, command approvals, sending and stopping. <a href="#codex">What it changes on your PC</a>.')}</li>
<li><strong>${t('ストアは要らない', 'No app store')}</strong> ${t('ホーム画面に追加する Web アプリ。', 'A web app you add to your home screen.')}</li>
<li><strong>${t('ねこ', 'A cat')}</strong> ${t('7匹から選べて、Claude が動いている間だけ走ります。', 'Pick one of seven. It runs while Claude is working.')}</li>
</ul>
</div>
</div>

<h2 id="codex">Codex <span class="badge">${t('実験的', 'Experimental')}</span></h2>
<p>${t('OpenAI Codex CLI のセッションも同じ一覧に出ます。Codex が動いている PC では<strong>既定でオン</strong>です（Codex の無い PC では何も起きません）。オンにすると PC で次のことが変わります:', 'OpenAI Codex CLI sessions show up in the same list. This is <strong>on by default</strong> on every PC where Codex runs (nothing happens on a PC without Codex). Here is what it changes on your PC:')}</p>
<ol>
<li>${t('<strong>Codex の通信に <code>nyan-remote</code> の名前が載ります。</strong> agent は Codex の常駐サーバー（daemon）に名乗って繋ぎ、Codex は最後に繋いだ名前を OpenAI に送る User-Agent の末尾に付けます（あなた自身のアカウントの通信です）。', '<strong>Your Codex requests carry the name <code>nyan-remote</code>.</strong> The agent connects to the Codex background server (its daemon) and says who it is; Codex puts that name at the end of the User-Agent it sends to OpenAI, on your own account.')}</li>
<li>${t('<strong>agent が先に繋ぐと、Codex の機能が少し外れることがあります。</strong> daemon が起きた直後に agent が先に繋ぐと、スキルが使う MCP の扱いが外れます。数秒待ってから繋ぐので起きにくくしてありますが、防ぎきれません。', '<strong>If the agent connects first, some Codex features can be lost until the daemon restarts.</strong> When a daemon has just started and the agent talks to it before your <code>codex</code> does, the MCP dependencies that skills rely on are not handled. The agent waits a few seconds first, which makes this unlikely but cannot rule it out.')}</li>
<li>${t('<strong>Codex はこの daemon を「実験的」としています。</strong> codex-cli 0.169.0（Linux）で作って確かめました。Codex の更新で動かなくなることがあります。', '<strong>Codex calls its daemon experimental.</strong> Built and measured against codex-cli 0.169.0 on Linux; a Codex update can break this until we catch up.')}</li>
</ol>
<p>${t(`オフにするには <code>~/.nyan-remote/config.json</code> に <code>"codex": { "enabled": false }</code> を書いて agent を再起動します。<code>nyan status</code> でいまの様子が見られます。詳しくは <a href="${README_CODEX}">README</a>。`, `To turn it off, put <code>"codex": { "enabled": false }</code> in <code>~/.nyan-remote/config.json</code> and restart the agent. <code>nyan status</code> shows whether it is on. Details are in the <a href="${README_CODEX}">README</a>.`)}</p>

<h2 id="install">${t('はじめかた', 'Get started')}</h2>
<p>${t('PC（WSL / macOS / Linux・Node 24・一度は使った Claude Code）で:', 'On your PC (WSL / macOS / Linux, Node 24, Claude Code used at least once):')}</p>
<pre><code>curl -fsSL ${APP}/install.sh | bash</code></pre>
<p class="dim">${t(`ホームの下に入り、常駐のサービス・Claude Code のフックとステータス行・<code>claude</code> の入口・<code>/nyan-team</code> のスキルを足します（Codex と agy があればそちらにも）。<code>nyan uninstall</code> で外せます（鍵とペアリングは <code>--purge</code> を付けない限り残ります）。<a href="${README_CHANGES}">変わるものの一覧</a>`, `It installs under your home directory and adds a background service, Claude Code hooks and a status line wrapper, a <code>claude</code> entry point and the <code>/nyan-team</code> skill (to Codex and agy too, when they are installed). <code>nyan uninstall</code> takes them back out (your keys and pairings stay unless you add <code>--purge</code>). <a href="${README_CHANGES}">Everything it changes</a>.`)}</p>
<p>${t('新しい端末で、スマホを登録します（アカウントは要りません）:', 'In a new terminal, register your phone (no account needed):')}</p>
<pre><code>nyan pair</code></pre>
<p>${t(`スマホで <a href="${APP}">${APP.replace('https://', '')}</a> を開いてホーム画面に追加し、<strong>ホーム画面から開いてから</strong> QR を読みます。`, `On your phone, open <a href="${APP}">${APP.replace('https://', '')}</a> and add it to your home screen, then <strong>open it from there</strong> and scan the QR code.`)}</p>
<p class="dim">${t('iPhone ではこの順番が大事です（ホーム画面のアプリは Safari とデータが別なので、Safari のタブでペアリングしても引き継がれません）。ブラウザのまま使うなら、そのままペアリングして構いません。', 'On iPhone the order matters: the Home Screen app keeps its data apart from Safari, so a pairing done in a Safari tab does not carry over. To use it in the browser instead, just pair there.')}</p>

<h2 id="pricing">${t('料金', 'Pricing')}</h2>
<div class="grid">
<div class="card"><h3>Free</h3><p class="price">$0</p><p>${t(`スマホ1台につきマシン ${FREE.maxMachines}台・マシン1台につきスマホ ${FREE.maxDevices}台（こちらの relay）`, `${FREE.maxMachines} machine per phone, ${FREE.maxDevices} phones per machine (our relay)`)}</p><p class="dim">${t('アカウント不要・機能は全部使えます。QR を読んだマシンが無料の1台になります', 'No account · all features included. The machine you pair last is your free one')}</p></div>
<div class="card"><h3>Plus</h3><p class="price">$2 / ${t('月', 'month')}</p><p>${t('年払い $24（年に1回の請求）', 'billed $24 yearly')}</p><p class="dim">${t('または月払い $2.99 / 月', 'or $2.99 month-to-month')}</p><p>${t(`マシン ${PLUS.maxMachines}台・スマホ ${PLUS.maxDevices}台`, `${PLUS.maxMachines} machines, ${PLUS.maxDevices} phones`)}</p><p><a class="btn" href="${ACCOUNT}">${t('アカウントへ', 'Go to account')}</a></p></div>
<div class="card"><h3>${t('自分で運用', 'Self-hosted')}</h3><p class="price">$0</p><p>${t('Tailscale か、自分の Cloudflare の relay。台数の制限なし・アカウント不要', 'Tailscale or your own Cloudflare relay. No limits, no account')}</p><p><a href="${REPO}">GitHub</a></p></div>
</div>
<p class="dim">${t('価格は税込み・米ドルです（日本円のカードでは、カード会社の換算レートが適用されます）。いつでも解約でき、次の更新日から請求されません。', 'Prices are in US dollars and include tax. Cancel anytime; you will not be charged from the next renewal.')}</p>
<h2 id="soon">${t('これから', 'Roadmap')}</h2>
<ul class="roadmap">
${ROADMAP.map((r) => `<li><strong>${esc(r.title)}</strong> ${esc(r.text.charAt(0).toUpperCase() + r.text.slice(1))}</li>`).join('\n')}
</ul>
<p class="dim">${t('nyan-remote は Anthropic と OpenAI のどちらの公式製品でもありません。Claude と Claude Code は Anthropic の商標です。OpenAI と Codex は OpenAI の商標です。', 'nyan-remote is not an official product of Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic. OpenAI and Codex are trademarks of OpenAI.')}</p>`,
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
    [t('販売価格', 'Price'), t('料金ページに表示（税込・米ドル）: Plus 月額 $2.99・年額 $24', 'Shown on the pricing page (tax included, US dollars): Plus $2.99/month or $24/year.')],
    [t('通貨', 'Currency'), t('米ドルでの請求です。日本円のカードでお支払いの場合、カード会社の換算レートと手数料が適用されます', 'Charged in US dollars. If your card is in another currency, your card issuer’s exchange rate and fees apply.')],
    [t('商品代金以外の必要料金', 'Additional fees'), t('インターネットの通信料金はお客様のご負担です', 'Internet connection fees are borne by the customer.')],
    [t('支払方法', 'Payment method'), t('クレジットカード・デビットカード（Stripe）', 'Credit or debit card (Stripe)')],
    [t('支払時期', 'Payment timing'), t('お申し込み時にお支払い。以後は更新日（毎月または毎年）に自動で請求します', 'Charged at sign-up, then automatically on each renewal date (monthly or yearly).')],
    [t('サービスの提供時期', 'Service delivery'), t('決済の完了後、すぐにご利用いただけます（PC で nyan account を打つとその場で反映されます。打たなくても1時間以内に反映されます）', 'Available right after payment (run nyan account on your PC to apply it at once; otherwise it applies within an hour).')],
    [t('解約', 'Cancellation'), t('アカウントの画面からいつでも解約できます。次の更新日以降は請求されません。期間の途中の解約による日割りの返金はありません', 'Cancel anytime from the account page. You will not be charged from the next renewal. No prorated refunds for the remainder of a period.')],
    [t('返品・返金', 'Returns and refunds'), t('デジタルサービスの性質上、お支払い後の返金は原則としてお受けしておりません。不具合によりご利用いただけない場合はお問い合わせください', 'Due to the nature of digital services, payments are generally non-refundable. If you cannot use the service because of a defect, please contact us.')],
    [t('動作環境', 'Requirements'), t('PC: WSL・macOS・Linux（Node.js 24・一度は使った Claude Code）／スマホ: iOS 16.4 以降の Safari、または Android の Chrome', 'PC: WSL, macOS or Linux (Node.js 24, Claude Code used at least once) / Phone: Safari on iOS 16.4 or later, or Chrome on Android')],
  ]
  return page(
    lang,
    lang === 'ja' ? '/ja/legal/law/' : '/legal/law/',
    t('特定商取引法に基づく表記 — nyan-remote', 'Legal notice (Specified Commercial Transactions Act) — nyan-remote'),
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
    t('利用規約 — nyan-remote', 'Terms of Service — nyan-remote'),
    `<h1>${t('利用規約', 'Terms of Service')}</h1>
<p>${t(`この規約は、${c}（以下「当社」）が提供する nyan-remote のホスティングサービス（こちらの relay・アカウント・有料プラン。以下「本サービス」）の利用条件を定めます。`, `These terms govern your use of the hosted services for nyan-remote (our relay, accounts and paid plans; the "Service") provided by ${c} ("we").`)}</p>
${s(t('1. 本サービスとソフトウェア', '1. The Service and the software'),
  t('nyan-remote のソフトウェア（agent・アプリ・relay のコード）は MIT ライセンスで公開されており、その利用にはそのライセンスが適用されます。この規約は、当社が運営するホスティングサービスの利用に適用されます。', 'The nyan-remote software (agent, app and relay code) is published under the MIT License, which governs its use. These terms apply to the hosted services we operate.'))}
${s(t('2. アカウント', '2. Accounts'),
  t('本サービスの一部は GitHub のアカウントでのログインが必要です。アカウントとマシンの合言葉の管理はお客様の責任で行ってください。', 'Parts of the Service require signing in with a GitHub account. You are responsible for keeping your account and machine credentials secure.'))}
${s(t('3. プランと料金', '3. Plans and fees'),
  t(`無料プランではマシン ${FREE.maxMachines}台・スマホ ${FREE.maxDevices}台まで、Plus ではマシン ${PLUS.maxMachines}台・スマホ ${PLUS.maxDevices}台までご利用いただけます。Plus の料金は料金ページに表示のとおりで、Stripe を通じて更新日ごとに自動で請求されます。`, `The free plan allows up to ${FREE.maxMachines} machine and ${FREE.maxDevices} phones; Plus allows up to ${PLUS.maxMachines} machines and ${PLUS.maxDevices} phones. Plus fees are as shown on the pricing page and are charged automatically through Stripe on each renewal date.`),
  t('解約はアカウントの画面からいつでもでき、次の更新日以降は請求されません。期間の途中の解約による日割りの返金はありません。当社は、30日前までに通知することで料金とプランの内容を変更できます。', 'You can cancel anytime from the account page and will not be charged from the next renewal. There are no prorated refunds. We may change fees or plan contents with 30 days’ notice.'))}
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
    t('プライバシーポリシー — nyan-remote', 'Privacy Policy — nyan-remote'),
    `<h1>${t('プライバシーポリシー', 'Privacy Policy')}</h1>
<p>${t(`${c}（以下「当社」）は、nyan-remote のホスティングサービスで取り扱う情報を、次のとおり扱います。`, `This policy explains how ${c} ("we") handles information in the nyan-remote hosted services.`)}</p>
${s(t('1. 取り扱わないもの', '1. What we do not handle'),
  t('Claude Code と Codex の会話・プロンプト・コード・ファイルの中身は、スマホと PC の間で端から端まで暗号化されており、当社の relay を通っても当社には読めません。当社はそれを保存しません。', 'Your Claude Code and Codex conversations, prompts, code and file contents are end-to-end encrypted between your phone and PC. They pass through our relay but we cannot read them, and we do not store them.'),
  t('PC の agent は Codex の常駐サーバーに PC の中で繋ぎます。その接続から当社に届くものはありません（Codex が OpenAI に送る通信に <code>nyan-remote</code> の名前が載ることは、<a href="/#codex">トップページ</a>に書いてあります）。', 'The agent on your PC connects to the Codex background server on that PC. Nothing from that connection reaches us. (That your Codex requests to OpenAI carry the name <code>nyan-remote</code> is explained on the <a href="/#codex">home page</a>.)'))}
<h2>${t('2. 取り扱う情報', '2. Information we handle')}</h2>
${li([
  t('GitHub のアカウントの id と表示名（ログインのため）。GitHub のトークンは確認に一度使うだけで保存しません。パスワードは受け取りません', 'Your GitHub account id and username (for sign-in). GitHub tokens are used once for verification and not stored. We do not receive your password'),
  t('登録したマシンの名前・公開鍵・最後に使った日時（台数の管理のため）。マシンの合言葉はハッシュだけを保存します', 'Names, public keys and last-used times of your registered machines (to manage limits). Machine credentials are stored only as hashes'),
  t('Stripe の顧客 id と契約の状態（お支払いのため）。Stripe の顧客を作るときに、お支払いとアカウントを結び付けるため GitHub のユーザー名とアカウントの id を Stripe に渡します。お支払いの際に入力された情報（カード・メールアドレス・名前・請求先の住所）は Stripe が当社に代わって処理し、当社の Stripe のアカウントに保持されます。当社はそれを自社のデータベースには写しません。Stripe から届く決済の通知にそれが含まれることがありますが、契約の状態を読み直すためだけに使い、保存しません', 'Your Stripe customer id and subscription status (for billing). When we create your Stripe customer, we give Stripe your GitHub username and account id so payments can be matched to your account. The details you enter at checkout (card, email address, name and billing address) are processed by Stripe on our behalf and kept in our Stripe account; we do not copy them into our own database. Payment notifications from Stripe may include them; we use them only to re-read your subscription status and do not store them'),
  t('当社の relay の無料プランを使うスマホについて: スマホの公開鍵と、そのスマホが無料で使ったマシンの公開鍵、最初と最後に使った日時（1台のスマホで無料のマシンを1台に数えるため）。名前やアカウントは記録しませんが、<code>nyan login</code> したマシンなら、その公開鍵はアカウントのマシンの公開鍵と同じです', 'For phones that use our relay on the free plan: the phone’s public key, the public keys of the machines it used for free, and when it first and last used each (so each phone gets one free machine). No name or account is recorded with it, but a machine signed in with <code>nyan login</code> has the same public key in your account'),
  t('アカウントの画面のお問い合わせフォームを使った場合: 本文と、入力された名前と返信先のメールアドレス（どちらも任意）に、GitHub のユーザー名と id・アカウントの id・プラン・マシンの台数を添えて、Cloudflare Email Routing を通じて当社のサポート用のメールボックスへメールで送ります（お問い合わせに答えるため）。メールは当社のやり取りの記録としてそのメールボックスに残ります', 'If you use the contact form on the account page: your message and the name and reply address you enter (both optional), together with your GitHub username and id, account id, plan and number of machines. They are emailed to our support mailbox through Cloudflare Email Routing so we can answer you, and the email stays in that mailbox as our record of the conversation'),
  t('当社にメールを送った場合: 本文・送信元のアドレス・名前（メールに含まれていれば）。Cloudflare Email Routing を通じて当社のサポート用のメールボックスに届き、お問い合わせに答えるため、やり取りの記録としてそこに残ります', 'If you email us: your message, your address and your name (if the email includes it). It reaches our support mailbox through Cloudflare Email Routing and stays there as our record of the conversation, so we can answer you'),
  t('当社のすべてのサービス（relay・アプリの配布元・アカウント・このサイト）への接続と要求の記録（時刻・要求先・送受信の量・IP アドレスなど。障害の調査と不正な利用の防止のため。Cloudflare の記録として短期間だけ残ります）。ログインの試行は不正を防ぐため IP アドレスごとに数えますが、その数は保存しません', 'Connection and request logs for all our services (the relay, the app, the account service and this website): times, addresses requested, traffic volume, IP addresses and similar; for troubleshooting and abuse prevention; kept briefly in Cloudflare’s logs. Sign-in attempts are counted per IP address to limit abuse; those counts are not stored'),
])}
${s(t('3. 第三者', '3. Third parties'),
  t('本サービスは Cloudflare（基盤・記録・メールの転送）・Stripe（決済）・GitHub（ログイン）と、サポート用のメールボックスを提供するメールの事業者を利用しています。当社は、法令に基づく場合を除き、お客様の情報をこれら以外の第三者に提供しません。このサイト（nyan-remote.app）は、訪問の数とページの速さを知るために Cloudflare, Inc. の Cloudflare Web Analytics を使っています。お使いのブラウザは、見たページのアドレス・参照元のページ・そのページの表示ごとの無作為な ID・表示と操作の速さの計測値（Core Web Vitals など。遅かった要素や読み込んだファイルのアドレスを含むことがあります）を Cloudflare に送ります。Cloudflare はクエリ文字列を記録しません。Cloudflare はブラウザと OS の種類と国も集計します。Cookie などブラウザへの保存は使いません。IP アドレスは通信の都合で Cloudflare に届きますが、Cloudflare は最寄りのデータセンターで捨て、解析のためには保存しません。当社が見るのは集計した数字だけで、Cloudflare が最長6か月保持します。アプリ（app.nyan-remote.app）とアカウントの画面では、解析のためのスクリプトを使っていません。広告のためのスクリプトはどこでも使っていません。', 'The Service uses Cloudflare (infrastructure, logs and email forwarding), Stripe (payments), GitHub (sign-in) and the email provider that hosts our support mailbox. Except as required by law, we do not share your information with other third parties. This website (nyan-remote.app) uses Cloudflare Web Analytics, from Cloudflare, Inc., to count visits and measure how fast pages load. Your browser sends Cloudflare the address of the page viewed, the referring page, a random ID for that page view and measurements of loading and responsiveness (such as Core Web Vitals, which can include the page element or file address involved); Cloudflare does not record the query string; it also counts the browser, operating system and country. It uses no cookies or other storage in your browser. Cloudflare receives your IP address as part of the request but discards it at its nearest data center and does not store it for analytics. We see only aggregated statistics, which Cloudflare keeps for up to six months. The app (app.nyan-remote.app) and the account pages use no analytics scripts. We use no advertising scripts anywhere.'))}
${s(t('4. 削除', '4. Deletion'),
  t('アカウントの画面でマシンを外すと、そのマシンのすべてのログイン（合言葉のハッシュを含む）が削除されます。<code>nyan logout</code> はそのログインを削除します。90日使われなかったマシンの情報も自動で削除します。relay の台数の記録は、マシンを外したときか、30日使われなかったときに消えます。スマホが無料で使ったマシンの記録は、30日使われなかったときに消えます。アカウント全体の削除はお問い合わせフォームからご依頼ください。アカウント・マシンと Stripe の顧客を削除します。relay の記録は上のとおり30日使われなければ消えます。決済の記録は、法令で求められる期間だけ Stripe と当社が保持します。', 'Removing a machine on the account page deletes all its sign-ins (including the credential hashes); <code>nyan logout</code> deletes that sign-in. Machines unused for 90 days are also deleted automatically. The relay’s machine count forgets a machine when you remove it or after 30 days unused, and its record of the machines a phone used for free forgets each machine after 30 days unused. To delete your whole account, ask through the contact form: we delete your account, its machines and your Stripe customer; the relay’s records are forgotten after 30 days unused, as above. Payment records are kept by Stripe and by us only for as long as the law requires.'))}
${s(t('5. お問い合わせ', '5. Contact'),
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
