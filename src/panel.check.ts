import { defineCheck } from 'orca/testing'
import type {} from './protocol'
import type { Freshness, QuotaSnapshot, UsageState } from './core/model'

const now = Date.now()

export function scenario(freshness: Freshness): UsageState {
  const snapshot: QuotaSnapshot = freshness === 'unknown'
    ? { provider: 'claude', status: 'unavailable', source: 'claude-statusline',
      confidence: null, observedAt: null, fetchedAt: now, plan: null, windows: [],
      reason: 'claude_relay_not_configured' }
    : { provider: 'claude', status: 'ok', source: 'claude-statusline', confidence: 'official',
      observedAt: freshness === 'fresh' ? now : now - 300_000, fetchedAt: now, plan: null,
      windows: [{ id: 'five_hour', label: '5-hour', kind: '5h', windowMinutes: 300,
        usedPct: 42, resetsAt: now + 300_000 }] }
  return { generatedAt: now, providers: [{
    provider: 'claude', freshness, snapshot, analytics: null, nextRefreshAt: now + 60_000,
    refreshing: false, diagnostics: { lastAttemptAt: null, lastSuccessAt: null,
      lastDurationMs: null, lastReason: null, consecutiveFailures: 0, cliVersion: null }
  }] }
}

export default defineCheck({
  fresh: { requests: { 'usage.state': scenario('fresh') } },
  stale: { requests: { 'usage.state': scenario('stale') } },
  unavailable: { requests: { 'usage.state': scenario('unknown') } }
})
