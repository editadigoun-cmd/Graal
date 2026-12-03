import { useCallback, useEffect, useState } from 'react'
import { compresserPhoto } from '@/lib/imageCompression'
import { getPendingCloture, clearPendingCloture } from '@/lib/offlineCloture'
import { provisitApi, provisitUpload } from '@/lib/provisitApi'
import { useOnlineStatus } from './useOnlineStatus'

/** Synchronise la clôture hors-ligne vers Cloudflare D1 et R2 dès le retour du réseau. */
export function useOfflineClotureSync() {
  const online = useOnlineStatus()
  const [syncing, setSyncing] = useState(false)
  const [hasPending, setHasPending] = useState(false)

  const refresh = useCallback(() => {
    getPendingCloture().then(p => setHasPending(!!p)).catch(error => {
      console.error('Impossible de lire la clôture hors ligne en attente :', error)
    })
  }, [])

  useEffect(() => {
    refresh()
    window.addEventListener('graal:offline-cloture-changed', refresh)
    return () => window.removeEventListener('graal:offline-cloture-changed', refresh)
  }, [refresh])

  const flush = useCallback(async () => {
    if (syncing || !navigator.onLine) return
    const pending = await getPendingCloture()
    if (!pending) return
    const token = localStorage.getItem('provisit_access_token')
    if (!token) return

    setSyncing(true)
    try {
      const blobs = pending.photoBlobs?.length
        ? pending.photoBlobs
        : pending.photoBlob ? [pending.photoBlob] : []
      if (!blobs.length) throw new Error('La clôture en attente ne contient aucune photo.')

      const photoPaths: string[] = []
      for (let i = 0; i < blobs.length; i++) {
        const compressed = await compresserPhoto(blobs[i])
        const uploaded = await provisitUpload<{ path: string }>(
          '/api/vm/closure/photos', compressed, `fiche-${i + 1}.jpg`,
          { jour: pending.jour }, token
        )
        if (!uploaded.path) throw new Error('Le stockage Cloudflare n’a pas retourné le chemin de la photo.')
        photoPaths.push(uploaded.path)
      }

      await provisitApi('/api/vm/closure/sync', {
        token,
        method: 'POST',
        body: {
          jour: pending.jour,
          latitude: pending.latitude,
          longitude: pending.longitude,
          photo_paths: photoPaths,
          motifsLocaux: pending.motifsLocaux,
          reports: pending.reports ?? [],
          rapport: pending.rapport
        }
      })

      await clearPendingCloture()
      setHasPending(false)
    } catch (error) {
      console.error('Échec de synchronisation de la clôture Cloudflare :', error)
    } finally {
      setSyncing(false)
      refresh()
    }
  }, [syncing, refresh])

  useEffect(() => {
    if (online) void flush()
  }, [online, flush])

  return { syncing, hasPending, flush }
}
