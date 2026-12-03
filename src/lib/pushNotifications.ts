import { Capacitor } from '@capacitor/core'
import { PushNotifications } from '@capacitor/push-notifications'
import { provisitApi } from './provisitApi'

function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4)
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)))
}

const isNativeAndroid = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'
const accessToken = () => localStorage.getItem('provisit_access_token')

export function isPushSupported(): boolean {
  if (isNativeAndroid()) return true
  return !Capacitor.isNativePlatform() && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export async function isSubscribedToPush(_profileId?: string): Promise<boolean> {
  if (!isPushSupported()) return false
  if (isNativeAndroid()) {
    const token = accessToken()
    if (!token) return false
    try {
      const result = await provisitApi<{ subscribed: boolean }>('/api/push/devices', { token })
      return Boolean(result.subscribed)
    } catch { return false }
  }
  const registration = await navigator.serviceWorker.ready
  return Boolean(await registration.pushManager.getSubscription())
}

export async function subscribeToPush(_profileId: string): Promise<{ ok: boolean; error?: string }> {
  if (isNativeAndroid()) {
    try {
      let permission = await PushNotifications.checkPermissions()
      if (permission.receive === 'prompt' || permission.receive === 'prompt-with-rationale') {
        permission = await PushNotifications.requestPermissions()
      }
      if (permission.receive !== 'granted') return { ok: false, error: 'Autorisation de notification refusée sur Android.' }
      await PushNotifications.register()
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Impossible d’activer les notifications Android.' }
    }
  }

  if (!isPushSupported()) return { ok: false, error: 'Non supporté sur ce navigateur.' }
  const token = accessToken()
  if (!token) return { ok: false, error: 'Session Provisit expirée. Reconnectez-vous.' }
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return { ok: false, error: 'Permission refusée.' }

  const { publicKey } = await provisitApi<{ publicKey: string | null }>('/api/push/config')
  if (!publicKey) return { ok: false, error: 'Notifications push non configurées côté serveur.' }

  const registration = await navigator.serviceWorker.ready
  let subscription = await registration.pushManager.getSubscription()
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource
    })
  }

  const json = subscription.toJSON()
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return { ok: false, error: 'Abonnement invalide.' }

  try {
    await provisitApi('/api/push/subscriptions', {
      token, method: 'POST',
      body: { endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth }
    })
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Enregistrement de l’abonnement impossible.' }
  }
}

export async function unsubscribeFromPush(_profileId?: string): Promise<void> {
  const token = accessToken()
  if (isNativeAndroid()) {
    if (token) await provisitApi('/api/push/devices', { token, method: 'DELETE', body: {} })
    return
  }
  if (!isPushSupported()) return
  const registration = await navigator.serviceWorker.ready
  const subscription = await registration.pushManager.getSubscription()
  if (subscription) {
    if (token) await provisitApi('/api/push/subscriptions', {
      token, method: 'DELETE', body: { endpoint: subscription.endpoint }
    })
    await subscription.unsubscribe()
  }
}
