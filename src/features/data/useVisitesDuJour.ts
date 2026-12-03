import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '@/features/auth/AuthProvider'
import { todayBenin } from '@/lib/time'
import { getOfflineSnapshot, saveOfflineSnapshot } from '@/lib/offlineCache'
import { provisitApi } from '@/lib/provisitApi'

export interface LigneStatut {
  programme_ligne_id: string
  programme_id: string
  vm_id: string
  semaine_debut: string
  jour: string
  date_visite: string
  client_id: string
  client_nom: string
  potentiel: string | null
  specialite: string | null
  type_visite: 'MEDICAL' | 'PHARMACIE'
  programme_statut: string
  visite_id: string | null
  statut_reel: 'EN_ATTENTE' | 'NON_FAITE' | 'REALISEE' | 'HORS_PROGRAMME' | string
  reportee: boolean
  date_report: string | null
  centre: string | null
  visite_statut: string | null
  horodatage: string | null
}

export function useVisitesDuJour() {
  const { session } = useAuth()
  const [lignes, setLignes] = useState<LigneStatut[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!session) {
      setLignes([])
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    const day = todayBenin().format('YYYY-MM-DD')
    const cacheKey = `visites-du-jour:${day}`

    if (!navigator.onLine) {
      const cached = await getOfflineSnapshot<LigneStatut[]>(session.user.id, cacheKey)
      setLignes(cached?.data ?? [])
      setLoading(false)
      return
    }

    const token = localStorage.getItem('provisit_access_token')
    if (!token) {
      const cached = await getOfflineSnapshot<LigneStatut[]>(session.user.id, cacheKey)
      setLignes(cached?.data ?? [])
      setLoading(false)
      return
    }

    try {
      const result = await provisitApi<{ date: string; jour: string; lignes: LigneStatut[] }>(
        `/api/vm/today?date=${day}`, { token }
      )
      const rows = Array.isArray(result.lignes) ? result.lignes : []
      setLignes(rows)
      await saveOfflineSnapshot(session.user.id, cacheKey, rows)
    } catch (error) {
      console.error('Chargement des visites du jour via Provisit API impossible :', error)
      setError(error instanceof Error ? error.message : 'Impossible de charger les visites du jour.')
      const cached = await getOfflineSnapshot<LigneStatut[]>(session.user.id, cacheKey)
      setLignes(cached?.data ?? [])
    } finally {
      setLoading(false)
    }
  }, [session])

  useEffect(() => {
    void load()
    window.addEventListener('online', load)
    return () => window.removeEventListener('online', load)
  }, [load])

  return { lignes, loading, error, reload: load }
}
