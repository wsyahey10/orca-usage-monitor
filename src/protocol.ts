import type { ProviderId, UsageState } from './core/model'

interface CliProbe {
  found: boolean
  ok?: boolean
  error?: string | null
  version?: string
  durationMs?: number
}

declare module 'orca' {
  interface PluginRequests {
    'usage.state': { output: UsageState }
    'usage.refresh': { input: { provider?: ProviderId }; output: UsageState }
    'diag.probe': { output: { node: string; agy: CliProbe; codex: CliProbe } }
  }
  interface PluginPanelEvents {
    'usage.changed': UsageState
  }
}
