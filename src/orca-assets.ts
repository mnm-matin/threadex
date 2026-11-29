// Agent icons, labels and the chat adoption table, read from the installed Orca at runtime so Threadex shows exactly
// what Orca's Sessions & History shows and ships none of the logos itself. The panel frame may only show data: images
// (PLUGIN_PANEL_CSP), so the worker reads them here and hands them to the panel. It runs Orca's own icon components
// (AgentIcon's branches) against a tiny JSX shim and serialises their SVG. See ORCA-SYNC.md.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { execPath, platform } from 'node:process'

export interface OrcaAssets {
  /** Agent id -> name, in Orca's catalog order (TUI_AGENT_AUTO_PICK_ORDER). */
  labels: Record<string, string>
  svgs: Record<string, string>
  images: Record<string, string>
  /** Orca's letter icon with `{letter}` in place of the letter. */
  letter: string
  /** History row agent -> chat agents that can take it over (CLI_CONVERSATION_ADOPTING_AGENTS). */
  chatAdopters: Record<string, string[]>
}

function rendererAssets() {
  const resources = platform === 'darwin' ? execPath.split('.app/Contents/')[0] + '.app/Contents/Resources'
    : join(execPath, '..', 'resources')
  return join(resources, 'app.asar.unpacked/out/renderer/assets')
}

let loaded: OrcaAssets | null | undefined
/** Null when this Orca's code no longer has the shape this reader expects; rows then fall back to letters. */
export function orcaAssets(assets = rendererAssets()): OrcaAssets | null {
  if (loaded !== undefined) return loaded
  try { loaded = read(assets) } catch { loaded = null }
  return loaded
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSX props from Orca's compiled components
type Props = Record<string, any>
type Node = { tag: string; props: Props } | string | number | boolean | null | undefined | Node[]

function read(assets: string): OrcaAssets {
  const files = readdirSync(assets)
  const read = (name: string) => readFileSync(join(assets, name), 'utf8')
  const find = (test: (text: string) => boolean) => {
    const name = files.find(f => f.endsWith('.js') && test(read(f)))
    if (!name) throw new Error('Orca changed its icon code; update src/orca-assets.ts.')
    return read(name)
  }

  // The module that picks an agent's icon: its `agent === 'codex'` branch and its map of image icons.
  const picker = find(s => /if\(n===`codex`\)\{let e;return/.test(s) && /_n=\{grok:/.test(s))
  const catalogName = files.find(f => /^agent-catalog-.*\.js$/.test(f))
  if (!catalogName) throw new Error('Orca changed its icon code; update src/orca-assets.ts.')
  const catalog = read(catalogName)

  // Orca's AgentIcon: agent -> imported component name, in the order it checks them.
  const body = picker.slice(picker.search(/function \w+\(e\)\{let t=\(0,\w+\.c\)\(\d+\),\{agent:n,size:r,className:i\}/))
  const branches = [...body.slice(0, body.indexOf('let o;')).matchAll(/if\(((?:n===`[^`]+`(?:\|\|)?)+)\)\{let e;return[^]*?jsx\)\((\w+),/g)]
    .map(([, test, component]) => ({ agents: [...test.matchAll(/`([^`]+)`/g)].map(m => m[1]), component }))
  const imports = Object.fromEntries([...picker.matchAll(/import\{([^}]*)\}from"\.\/(agent-catalog-[^"]+)"/g)]
    .flatMap(([, list]) => list.split(',').map(x => x.split(' as ')).map(([from, as]) => [as ?? from, from])))
  const exported = Object.fromEntries((catalog.match(/export\{([^}]*)\}/g)?.pop() ?? 'export{}').slice(7, -1).split(',')
    .map(x => x.split(' as ')).map(([local, as]) => [as ?? local, local]))
  const source = (name: string) => {
    const start = catalog.indexOf(`function ${name}(`)
    const next = catalog.slice(start + 10).search(/function \w+\(|var \w+=/)
    return catalog.slice(start, next < 0 ? undefined : start + 10 + next)
  }

  // A JSX shim: the components only use the compiler cache, jsx/jsxs, class names and useId.
  const sentinel = Symbol.for('react.memo_cache_sentinel')
  const shim = { d: { c: (n: number) => Array(n).fill(sentinel) }, p: { jsx: (tag: string, props: Props) => ({ tag, props }), jsxs: (tag: string, props: Props) => ({ tag, props }) },
    a: (...names: string[]) => names.filter(Boolean).join(' '), y: { useId: () => ':agent:' } }
  const kebab = (name: string): string => ({ className: 'class', viewBox: 'viewBox' })[name] ?? name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  const escape = (v: unknown) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  function svg(node: Node): string {
    if (node == null || node === false) return ''
    if (typeof node !== 'object') return escape(node)
    if (Array.isArray(node)) return node.map(svg).join('')
    if (typeof node !== 'object') return ''
    const { children, style, ...props } = node.props
    const attrs = Object.entries(props).filter(([k, v]) => v != null && v !== false && k !== 'className' && k !== 'aria-hidden')
      .map(([k, v]) => ` ${kebab(k)}="${escape(v)}"`).join('')
    const css = style ? ` style="${Object.entries(style).map(([k, v]) => `${kebab(k)}:${typeof v === 'number' ? v + 'px' : v}`).join(';')}"` : ''
    return `<${node.tag}${attrs}${css}>${svg(children)}</${node.tag}>`
  }
  const render = (name: string, props: Props = {}) => {
    const local = exported[imports[name]]
    // eslint-disable-next-line no-new-func
    const component = new Function('d', 'p', 'a', 'y', `${source(local)}; return ${local}`)(shim.d, shim.p, shim.a, shim.y)
    return svg(component({ size: 14, ...props }))
  }

  const svgs: Record<string, string> = {}
  for (const { agents, component } of branches) for (const agent of agents) svgs[agent] = render(component)
  if (!svgs.codex || !svgs.claude) throw new Error('Orca changed its icon code; update src/orca-assets.ts.')
  // The letter icon Orca falls back to, with the letter left as a placeholder.
  const letterName = picker.match(/jsx\)\((\w+),\{letter:`\?`/)?.[1] ?? ''
  const letter = render(letterName, { letter: '{letter}' })

  // Image icons: the catalog's iconUrl, then the picker's own map.
  const value = (text: string, name: string) => {
    const m = text.match(new RegExp(`[,;{\\s]${name}=\`([^\`]*)\``))
    return m?.[1]
  }
  const images: Record<string, string> = {}
  const map = picker.match(/_n=\{([^}]*)\}/)?.[1] ?? ''
  for (const [, key, raw] of map.matchAll(/"?([\w-]+)"?:(`[^`]*`|\w+)/g))
    images[key] = raw.startsWith('`') ? raw.slice(1, -1) : value(picker, raw) ?? ''
  const labels: Record<string, string> = {}
  for (const [, id, rest] of catalog.matchAll(/\{id:`([^`]+)`,label:\w+\(`[^`]*`,`([^`]*)`\)/g)) labels[id] = rest
  for (const [, id, icon] of catalog.matchAll(/\{id:`([^`]+)`,label:[^{}]*?iconUrl:(\w+)/g)) images[id] = value(catalog, icon) ?? ''
  for (const key of Object.keys(images)) if (!images[key] || svgs[key]) delete images[key]

  // Which history rows a chat can take over: Orca's CLI_CONVERSATION_ADOPTING_AGENTS (row agent -> chat agents).
  let adoptingSource: RegExpMatchArray | null = null
  for (const file of files) {
    adoptingSource = file.endsWith('.js') ? read(file).match(/\{antigravity:\[`antigravity`\],claude:\[`claude`\][^}]*\}/) : null
    if (adoptingSource) break
  }
  if (!adoptingSource) throw new Error('Orca changed its adoption table; update src/orca-assets.ts.')
  const chatAdopters = Object.fromEntries([...adoptingSource[0].matchAll(/([\w-]+):\[([^\]]*)\]/g)]
    .map(([, agent, list]) => [agent, [...list.matchAll(/`([^`]+)`/g)].map(m => m[1])]))

  return { labels, svgs, images, letter, chatAdopters }
}
