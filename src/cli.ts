import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { env, execPath, platform } from 'node:process'
import { fileURLToPath } from 'node:url'

export async function runOrca<T>(args: string[]): Promise<T> {
  const cli = platform === 'darwin' ? execPath.split('.app/Contents/')[0] + '.app/Contents/Resources/bin/orca'
    : join(dirname(execPath), 'resources', 'bin', platform === 'win32' ? 'orca.exe' : 'orca-ide')
  return new Promise((resolve, reject) => {
    execFile(cli, [...args, '--json'], { timeout: 20000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      try {
        const response = JSON.parse(stdout)
        if (response.ok) resolve(response.result)
        else reject(new Error(response.error?.message || 'Orca declined this action.'))
      } catch {
        reject(new Error(error ? 'Orca could not complete the request.' : 'Unexpected reply from Orca.'))
      }
    })
  })
}

// The companion scripts use only Python's standard library. macOS ships python3 with its developer tools.
const python = platform === 'darwin' ? '/usr/bin/python3' : platform === 'win32' ? 'python' : 'python3'

/**
 * Runs a script from `companion/` and resolves with the JSON it prints. A script that fails prints its
 * message for the person on stderr; `failure` stands in when it printed none.
 */
export function companion<T>(script: string, args: string[], failure: string, options: { stdin?: string; timeout?: number } = {}): Promise<T> {
  const path = fileURLToPath(new URL('../companion/' + script, import.meta.url))
  return new Promise((resolve, reject) => {
    const child = execFile(python, ['-B', path, ...args], { timeout: options.timeout ?? 100000, maxBuffer: 128 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
        return reject(new Error(missing ? 'Project Threads needs Python 3, which was not found on this computer.' : stderr.trim() || failure))
      }
      try { resolve(JSON.parse(stdout)) } catch { reject(new Error(failure)) }
    })
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(options.stdin ?? '')
  })
}

/** Where desktop apps keep per-user data. `companion/orca_runtime.py` applies the same rule. */
export function appData(name: string) {
  const base = platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    : env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(base, name)
}

export interface NativeChatTarget {
  agent: string; workspace: string; nativeId?: string; newSessionId?: string; session?: string; historyId?: string;
  filePath?: string; codexHome?: string | null
}

export interface OpenedChat { sessionId: string; workspace: string }
/** Opens the chat and resolves with its native session ID and the workspace that holds it. */
export function openNativeChat(target: NativeChatTarget): Promise<OpenedChat> {
  return companion('open_chat.py', [JSON.stringify(target)], 'Orca could not finish opening this chat.', { timeout: 90000 })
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
