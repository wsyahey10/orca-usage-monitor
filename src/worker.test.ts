import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { missing } from './core/adapters/types'
import { createActivate, deactivate } from './worker'

test('worker returns cached state and posts changes after refreshing fake adapters', async () => {
  const host = mockHost()
  const worker = await mountWorker({
    default: createActivate({
      now: () => 1000,
      adapters: [{ id: 'claude', intervalMs: 60_000, async fetch({ now }) {
        return { snapshot: missing('claude', 'claude-statusline', now(),
          'claude_relay_not_configured', 'unavailable') }
      } }]
    }),
    deactivate
  }, { host })
  try {
    const cached = await worker.request('usage.state')
    assert.equal(cached.providers[0].provider, 'claude')
    const refreshed = await worker.request('usage.refresh', { provider: 'claude' })
    assert.equal(refreshed.providers[0].snapshot?.reason, 'claude_relay_not_configured')
    assert.ok(worker.posts.some((post) => post.event === 'usage.changed'))
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})
