// Safe child-process runner for provider CLIs.
// - Never uses a shell (no string interpolation, no .cmd/.ps1 shims).
// - Fixed argv supplied by adapters; bounded by timeout and output size.
// - Output is returned to the caller only; nothing here logs it.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export interface ExecResult {
  ok: boolean
  stdout: string
  /** Short machine-readable failure reason; never contains process output. */
  error?: 'not_found' | 'timeout' | 'exit_nonzero' | 'output_too_large' | 'spawn_failed'
  exitCode?: number | null
  durationMs: number
}

export interface ExecOptions {
  timeoutMs?: number
  maxBytes?: number
}

export type Exec = (file: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>

export const runFile: Exec = (file, args, options = {}) => {
  const timeout = options.timeoutMs ?? 10_000
  const maxBuffer = options.maxBytes ?? 1024 * 1024
  const started = Date.now()
  return new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { shell: false, windowsHide: true, timeout, maxBuffer, encoding: 'utf8' },
      (err, stdout) => {
        const durationMs = Date.now() - started
        if (!err) return resolve({ ok: true, stdout, exitCode: 0, durationMs })
        const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: string | number }
        let error: ExecResult['error'] = 'spawn_failed'
        if (e.code === 'ENOENT') error = 'not_found'
        else if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') error = 'output_too_large'
        else if (e.killed) error = 'timeout'
        else if (typeof e.code === 'number') error = 'exit_nonzero'
        resolve({ ok: false, stdout: '', error, exitCode: typeof e.code === 'number' ? e.code : null, durationMs })
      }
    )
  })
}

/** Finds an executable on PATH, then in the given fallback locations. Returns null when absent. */
export function resolveExecutable(
  names: readonly string[],
  fallbacks: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  for (const candidate of fallbacks) if (existsSync(candidate)) return candidate
  return null
}
