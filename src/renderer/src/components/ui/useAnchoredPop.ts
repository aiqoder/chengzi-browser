import { nextTick, onBeforeUnmount, ref, watch, type CSSProperties, type Ref } from 'vue'

/**
 * 锚定浮层的定位内核：把浮层用 fixed 位置贴在锚点下方（空间不足时自动翻到上方）。
 * 单独使用不太方便，常规场景请直接用 components/ui/UiPopover.vue。
 */
export function useAnchoredPop(
  open: Ref<boolean>,
  anchor: Ref<HTMLElement | null>,
  pop: Ref<HTMLElement | null>,
  matchWidth: () => boolean,
  limits: { maxHeight?: number; maxWidth?: number; zIndex?: number; gap?: number; compact?: boolean } = {}
): { style: Ref<CSSProperties>; prepare: () => void } {
  const capHeight = limits.maxHeight ?? 280
  const capWidth = limits.maxWidth ?? 320
  const zIndex = limits.zIndex ?? 4000
  const gap = limits.gap ?? 6
  const compact = limits.compact ?? false
  const style = ref<CSSProperties>({
    position: 'fixed',
    zIndex
  })
  let listening: Window | undefined
  let observer: ResizeObserver | null = null

  function sizeStyle(rect: DOMRect): Pick<CSSProperties, 'minWidth' | 'width' | 'maxWidth'> {
    if (matchWidth()) {
      return { minWidth: `${Math.round(rect.width)}px`, width: `${Math.round(rect.width)}px` }
    }
    return {
      // compact：二级菜单按内容收窄，不跟整行锚点同宽
      minWidth: compact ? undefined : `${Math.round(rect.width)}px`,
      width: 'max-content',
      maxWidth: `min(${capWidth}px, calc(100vw - 16px))`
    }
  }

  function place(): void {
    const trigger = anchor.value
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const viewport = trigger.ownerDocument.defaultView ?? window
    const node = pop.value
    const margin = 8
    const height = node?.offsetHeight ?? 0
    const naturalWidth = node?.scrollWidth ?? rect.width
    const width = matchWidth()
      ? rect.width
      : Math.min(compact ? naturalWidth : Math.max(rect.width, naturalWidth), capWidth)
    const spaceBelow = viewport.innerHeight - rect.bottom - margin
    const spaceAbove = rect.top - margin
    const openUp = height > 0 && spaceBelow < height && spaceAbove > spaceBelow
    const available = Math.max(120, openUp ? spaceAbove - gap : spaceBelow - gap)
    let top = openUp ? rect.top - gap - height : rect.bottom + gap
    const maxTop = Math.max(margin, viewport.innerHeight - margin - height)
    top = Math.min(Math.max(margin, top), maxTop)
    let left = rect.left
    if (left + width > viewport.innerWidth - margin) left = viewport.innerWidth - margin - width
    left = Math.max(margin, left)
    style.value = {
      position: 'fixed',
      top: `${Math.round(top)}px`,
      left: `${Math.round(left)}px`,
      ...sizeStyle(rect),
      maxHeight: `${Math.min(capHeight, Math.round(available))}px`,
      zIndex
    }
  }

  function prepare(): void {
    const trigger = anchor.value
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    style.value = {
      position: 'fixed',
      top: `${Math.round(rect.bottom + gap)}px`,
      left: `${Math.round(rect.left)}px`,
      ...sizeStyle(rect),
      maxHeight: `${capHeight}px`,
      zIndex
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !open.value || !pop.value) return
    // 只让最上层（后打开的）浮层响应 Esc，避免二级弹窗连同父层一起关掉。
    const top = [...pop.value.ownerDocument.querySelectorAll('.ui-popover')].at(-1)
    if (top && top !== pop.value) return
    event.preventDefault()
    event.stopPropagation()
    open.value = false
  }

  function bind(): void {
    if (listening) return
    listening = anchor.value?.ownerDocument.defaultView ?? window
    listening.addEventListener('scroll', place, true)
    listening.addEventListener('resize', place)
    listening.addEventListener('keydown', onKeydown, true)
    if (pop.value) {
      observer = new ResizeObserver(() => place())
      observer.observe(pop.value)
    }
  }

  function unbind(): void {
    if (!listening) return
    observer?.disconnect()
    observer = null
    listening.removeEventListener('scroll', place, true)
    listening.removeEventListener('resize', place)
    listening.removeEventListener('keydown', onKeydown, true)
    listening = undefined
  }

  watch(
    open,
    async (value) => {
      if (!value) {
        unbind()
        return
      }
      await nextTick()
      place()
      await nextTick()
      place()
      bind()
    },
    { flush: 'post' }
  )

  onBeforeUnmount(unbind)

  return { style, prepare }
}
