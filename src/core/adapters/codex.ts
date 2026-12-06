import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { findCodex } from '../binaries'
import { runFile, runJsonRpc, type Exec, type JsonRpc } from '../exec'
import type { QuotaSnapshot, QuotaWindow, ReasonCode, SessionAnalytics } from '../model'
import { codexFallbackReason, describeWindow, execReason, missing, number, pct, record, seconds,
  type ProviderAdapter } from './types'

const appServer = 'codex-app-server'
const sessionFile = 'codex-session-file'
const tailBytes = 512 * 1024
/** Plan names are short snake_case enums (PlanType); anything else is dropped rather than shown. */
const planPattern = /^[a-z][a-z0-9_]{0,39}$/

function parseLimits(value: unknown, session: boolean) {
  const limits = record(value)
  if (!limits) return null
  const windows: QuotaWindow[] = []
  for (const id of ['primary', 'secondary']) {
    if (limits[id] == null) continue
    const limit = record(limits[id])
    const used = number(limit?.[session ? 'used_percent' : 'usedPercent'])
    if (used === null) return null
    const windowMinutes = number(limit?.[session ? 'window_minutes' : 'windowDurationMins'])
    windows.push({ id, ...describeWindow(windowMinutes), windowMinutes, usedPct: pct(used),
      resetsAt: seconds(limit?.[session ? 'resets_at' : 'resetsAt']) })
  }
  if (!windows.length) return null
  const plan = limits[session ? 'plan_type' : 'planType']
  return { windows, plan: typeof plan === 'string' && planPattern.test(plan) ? plan : null }
}

export function parseCodexRateLimits(result: unknown, now: number): QuotaSnapshot {
  const root = record(result)
  const limits = parseLimits(record(root?.rateLimitsByLimitId)?.codex ?? root?.rateLimits, false)
  if (!limits) return missing('codex', appServer, now, 'parse_failed')
  return { ...limits, provider: 'codex', source: appServer, confidence: 'official-experimental',
    status: 'ok', observedAt: now, fetchedAt: now }
}

export function parseCodexSessionTail(text: string): {
  snapshot: QuotaSnapshot; analytics: SessionAnalytics | null
} | null {
  const lines = text.split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    let line
    try { line = record(JSON.parse(lines[index])) } catch { continue }
    const payload = record(line?.payload)
    if (line?.type !== 'event_msg' || payload?.type !== 'token_count' || !record(payload.rate_limits)) continue
    const limits = parseLimits(payload.rate_limits, true)
    const timestamp = line.timestamp
    const observedAt = typeof timestamp === 'string' ? number(Date.parse(timestamp)) : null
    if (!limits || observedAt === null) return null
    const tokens = record(record(payload.info)?.total_token_usage)
    return {
      snapshot: { ...limits, provider: 'codex', status: 'ok', source: sessionFile,
        confidence: 'fallback-snapshot', observedAt, fetchedAt: observedAt },
      analytics: tokens ? {
        provider: 'codex', source: sessionFile, observedAt,
        inputTokens: number(tokens.input_tokens) ?? 0,
        cachedInputTokens: number(tokens.cached_input_tokens) ?? 0,
        outputTokens: number(tokens.output_tokens) ?? 0,
        reasoningTokens: number(tokens.reasoning_output_tokens) ?? 0,
        totalTokens: number(tokens.total_tokens) ?? 0
      } : null
    }
  }
  return null
}

async function readNewestTail(directory: string, signal?: AbortSignal): Promise<string> {
  const directories = [directory]
  let newest: { path: string; modified: number } | undefined
  while (directories.length) {
    signal?.throwIfAborted()
    const parent = directories.pop()!
    const entries = await readdir(parent, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const path = join(parent, entry.name)
      if (entry.isDirectory()) directories.push(path)
      if (!entry.isFile() || !/^rollout-.*\.jsonl$/.test(entry.name)) continue
      const metadata = await stat(path).catch(() => null)
      if (metadata && (!newest || metadata.mtimeMs > newest.modified ||
          (metadata.mtimeMs === newest.modified && path > newest.path))) {
        newest = { path, modified: metadata.mtimeMs }
      }
    }
  }
  if (!newest) return ''
  signal?.throwIfAborted()
  const file = await open(newest.path, 'r')
  try {
    const { size } = await file.stat()
    const start = Math.max(0, size - tailBytes)
    const buffer = Buffer.alloc(size - start)
    let filled = 0
    while (filled < buffer.length) {
      signal?.throwIfAborted()
      const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, start + filled)
      if (!bytesRead) break
      filled += bytesRead
    }
    const text = buffer.toString('utf8', 0, filled)
    // A truncated first record will be rejected by the parser. Keep a complete boundary record.
    return text
  } finally {
    await file.close()
  }
}

function supportsAppServer(version: string | null) {
  if (!version) return false
  const [major, minor] = version.split('.').map(Number)
  return major > 0 || minor >= 174
}

export function createCodexAdapter(deps: {
  exec?: Exec; rpc?: JsonRpc; findBinary?: typeof findCodex
  readTail?: typeof readNewestTail; env?: NodeJS.ProcessEnv; home?: () => string
  pluginVersion?: string
} = {}): ProviderAdapter {
  const exec = deps.exec ?? runFile
  const rpc = deps.rpc ?? runJsonRpc
  const env = deps.env ?? process.env
  let versionCheck: Promise<string | null> | undefined
  return {
    id: 'codex', intervalMs: 300_000,
    async fetch({ now, signal }) {
      const file = (deps.findBinary ?? findCodex)(env)
      let reason: ReasonCode = file ? 'unsupported_version' : 'not_installed'
      let cliVersion: string | null = null
      if (file) {
        versionCheck ??= exec(file, ['--version'], { timeoutMs: 8_000, maxBytes: 4096, signal })
          .then((result) => result.ok ? /^codex-cli (\d+\.\d+\.\d+)(?:[-+][\w.+-]+)?$/.exec(result.stdout.trim())?.[1] ?? null : null)
          .catch(() => null)
        cliVersion = await versionCheck
        // Cache only a successful read, so a transient timeout is retried on the next refresh.
        if (cliVersion === null) versionCheck = undefined
        if (supportsAppServer(cliVersion)) {
          try {
            const answer = await rpc(file, ['app-server'], [
              { id: 1, method: 'initialize', params: {
                clientInfo: { name: 'orca_usage_monitor', title: null, version: deps.pluginVersion ?? '0.1.0' },
                capabilities: { experimentalApi: false, requestAttestation: false }
              } },
              { method: 'initialized' },
              { id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } }
            ], { timeoutMs: 12_000, maxBytes: 256 * 1024, signal })
            if (answer.ok) {
              const snapshot = parseCodexRateLimits(answer.result, now())
              if (snapshot.status === 'ok') return { snapshot, cliVersion }
              reason = snapshot.reason ?? 'parse_failed'
            } else {
              reason = answer.error === 'method_unavailable' || answer.error === 'parse_failed'
                ? answer.error : execReason(answer.error)
            }
          } catch {
            reason = 'spawn_failed'
          }
        }
      }
      const note = codexFallbackReason(reason)?.note ?? 'Codex app-server could not be read.'
      const directory = join(env.CODEX_HOME || join((deps.home ?? homedir)(), '.codex'), 'sessions')
      const text = await (deps.readTail ?? readNewestTail)(directory, signal).catch(() => '')
      const fallback = parseCodexSessionTail(text)
      if (fallback) {
        return { snapshot: { ...fallback.snapshot, fetchedAt: now(), reason, note },
          analytics: fallback.analytics, cliVersion }
      }
      const status = reason === 'not_installed' || reason === 'unsupported_version' ? 'unavailable' : 'error'
      return { snapshot: { ...missing('codex', sessionFile, now(), reason, status), note }, cliVersion }
    }
  }
}
