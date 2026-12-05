import type { ExecResult } from '../exec'
import type { ProviderId, QuotaSnapshot, ReasonCode, SessionAnalytics, WindowKind } from '../model'

export interface AdapterContext {
  now(): number
  signal?: AbortSignal
}

export interface ProviderAdapter {
  id: ProviderId
  intervalMs: number
  fetch(ctx: AdapterContext): Promise<{
    snapshot: QuotaSnapshot
    analytics?: SessionAnalytics | null
    cliVersion?: string | null
  }>
}

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null
}

export function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function seconds(value: unknown): number | null {
  const epoch = number(value)
  return epoch === null || epoch < 0 ? null : number(epoch * 1000)
}

export function pct(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10
}

export function describeWindow(minutes: number | null): { kind: WindowKind; label: string } {
  if (minutes === 300) return { kind: '5h', label: '5-hour' }
  if (minutes === 10080) return { kind: 'weekly', label: 'Weekly' }
  return { kind: 'other', label: minutes === null ? 'Limit' : minutes + '-minute' }
}

export function missing(
  provider: ProviderId,
  source: QuotaSnapshot['source'],
  fetchedAt: number,
  reason: ReasonCode,
  status: 'error' | 'unavailable' = 'error'
): QuotaSnapshot {
  return { provider, source, status, windows: [], plan: null, confidence: null,
    fetchedAt, observedAt: null, reason }
}

export function execReason(error: ExecResult['error']): ReasonCode {
  return error === 'not_found' ? 'not_installed' : error ?? 'spawn_failed'
}

const codexFallbackNotes: Partial<Record<ReasonCode, string>> = {
  unsupported_version: 'Codex app-server requires a recognized CLI version of at least 0.174.0.',
  method_unavailable: 'Codex app-server does not expose the rate limits method.',
  parse_failed: 'Codex app-server returned an invalid rate limits response.',
  timeout: 'Codex app-server timed out.',
  not_installed: 'Codex CLI was not found.',
  spawn_failed: 'Codex app-server could not start.',
  exit_nonzero: 'Codex app-server exited before returning rate limits.',
  output_too_large: 'Codex app-server exceeded its output limit.'
}

export function codexFallbackReason(value: unknown): { reason: ReasonCode; note: string } | undefined {
  if (typeof value !== 'string' || !Object.hasOwn(codexFallbackNotes, value)) return
  const reason = value as ReasonCode
  return { reason, note: codexFallbackNotes[reason]! }
}
