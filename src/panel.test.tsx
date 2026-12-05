import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { UsageState } from './core/model'

test('panel renders limits, refreshes and listens for usage changes', async () => {
  const now = Date.now()
  const fresh: UsageState = { generatedAt: now, providers: [{
    provider: 'claude', freshness: 'fresh', analytics: null, refreshing: false, nextRefreshAt: null,
    diagnostics: { lastAttemptAt: null, lastSuccessAt: null, lastDurationMs: null,
      lastReason: null, consecutiveFailures: 0, cliVersion: null },
    snapshot: { provider: 'claude', status: 'ok', source: 'claude-statusline', confidence: 'official',
      observedAt: now, fetchedAt: now, plan: null, windows: [{
        id: 'five_hour', label: '5-hour', kind: '5h', windowMinutes: 300, usedPct: 42,
        resetsAt: now + 300_000
      }] }
  }] }
  const provider = fresh.providers[0]
  const stale: UsageState = { ...fresh, providers: [{ ...provider, freshness: 'stale' }] }
  const unavailable: UsageState = { ...fresh, providers: [{ ...provider, freshness: 'unknown',
    snapshot: { provider: 'claude', status: 'unavailable', source: 'claude-statusline',
      confidence: null, observedAt: null, fetchedAt: now, plan: null, windows: [],
      reason: 'claude_relay_not_configured' } }] }
  const host = mockHost({ requests: {
    'usage.state': fresh, 'usage.refresh': stale
  } })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ type: 'Badge', text: 'fresh' }))
    assert.ok(view.find({ text: /42% used/ }))
    assert.ok(view.find({ type: 'RelativeTime' }))
    await view.press({ text: 'Refresh' })
    assert.ok(view.find({ type: 'Badge', text: 'stale' }))
    await view.post('usage.changed', unavailable)
    assert.ok(view.find({ text: 'claude_relay_not_configured' }))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})
