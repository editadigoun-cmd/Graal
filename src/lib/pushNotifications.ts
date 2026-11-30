import { Capacitor } from '@capacitor/core'
import { PushNotifications } from '@capacitor/push-notifications'
import { supabase } from './supabase'

function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4)
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)))
}

const isNativeAndroid = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'

export function isPushSupported(): boolean {
  if (isNativeAndroid()) return true
  return !Capacitor.isNativePlatform() && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export async function isSubscribedToPush(profileId?: string): Promise<boolean> {
  if (isNativeAndroid()) {
    if (!profileId) return false
    const { data, error } = await supabase.from('push_devices').select('id')
      .eq('profile_id', profileId).eq('platform', 'android').limit(1).maybeSingle()
    return !error && !!data
  }
  if (!isPushSupported()) return false
  const registration = await navigator.serviceWorker.ready
  const subscription = await registration.pushManager.getSubscription()
  return !!subscription
}

export async function subscribeToPush(profileId: string): Promise<{ ok: boolean; error?: string }> {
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
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return { ok: false, error: 'Permission refusée.' }

  const { data: param } = await supabase.from('parametres').select('value').eq('key', 'vapid_public_key').maybeSingle()
  const publicKey = param?.value as string | undefined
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

  const { error } = await supabase.from('push_subscriptions').upsert(
    { profile_id: profileId, endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth },
    { onConflict: 'endpoint' }
  )
  return error ? { ok: false, error: error.message } : { ok: true }
}

export async function unsubscribeFromPush(profileId?: string): Promise<void> {
  if (isNativeAndroid()) {
    if (profileId) await supabase.from('push_devices').delete().eq('profile_id', profileId).eq('platform', 'android')
    return
  }
  if (!isPushSupported()) return
  const registration = await navigator.serviceWorker.ready
  const subscription = await registration.pushManager.getSubscription()
  if (subscription) {
    await supabase.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint)
    await subscription.unsubscribe()
  }
}
