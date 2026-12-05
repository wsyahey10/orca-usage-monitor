// The plugin's own worker. Orca starts it on the panel's first plugin.request and transpiles
// this file when it loads: no build step. A save restarts it and drops its in-memory state, so
// the total lives in orca.storage (the storage:own capability).
import type { OrcaWorkerApi } from 'orca/worker'
import { findAgy, findCodex } from './core/binaries'
import { runFile } from './core/exec'

const TOTAL = 'total'

async function storedTotal(orca: OrcaWorkerApi): Promise<number> {
  const value = await orca.storage.get(TOTAL)
  return typeof value === 'number' ? value : 0
}

/** Version-only probe: proves the worker can launch each native CLI. Returns no paths or output beyond the version line. */
async function probe(file: string | null) {
  if (!file) return { found: false }
  const r = await runFile(file, ['--version'], { timeoutMs: 8000, maxBytes: 4096 })
  const version = r.ok ? (r.stdout.trim().split(/\r?\n/)[0] ?? '').slice(0, 80) : undefined
  return { found: true, ok: r.ok, error: r.error ?? null, version, durationMs: r.durationMs }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('diag.probe', async () => ({
    node: process.version,
    agy: await probe(findAgy()),
    codex: await probe(findCodex())
  }))

  orca.panels.handle('counter.get', async () => ({ total: await storedTotal(orca) }))

  orca.panels.handle('counter.add', async ({ by }) => {
    const total = (await storedTotal(orca)) + by
    await orca.storage.set(TOTAL, total)
    // Every open panel hears it, so a second panel stays in step.
    orca.panels.post('counter.changed', { total })
    return { total }
  })
}
