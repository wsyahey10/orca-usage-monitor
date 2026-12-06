import { assert, test } from 'orca/testing'
import type { ProviderAdapter } from './adapters/types'
import { missing } from './adapters/types'
import { createUsageEngine } from './engine'
import { applyExpiry, freshnessOf } from './freshness'
import type { QuotaSnapshot } from './model'

function good(at: number): QuotaSnapshot {
  return { provider: 'claude', status: 'ok', source: 'claude-statusline',
    confidence: 'official', plan: null, observedAt: at, fetchedAt: at,
    windows: [{ id: 'five_hour', label: '5-hour', kind: '5h', windowMinutes: 300,
      usedPct: 25, resetsAt: at + 180_000 }] }
}

function harness(fetch: ProviderAdapter['fetch'], cache?: unknown, id: ProviderAdapter['id'] = 'claude',
  intervalMs = 60_000) {
  let now = 1000
  let storage = cache
  let timer: { run: () => void; delay: number } | undefined
  const engine = createUsageEngine({
    adapters: [{ id, intervalMs, fetch }],
    storage: { async get(key) { assert.equal(key, 'cache.v1'); return storage },
      async set(key, value) { assert.equal(key, 'cache.v1'); storage = value } },
    now: () => now, onChange: () => {},
    setTimer: (run, delay) => {
      timer = { run, delay }
      return 1 as unknown as ReturnType<typeof setTimeout>
    },
    clearTimer: () => { timer = undefined }
  })
  return { ...engine, advance: (ms: number) => { now += ms }, cache: () => storage,
    next: () => engine.state().providers[0], timer: () => timer }
}

test('freshness and expiry use inclusive boundaries without mutating the snapshot', () => {
  const snapshot = good(1000)
  assert.equal(freshnessOf(null, 60_000, 1000), 'unknown')
  assert.equal(freshnessOf(snapshot, 60_000, 121_000), 'fresh')
  assert.equal(freshnessOf(snapshot, 60_000, 121_001), 'stale')
  assert.equal(applyExpiry(snapshot, 180_999).windows[0].usedPct, 25)
  assert.equal(applyExpiry(snapshot, 181_000).windows[0].usedPct, null)
  assert.equal(applyExpiry(snapshot, 181_000).windows[0].expired, true)
  assert.equal(snapshot.windows[0].usedPct, 25)
})

test('engine loads valid cache, ignores malformed cache, and persists successes', async () => {
  const engine = harness(async ({ now }) => ({ snapshot: good(now()) }), { claude: good(1) })
  await engine.start()
  assert.equal(engine.next().snapshot?.observedAt, 1)
  assert.equal(engine.timer()?.delay, 0)
  engine.timer()?.run()
  await engine.refreshDue()
  assert.deepEqual(engine.cache(), { claude: good(1000) })
  assert.equal(engine.timer()?.delay, 60_000)
  engine.stop()
  assert.equal(engine.timer(), undefined)
  const bad = harness(async ({ now }) => ({ snapshot: good(now()) }),
    { claude: { ...good(1), windows: [{ usedPct: 200 }] } })
  await bad.start()
  assert.equal(bad.next().snapshot, null)
  bad.stop()
})

test('engine joins overlapping attempts and rate limits manual refresh for 30 seconds', async () => {
  let complete: (() => void) | undefined
  let calls = 0
  const engine = harness(async ({ now }) => {
    calls++
    if (calls === 1) await new Promise<void>((resolve) => { complete = resolve })
    return { snapshot: good(now()) }
  })
  await engine.start()
  const first = engine.refresh('claude', { manual: true })
  const joined = engine.refreshDue()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(calls, 1)
  complete?.()
  await Promise.all([first, joined])
  engine.advance(29_999)
  await engine.refresh('claude', { manual: true })
  assert.equal(calls, 1)
  engine.advance(1)
  await engine.refresh('claude', { manual: true })
  assert.equal(calls, 2)
  engine.stop()
})

test('engine doubles failure backoff to 30 minutes and retains last good quota', async () => {
  let calls = 0
  const engine = harness(async ({ now }) => {
    calls++
    if (calls === 2) throw new Error('synthetic failure')
    if (calls < 3 || calls === 7) return { snapshot: good(now()) }
    return { snapshot: missing('claude', 'claude-statusline', now(), 'parse_failed') }
  })
  await engine.start()
  await engine.refreshDue()
  engine.advance(60_000)
  for (const [index, minutes] of [5, 10, 20, 30, 30].entries()) {
    await engine.refreshDue()
    assert.equal(engine.timer()?.delay, minutes * 60_000)
    assert.equal(engine.next().diagnostics.consecutiveFailures, index + 1)
    assert.equal(engine.next().snapshot?.observedAt, 1000)
    if (index > 0) assert.equal(engine.next().snapshot?.windows[0].expired, true)
    engine.advance(minutes * 60_000)
  }
  await engine.refreshDue()
  assert.equal(engine.next().diagnostics.consecutiveFailures, 0)
  assert.equal(engine.timer()?.delay, 60_000)
  engine.advance(60_000)
  await engine.refreshDue()
  assert.equal(engine.timer()?.delay, 300_000)
  engine.stop()
})

test('engine treats unavailable as a normal interval', async () => {
  const engine = harness(async ({ now }) => ({ snapshot: missing('claude', 'claude-statusline',
    now(), 'claude_relay_not_configured', 'unavailable') }))
  await engine.start()
  await engine.refreshDue()
  assert.equal(engine.next().snapshot?.status, 'unavailable')
  assert.equal(engine.next().diagnostics.consecutiveFailures, 0)
  assert.equal(engine.timer()?.delay, 60_000)
  assert.equal(engine.cache(), undefined)
  engine.stop()
})

test('engine preserves Antigravity window groups across a cache round-trip', async () => {
  const snapshot = { ...good(1000), provider: 'antigravity', source: 'agy-usage-cli',
    windows: good(1000).windows.map((window) => ({ ...window, group: 'Gemini Models' })) } as const
  const engine = harness(async () => ({ snapshot }), undefined, 'antigravity')
  await engine.start()
  await engine.refreshDue()
  engine.stop()
  const restored = harness(async () => ({ snapshot }), engine.cache(), 'antigravity')
  await restored.start()
  assert.deepEqual(restored.next().snapshot, snapshot)
  restored.stop()
})

test('age-based refresh joins pending work and respects recent attempts and failure backoff', async () => {
  let complete: (() => void) | undefined
  let calls = 0
  const engine = harness(async ({ now }) => {
    calls++
    if (calls === 1) await new Promise<void>((resolve) => { complete = resolve })
    if (calls === 2) return { snapshot: missing('claude', 'claude-statusline', now(), 'timeout') }
    return { snapshot: good(now()) }
  }, undefined, 'claude', 300_000)
  await engine.start()
  const first = engine.refreshIfOlderThan(60_000)
  const joined = engine.refreshIfOlderThan(60_000)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(calls, 1)
  complete?.()
  assert.deepEqual(await joined, await first)
  engine.advance(60_000)
  await engine.refreshIfOlderThan(60_000)
  assert.equal(calls, 1)
  engine.advance(1)
  await engine.refreshIfOlderThan(60_000)
  assert.equal(calls, 2)
  engine.advance(299_999)
  await engine.refreshIfOlderThan(60_000)
  assert.equal(calls, 2)
  engine.advance(1)
  await engine.refreshIfOlderThan(60_000)
  assert.equal(calls, 3)
  assert.equal(engine.timer()?.delay, 300_000)
  engine.stop()
})
