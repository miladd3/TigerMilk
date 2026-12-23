// What an HTML card's page tells us (server/shared/htmlcard/runtime.js): its size, a clicked link, Escape.
// The page is agent-written, so a message is only a hint: it is checked, and it must come from that frame.
import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { cardBox, heightFollower, isBig } from './card-height'

interface Options {
  onEscape?: () => void
  /** The element the frame must fit in. */
  card?: Ref<HTMLElement | undefined>
  /** Always as tall as the page, never zoomed out. */
  whole?: boolean
}

export function useCardFrame(frame: Ref<HTMLIFrameElement | undefined>, opts: Options = {}) {
  const height = ref(180)
  const wide = ref(0)
  const big = ref(false)
  const cardWidth = ref(0)
  const follow = heightFollower()
  const isSize = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

  function onSize(d: { height: number; width?: unknown; windowed?: unknown; used?: unknown }, now: number) {
    height.value = follow(d.height, now)
    if (opts.whole || !cardWidth.value) return
    // Not after a click in the page: opening a detail must not change the whole layout.
    if (!big.value && d.used !== true) {
      // Only once: a page a bit wider than its window would grow each time.
      if (!wide.value && isSize(d.width)) wide.value = Math.max(0, d.width)
      big.value = d.windowed === true || isBig(d.height, cardWidth.value)
    }
    if (big.value) frame.value?.contentWindow?.postMessage({ tigermilkCard: 'window' }, '*')
  }

  function onMessage(e: MessageEvent) {
    if (!frame.value || e.source !== frame.value.contentWindow) return
    const d = e.data as { tigermilkCard?: unknown; height?: unknown; url?: unknown } | null
    if (d?.tigermilkCard === 'height' && isSize(d.height)) {
      onSize({ ...d, height: d.height }, e.timeStamp)
    } else if (d?.tigermilkCard === 'link' && typeof d.url === 'string' && /^https?:\/\//i.test(d.url)) {
      // Only right after a real click or key press in the page.
      if (navigator.userActivation?.isActive !== false) window.open(d.url, '_blank', 'noopener,noreferrer')
    } else if (d?.tigermilkCard === 'escape') opts.onEscape?.()
  }
  window.addEventListener('message', onMessage)

  let observer: ResizeObserver | undefined
  onMounted(() => {
    const card = opts.card?.value
    if (!card) return
    cardWidth.value = card.clientWidth
    observer = new ResizeObserver(() => { cardWidth.value = card.clientWidth })
    observer.observe(card)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('message', onMessage)
    observer?.disconnect()
  })

  /** Styles for the frame. Zooming out doesn't change the room it takes, so margins take back the rest. */
  const frameStyle = computed(() => {
    const box = cardWidth.value ? cardBox({ height: height.value, wide: wide.value, big: big.value }, cardWidth.value) : undefined
    if (!box || box.scale === 1) return { height: `${box?.height ?? height.value}px` }
    return {
      width: `${box.width}px`,
      height: `${box.height}px`,
      transform: `scale(${box.scale})`,
      marginRight: `${cardWidth.value - box.width}px`,
      marginBottom: `${box.height * (box.scale - 1)}px`,
    }
  })
  return { frameStyle }
}
