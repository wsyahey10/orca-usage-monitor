import { findAgy } from '../binaries'
import { runFile, type Exec } from '../exec'
import type { QuotaSnapshot, QuotaWindow } from '../model'
import { describeWindow, execReason, missing, number, pct, record, type ProviderAdapter } from './types'

const source = 'agy-usage-cli'

export function parseAgyUsage(json: unknown, now: number): QuotaSnapshot {
  if (typeof json === 'string') {
    try { json = JSON.parse(json) } catch { return missing('antigravity', source, now, 'parse_failed') }
  }
  const root = record(json)
  const groups = record(record(root?.command)?.data)?.groups
  if (root?.status !== 'SUCCESS' || !Array.isArray(groups)) {
    return missing('antigravity', source, now, 'parse_failed')
  }
  const windows: QuotaWindow[] = []
  for (const item of groups) {
    const group = record(item)
    if (typeof group?.name !== 'string' || !Array.isArray(group.buckets)) continue
    for (const entry of group.buckets) {
      const bucket = record(entry)
      if (typeof bucket?.id !== 'string') continue
      const minutes = bucket.window === '5h' ? 300 : bucket.window === 'weekly' ? 10080 : null
      const { kind, label } = describeWindow(minutes)
      const remaining = number(bucket.remaining_fraction)
      const reset = typeof bucket.reset_time === 'string' ? number(Date.parse(bucket.reset_time)) : null
      windows.push({ id: bucket.id, label: group.name + ' · ' + label, group: group.name, kind,
        windowMinutes: minutes, usedPct: remaining === null ? null : pct((1 - remaining) * 100),
        resetsAt: reset === 0 ? null : reset, ...(reset === 0 ? { idle: true } : {}) })
    }
  }
  return { provider: 'antigravity', status: 'ok', source, confidence: 'official',
    windows, plan: null, observedAt: now, fetchedAt: now }
}

export function createAntigravityAdapter(deps: {
  exec?: Exec; findBinary?: typeof findAgy; env?: NodeJS.ProcessEnv
} = {}): ProviderAdapter {
  const exec = deps.exec ?? runFile
  return {
    id: 'antigravity', intervalMs: 300_000,
    async fetch({ now, signal }) {
      const file = (deps.findBinary ?? findAgy)(deps.env)
      if (!file) return { snapshot: missing('antigravity', source, now(), 'not_installed', 'unavailable') }
      const result = await exec(file, ['usage', '--json'], { timeoutMs: 10_000, maxBytes: 256 * 1024, signal })
      return { snapshot: result.ok ? parseAgyUsage(result.stdout, now())
        : missing('antigravity', source, now(), execReason(result.error)) }
    }
  }
}
