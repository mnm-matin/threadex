import type { Page } from './pages'

/** The agent thread Orca shows now: the active tab of the focused workspace, resolved against the current list. */
export type ActiveThread = {
  host: 'local'
  /** Row key in the current snapshot, when found. */
  key?: string
  /** Orca chat session ID (`agent-session:<id>` tab). */
  sessionId?: string
  /** Terminal pane key `<tabId>:<leafId>`. */
  paneKey?: string
} | null

declare module 'orca' {
  interface PluginRequests {
    'threads.list': { input: { force?: boolean } | undefined; output: Page }
    'threads.page': { input: { revision: number; index: number }; output: Page }
    'threads.copy': { input: { key: string; field: 'title' | 'session' | 'path' }; output: { notice: string } }
    'threads.search': { input: { query: string; cursor?: string }; output: { keys: string[]; cursor?: string; restarted?: boolean } }
    'threads.rename': { input: { key: string; title: string }; output: { notice: string } }
    'threads.task': { input: { key: string; action: 'start' | 'dismiss' | 'brief' }; output: { notice?: string; brief?: string; background?: string } }
    'threads.nest': { input: { childKey: string; parentKey: string | null }; output: { notice: string } }
    'threads.subthreads': { input: { enable: boolean }; output: { notice: string } }
    'threads.pref': { input: { key: string; value: string | boolean; stop?: boolean }; output: { notice: string } }
    'threads.active': { input: { workspaceId?: string } | undefined; output: ActiveThread }
    'threads.open': { input: { key: string }; output: { notice: string; sessionId?: string } }
    'threads.new': { input: { key: string; workspace?: string; agent?: string }; output: { notice: string; sessionId?: string } }
    'threads.agents': { input: { key: string; workspace?: string }; output: { agents: { id: string; name: string; default?: boolean; surface: 'chat' | 'terminal' }[] } }
  }
  interface PluginPanelEvents {
    'threads.changed': { changed: boolean }
  }
}
