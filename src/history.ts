import { companion } from './cli'
import type { History, NativeTab, Schedule } from './model'

export type Catalog = { sessions: History[]; partial?: boolean; scheduledChats?: Record<string, Schedule>
  /** Agents Orca can start a chat with (`agentSession.agents`), and the settings Orca's new-agent menu reads. */
  chatAgents?: string[]; launchSettings?: LaunchSettings }
export interface LaunchSettings { defaultTuiAgent?: string | null; disabledTuiAgents?: string[]; agentDefaultSurface?: string; nativeChatProviders?: Record<string, boolean> }

export function readCatalog(force = false): Promise<Catalog> {
  return companion('session-history.py', force ? ['--refresh'] : [], 'Orca’s full session history could not be read.')
}

export function readOpenTabs(workspaces: string[]): Promise<{ tabs: NativeTab[]; partial: boolean }> {
  if (!workspaces.length) return Promise.resolve({ tabs: [], partial: false })
  return companion('session-history.py', ['tabs'], 'Open chat tabs could not be read.', { stdin: JSON.stringify(workspaces), timeout: 30000 })
}
