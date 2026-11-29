import type { Page } from './pages'

declare module 'orca' {
  interface PluginRequests {
    'threads.list': { input: { force?: boolean } | undefined; output: Page }
    'threads.page': { input: { revision: number; index: number }; output: Page }
    'threads.copy': { input: { key: string; field: 'title' | 'session' | 'path' }; output: { notice: string } }
    'threads.search': { input: { query: string; cursor?: string }; output: { keys: string[]; cursor?: string; restarted?: boolean } }
    'threads.rename': { input: { key: string; title: string }; output: { notice: string } }
    'threads.child': { input: { key: string; title: string; prompt?: string }; output: { notice: string } }
    'threads.task': { input: { key: string; action: 'start' | 'dismiss' | 'brief' }; output: { notice?: string; brief?: string } }
    'threads.subthreads': { input: { enable: boolean }; output: { notice: string } }
    'threads.pref': { input: { key: string; value: string | boolean }; output: { notice: string } }
    'threads.open': { input: { key: string }; output: { notice: string; sessionId?: string } }
    'threads.new': { input: { key: string; sessionId: string; workspace?: string; agent?: string }; output: { notice: string } }
    'threads.assets': { input: void; output: { labels?: Record<string, string>; svgs?: Record<string, string>; images?: Record<string, string>; letter?: string } }
    'threads.agents': { input: { key: string; workspace?: string }; output: { agents: { id: string; name: string; default?: boolean; surface: 'chat' | 'terminal' }[] } }
  }
  interface PluginPanelEvents {
    'threads.changed': { changed: boolean }
  }
}
