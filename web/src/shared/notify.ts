// Browser notifications (pause/resume, gates waiting). The only module that uses the Notification API.
export const notificationsSupported = () => typeof window !== 'undefined' && 'Notification' in window

export function notificationsEnabled(): boolean {
  return notificationsSupported() && Notification.permission === 'granted'
}

export async function enableNotifications(): Promise<boolean> {
  if (!notificationsSupported()) return false
  return (await Notification.requestPermission()) === 'granted'
}

export function showNotification(title: string, body: string, onClick?: () => void) {
  if (!notificationsEnabled() || document.visibilityState === 'visible') return
  const n = new Notification(title, { body, tag: title })
  if (onClick) n.onclick = () => { window.focus(); onClick() }
}
