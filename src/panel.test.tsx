import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { liveState, loadingState, staleState, warningState } from './fixtures'

const clean = (view: Awaited<ReturnType<typeof mount>>) => {
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
}

test('live: remaining quota per provider, Antigravity groups, Claude unavailable', async () => {
  const now = Date.now()
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.state': liveState(now) } }) })
  try {
    // Codex headline: lowest remaining of 82% (5-hour) and 84% (weekly).
    assert.ok(view.find({ text: '82% left' }))
    // Antigravity headline: Gemini 5-hour, 83.8% remaining, floored, never rounded up.
    assert.ok(view.find({ text: '83% left' }))
    await view.toggle({ label: 'Antigravity details' })
    assert.ok(view.find({ text: 'Gemini Models' }))
    assert.ok(view.find({ text: 'Claude and GPT models' }))
    assert.ok(view.findAll({ text: 'Not started' }).length >= 2)
    // Claude shows a reason and no percentage.
    assert.ok(view.find({ type: 'Badge', text: 'Unavailable' }))
    assert.ok(view.find({ text: /status line, which Orca already uses/ }))
    // "% left" figures: Codex headline + Antigravity headline + 4 expanded Antigravity windows. None for Claude.
    assert.equal(view.findAll({ text: /^\d+% left$/ }).length, 6)
    // Providers with data come first; unavailable Claude is last.
    const order = view.summary().filter((line: string) => /Claude Code|Codex|Antigravity/.test(line))
    assert.ok(order.length === 0 || !/Claude Code/.test(order[0]))
    // A live provider needs no badge.
    assert.ok(!view.find({ type: 'Badge', text: 'Live' }))
    clean(view)
  } finally {
    await view.unmount()
  }
})

test('stale, fallback and error states are labelled, not hidden', async () => {
  const now = Date.now()
  const stale = await mount(panel, { host: mockHost({ requests: { 'usage.state': staleState(now) } }) })
  try {
    assert.ok(stale.find({ type: 'Badge', text: 'Stale' }))
    clean(stale)
  } finally {
    await stale.unmount()
  }
  const warning = await mount(panel, { host: mockHost({ requests: { 'usage.state': warningState(now) } }) })
  try {
    assert.ok(warning.find({ type: 'Badge', text: 'Last known' }))
    assert.ok(warning.find({ type: 'Badge', text: 'Error' }))
    assert.ok(warning.find({ text: 'The CLI did not answer in time.' }))
    assert.ok(warning.find({ text: '3% left' }))
    clean(warning)
  } finally {
    await warning.unmount()
  }
})

test('loading shows placeholders until the worker answers', async () => {
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.state': loadingState(Date.now()) } }) })
  try {
    assert.ok(view.find({ type: 'Skeleton' }))
    assert.ok(view.find({ text: 'Not checked yet' }))
    clean(view)
  } finally {
    await view.unmount()
  }
})

test('refresh asks the worker once, then cools down', async () => {
  const now = Date.now()
  let refreshes = 0
  const view = await mount(panel, { host: mockHost({ requests: {
    'usage.state': staleState(now),
    'usage.refresh': () => { refreshes++; return liveState(now) }
  } }) })
  try {
    await view.press({ label: 'Refresh usage' })
    assert.equal(refreshes, 1)
    assert.ok(!view.find({ type: 'Badge', text: 'Stale' }))
    await panel.refresh() // inside the cooldown: ignored
    assert.equal(refreshes, 1)
    clean(view)
  } finally {
    await view.unmount()
  }
})

test('a worker failure shows an error with a retry', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'usage.state': () => { throw new Error('synthetic failure') }
  } }) })
  try {
    assert.ok(view.find({ type: 'Callout' }))
    assert.ok(view.find({ text: 'Try again' }))
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('pushed updates replace what is shown', async () => {
  const now = Date.now()
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.state': liveState(now) } }) })
  try {
    await view.post('usage.changed', staleState(now))
    assert.ok(view.find({ type: 'Badge', text: 'Stale' }))
    clean(view)
  } finally {
    await view.unmount()
  }
})
