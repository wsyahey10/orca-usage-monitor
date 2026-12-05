// Safe child-process runner for provider CLIs.
// - Never uses a shell (no string interpolation, no .cmd/.ps1 shims).
// - Fixed argv supplied by adapters; bounded by timeout and output size.
// - Output is returned to the caller only; nothing here logs it.
import { execFile, spawn } from 'node:child_process'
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
  signal?: AbortSignal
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
      { shell: false, windowsHide: true, timeout, maxBuffer, encoding: 'utf8', signal: options.signal },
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

export interface RpcRequest {
  id?: number
  method: string
  params?: object
}

export type RpcResult =
  | { ok: true; result: unknown }
  | { ok: false; error: NonNullable<ExecResult['error']> | 'method_unavailable' | 'parse_failed' }

export type JsonRpc = (
  file: string, args: readonly string[], requests: readonly RpcRequest[], options?: ExecOptions
) => Promise<RpcResult>

export const runJsonRpc: JsonRpc = (file, args, requests, options = {}) => new Promise((resolve) => {
  const { signal, timeoutMs = 12_000, maxBytes = 256 * 1024 } = options
  if (signal?.aborted) return resolve({ ok: false, error: 'spawn_failed' })
  const child = spawn(file, [...args], { shell: false, windowsHide: true })
  let index = 0
  let bytes = 0
  let pending = ''
  let done = false
  const timeout = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs)
  const abort = () => finish({ ok: false, error: 'spawn_failed' })

  function finish(result: RpcResult) {
    if (done) return
    done = true
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
    child.kill()
    resolve(result)
  }

  function send(result?: unknown) {
    while (index < requests.length) {
      const request = requests[index]
      child.stdin.write(JSON.stringify(request) + '\n')
      if (request.id !== undefined) return
      index++
    }
    finish({ ok: true, result })
  }

  signal?.addEventListener('abort', abort, { once: true })
  child.on('error', (error: NodeJS.ErrnoException) => {
    finish({ ok: false, error: error.code === 'ENOENT' ? 'not_found' : 'spawn_failed' })
  })
  child.on('close', () => finish({ ok: false, error: 'exit_nonzero' }))
  child.stdin.on('error', () => finish({ ok: false, error: 'spawn_failed' }))
  child.stderr.resume()
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (done) return
    bytes += Buffer.byteLength(chunk)
    if (bytes > maxBytes) return finish({ ok: false, error: 'output_too_large' })
    pending += chunk
    let end: number
    while (!done && (end = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, end)
      pending = pending.slice(end + 1)
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message?.id === undefined || message.id !== requests[index]?.id || message.method !== undefined) continue
      if (message.error) {
        return finish({ ok: false, error: message.error.code === -32601 ? 'method_unavailable' : 'parse_failed' })
      }
      index++
      send(message.result)
    }
  })
  send()
})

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
