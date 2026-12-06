// `orca plugin check` / `orca plugin shot --scenario` render the panel once per scenario.
import { defineCheck } from 'orca/testing'
import type {} from './protocol'
import { liveState, loadingState, staleState, unavailableState, warningState } from './fixtures'

const now = Date.now()

export default defineCheck({
  live: { requests: { 'usage.state': liveState(now), 'usage.refresh': liveState(now) } },
  stale: { requests: { 'usage.state': staleState(now) } },
  warning: { requests: { 'usage.state': warningState(now) } },
  unavailable: { requests: { 'usage.state': unavailableState(now) } },
  loading: { requests: { 'usage.state': loadingState(now) } },
  offline: { requests: { 'usage.state': () => { throw new Error('synthetic: worker unreachable') } } }
})
