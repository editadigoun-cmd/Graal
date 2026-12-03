import { provisitApi } from '@/lib/provisitApi'
import { todayBenin } from '@/lib/time'
import { saveOfflineSnapshot } from '@/lib/offlineCache'
import type { Database } from '@/types/database'

type LigneStatut = Database['public']['Views']['v_lignes_avec_statut']['Row']
type ClientRow = Database['public']['Tables']['clients']['Row']

/**
 * Précharge les données du VM connecté depuis l'API Cloudflare afin de
 * permettre la consultation hors ligne des visites et du portefeuille.
 */
export async function prechargerDonneesHorsLigne(vmId: string): Promise<void> {
  if (!vmId || !navigator.onLine) return
  const token = localStorage.getItem('provisit_access_token')
  if (!token) return

  const day = todayBenin().format('YYYY-MM-DD')
  const visitsKey = `visites-du-jour:${day}`
  const [visitsResult, portfolioResult] = await Promise.allSettled([
    provisitApi<{ date: string; lignes: Array<Record<string, unknown>> }>(
      `/api/vm/today?date=${encodeURIComponent(day)}`, { token }
    ),
    provisitApi<{ data: Array<Record<string, unknown>> }>('/api/vm/portfolio', { token })
  ])

  if (visitsResult.status === 'fulfilled') {
    const rows = (visitsResult.value.lignes ?? []) as unknown as LigneStatut[]
    await saveOfflineSnapshot(vmId, visitsKey, rows)

    await Promise.all(rows.map(async row => {
      const lineId = row.programme_ligne_id
      if (!lineId) return
      try {
        const detail = await provisitApi<{ data: Record<string, unknown> }>(
          `/api/vm/line/${encodeURIComponent(String(lineId))}`, { token }
        )
        if (detail.data) {
          await saveOfflineSnapshot(vmId, `programme-ligne:${lineId}`, detail.data)
        }
      } catch (error) {
        console.warn('Préchargement du détail de visite hors ligne impossible :', error)
      }
    }))
  } else {
    console.warn('Préchargement des visites hors ligne impossible :', visitsResult.reason)
  }

  if (portfolioResult.status === 'fulfilled') {
    const clients = (portfolioResult.value.data ?? [])
      .map(row => ({
        ...row,
        id: String(row.client_id ?? row.id ?? ''),
        nom: String(row.nom ?? ''),
        actif: row.actif === undefined ? true : Boolean(row.actif)
      }))
      .filter(row => row.id && row.actif)
      .sort((a, b) => String(a.nom ?? '').localeCompare(String(b.nom ?? ''), 'fr')) as unknown as ClientRow[]
    await saveOfflineSnapshot(vmId, 'hors-programme-portefeuille', clients)
  } else {
    console.warn('Préchargement du portefeuille hors ligne impossible :', portfolioResult.reason)
  }
}
