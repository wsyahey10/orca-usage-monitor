// Synthetic UsageState builders for panel tests and `orca plugin check` scenarios. Invented values.
import type { ProviderId, ProviderState, QuotaSnapshot, QuotaWindow, UsageState } from './core/model'

const MIN = 60_000
const HOUR = 60 * MIN

function provider(id: ProviderId, now: number, snapshot: QuotaSnapshot | null,
  extra: Partial<ProviderState> = {}): ProviderState {
  return {
    provider: id, snapshot, analytics: null, freshness: snapshot?.observedAt == null ? 'unknown' : 'fresh',
    nextRefreshAt: now + 5 * MIN, refreshing: false,
    diagnostics: { lastAttemptAt: now - MIN, lastSuccessAt: snapshot?.status === 'ok' ? now - MIN : null,
      lastDurationMs: 420, lastReason: snapshot?.reason ?? null, consecutiveFailures: 0, cliVersion: null },
    ...extra
  }
}

function win(id: string, label: string, kind: QuotaWindow['kind'], usedPct: number | null,
  resetsAt: number | null, extra: Partial<QuotaWindow> = {}): QuotaWindow {
  return { id, label, kind, windowMinutes: kind === '5h' ? 300 : kind === 'weekly' ? 10080 : null,
    usedPct, resetsAt, ...extra }
}

export function claudeUnavailable(now: number): ProviderState {
  return provider('claude', now, { provider: 'claude', status: 'unavailable', windows: [], plan: null,
    source: 'claude-statusline', confidence: null, observedAt: null, fetchedAt: now,
    reason: 'claude_relay_not_configured' })
}

export function codexLive(now: number, used5h = 18, usedWeek = 16): ProviderState {
  const state = provider('codex', now, { provider: 'codex', status: 'ok', plan: 'plus',
    source: 'codex-app-server', confidence: 'official-experimental', observedAt: now - MIN, fetchedAt: now - MIN,
    windows: [win('primary', '5-hour', '5h', used5h, now + 2 * HOUR + 14 * MIN),
      win('secondary', 'Weekly', 'weekly', usedWeek, now + 5 * 24 * HOUR)] })
  state.diagnostics.cliVersion = '0.174.0'
  return state
}

export function antigravityLive(now: number, usedGemini5h = 16.2): ProviderState {
  const g = 'Gemini Models'
  const t = 'Claude and GPT models'
  return provider('antigravity', now, { provider: 'antigravity', status: 'ok', plan: null,
    source: 'agy-usage-cli', confidence: 'official', observedAt: now - MIN, fetchedAt: now - MIN,
    windows: [
      win('gemini-weekly', g + ' · Weekly', 'weekly', 8, now + 5 * 24 * HOUR, { group: g }),
      win('gemini-5h', g + ' · 5-hour', '5h', usedGemini5h, now + 3 * HOUR, { group: g }),
      win('3p-weekly', t + ' · Weekly', 'weekly', 0, null, { group: t, idle: true }),
      win('3p-5h', t + ' · 5-hour', '5h', 0, null, { group: t, idle: true })
    ] }, { diagnostics: { lastAttemptAt: now - MIN, lastSuccessAt: now - MIN, lastDurationMs: 2600,
    lastReason: null, consecutiveFailures: 0, cliVersion: null } })
}

export function liveState(now: number): UsageState {
  return { generatedAt: now, providers: [claudeUnavailable(now), codexLive(now), antigravityLive(now)] }
}

/** Codex read failed twice: the last good snapshot is shown, aged into stale. */
export function staleState(now: number): UsageState {
  const codex = codexLive(now)
  codex.snapshot = { ...codex.snapshot!, observedAt: now - 25 * MIN }
  codex.freshness = 'stale'
  codex.diagnostics = { ...codex.diagnostics, lastSuccessAt: now - 25 * MIN, consecutiveFailures: 2, lastReason: 'timeout' }
  return { generatedAt: now, providers: [claudeUnavailable(now), codex, antigravityLive(now, 83)] }
}

/** Low quota, a Codex fallback snapshot and an Antigravity error. */
export function warningState(now: number): UsageState {
  const codex = codexLive(now, 97, 81)
  codex.snapshot = { ...codex.snapshot!, source: 'codex-session-file', confidence: 'fallback-snapshot',
    observedAt: now - 4 * MIN, reason: 'method_unavailable',
    note: 'Codex app-server does not expose the rate limits method.' }
  const agy = provider('antigravity', now, { provider: 'antigravity', status: 'error', windows: [], plan: null,
    source: 'agy-usage-cli', confidence: null, observedAt: null, fetchedAt: now, reason: 'timeout' },
  { diagnostics: { lastAttemptAt: now, lastSuccessAt: null, lastDurationMs: 10_000, lastReason: 'timeout',
    consecutiveFailures: 1, cliVersion: null } })
  return { generatedAt: now, providers: [claudeUnavailable(now), codex, agy] }
}

/** Only Antigravity has data: Claude has no supported source and Codex is not installed. */
export function unavailableState(now: number): UsageState {
  const codex = provider('codex', now, { provider: 'codex', status: 'unavailable', windows: [], plan: null,
    source: 'codex-session-file', confidence: null, observedAt: null, fetchedAt: now, reason: 'not_installed' })
  return { generatedAt: now, providers: [claudeUnavailable(now), codex, antigravityLive(now)] }
}

/** Worker just started: nothing cached yet, first checks in flight. */
export function loadingState(now: number): UsageState {
  const blank = (id: ProviderId) => provider(id, now, null, { refreshing: true,
    diagnostics: { lastAttemptAt: null, lastSuccessAt: null, lastDurationMs: null, lastReason: null,
      consecutiveFailures: 0, cliVersion: null } })
  return { generatedAt: now, providers: [blank('claude'), blank('codex'), blank('antigravity')] }
}
