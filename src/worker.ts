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
import { PROVIDERS } from './core/model'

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
}

let active: ReturnType<typeof createUsageEngine> | undefined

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
    active?.stop()
    const engine = active = createUsageEngine({
      adapters, now: deps.now ?? Date.now,
      storage: {
        get: (key) => orca.storage.get(key),
        set: (key, value) => orca.storage.set(key, value as JsonValue)
      },
      onChange: (state) => orca.panels.post('usage.changed', state)
    })
    orca.panels.handle('usage.state', async () => {
      await engine.start()
      const cached = engine.state()
      void engine.refreshDue()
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
  active?.stop()
  active = undefined
}

export default createActivate()
