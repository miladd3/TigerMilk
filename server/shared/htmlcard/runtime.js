// Runs inside every HTML card. Adapted from T3 Code (packages/shared/src/htmlRender/bootstrap.js,
// github.com/pingdotgg/t3code), MIT, Copyright (c) 2026 T3 Tools Inc. License: LICENSE-t3code in this folder.
// The page can't reach Tigermilk (opaque origin), so it posts its height and clicked links to the page around it.
{
  const framed = window.parent !== window
  if (location.hash === '#card') document.documentElement.dataset.card = ''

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
    let last
    const measure = () => {
      const root = document.documentElement
      const box = root.getBoundingClientRect().height
      const height = Math.ceil(root.scrollHeight > root.clientHeight ? Math.max(root.scrollHeight, box) : box)
      if (height === last) return
      last = height
      window.parent.postMessage({ tigermilkCard: 'height', height }, '*')
    }
    const observer = new ResizeObserver(measure)
    observer.observe(document.documentElement)
    document.addEventListener('DOMContentLoaded', () => {
      if (document.body) observer.observe(document.body)
      measure()
    })
    window.addEventListener('load', measure)
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') window.parent.postMessage({ tigermilkCard: 'escape' }, '*')
    })
  }
}
