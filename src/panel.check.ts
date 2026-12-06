// `orca plugin check` / `orca plugin shot` render the panel once per scenario with these answers.
import { defineCheck } from 'orca/testing'
import type {} from './protocol'
import { liveState, loadingState, staleState, warningState } from './fixtures'

const now = Date.now()

export default defineCheck({
  live: { requests: { 'usage.state': liveState(now), 'usage.refresh': liveState(now) } },
  stale: { requests: { 'usage.state': staleState(now) } },
  warning: { requests: { 'usage.state': warningState(now) } },
  loading: { requests: { 'usage.state': loadingState(now) } },
  live_dark: { theme: 'dark', requests: { 'usage.state': liveState(now) } },
  warning_dark: { theme: 'dark', requests: { 'usage.state': warningState(now) } }
})
