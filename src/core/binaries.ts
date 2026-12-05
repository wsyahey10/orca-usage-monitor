// Locates the provider CLIs as native executables (never shell shims).
import { join } from 'node:path'
import { resolveExecutable } from './exec'

const isWindows = process.platform === 'win32'

export function findAgy(env: NodeJS.ProcessEnv = process.env): string | null {
  const local = env.LOCALAPPDATA
  return resolveExecutable(
    isWindows ? ['agy.exe'] : ['agy'],
    local ? [join(local, 'agy', 'bin', 'agy.exe')] : [],
    env
  )
}

/** npm installs `codex` as a .cmd/.ps1 shim on Windows; resolve the vendored native binary instead. */
export function findCodex(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!isWindows) return resolveExecutable(['codex'], [], env)
  const roaming = env.APPDATA
  const vendored = roaming
    ? [
        join(roaming, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64',
          'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'),
        join(roaming, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-arm64',
          'vendor', 'aarch64-pc-windows-msvc', 'bin', 'codex.exe')
      ]
    : []
  return resolveExecutable(['codex.exe'], vendored, env)
}
