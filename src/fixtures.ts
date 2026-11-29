import type { LiveWorkspace } from './model'
export const projects = [{ id: 'p', hostId: 'local', name: 'Notebook', path: '/repo', kind: 'git' }]
export const workspaces = [{ id: 'p::/repo', hostId: 'local', projectId: 'p', name: 'Main', path: '/repo', kind: 'worktree', branch: 'main' }]
export const live: LiveWorkspace = {
  repoId: 'p', worktreeId: 'p::/repo', address: { worktree: 'id:p::/repo' }, hostId: 'local',
  path: '/repo', isMainWorktree: true, agents: [{
    paneKey: 'structured-agent-session-one', conversationName: 'Plan the migration', orcaSessionId: 'one',
    agentType: 'codex', state: 'working', updatedAt: 30000, structuredHostOwned: true
  }, {
    paneKey: 'terminal-two', conversationName: 'Review changes',
    orcaSessionId: 'two', agentType: 'claude', state: 'waiting', updatedAt: 20000
  }]
}
export const history = [{ sessionId: 'previous', hostId: 'local', workspaceId: 'p::/repo', title: 'Investigate build times',
  agent: 'codex', updatedAt: 10000, createdAt: 5000, messageCount: 10, totalTokens: 120, running: false, branch: 'main' }]
