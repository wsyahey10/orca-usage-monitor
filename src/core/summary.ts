// Pure presentation logic shared by the panel and the status bar. No Node imports: the panel
// loads this file too. Everything is derived from what the provider reported; nothing is guessed.
import type { Freshness, ProviderId, ProviderState, QuotaSnapshot, QuotaWindow, UsageState } from './model'

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

/** Short names for the status bar, where space is scarce. */
export const PROVIDER_SHORT: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

export type QuotaTone = 'neutral' | 'warning' | 'danger'

/** Remaining quota is low at or below these percentages. */
export const WARNING_AT = 20
export const DANGER_AT = 5

/** What is left of a window, 0–100. null when unknown or expired. Idle windows are fully available. */
export function remainingPct(window: QuotaWindow): number | null {
  if (window.expired) return null
  if (window.idle) return 100
  if (window.usedPct === null) return null
  return Math.round((100 - window.usedPct) * 10) / 10
}

export function toneFor(remaining: number | null): QuotaTone {
  if (remaining === null) return 'neutral'
  if (remaining <= DANGER_AT) return 'danger'
  if (remaining <= WARNING_AT) return 'warning'
  return 'neutral'
}

/** Formats a percentage without false precision: 84.2 → "84%", 0.4 → "<1%". */
export function formatPct(value: number): string {
  if (value > 0 && value < 1) return '<1%'
  return Math.floor(value) + '%'
}

/**
 * The window that limits the provider most right now: the lowest known remaining quota among
 * windows that are in use. A never-used bucket (e.g. Antigravity's Claude/GPT group when you only
 * use Gemini) is chosen only when no window is in use, so it can never stand in for the quota
 * you are actually spending.
 */
export function headline(snapshot: QuotaSnapshot | null): { window: QuotaWindow; remaining: number } | null {
  if (!snapshot || snapshot.status !== 'ok') return null
  let best: { window: QuotaWindow; remaining: number } | null = null
  let idle: { window: QuotaWindow; remaining: number } | null = null
  for (const window of snapshot.windows) {
    const remaining = remainingPct(window)
    if (remaining === null) continue
    if (window.idle) { idle ??= { window, remaining }; continue }
    if (!best || remaining < best.remaining) best = { window, remaining }
  }
  return best ?? idle
}

/** Windows grouped by model group, in provider order. Providers without groups give one group. */
export function groupWindows(windows: readonly QuotaWindow[]): { group: string | null; windows: QuotaWindow[] }[] {
  const groups: { group: string | null; windows: QuotaWindow[] }[] = []
  for (const window of windows) {
    const key = window.group ?? null
    let entry = groups.find((item) => item.group === key)
    if (!entry) groups.push(entry = { group: key, windows: [] })
    entry.windows.push(window)
  }
  return groups
}

/** The label for a window inside its group: "Gemini Models · 5-hour" → "5-hour". */
export function windowLabel(window: QuotaWindow): string {
  return window.group && window.label.startsWith(window.group + ' · ')
    ? window.label.slice(window.group.length + 3)
    : window.label
}

export type ProviderCondition = 'loading' | 'live' | 'cached' | 'stale' | 'fallback' | 'unavailable' | 'error'

/** One word for the state of a provider's data, for badges and the status bar tooltip. */
export function conditionOf(state: ProviderState): ProviderCondition {
  const { snapshot, freshness, diagnostics } = state
  if (!snapshot) return diagnostics.lastAttemptAt === null || state.refreshing ? 'loading' : 'error'
  if (snapshot.status === 'unavailable') return 'unavailable'
  if (snapshot.status === 'error') return 'error'
  if (freshness === 'stale') return 'stale'
  if (snapshot.confidence === 'fallback-snapshot') return 'fallback'
  if (diagnostics.lastSuccessAt === null || diagnostics.consecutiveFailures > 0) return 'cached'
  return 'live'
}

export const CONDITION_LABEL: Record<ProviderCondition, string> = {
  loading: 'Loading',
  live: 'Live',
  cached: 'Cached',
  stale: 'Stale',
  fallback: 'Last known',
  unavailable: 'Unavailable',
  error: 'Error'
}

export interface StatusBarModel {
  text: string
  tone: 'neutral' | 'warning' | 'danger'
  tooltip: string
  icon: 'gauge' | 'warning'
}

function ageText(observedAt: number | null, now: number): string {
  if (observedAt === null) return ''
  const minutes = Math.max(0, Math.round((now - observedAt) / 60_000))
  return minutes < 1 ? 'just now' : minutes < 60 ? minutes + ' min ago' : Math.round(minutes / 60) + ' h ago'
}

/**
 * One compact status-bar item: providers with a known value, lowest remaining quota each.
 * A stale value is marked with "~". Unavailable providers stay out of the text and are listed in
 * the tooltip.
 */
export function statusBarModel(state: UsageState | null): StatusBarModel {
  if (!state) return { text: 'Usage', tone: 'neutral', tooltip: 'Usage Monitor: loading', icon: 'gauge' }
  const parts: string[] = []
  const lines: string[] = []
  let worst: number | null = null
  let anyStale = false
  for (const provider of state.providers) {
    const name = PROVIDER_NAMES[provider.provider]
    const top = headline(provider.snapshot)
    const condition = conditionOf(provider)
    if (!top) {
      lines.push(name + ': ' + CONDITION_LABEL[condition].toLowerCase())
      continue
    }
    const stale = provider.freshness === 'stale' || condition === 'fallback'
    anyStale ||= stale
    parts.push(PROVIDER_SHORT[provider.provider] + ' ' + (stale ? '~' : '') + formatPct(top.remaining))
    worst = worst === null ? top.remaining : Math.min(worst, top.remaining)
    const age = ageText(provider.snapshot?.observedAt ?? null, state.generatedAt)
    lines.push(name + ': ' + formatPct(top.remaining) + ' left (' + top.window.label +
      (top.window.idle ? ', not started' : '') + ')' +
      (stale ? ', stale, updated ' + age : age ? ', updated ' + age : ''))
  }
  if (anyStale) lines.push('~ means the value is stale.')
  const tone = toneFor(worst)
  return {
    text: parts.length ? parts.join(' · ') : 'Usage —',
    tone,
    tooltip: lines.join('\n'),
    icon: tone === 'neutral' ? 'gauge' : 'warning'
  }
}

export function freshnessLabel(freshness: Freshness): string {
  return freshness === 'fresh' ? 'Fresh' : freshness === 'stale' ? 'Stale' : 'Unknown'
}
