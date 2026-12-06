import type { JsonValue } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import type {} from './protocol'
import { createAntigravityAdapter } from './core/adapters/antigravity'
import { createClaudeAdapter } from './core/adapters/claude'
import { createCodexAdapter } from './core/adapters/codex'
import type { ProviderAdapter } from './core/adapters/types'
import { findAgy, findCodex } from './core/binaries'
import { createUsageEngine } from './core/engine'
import { runFile, type Exec } from './core/exec'
import { PROVIDERS, type UsageState } from './core/model'
import { statusBarModel } from './core/summary'

async function probe(file: string | null, exec: Exec) {
  if (!file) return { found: false }
  const result = await exec(file, ['--version'], { timeoutMs: 8000, maxBytes: 4096 })
  const version = result.ok ? /(?:^|\s)v?(\d+\.\d+\.\d+)(?:\s|$|[-+])/.exec(result.stdout)?.[1] : undefined
  return { found: true, ok: result.ok, error: result.error ?? null,
    ...(version ? { version } : {}), durationMs: result.durationMs }
}

interface ActivateDeps {
  adapters?: readonly ProviderAdapter[]
  now?: () => number
  exec?: Exec
  findAgy?: typeof findAgy
  findCodex?: typeof findCodex
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
  debounceMs?: number
  statusTickMs?: number
}

let stopActive: (() => void) | undefined
const refreshAgeMs = 60_000

export function createActivate(deps: ActivateDeps = {}) {
  return async (orca: OrcaWorkerApi): Promise<void> => {
    const exec = deps.exec ?? runFile
    const resolveAgy = deps.findAgy ?? findAgy
    const resolveCodex = deps.findCodex ?? findCodex
    const adapters = deps.adapters ?? [
      createClaudeAdapter(),
      createCodexAdapter({ exec, findBinary: resolveCodex }),
      createAntigravityAdapter({ exec, findBinary: resolveAgy })
    ]
    stopActive?.()
    const setTimer = deps.setTimer ?? setTimeout
    const clearTimer = deps.clearTimer ?? clearTimeout
    let debounceTimer: ReturnType<typeof setTimeout> | undefined
    let lastStatusBar: string | undefined
    async function updateStatusBar(state: UsageState) {
      try {
        const model = statusBarModel(state)
        const serialized = JSON.stringify(model)
        if (serialized === lastStatusBar) return
        lastStatusBar = serialized
        await orca.host.call('statusBar.update', { id: 'quota', ...model, visible: true })
      } catch { /* The host can decline updates outside the desktop app. */ }
    }
    const engine = createUsageEngine({
      adapters, now: deps.now ?? Date.now,
      setTimer, clearTimer,
      storage: {
        get: (key) => orca.storage.get(key),
        set: (key, value) => orca.storage.set(key, value as JsonValue)
      },
      onChange: (state) => {
        void updateStatusBar(state)
        orca.panels.post('usage.changed', state)
      }
    })
    const agentEvents = orca.events.on('agent.status.changed', (payload) => {
      if (payload.state !== 'done' && payload.mainAgent?.state !== 'done') return
      if (debounceTimer !== undefined) clearTimer(debounceTimer)
      debounceTimer = setTimer(() => {
        debounceTimer = undefined
        void engine.refreshIfOlderThan(refreshAgeMs)
      }, deps.debounceMs ?? 15_000)
    })
    // Re-derive the status bar once a minute without fetching anything, so a window that has
    // reset or a value that has gone stale between fetches is never shown as current.
    // Cheap: no child process, and the host is only called when the text changes.
    const statusTick = setInterval(() => { void updateStatusBar(engine.state()) }, deps.statusTickMs ?? 60_000)
    stopActive = () => {
      clearInterval(statusTick)
      agentEvents.dispose()
      if (debounceTimer !== undefined) clearTimer(debounceTimer)
      engine.stop()
    }
    orca.panels.handle('usage.state', async () => {
      await engine.start()
      const cached = engine.state()
      void engine.refreshIfOlderThan(refreshAgeMs)
      return cached
    })
    orca.panels.handle('usage.refresh', async (input) => {
      if (input?.provider !== undefined && !PROVIDERS.includes(input.provider)) return engine.state()
      return engine.refresh(input?.provider, { manual: true })
    })
    orca.panels.handle('diag.probe', async () => ({
      node: process.version,
      agy: await probe(resolveAgy(), exec),
      codex: await probe(resolveCodex(), exec)
    }))
    await engine.start()
  }
}

export function deactivate(): void {
  stopActive?.()
  stopActive = undefined
}

export default createActivate()
