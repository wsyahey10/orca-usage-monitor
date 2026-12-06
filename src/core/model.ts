// Normalized usage data model. Two deliberately separate families:
//  - Subscription QUOTA: what the provider says is left of a real limit window.
//  - Session ANALYTICS: token counts observed locally. Never used to estimate quota.
// All timestamps are epoch milliseconds. Nothing here may hold credentials, account ids,
// emails, balances or raw provider output.

export type ProviderId = 'claude' | 'codex' | 'antigravity'

export const PROVIDERS: readonly ProviderId[] = ['claude', 'codex', 'antigravity']

/** Where a value came from. */
export type SourceKind =
  | 'agy-usage-cli' // `agy usage --json` (official)
  | 'codex-app-server' // `codex app-server` account/rateLimits/read (official, experimental API)
  | 'codex-session-file' // last rate_limits snapshot in ~/.codex/sessions (fallback, may be old)
  | 'claude-statusline' // official status-line rate_limits, via an opt-in relay (not available yet)
  | 'none'

/** How much to trust a value, independent of its age. */
export type Confidence = 'official' | 'official-experimental' | 'fallback-snapshot'

export type WindowKind = '5h' | 'weekly' | 'other'

export interface QuotaWindow {
  /** Stable id within the provider, e.g. 'gemini-5h', 'primary', 'five_hour'. */
  id: string
  /** Human label, e.g. 'Gemini · 5-hour'. */
  label: string
  /** Model group sharing this limit, when the provider has several (Antigravity: 'Gemini Models'). */
  group?: string
  kind: WindowKind
  /** Window length in minutes when the provider reports it. */
  windowMinutes: number | null
  /** 0–100, clamped. null when unknown or expired. */
  usedPct: number | null
  /** When the window resets. null when not started (unused) or unknown. */
  resetsAt: number | null
  /** True when the provider reports the window as never used (e.g. agy's epoch reset time). */
  idle?: boolean
  /** True when resetsAt has passed: usedPct is withheld because it no longer applies. */
  expired?: boolean
}

export type SnapshotStatus = 'ok' | 'unavailable' | 'error'

/** Machine-readable reason codes. Never contain process output or secrets. */
export type ReasonCode =
  | 'not_installed'
  | 'timeout'
  | 'exit_nonzero'
  | 'output_too_large'
  | 'spawn_failed'
  | 'parse_failed'
  | 'unsupported_version'
  | 'method_unavailable'
  | 'not_signed_in'
  | 'no_snapshot'
  | 'claude_relay_not_configured'

export interface QuotaSnapshot {
  provider: ProviderId
  status: SnapshotStatus
  windows: QuotaWindow[]
  /** Subscription plan name when reported (e.g. 'plus'). */
  plan: string | null
  source: SourceKind
  confidence: Confidence | null
  /** When the data was true at the provider (fallback snapshots can be much older than fetchedAt). */
  observedAt: number | null
  /** When this plugin produced the snapshot. */
  fetchedAt: number
  reason?: ReasonCode
  /** Short fixed note for display (no provider output), e.g. 'Experimental Codex API'. */
  note?: string
}

/** Locally observed token usage. Not a quota. */
export interface SessionAnalytics {
  provider: ProviderId
  source: SourceKind
  observedAt: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
}

/** Freshness of a snapshot as shown to people and (later) to routing. */
export type Freshness = 'fresh' | 'stale' | 'unknown'

/** What the worker hands to panels: snapshot plus scheduling/diagnostic state. */
export interface ProviderState {
  provider: ProviderId
  snapshot: QuotaSnapshot | null
  analytics: SessionAnalytics | null
  freshness: Freshness
  /** When the engine next plans to refresh this provider. */
  nextRefreshAt: number | null
  refreshing: boolean
  diagnostics: ProviderDiagnostics
}

/** Minimal, non-sensitive diagnostics. */
export interface ProviderDiagnostics {
  lastAttemptAt: number | null
  lastSuccessAt: number | null
  lastDurationMs: number | null
  lastReason: ReasonCode | null
  consecutiveFailures: number
  /** CLI version string when known, e.g. '0.174.0'. */
  cliVersion: string | null
}

export interface UsageState {
  generatedAt: number
  providers: ProviderState[]
}
