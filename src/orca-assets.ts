// Agent icons, labels and the chat adoption table, read from the installed Orca at runtime so Threadex shows exactly
// what Orca's Sessions & History shows and ships none of the logos itself. The panel frame may only show data: images
// (PLUGIN_PANEL_CSP), so the worker reads them here and hands them to the panel. Orca's icon components (AgentIcon's
// branches) are read as text and their JSX calls rebuilt into SVG; none of Orca's code is run. See ORCA-SYNC.md.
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
  /** Agents whose icon component the reader could not follow; they show the letter icon. */
  unreadable: string[]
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
  // Minified names change with every Orca build, so nothing below depends on them.
  const picker = find(s => /if\(n===`codex`\)\{let e;return/.test(s) && /[\w$]+=\{grok:/.test(s) && /\{agent:n,size:r,className:i\}/.test(s))
  const catalogName = files.find(f => /^agent-catalog-.*\.js$/.test(f))
  if (!catalogName) throw new Error('Orca changed its icon code; update src/orca-assets.ts.')
  const catalog = read(catalogName)

  // Orca's AgentIcon: agent -> imported component name, in the order it checks them.
  const body = picker.slice(picker.search(/function [\w$]+\(e\)\{let t=\(0,[\w$]+\.c\)\(\d+\),\{agent:n,size:r,className:i\}/))
  // The component branches end where the catalog lookup for image icons starts.
  const lookup = body.search(/\.find\(e=>e\.id===n\)/)
  const branches = [...body.slice(0, lookup > 0 ? lookup : body.indexOf('let o;')).matchAll(/if\(((?:n===`[^`]+`(?:\|\|)?)+)\)\{let e;return[^]*?jsx\)\(([\w$]+),/g)]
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

  const render = (name: string, props: Props = {}) => svg(readIcon(source(exported[imports[name]]), { size: 14, ...props }))
  const svgs: Record<string, string> = {}
  const unreadable: string[] = []
  // An icon the reader cannot follow is left out, and that agent shows Orca's letter icon.
  for (const { agents, component } of branches) {
    try { const icon = render(component); for (const agent of agents) svgs[agent] = icon } catch { unreadable.push(...agents) }
  }
  if (!svgs.codex || !svgs.claude) throw new Error('Orca changed its icon code; update src/orca-assets.ts.')
  // The letter icon Orca falls back to, with the letter left as a placeholder.
  const letterName = picker.match(/jsx\)\(([\w$]+),\{letter:`\?`/)?.[1] ?? ''
  const letter = render(letterName, { letter: '{letter}' })

  // Image icons: the catalog's iconUrl, then the picker's own map.
  const value = (text: string, name: string) => {
    const m = text.match(new RegExp(`[,;{\\s]${name.replace(/\$/g, '\\$')}=\`([^\`]*)\``))
    return m?.[1]
  }
  const images: Record<string, string> = {}
  const map = picker.match(/[\w$]+=\{(grok:[^}]*)\}/)?.[1] ?? ''
  for (const [, key, raw] of map.matchAll(/"?([\w-]+)"?:(`[^`]*`|[\w$]+)/g))
    images[key] = raw.startsWith('`') ? raw.slice(1, -1) : value(picker, raw) ?? ''
  const labels: Record<string, string> = {}
  for (const [, id, rest] of catalog.matchAll(/\{id:`([^`]+)`,label:\w+\(`[^`]*`,`([^`]*)`\)/g)) labels[id] = rest
  for (const [, id, icon] of catalog.matchAll(/\{id:`([^`]+)`,label:[^{}]*?iconUrl:([\w$]+)/g)) images[id] = value(catalog, icon) ?? ''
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

  return { labels, svgs, images, letter, chatAdopters, unreadable }
}

// Reading Orca's compiled icon components without running them. Each is a React component whose JSX calls hold fixed
// attributes, `(0,p.jsx)(\`path\`,{d:\`…\`,fill:\`…\`})`, kept in variables and joined in a final `svg` call. The reader
// parses those calls and the few values they refer to: the size, the `letter` prop, `useId()` and template strings.
// Keep in step with Orca's icon components; see ORCA-SYNC.md.
type Ast =
  | { k: 'call'; tag: Ast; props: Ast } | { k: 'str'; parts: (string | { id: string })[] } | { k: 'num'; v: number }
  | { k: 'id'; name: string } | { k: 'obj'; entries: [string, Ast][] } | { k: 'arr'; items: Ast[] }
  | { k: 'lit'; v: boolean | undefined } | { k: 'useId' }

function parse(text: string, at: number): [Ast, number] {
  let i = at
  const fail = (): never => { throw new Error('Unreadable icon code at ' + i) }
  const expect = (c: string) => { if (text[i] !== c) fail(); i++ }
  function value(): Ast {
    const hook = /^[\w$]+\.useId\(\)/.exec(text.slice(i, i + 40))
    if (hook) { i += hook[0].length; return { k: 'useId' } }
    const call = /^\(0,[\w$]+\.(jsxs?|useId)\)\(/.exec(text.slice(i, i + 40))
    if (call) {
      i += call[0].length
      if (call[1] === 'useId') { expect(')'); return { k: 'useId' } }
      const tag = value(); expect(','); const props = value()
      if (text[i] === ',') { i++; value() }
      expect(')')
      return { k: 'call', tag, props }
    }
    const c = text[i]
    if (c === '`') {
      const parts: (string | { id: string })[] = []
      let chunk = ''
      for (i++; text[i] !== '`'; i++) {
        if (i >= text.length) fail()
        if (text[i] === '\\') { chunk += text[++i]; continue }
        if (text.startsWith('${', i)) {
          const id = /^\$\{([\w$]+)\}/.exec(text.slice(i))?.[1] ?? fail()
          parts.push(chunk, { id }); chunk = ''; i += id.length + 2
          continue
        }
        chunk += text[i]
      }
      i++
      parts.push(chunk)
      return { k: 'str', parts }
    }
    if (c === '"' || c === "'") {
      const end = text.indexOf(c, i + 1)
      if (end < 0) fail()
      const v = text.slice(i + 1, end); i = end + 1
      return { k: 'str', parts: [v] }
    }
    if (c === '{') {
      const entries: [string, Ast][] = []
      i++
      while (text[i] !== '}') {
        let key: string
        if (text[i] === '"') key = String((value() as { parts: string[] }).parts[0])
        else { key = /^[\w$]+/.exec(text.slice(i, i + 60))?.[0] ?? fail(); i += key.length }
        expect(':'); entries.push([key, value()])
        if (text[i] === ',') i++
      }
      i++
      return { k: 'obj', entries }
    }
    if (c === '[') {
      const items: Ast[] = []
      i++
      while (text[i] !== ']') { items.push(value()); if (text[i] === ',') i++ }
      i++
      return { k: 'arr', items }
    }
    if (text.startsWith('!0', i) || text.startsWith('!1', i)) { i += 2; return { k: 'lit', v: text[i - 1] === '0' } }
    if (text.startsWith('void 0', i)) { i += 6; return { k: 'lit', v: undefined } }
    const num = /^-?(\d+\.?\d*|\.\d+)(e-?\d+)?/.exec(text.slice(i, i + 30))
    if (num) { i += num[0].length; return { k: 'num', v: Number(num[0]) } }
    const id = /^[\w$]+/.exec(text.slice(i, i + 60))?.[0] ?? fail()
    i += id.length
    return { k: 'id', name: id }
  }
  const result = value()
  return [result, i]
}

/** Rebuilds the SVG an icon component would render, from its source text alone. */
export function readIcon(source: string, props: Props): Node {
  const env = new Map<string, Ast | string | number>()
  // `{size:n,...}=e,i=n===void 0?14:n`: the size the caller passes, or the default.
  for (const [, name, fallback] of source.matchAll(/([\w$]+)=[\w$]+===void 0\?(\d+):/g)) env.set(name, props.size ?? Number(fallback))
  const letter = /[{,]letter:([\w$]+)/.exec(source)?.[1]
  if (letter) env.set(letter, props.letter ?? '')
  // Variables holding JSX, style objects, ids and template strings. Cache reads such as `a=t[0]` are skipped.
  for (const m of source.matchAll(/(?<![\w$.\]])([\w$]+)=(?![=>])/g)) {
    try {
      const [ast, end] = parse(source, m.index! + m[0].length)
      // `o=a.replace(/:/g,'')` strips the colons from a useId value, which has none here.
      if (['call', 'obj', 'str', 'arr', 'useId'].includes(ast.k) || ast.k === 'id' && source.startsWith('.replace(', end)) env.set(m[1], ast)
    } catch { /* not a value the icon uses */ }
  }
  const root = source.lastIndexOf('`svg`')
  const start = source.lastIndexOf('(0,', root)
  if (root < 0 || start < 0) throw new Error('No svg in icon code')
  const seen = new Set<string>()
  function evaluate(ast: Ast | string | number | undefined): unknown {
    if (ast === undefined || typeof ast !== 'object') return ast
    switch (ast.k) {
      case 'num': return ast.v
      case 'lit': return ast.v
      case 'useId': return 'agent'
      case 'str': return ast.parts.map(p => typeof p === 'string' ? p : String(evaluate({ k: 'id', name: p.id }) ?? '')).join('')
      case 'arr': return ast.items.map(evaluate)
      case 'obj': return Object.fromEntries(ast.entries.map(([k, v]) => [k, evaluate(v)]))
      case 'call': return { tag: String(evaluate(ast.tag)), props: evaluate(ast.props) as Props }
      case 'id': {
        if (seen.has(ast.name)) return undefined
        seen.add(ast.name)
        try { return evaluate(env.get(ast.name)) } finally { seen.delete(ast.name) }
      }
    }
  }
  return evaluate(parse(source, start)[0]) as Node
}

const kebab = (name: string): string => ({ className: 'class', viewBox: 'viewBox' })[name] ?? name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
const escape = (v: unknown) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
function svg(node: Node): string {
  if (node == null || node === false) return ''
  if (typeof node !== 'object') return escape(node)
  if (Array.isArray(node)) return node.map(svg).join('')
  const { children, style, ...props } = node.props
  const attrs = Object.entries(props).filter(([k, v]) => v != null && v !== false && typeof v !== 'object' && k !== 'className' && k !== 'aria-hidden')
    .map(([k, v]) => ` ${kebab(k)}="${escape(v)}"`).join('')
  const css = style && typeof style === 'object' ? ` style="${Object.entries(style).map(([k, v]) => `${kebab(k)}:${typeof v === 'number' ? v + 'px' : v}`).join(';')}"` : ''
  return `<${node.tag}${attrs}${css}>${svg(children)}</${node.tag}>`
}
