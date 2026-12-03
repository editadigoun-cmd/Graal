import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Skeleton } from '@/components/ui/Skeleton'
import { StatCard } from '@/components/ui/StatCard'
import { IconUsers, IconCheckCircle, IconAlert } from '@/components/ui/icons'
import { useAuth } from '@/features/auth/AuthProvider'
import { provisitApi } from '@/lib/provisitApi'

const QUOTA_DUO_MENSUEL = 15

interface AnimationRow {
  superviseur_id: string
  full_name: string
  equipes: string[]
  nb_duo: number
  nb_duo_mois: number
  nb_reporting_vise: number
  nb_plans_soumis: number
  nb_programmes_suivis: number
  nb_points_quotidiens: number
  nb_reunions: number
  nb_challenges: number
  nb_formations: number
  nb_coaching: number
  nb_argumentaires: number
}

const PERIODES = [
  { jours: 7, label: '7 derniers jours' },
  { jours: 30, label: '30 derniers jours' },
  { jours: 90, label: '90 derniers jours' }
]

export default function IndicateursAnimation() {
  const { session } = useAuth()
  const [animation, setAnimation] = useState<AnimationRow[]>([])
  const [loading, setLoading] = useState(true)
  const [periodeJours, setPeriodeJours] = useState(30)

  useEffect(() => {
    if (!session?.access_token) return
    let active = true
    setLoading(true)
    provisitApi<{data:AnimationRow[]}>('/api/management/animation-indicators?days='+periodeJours,{token:session.access_token})
      .then(result => { if (active) setAnimation(result.data ?? []) })
      .catch(error => { console.error(error); if (active) setAnimation([]) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [periodeJours, session?.access_token])

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-ink-800 font-display">Indicateurs d'animation</h1>
          <p className="text-sm text-ink-400">Duo terrain, reporting, plans, suivi des programmes, points/réunions, challenges, formation, coaching et argumentaires par superviseur</p>
        </div>
        <select
          value={periodeJours} onChange={(e) => setPeriodeJours(Number(e.target.value))}
          className="rounded-xl border border-ink-200 px-3.5 py-2 text-sm outline-none focus:border-royal-400 focus:ring-4 focus:ring-royal-100"
        >
          {PERIODES.map((p) => <option key={p.jours} value={p.jours}>{p.label}</option>)}
        </select>
      </div>

      {!loading && animation.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          <StatCard label="Superviseurs" value={animation.length} tone="ink" icon={<IconUsers className="h-4 w-4" />} />
          <StatCard
            label={`Quota duo atteint (≥${QUOTA_DUO_MENSUEL}/mois)`}
            value={animation.filter((a) => a.nb_duo_mois >= QUOTA_DUO_MENSUEL).length}
            tone="emerald" icon={<IconCheckCircle className="h-4 w-4" />}
          />
          <StatCard
            label="En retard sur le quota"
            value={animation.filter((a) => a.nb_duo_mois < QUOTA_DUO_MENSUEL).length}
            tone="flame" icon={<IconAlert className="h-4 w-4" />}
          />
        </div>
      )}

      {loading ? (
        <Skeleton className="h-64" />
      ) : (
        <Card>
          {animation.length === 0 ? (
            <p className="text-xs text-ink-400 py-2">Aucun superviseur enregistré pour l'instant.</p>
          ) : (
            <div className="overflow-x-auto -mx-5">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-ink-100 text-xs text-ink-500">
                    <th className="px-5 py-2 text-left font-semibold">Superviseur</th>
                    <th className="px-5 py-2 text-left font-semibold">Équipes</th>
                    <th className="px-3 py-2 text-center font-semibold">Quota duo (mois en cours)</th>
                    <th className="px-3 py-2 text-center font-semibold">Duo</th>
                    <th className="px-3 py-2 text-center font-semibold">Reporting visés</th>
                    <th className="px-3 py-2 text-center font-semibold">Plans soumis</th>
                    <th className="px-3 py-2 text-center font-semibold">Programmes suivis</th>
                    <th className="px-3 py-2 text-center font-semibold">Points quotidiens</th>
                    <th className="px-3 py-2 text-center font-semibold">Réunions</th>
                    <th className="px-3 py-2 text-center font-semibold">Challenges</th>
                    <th className="px-3 py-2 text-center font-semibold">Formation</th>
                    <th className="px-3 py-2 text-center font-semibold">Coaching</th>
                    <th className="px-3 py-2 text-center font-semibold">Argumentaires</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {animation.map((a) => (
                    <tr key={a.superviseur_id}>
                      <td className="px-5 py-2.5 font-semibold text-ink-800">{a.full_name}</td>
                      <td className="px-5 py-2.5 text-ink-500">{a.equipes.join(', ') || '—'}</td>
                      <td className="px-3 py-2.5 text-center">
                        <Badge tone={a.nb_duo_mois >= QUOTA_DUO_MENSUEL ? 'success' : 'danger'}>
                          {a.nb_duo_mois}/{QUOTA_DUO_MENSUEL}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_duo}</td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_reporting_vise}</td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_plans_soumis}</td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_programmes_suivis}</td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_points_quotidiens}</td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_reunions}</td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_challenges}</td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_formations}</td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_coaching}</td>
                      <td className="px-3 py-2.5 text-center text-ink-700">{a.nb_argumentaires}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
