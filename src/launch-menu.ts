import type { Catalog } from './history'

export interface InstalledAgent { id: string; name: string; default?: boolean }
export interface MenuAgent extends InstalledAgent { surface: 'chat' | 'terminal' }

/** Orca's new-agent menu (buildNewTabAgentMenuRows in agent-launch-picker-rows.ts), reduced to what a local + needs:
 *  agents the user disabled are hidden; installed agents Orca can chat with, and whose chat surface is on, start a
 *  chat; the other installed agents start in a terminal. Each part lists the default agent first, then Orca's
 *  TUI_AGENT_AUTO_PICK_ORDER, which is the order of Orca's agent catalog (`rank`, from orca-assets.ts). */
export function launchMenu(installed: InstalledAgent[], catalog?: Pick<Catalog, 'chatAgents' | 'launchSettings'>, rank: string[] = []): MenuAgent[] {
  const settings = catalog?.launchSettings ?? {}
  const disabled = new Set(settings.disabledTuiAgents ?? [])
  const enabled = installed.filter(a => !disabled.has(a.id))
  const chatOn = (agent: string) => settings.nativeChatProviders?.[agent] ?? (settings.agentDefaultSurface ?? 'chat') === 'chat'
  const canChat = (agent: string) => (!catalog?.chatAgents || catalog.chatAgents.includes(agent)) && chatOn(agent)
  const defaultAgent = settings.defaultTuiAgent ?? installed.find(a => a.default)?.id
  const order = (agents: InstalledAgent[]) => [...agents].sort((a, b) =>
    Number(b.id === defaultAgent) - Number(a.id === defaultAgent) ||
    (rank.indexOf(a.id) + 1 || Infinity) - (rank.indexOf(b.id) + 1 || Infinity))
  const isDefault = (a: InstalledAgent) => a.id === defaultAgent
  return [
    ...order(enabled.filter(a => canChat(a.id))).map(a => ({ ...a, default: isDefault(a), surface: 'chat' as const })),
    ...order(enabled.filter(a => !canChat(a.id))).map(a => ({ ...a, default: false, surface: 'terminal' as const }))
  ]
}
