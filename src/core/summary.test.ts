import { assert, test } from 'orca/testing'
import { formatPct, headline, remainingPct, statusBarModel, toneFor, windowLabel } from './summary'
import { liveState, staleState, warningState } from '../fixtures'
import type { QuotaWindow } from './model'

const w = (extra: Partial<QuotaWindow>): QuotaWindow => ({ id: 'x', label: 'X', kind: '5h',
  windowMinutes: 300, usedPct: 10, resetsAt: 1, ...extra })

test('remaining quota never invents values', () => {
  assert.equal(remainingPct(w({ usedPct: 18 })), 82)
  assert.equal(remainingPct(w({ usedPct: null })), null)
  assert.equal(remainingPct(w({ expired: true, usedPct: null })), null)
  assert.equal(remainingPct(w({ idle: true, usedPct: 0, resetsAt: null })), 100)
})

test('percentages floor, so remaining quota is never overstated', () => {
  assert.equal(formatPct(83.8), '83%')
  assert.equal(formatPct(0.4), '<1%')
  assert.equal(formatPct(0), '0%')
  assert.equal(toneFor(21), 'neutral')
  assert.equal(toneFor(20), 'warning')
  assert.equal(toneFor(5), 'danger')
  assert.equal(toneFor(null), 'neutral')
})

test('headline picks the most limiting known window', () => {
  const now = Date.now()
  const agy = liveState(now).providers[2].snapshot
  assert.equal(headline(agy)?.window.id, 'gemini-5h')
  assert.equal(windowLabel(headline(agy)!.window), '5-hour')
  assert.equal(headline(liveState(now).providers[0].snapshot), null)
})

test('status bar: compact, marks stale values, lists unavailable providers in the tooltip', () => {
  const now = Date.now()
  const live = statusBarModel(liveState(now))
  assert.equal(live.text, 'Codex 82% · Antigravity 83%')
  assert.equal(live.tone, 'neutral')
  assert.match(live.tooltip, /Claude Code: unavailable/)
  const stale = statusBarModel(staleState(now))
  assert.equal(stale.text, 'Codex ~82% · Antigravity 17%')
  assert.equal(stale.tone, 'warning')
  assert.match(stale.tooltip, /~ means the value is stale/)
  const low = statusBarModel(warningState(now))
  assert.equal(low.text, 'Codex ~3%')
  assert.equal(low.tone, 'danger')
  assert.equal(low.icon, 'warning')
  assert.equal(statusBarModel(null).text, 'Usage')
})
