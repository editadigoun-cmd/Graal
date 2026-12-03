import { useEffect } from 'react'
import { Capacitor } from '@capacitor/core'
import { PushNotifications } from '@capacitor/push-notifications'
import { provisitApi } from '@/lib/provisitApi'
import { useAuth } from '@/features/auth/AuthProvider'

/**
 * Enregistre l'appareil Android auprès de Firebase Cloud Messaging et rattache
 * son token au compte Provisit via l’API Cloudflare.
 */
export function PushRegistration() {
  const { session, profile } = useAuth()

  useEffect(() => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android' || !session || !profile) return

    let active = true
    const listeners: Array<{ remove: () => Promise<void> }> = []

    const register = async () => {
      try {
        const registrationListener = await PushNotifications.addListener('registration', async ({ value }) => {
          if (!active || !value) return
          try {
            const token = localStorage.getItem('provisit_access_token')
            if (!token) return
            await provisitApi('/api/push/devices', { token, method: 'POST', body: { token: value } })
          } catch (error) {
            console.error('[Provisit] Enregistrement du token push impossible:', error)
          }
        })
        listeners.push(registrationListener)

        const errorListener = await PushNotifications.addListener('registrationError', (error) => {
          console.error('[Provisit] Échec de l’inscription Firebase:', error)
        })
        listeners.push(errorListener)

        const receivedListener = await PushNotifications.addListener('pushNotificationReceived', (notification) => {
          console.info('[Provisit] Notification reçue:', notification.title ?? notification.id)
        })
        listeners.push(receivedListener)

        const actionListener = await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
          const path = action.notification.data?.url
          if (typeof path === 'string' && path.startsWith('/')) window.location.assign(path)
        })
        listeners.push(actionListener)

        let permission = await PushNotifications.checkPermissions()
        if (permission.receive === 'prompt' || permission.receive === 'prompt-with-rationale') {
          permission = await PushNotifications.requestPermissions()
        }
        if (permission.receive !== 'granted') {
          console.info('[Provisit] Notifications désactivées par l’utilisateur.')
          return
        }

        await PushNotifications.createChannel({
          id: 'provisit-general',
          name: 'Notifications Provisit',
          description: 'Alertes et informations de votre activité Provisit',
          importance: 4,
          visibility: 1,
          vibration: true
        })
        await PushNotifications.register()
      } catch (error) {
        console.error('[Provisit] Initialisation des notifications impossible:', error)
      }
    }

    void register()
    return () => {
      active = false
      for (const listener of listeners) void listener.remove()
    }
  }, [session?.user.id, profile?.id])

  return null
}
