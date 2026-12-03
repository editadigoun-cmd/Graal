import { useCallback, useEffect, useState } from 'react'
import { provisitApi } from '@/lib/provisitApi'
import { peekQueue, queueLength, removeFromQueue } from '@/lib/offlineQueue'
import { useOnlineStatus } from './useOnlineStatus'

/** Synchronise automatiquement la file de visites saisies hors-ligne dès le retour du réseau. */
export function useOfflineSync() {
  const online = useOnlineStatus()
  const [pending, setPending] = useState(queueLength())
  const [syncing, setSyncing] = useState(false)

  const refresh = useCallback(() => setPending(queueLength()), [])

  useEffect(() => {
    window.addEventListener('graal:offline-queue-changed', refresh)
    return () => window.removeEventListener('graal:offline-queue-changed', refresh)
  }, [refresh])

  const flush = useCallback(async () => {
    if (syncing || !online) return
    const items = peekQueue()
    if (items.length === 0) return
    setSyncing(true)
    try {
      for (const item of items) {
        // L'identifiant local stable rend la reprise idempotente après une coupure réseau
        // survenue après l'insertion serveur mais avant la confirmation locale.
        const token = localStorage.getItem('provisit_access_token')
        if (!token) break
        const payload = {
          ...item.payload,
          id: item.localId,
          horodatage: item.payload.horodatage ?? item.createdAt,
          produits_ids: item.produits
        }
        try {
          await provisitApi('/api/vm/visits', { token, method: 'POST', body: payload })
          removeFromQueue(item.localId)
        } catch (error) {
          console.warn('Visite hors ligne conservée dans la file :', error)
          break
        }
      }
    } catch (error) {
      console.error('Échec de synchronisation des visites hors ligne :', error)
    } finally {
      setSyncing(false)
      refresh()
    }
  }, [syncing, online, refresh])

  useEffect(() => {
    if (online) flush()
  }, [online, flush])

  return { online, pending, syncing, flush }
}
