// What an HTML card's page tells us (server/shared/htmlcard/runtime.js): its height, a clicked link, Escape.
// The page is agent-written, so a message is only a hint: it is checked, and it must come from that frame.
import { onBeforeUnmount, ref, type Ref } from 'vue'
import { heightFollower } from './card-height'

export function useCardFrame(frame: Ref<HTMLIFrameElement | undefined>, opts: { onEscape?: () => void } = {}) {
  const height = ref(180)
  const follow = heightFollower()

  function onMessage(e: MessageEvent) {
    if (!frame.value || e.source !== frame.value.contentWindow) return
    const d = e.data as { tigermilkCard?: unknown; height?: unknown; url?: unknown } | null
    if (d?.tigermilkCard === 'height' && typeof d.height === 'number' && Number.isFinite(d.height)) {
      height.value = follow(d.height, e.timeStamp)
    } else if (d?.tigermilkCard === 'link' && typeof d.url === 'string' && /^https?:\/\//i.test(d.url)) {
      // Only right after a real click or key press in the page.
      if (navigator.userActivation?.isActive !== false) window.open(d.url, '_blank', 'noopener,noreferrer')
    } else if (d?.tigermilkCard === 'escape') opts.onEscape?.()
  }
  window.addEventListener('message', onMessage)
  onBeforeUnmount(() => window.removeEventListener('message', onMessage))
  return { height }
}
