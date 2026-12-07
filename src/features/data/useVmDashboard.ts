import { useEffect, useState } from 'react'
import { provisitApi } from '@/lib/provisitApi'
import { useAuth } from '@/features/auth/AuthProvider'

export interface VmDashboardData {
  visitesPrevues: number
  visitesRealisees: number
  visitesHorsProgramme: number
  tauxRealisation: number
  scoreCouverture: number
  scoreMensuel: number
  scoreDetail: { taux_couverture: number; ponctualite: number; execution_planning: number; discipline_clotures: number } | null
  tendance: { jour: string; taux: number }[]
  seuilMinimal: number
  loading: boolean
}

const EMPTY_DATA: Omit<VmDashboardData, 'loading'> = {
  visitesPrevues: 0, visitesRealisees: 0, visitesHorsProgramme: 0,
  tauxRealisation: 0, scoreCouverture: 0, scoreMensuel: 0, scoreDetail: null, tendance: [], seuilMinimal: 90
}

export function useVmDashboard(): VmDashboardData {
  const { session } = useAuth()
  const [data, setData] = useState(EMPTY_DATA)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const token = localStorage.getItem('provisit_access_token')
    if (!session || !token) {
      setData(EMPTY_DATA)
      setLoading(false)
      return
    }

    let active = true
    let lastLoadedAt = 0
    let inFlight: Promise<void> | null = null
    async function load() {
      if (inFlight) return inFlight
      inFlight = (async () => {
      try {
        const result = await provisitApi<Omit<VmDashboardData, 'loading'>>('/api/vm/dashboard', { token: token! })
        if (active) { lastLoadedAt = Date.now(); setData({
          ...EMPTY_DATA,
          ...result,
          scoreDetail: result.scoreDetail ?? null,
          tendance: Array.isArray(result.tendance) ? result.tendance : []
        }) }
      } catch (error) {
        console.error('[Provisit] Chargement du tableau de bord impossible:', error)
        if (active) setData(EMPTY_DATA)
      } finally {
        if (active) setLoading(false)
        inFlight = null
      }
      })()
      return inFlight
    }

    setLoading(true)
    void load()
    const refresh = () => { if (active && navigator.onLine && Date.now() - lastLoadedAt >= 120000) void load() }
    const interval = window.setInterval(refresh, 300000)
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
    }
  }, [session?.user.id ?? undefined])

  return { ...data, loading }
}