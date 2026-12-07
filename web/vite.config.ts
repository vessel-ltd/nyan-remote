import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { VERSION_RE } from '../shared/release.ts'
import { defineConfig } from 'vite'

/**
 * ★★ Marker of the build being served (2026-09-16).
 *
 * ⚠️⚠️ Without this we lost half a day: **old JS was running only when launched offline**,
 *    but the screen didn't show it, so we suspected the implementation ("saving doesn't work") for several rounds.
 * ⇒ **Which build is running must always be readable from the screen.**
 * ⚠️ Not a secret (we also ship source maps / §14.4).
 */
/**
 * ★ The release number in the root package.json (2026-12-07 / `shared/release.ts`). Shown **before** the hash, never
 *   instead of it. undefined when missing or not `MAJOR.MINOR.PATCH`.
 */
function releaseNumber(): string | undefined {
  try {
    const v = (JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as { version?: unknown }).version
    return typeof v === 'string' && VERSION_RE.test(v) ? v : undefined
  } catch {
    return undefined
  }
}

function buildId(): string {
  const when = new Date().toISOString().slice(0, 16).replace('T', ' ')
  const num = releaseNumber()
  try {
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
    const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()
    // ★ The same words as `versionText` (`1.0.1 (caf0cb0)`), then when it was built
    const hash = `${sha}${dirty ? '+' : ''}`
    return `${num ? `${num} (${hash})` : hash} ${when}`
  } catch {
    return `${num ? `${num} ` : ''}${when}`
  }
}

/**
 * ★ Material for checking whether the screen is "older than the distribution origin" (2026-09-24 / `shared/release.ts`).
 *   ⚠️ Compares the **commit date** (not build time = the same commit is the same version whenever built).
 */
function buildInfo(): { commit: string; committedAt: string; version?: string } | null {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%h%n%cI'], { encoding: 'utf8' }).trim().split('\n')
    const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()
    const num = releaseNumber()
    return { commit: `${out[0]}${dirty ? '+' : ''}`, committedAt: out[1] ?? '', ...(num ? { version: num } : {}) }
  } catch {
    return null
  }
}

// Do not add @preact/preset-vite (no new dependencies / CLAUDE.md §2).
// Preact works with esbuild's JSX settings alone.
export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(buildId()), __BUILD_INFO__: JSON.stringify(buildInfo()) },
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // ★ Include source maps in production too.
    //   So users can verify that "the served JS matches the source" (§14.4).
    sourcemap: true,
    target: 'es2022',
  },
})
