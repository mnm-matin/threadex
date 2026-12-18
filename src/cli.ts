import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { env, execPath, platform } from 'node:process'

/** An Orca CLI refusal, with Orca's error code. */
export class OrcaError extends Error {
  code?: string
  data?: Record<string, any>
  constructor(message: string, code?: string, data?: Record<string, any>) {
    super(message)
    this.code = code
    this.data = data
  }
}

/** The Orca CLI: the one the chat names, else the one beside this Orca's executable (workers and the `threadex`
 * command run as Orca's own binary in Node mode), else `orca` on PATH. */
function orcaCli() {
  if (env.ORCA_CLI_COMMAND) return env.ORCA_CLI_COMMAND
  const beside = platform === 'darwin' ? execPath.split('.app/Contents/')[0] + '.app/Contents/Resources/bin/orca'
    : join(dirname(execPath), 'resources', 'bin', platform === 'win32' ? 'orca.exe' : 'orca-ide')
  return existsSync(beside) ? beside : 'orca'
}

export async function runOrca<T>(args: string[], timeout = 20000): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(orcaCli(), [...args, '--json'], { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      let response
      try { response = JSON.parse(stdout) } catch {
        return reject(new Error(error ? 'Orca could not complete the request.' : 'Unexpected reply from Orca.'))
      }
      if (response.ok) return resolve(response.result)
      const operation = response.error?.data?.operationId
      reject(new OrcaError((response.error?.message || 'Orca declined this action.') + (operation ? ' Orca launch operation: ' + operation : ''),
        response.error?.code, response.error?.data))
    })
  })
}

export function copyText(text: string): Promise<void> {
  const [command, ...args] = platform === 'darwin' ? ['/usr/bin/pbcopy'] : platform === 'win32' ? ['clip']
    : env.WAYLAND_DISPLAY ? ['wl-copy'] : ['xclip', '-selection', 'clipboard']
  return new Promise((resolve, reject) => {
    const copy = execFile(command, args, { timeout: 5000 }, error => error ? reject(new Error('Orca could not copy the selection.')) : resolve())
    copy.stdin?.on('error', () => undefined)
    copy.stdin?.end(text)
  })
}
