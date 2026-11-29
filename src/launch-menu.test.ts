import { assert, test } from 'orca/testing'
import { launchMenu } from './launch-menu'

const rank = ['claude', 'claude-agent-teams', 'openclaude', 'codex', 'grok', 'copilot', 'opencode2', 'opencode', 'muse', 'pi', 'omp', 'antigravity', 'aider', 'droid']

const installed = ['claude', 'codex', 'opencode', 'antigravity', 'aider', 'droid', 'grok', 'muse', 'opencode2']
  .map(id => ({ id, name: id, default: id === 'codex' }))
const chatAgents = ['pi', 'codex', 'claude', 'grok', 'opencode', 'opencode2', 'antigravity', 'droid']

test('+ lists agents like Orca’s new-agent menu: default first, catalog order, chats before terminals', () => {
  const menu = launchMenu(installed, { chatAgents, launchSettings: { defaultTuiAgent: 'codex', agentDefaultSurface: 'chat' } }, rank)
  assert.deepEqual(menu.map(a => `${a.id}:${a.surface}`), ['codex:chat', 'claude:chat', 'grok:chat', 'opencode2:chat',
    'opencode:chat', 'antigravity:chat', 'droid:chat', 'muse:terminal', 'aider:terminal'])
  assert.deepEqual(menu.filter(a => a.default).map(a => a.id), ['codex'])
})

test('disabled agents are hidden and a per-agent terminal choice wins over the chat default', () => {
  const menu = launchMenu(installed, { chatAgents, launchSettings: { disabledTuiAgents: ['grok'], nativeChatProviders: { claude: false } } }, rank)
  assert.equal(menu.some(a => a.id === 'grok'), false)
  assert.equal(menu.find(a => a.id === 'claude')!.surface, 'terminal')
})
