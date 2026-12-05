import type { Freshness, QuotaSnapshot } from './model'

export function freshnessOf(snapshot: QuotaSnapshot | null, intervalMs: number, now: number): Freshness {
  if (snapshot?.observedAt == null) return 'unknown'
  return now - snapshot.observedAt <= 2 * intervalMs ? 'fresh' : 'stale'
}

export function applyExpiry(snapshot: QuotaSnapshot, now: number): QuotaSnapshot {
  return { ...snapshot, windows: snapshot.windows.map((window) =>
    window.resetsAt !== null && window.resetsAt <= now
      ? { ...window, usedPct: null, expired: true } : { ...window }) }
}
