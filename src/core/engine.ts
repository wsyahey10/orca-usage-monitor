import { codexFallbackReason, number, record, type ProviderAdapter } from './adapters/types'
import { applyExpiry, freshnessOf } from './freshness'
import type { ProviderId, ProviderState, QuotaSnapshot, QuotaWindow, ReasonCode, UsageState } from './model'

const cacheKey = 'cache.v1'
const manualInterval = 30_000

function cachedWindow(value: unknown): QuotaWindow | null {
  const window = record(value)
  if (!window) return null
  const { id, label, group, kind, windowMinutes, usedPct, resetsAt, idle } = window
  if (typeof id !== 'string' || typeof label !== 'string' ||
      (kind !== '5h' && kind !== 'weekly' && kind !== 'other') ||
      (windowMinutes !== null && (typeof windowMinutes !== 'number' || number(windowMinutes) === null)) ||
      (usedPct !== null && (typeof usedPct !== 'number' || number(usedPct) === null || usedPct < 0 || usedPct > 100)) ||
      (resetsAt !== null && (typeof resetsAt !== 'number' || number(resetsAt) === null))) return null
  return { id, label, kind, windowMinutes, usedPct, resetsAt,
    ...(typeof group === 'string' ? { group } : {}), ...(idle === true ? { idle } : {}) }
}

function cachedSnapshot(value: unknown, provider: ProviderId): QuotaSnapshot | null {
  const item = record(value)
  if (!item || item.provider !== provider || item.status !== 'ok' || !Array.isArray(item.windows)) return null
  const { source, confidence, plan } = item
  const validOrigin =
    (provider === 'claude' && source === 'claude-statusline' && confidence === 'official') ||
    (provider === 'antigravity' && source === 'agy-usage-cli' && confidence === 'official') ||
    (provider === 'codex' && (
      (source === 'codex-app-server' && confidence === 'official-experimental') ||
      (source === 'codex-session-file' && confidence === 'fallback-snapshot')))
  const observedAt = number(item.observedAt)
  const fetchedAt = number(item.fetchedAt)
  const windows = item.windows.map(cachedWindow)
  if (!validOrigin || (plan !== null && typeof plan !== 'string') ||
      observedAt === null || fetchedAt === null || !windows.every((window) => window !== null)) return null
  const fallback = source === 'codex-session-file' ? codexFallbackReason(item.reason) : undefined
  return { provider, status: 'ok', source, confidence, plan, observedAt, fetchedAt, windows, ...fallback }
}

type Timer = ReturnType<typeof setTimeout>
interface EngineOptions {
  adapters: readonly ProviderAdapter[]
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
  now: () => number
  onChange: (value: UsageState) => void
  setTimer?: (callback: () => void, delayMs: number) => Timer
  clearTimer?: (handle: Timer) => void
}

interface Entry {
  adapter: ProviderAdapter
  value: ProviderState
  lastGood: QuotaSnapshot | null
  lastManualAt: number
  pending?: Promise<void>
}

export function createUsageEngine({ adapters, storage, now, onChange,
  setTimer = setTimeout, clearTimer = clearTimeout }: EngineOptions) {
  const entries: Entry[] = adapters.map((adapter) => ({
    adapter, lastGood: null, lastManualAt: -Infinity,
    value: {
      provider: adapter.id, snapshot: null, analytics: null, freshness: 'unknown',
      nextRefreshAt: null, refreshing: false, diagnostics: {
        lastAttemptAt: null, lastSuccessAt: null, lastDurationMs: null,
        lastReason: null, consecutiveFailures: 0, cliVersion: null
      }
    }
  }))
  let controller: AbortController | undefined
  let ready: Promise<void> = Promise.resolve()
  let timer: Timer | undefined
  let writes = Promise.resolve()

  function state(): UsageState {
    const generatedAt = now()
    return {
      generatedAt,
      providers: entries.map(({ adapter, value }) => ({
        ...value,
        snapshot: value.snapshot && applyExpiry(value.snapshot, generatedAt),
        analytics: value.analytics && { ...value.analytics },
        diagnostics: { ...value.diagnostics },
        freshness: freshnessOf(value.snapshot, adapter.intervalMs, generatedAt)
      }))
    }
  }

  function schedule() {
    if (timer !== undefined) clearTimer(timer)
    timer = undefined
    if (!controller) return
    const earliest = Math.min(...entries.map(({ value, pending }) =>
      pending ? Infinity : value.nextRefreshAt ?? Infinity))
    if (earliest !== Infinity) timer = setTimer(() => {
      timer = undefined
      void refreshDue()
    }, Math.max(0, earliest - now()))
  }

  function persist() {
    const cache = Object.fromEntries(entries.filter((entry) => entry.lastGood).map((entry) =>
      [entry.adapter.id, entry.lastGood]))
    writes = writes.then(() => storage.set(cacheKey, cache)).catch(() => {})
    return writes
  }

  function start(): Promise<void> {
    if (controller) return ready
    const signal = (controller = new AbortController()).signal
    ready = (async () => {
      await writes
      const cache = record(await storage.get(cacheKey).catch(() => null))
      if (signal.aborted) return
      for (const entry of entries) {
        const snapshot = cachedSnapshot(cache?.[entry.adapter.id], entry.adapter.id)
        entry.lastGood = snapshot
        entry.value.snapshot = snapshot
        entry.value.analytics = null
        entry.value.nextRefreshAt = now()
      }
      onChange(state())
      schedule()
    })()
    return ready
  }

  function stop() {
    controller?.abort()
    controller = undefined
    if (timer !== undefined) clearTimer(timer)
    timer = undefined
    for (const entry of entries) {
      entry.value.nextRefreshAt = null
      entry.value.refreshing = false
    }
  }

  function fetch(entry: Entry, manual: boolean, signal: AbortSignal): Promise<void> | undefined {
    if (entry.pending) return entry.pending
    const started = now()
    if (manual && started - entry.lastManualAt < manualInterval) return
    if (manual) entry.lastManualAt = started
    const { adapter, value } = entry
    value.diagnostics.lastAttemptAt = started
    value.refreshing = true
    entry.pending = Promise.resolve().then(async () => {
      let result: Awaited<ReturnType<ProviderAdapter['fetch']>> | undefined
      try { result = await adapter.fetch({ now, signal }) } catch { /* reduced to a reason below */ }
      if (signal.aborted) return
      const finished = now()
      const { diagnostics } = value
      const snapshot = result?.snapshot
      diagnostics.lastDurationMs = Math.max(0, finished - started)
      diagnostics.lastReason = snapshot?.reason ??
        (snapshot ? (snapshot.status === 'error' ? 'parse_failed' : null) : 'spawn_failed')
      if (result?.cliVersion !== undefined) diagnostics.cliVersion = result.cliVersion

      let delay = adapter.intervalMs
      let save: Promise<void> | undefined
      if (!snapshot || snapshot.status === 'error') {
        diagnostics.consecutiveFailures++
        delay = Math.min(30 * 60_000, 5 * 60_000 * 2 ** (diagnostics.consecutiveFailures - 1))
        const reason: ReasonCode = diagnostics.lastReason ?? 'parse_failed'
        value.snapshot = entry.lastGood ?? snapshot ?? { provider: adapter.id, status: 'error',
          windows: [], plan: null, source: 'none', confidence: null, fetchedAt: finished,
          observedAt: null, reason }
      } else {
        diagnostics.consecutiveFailures = 0
        value.snapshot = snapshot
        value.analytics = result?.analytics ?? null
        if (snapshot.status === 'ok') {
          diagnostics.lastSuccessAt = finished
          entry.lastGood = snapshot
          save = persist()
        }
      }
      value.nextRefreshAt = finished + delay
      value.refreshing = false
      onChange(state())
      await save
    }).finally(() => {
      entry.pending = undefined
      schedule()
    })
    onChange(state())
    return entry.pending
  }

  async function refreshDue(): Promise<UsageState> {
    await ready
    const signal = controller?.signal
    if (signal && !signal.aborted) {
      const current = now()
      const work = entries.filter(({ value }) => value.nextRefreshAt !== null && value.nextRefreshAt <= current)
        .map((entry) => fetch(entry, false, signal))
      schedule()
      await Promise.all(work)
    }
    return state()
  }

  async function refresh(provider?: ProviderId, { manual }: { manual: boolean } = { manual: false }): Promise<UsageState> {
    await ready
    const signal = controller?.signal
    if (signal && !signal.aborted) {
      const work = entries.filter(({ adapter }) => provider === undefined || adapter.id === provider)
        .map((entry) => fetch(entry, manual, signal))
      schedule()
      await Promise.all(work)
    }
    return state()
  }

  async function refreshIfOlderThan(maxAgeMs: number): Promise<UsageState> {
    await ready
    const signal = controller?.signal
    if (signal && !signal.aborted) {
      const current = now()
      const work = entries.map((entry) => {
        if (entry.pending) return entry.pending
        const { diagnostics, nextRefreshAt } = entry.value
        if (diagnostics.consecutiveFailures > 0 && nextRefreshAt !== null && nextRefreshAt > current) return
        if (diagnostics.lastAttemptAt !== null && current - diagnostics.lastAttemptAt <= maxAgeMs) return
        return fetch(entry, false, signal)
      })
      schedule()
      await Promise.all(work)
    }
    return state()
  }

  return { start, stop, state, refreshDue, refresh, refreshIfOlderThan }
}
