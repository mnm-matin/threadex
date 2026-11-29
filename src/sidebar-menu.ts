export interface MenuItem {
  label: string
  run?: () => void
  children?: MenuItem[]
  checked?: boolean
  checkType?: 'checkbox' | 'radio'
  disabled?: boolean
  icon?: () => HTMLElement
}
export type Entry = MenuItem | null

export function controls(menu: HTMLElement) {
  let anchor: HTMLElement | null = null
  let stack: { entries: Entry[]; opener?: MenuItem }[] = []
  function close(focus = false) {
    anchor?.setAttribute('aria-expanded', 'false')
    anchor?.closest('.line')?.classList.remove('menu-open')
    if (focus && anchor?.isConnected) anchor.focus()
    menu.hidden = true
    anchor = null
    stack = []
  }
  function place() {
    if (!anchor) return
    const bounds = anchor.getBoundingClientRect()
    const x = Math.max(4, Math.min(bounds.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 4))
    const y =
      bounds.bottom + menu.offsetHeight + 4 <= innerHeight
        ? bounds.bottom + 2
        : Math.max(4, Math.min(bounds.top - menu.offsetHeight - 2, innerHeight - menu.offsetHeight - 4))
    menu.style.left = x + 'px'
    menu.style.top = y + 'px'
  }
  function goBack() {
    const submenu = stack.pop()
    draw(submenu?.opener)
  }
  function draw(focusedItem?: MenuItem) {
    menu.replaceChildren()
    const { entries, opener } = stack[stack.length - 1]
    const back: MenuItem | undefined = opener && { label: '‹  Back' }
    const target = focusedItem ?? entries.find((item) => item && !item.disabled) ?? back
    let focusButton: HTMLButtonElement | undefined
    for (const item of back ? [back, null, ...entries] : entries) {
      if (!item) {
        menu.append(document.createElement('hr'))
        continue
      }
      const button = document.createElement('button')
      button.className = 'menu-item'
      button.disabled = !!item.disabled
      button.tabIndex = -1
      button.setAttribute(
        'role',
        item.checked === undefined ? 'menuitem' : 'menuitem' + (item.checkType ?? 'radio')
      )
      if (item.checked !== undefined) button.setAttribute('aria-checked', String(item.checked))
      if (item.icon) button.append(item.icon())
      const label = document.createElement('span')
      label.textContent = item.label
      button.append(label)
      if (item.children || item.checked) {
        const mark = document.createElement('span')
        mark.className = 'mark'
        mark.setAttribute('aria-hidden', 'true')
        mark.textContent = item.children ? '›' : '✓'
        button.append(mark)
      }
      if (item.children) button.setAttribute('aria-haspopup', 'menu')
      button.onclick = () => {
        if (item.children) {
          stack.push({ entries: item.children, opener: item })
          draw()
          return
        }
        if (item === back) {
          goBack()
          return
        }
        close(true)
        item.run?.()
      }
      menu.append(button)
      if (item === target) focusButton = button
    }
    place()
    focusButton?.focus()
  }
  menu.onkeydown = (e) => {
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const idx = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (stack.length > 1) goBack()
      else close(true)
    } else if (e.key === 'Tab') {
      // Let the browser continue tabbing from the trigger's position in the sidebar.
      close(true)
    } else if (e.key === 'ArrowLeft' && stack.length > 1) {
      e.preventDefault()
      goBack()
    } else if (e.key === 'ArrowRight' && items[idx]?.hasAttribute('aria-haspopup')) {
      e.preventDefault()
      items[idx].click()
    } else if (['ArrowDown', 'ArrowUp', 'End', 'Home'].includes(e.key)) {
      e.preventDefault()
      items[
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? items.length - 1
            : (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      ]?.focus()
    }
  }
  document.addEventListener('pointerdown', (e) => {
    if (anchor && !menu.contains(e.target as Node) && !anchor.contains(e.target as Node)) close()
  })
  window.addEventListener('resize', place)
  document.addEventListener(
    'scroll',
    (e) => {
      if (!menu.contains(e.target as Node)) place()
    },
    true
  )
  return {
    close,
    open(next: HTMLElement, entries: Entry[]) {
      if (anchor === next) {
        close(true)
        return
      }
      close()
      anchor = next
      stack = [{ entries }]
      next.setAttribute('aria-expanded', 'true')
      next.closest('.line')?.classList.add('menu-open')
      menu.hidden = false
      draw()
    },
    get active() {
      return !!anchor
    }
  }
}
