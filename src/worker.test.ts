import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { setImmediate } from 'node:timers/promises'
import { missing } from './core/adapters/types'
import { statusBarModel } from './core/summary'
import { createActivate, deactivate } from './worker'

test('worker returns cached state and posts changes after refreshing fake adapters', async () => {
  const host = mockHost({ capabilities: ['agent:read', 'storage:own'],
    results: { 'statusBar.update': { ok: true } } })
  const worker = await mountWorker({
    default: createActivate({
      now: () => 1000,
      adapters: [{ id: 'claude', intervalMs: 60_000, async fetch({ now }) {
        return { snapshot: missing('claude', 'claude-statusline', now(),
          'claude_relay_not_configured', 'unavailable') }
      } }]
    }),
    deactivate
  }, { host, events: ['agent.status.changed'] })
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

test('worker refreshes on panel reads and debounced completion events, and deduplicates status updates', async () => {
  const host = mockHost({ capabilities: ['agent:read', 'storage:own'],
    results: { 'statusBar.update': { ok: true } } })
  let now = 1000
  let fetches = 0
  const timers = new Map<ReturnType<typeof setTimeout>, { run: () => void; at: number }>()
  let nextTimer = 0
  const worker = await mountWorker({
    default: createActivate({
      now: () => now,
      setTimer(run, delay) {
        const id = ++nextTimer as unknown as ReturnType<typeof setTimeout>
        timers.set(id, { run, at: now + delay })
        return id
      },
      clearTimer: (id) => { timers.delete(id) },
      adapters: [{ id: 'claude', intervalMs: 300_000, async fetch({ now }) {
        fetches++
        return { snapshot: missing('claude', 'claude-statusline', now(),
          'claude_relay_not_configured', 'unavailable') }
      } }]
    }),
    deactivate
  }, { host, events: ['agent.status.changed'] })
  const emit = (state: 'working' | 'done', mainDone = false) => worker.emit('agent.status.changed', {
    state, workspaceId: null, paneKey: 'synthetic-pane', receivedAt: now,
    ...(mainDone ? { mainAgent: { state: 'done', stateStartedAt: now } } : {})
  })
  const advance = async (ms: number) => {
    now += ms
    for (const [id, { run, at }] of [...timers]) {
      if (at > now || !timers.delete(id)) continue
      run()
    }
    await setImmediate()
  }
  try {
    assert.equal(fetches, 0)
    const cached = await worker.request('usage.state')
    assert.equal(cached.providers[0].snapshot, null)
    await setImmediate()
    assert.equal(fetches, 1)
    const refreshed = await worker.request('usage.state')
    const statusUpdates = host.callsOf('statusBar.update')
    assert.deepEqual(statusUpdates, [cached, refreshed].map((state) => ({
      id: 'quota', ...statusBarModel(state), visible: true
    })))
    await advance(61_000)
    await emit('working')
    await advance(15_000)
    assert.equal(fetches, 1)

    await emit('done')
    await advance(5_000)
    await emit('done')
    await advance(5_000)
    await emit('working', true)
    await advance(14_999)
    assert.equal(fetches, 1)
    await advance(1)
    assert.equal(fetches, 2)

    await emit('done')
    await emit('done')
    await advance(15_000)
    assert.equal(fetches, 2)
    assert.deepEqual(host.callsOf('statusBar.update'), statusUpdates)
    assert.deepEqual(worker.refusals, [])
    await emit('done')
  } finally {
    await worker.deactivate()
  }
  assert.equal(timers.size, 0)
})
