import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { QuotaSnapshot, QuotaWindow } from '../model'
import { describeWindow, missing, number, pct, record, seconds, type ProviderAdapter } from './types'

const source = 'claude-statusline'

export function parseClaudeRateLimits(rateLimits: unknown, observedAt: number): QuotaSnapshot {
  const root = record(rateLimits)
  if (!root) return missing('claude', source, observedAt, 'parse_failed')
  const windows: QuotaWindow[] = []
  for (const [id, windowMinutes] of [['five_hour', 300], ['seven_day', 10080]] as const) {
    const window = record(root[id])
    if (!window) continue
    const used = number(window.used_percentage)
    windows.push({ id, ...describeWindow(windowMinutes), windowMinutes,
      usedPct: used === null ? null : pct(used), resetsAt: seconds(window.resets_at) })
  }
  return { provider: 'claude', source, status: 'ok', confidence: 'official', windows,
    plan: null, observedAt, fetchedAt: observedAt }
}

export function createClaudeAdapter(deps: {
  read?: (file: string, signal?: AbortSignal) => Promise<string>
  env?: NodeJS.ProcessEnv
  home?: () => string
  platform?: NodeJS.Platform
} = {}): ProviderAdapter {
  const read = deps.read ?? ((file, signal) => readFile(file, { encoding: 'utf8', signal }))
  const unconfigured = (now: number) => missing('claude', source, now, 'claude_relay_not_configured', 'unavailable')
  return {
    id: 'claude', intervalMs: 300_000,
    async fetch({ now, signal }) {
      const root = (deps.platform ?? process.platform) === 'win32'
        ? (deps.env ?? process.env).LOCALAPPDATA
        : join((deps.home ?? homedir)(), '.local', 'state')
      if (!root) return { snapshot: unconfigured(now()) }
      try {
        const relay = record(JSON.parse(await read(join(root, 'orca-usage-monitor', 'claude-rate-limits.json'), signal)))
        const observedAt = number(relay?.observedAt)
        if (relay?.v === 1 && observedAt !== null) {
          return { snapshot: { ...parseClaudeRateLimits(relay.rate_limits, observedAt), fetchedAt: now() } }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { snapshot: unconfigured(now()) }
      }
      return { snapshot: missing('claude', source, now(), 'parse_failed') }
    }
  }
}
