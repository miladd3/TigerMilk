// Runs inside every HTML card. Adapted from T3 Code (packages/shared/src/htmlRender/bootstrap.js,
// github.com/pingdotgg/t3code), MIT, Copyright (c) 2026 T3 Tools Inc. License: LICENSE-t3code in this folder.
// The page can't reach TigerMilk (opaque origin), so it posts its height and clicked links to the page around it.
{
  const framed = window.parent !== window
  if (location.hash === '#card') document.documentElement.dataset.card = ''

  // Without an origin of its own a page has no storage, and just touching it throws. Give it one that lasts until reload.
  class MemoryStorage {
    getItem(key) { return Object.hasOwn(this, key) ? String(this[key]) : null }
    setItem(key, value) { this[key] = String(value) }
    removeItem(key) { delete this[key] }
    clear() { for (const key of Object.keys(this)) delete this[key] }
    key(n) { return Object.keys(this)[n] ?? null }
    get length() { return Object.keys(this).length }
  }
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      void window[name]
    } catch {
      Object.defineProperty(window, name, { value: new MemoryStorage(), configurable: true })
    }
  }

  document.addEventListener('click', (event) => {
    if (!event.isTrusted) return
    const link = event.composedPath().find((node) => node.matches?.('a[href]'))
    if (!link) return
    let url
    try {
      url = new URL(link.getAttribute('href'), document.baseURI)
    } catch {
      return
    }
    if (!/^https?:$/.test(url.protocol) || url.href.split('#')[0] === location.href.split('#')[0]) return
    if (!framed) {
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      return
    }
    event.preventDefault()
    window.parent.postMessage({ tigermilkCard: 'link', url: url.href }, '*')
  }, true)

  if (framed) {
    const self = document.currentScript
    // A page laid out by the height of its window can't be in a frame that follows the height of the page.
    const usesWindowHeight = () => {
      const unit = /[\s:(,+*/-]\d*\.?\d+[dsl]?v(?:h|b|min|max)\b/
      return [...document.querySelectorAll('style')].some((s) => unit.test(s.textContent))
        || [...document.querySelectorAll('[style*="v"]')].some((e) => unit.test(`:${e.getAttribute('style')}`))
        || [...document.scripts].some((s) => s !== self && /\binnerHeight\b/.test(s.textContent))
    }
    let last
    const measure = (event) => {
      const root = document.documentElement
      const box = root.getBoundingClientRect().height
      const height = Math.ceil(root.scrollHeight > root.clientHeight ? Math.max(root.scrollHeight, box) : box)
      // On load always: styles made by a script can be there only now.
      if (height === last && event?.type !== 'load') return
      last = height
      window.parent.postMessage({
        tigermilkCard: 'height',
        height,
        width: root.scrollWidth > root.clientWidth + 1 ? root.scrollWidth : 0,
        windowed: usesWindowHeight(),
        used: navigator.userActivation?.hasBeenActive === true,
      }, '*')
    }
    const observer = new ResizeObserver(() => measure())
    observer.observe(document.documentElement)
    document.addEventListener('DOMContentLoaded', () => {
      if (document.body) observer.observe(document.body)
      measure()
    })
    window.addEventListener('load', measure)
    // The card has a fixed height now: the page scrolls inside it.
    window.addEventListener('message', (event) => {
      if (event.source === window.parent && event.data?.tigermilkCard === 'window') delete document.documentElement.dataset.card
    })
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') window.parent.postMessage({ tigermilkCard: 'escape' }, '*')
    })
  }
}
