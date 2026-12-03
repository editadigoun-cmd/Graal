import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Skeleton } from '@/components/ui/Skeleton'
import { IconSearch, IconUsers } from '@/components/ui/icons'
import { provisitApi } from '@/lib/provisitApi'
import { useAuth } from '@/features/auth/AuthProvider'

type Client = {
  id: string
  nom: string
  centre: string | null
  specialite: string
  potentiel: string
  secteur: string
}

export default function ManagementPortefeuille() {
  const { profile } = useAuth()
  const [clients, setClients] = useState<Client[]>([])
  const [visites, setVisites] = useState(0)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)

  async function load() {
    if (!profile?.id) { setLoading(false); return }
    try {
      const token = localStorage.getItem('provisit_access_token')
      if (!token) throw new Error('Session Cloudflare introuvable.')
      const result = await provisitApi<{ data: Client[]; visites: number }>('/api/management/portfolio', { token })
      setLoadError(null)
      setClients(result.data ?? [])
      setVisites(result.visites ?? 0)
    } catch (error) {
      console.error('Chargement du portefeuille Cloudflare impossible :', error)
      setLoadError(error instanceof Error ? error.message : 'Impossible de charger le portefeuille.')
      setClients([])
      setVisites(0)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [profile?.id])

  const filtered = clients.filter((c) => {
    const q = search.toLowerCase().trim()
    return !q || c.nom.toLowerCase().includes(q) || (c.centre ?? '').toLowerCase().includes(q)
  })

  if (loading) return <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-64" /></div>

  const objectif = 8
  const reste = Math.max(0, objectif - visites)

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-ink-800 font-display">Mon portefeuille</h1>
        <p className="text-sm text-ink-400">Portefeuille personnel du superviseur et visites terrain</p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <div className="rounded-2xl bg-royal-600 text-white p-4">
          <p className="text-xs opacity-80">Visites aujourd'hui</p>
          <p className="mt-1 text-2xl font-extrabold">{visites}/8</p>
          <p className="text-[11px] opacity-80">{reste ? `${reste} visite(s) restante(s)` : 'Objectif atteint'}</p>
        </div>
        <div className="rounded-2xl bg-white border border-ink-100 p-4">
          <p className="text-xs text-ink-400">Portefeuille</p>
          <p className="mt-1 text-2xl font-extrabold text-ink-800">{clients.length}</p>
          <p className="text-[11px] text-ink-400">client(s) affecté(s)</p>
        </div>
        <div className="rounded-2xl bg-white border border-ink-100 p-4 col-span-2 md:col-span-1">
          <p className="text-xs text-ink-400">Progression</p>
          <p className="mt-1 text-2xl font-extrabold text-ink-800">{Math.min(100, Math.round(visites / objectif * 100))}%</p>
          <p className="text-[11px] text-ink-400">objectif quotidien</p>
        </div>
      </div>

      <Card className="flex items-center gap-3">
        <IconSearch className="h-4 w-4 text-ink-300" />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Rechercher un client ou centre…" className="w-full outline-none text-sm" />
      </Card>

      {loadError && <Card className="border border-red-200 bg-red-50 text-sm text-red-700">{loadError}</Card>}

      <div className="space-y-2.5">
        {filtered.map((client) => (
          <Card key={client.id}>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink-800 truncate">{client.nom}</p>
              <p className="text-[11px] text-ink-400">{client.centre ?? 'Centre non renseigné'} · {client.specialite}</p>
              <div className="mt-2 flex gap-1.5 flex-wrap">
                <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[10px] font-semibold text-ink-500">{client.potentiel}</span>
                <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[10px] font-semibold text-ink-500">Secteur {client.secteur}</span>
              </div>
            </div>
          </Card>
        ))}
        {filtered.length === 0 && <Card className="py-10 text-center text-xs text-ink-400"><IconUsers className="mx-auto h-7 w-7 mb-2" />Aucun client dans le portefeuille du superviseur.</Card>}
      </div>
    </div>
  )
}
