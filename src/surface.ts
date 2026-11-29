// Orca paints its right sidebar with `--sidebar`, which plugin frames do not receive (only the tokens in
// plugin-theme-tokens.md#frame-css-variables reach them), and the area behind a panel with `--background`.
// So the panel paints the sidebar colour itself: Orca's built-in themes use fixed values, and other themes
// default to the foreground mixed 8% into the background, as that reference documents.
const builtIn: Record<string, string> = { '#ffffff|#0a0a0a': '#fafafa', '#0a0a0a|#f0f0f0': '#171717' }
// Orca's `--sidebar-accent`, the hover fill of sidebar rows, is not passed to frames either. Its built-in themes fix it
// (main.css); other themes default it to `--accent`, which frames do receive.
const builtInAccent: Record<string, string> = { '#ffffff|#0a0a0a': '#f5f5f5', '#0a0a0a|#f0f0f0': '#262626' }

function hex(color: string) {
  const probe = document.createElement('canvas').getContext('2d')
  if (!probe || !color) return ''
  probe.fillStyle = '#000'
  probe.fillStyle = color
  return probe.fillStyle.toLowerCase()
}

function paint() {
  const style = getComputedStyle(document.documentElement)
  const root = document.documentElement.style
  const theme = hex(style.getPropertyValue('--orca-background').trim()) + '|' + hex(style.getPropertyValue('--orca-foreground').trim())
  root.setProperty('--sidebar-accent', style.getPropertyValue('--orca-sidebar-accent').trim() ? 'var(--orca-sidebar-accent)'
    : builtInAccent[theme] || 'var(--orca-accent, color-mix(in srgb, var(--fg) 12%, transparent))')
  if (style.getPropertyValue('--orca-sidebar').trim()) return root.setProperty('--surface', 'var(--orca-sidebar)')
  root.setProperty('--surface', builtIn[theme] ||
    'color-mix(in srgb, var(--orca-foreground, CanvasText) 8%, var(--orca-background, Canvas))')
}

/** Keeps `--surface` and `--sidebar-accent` equal to Orca's sidebar colours, including when the theme changes. */
export function followSidebarColour() {
  paint()
  new MutationObserver(paint).observe(document.head, { subtree: true, childList: true, characterData: true })
}
