import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { PotentielBadge } from '@/components/ui/Badge'
import { Skeleton } from '@/components/ui/Skeleton'
import { IconChevronLeft, IconClock, IconMapPin, IconAlert } from '@/components/ui/icons'
import { provisitApi } from '@/lib/provisitApi'
import { useAuth } from '@/features/auth/AuthProvider'
import dayjs from 'dayjs'

type Client = {
  id: string; nom: string; centre: string | null; specialite: string; potentiel: string
  secteur: string; contacts: string | null; jour_heure_habituel: string | null
  observations: string | null; frequence_visite_mensuelle: number
}
type Visite = {
  id: string; jour: string; type_visite: string; hors_programme: number
  latitude: number | null; longitude: number | null
}
type ClientFreq = {
  visites_mois_courant: number; frequence_visite_mensuelle: number
  frequence_respectee: boolean; derniere_visite: string | null; prochaine_visite_due: string | null
}
type Justification = { id: string; justification: string; updated_at: string }

export default function ClientDetail() {
  const { clientId } = useParams()
  const { session } = useAuth()
  const [client, setClient] = useState<Client | null>(null)
  const [freq, setFreq] = useState<ClientFreq | null>(null)
  const [visites, setVisites] = useState<Visite[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [justification, setJustification] = useState<Justification | null>(null)
  const [justificationTexte, setJustificationTexte] = useState('')
  const [savingJustification, setSavingJustification] = useState(false)

  useEffect(() => {
    if (!clientId || !session?.access_token) return
    let active = true
    setLoading(true)
    setError('')
    provisitApi<{client:Client;freq:ClientFreq;visites:Visite[];justification:Justification|null}>(
      '/api/vm/client/' + encodeURIComponent(clientId),
      { token: session.access_token }
    ).then(data => {
      if (!active) return
      setClient(data.client)
      setFreq(data.freq)
      setVisites(data.visites ?? [])
      setJustification(data.justification)
      setJustificationTexte(data.justification?.justification ?? '')
    }).catch(e => {
      if (active) setError(e instanceof Error ? e.message : 'Impossible de charger cette fiche client.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [clientId, session?.access_token])

  async function enregistrerJustification() {
    if (!clientId || !session?.access_token || !justificationTexte.trim()) return
    setSavingJustification(true)
    setError('')
    try {
      const data = await provisitApi<{justification:Justification}>(
        '/api/vm/client/' + encodeURIComponent(clientId),
        { token: session.access_token, method: 'POST', body: { justification: justificationTexte.trim() } }
      )
      setJustification(data.justification)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'La justification n’a pas pu être enregistrée.')
    } finally {
      setSavingJustification(false)
    }
  }

  if (loading) return <div className="space-y-3 mt-2"><Skeleton className="h-32" /><Skeleton className="h-48" /></div>
  if (!client) return <div className="mt-6 space-y-3 text-center"><p className="text-sm text-ink-400">{error || 'Client introuvable ou non affecté à votre portefeuille.'}</p><Link to="/app/portefeuille" className="text-sm font-semibold text-royal-600">Retour au portefeuille</Link></div>

  return (
    <div className="space-y-5 mt-2 pb-6">
      <div className="flex items-start gap-3">
        <Link to="/app/portefeuille" aria-label="Retour au portefeuille" className="mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-ink-100 bg-white text-ink-500 shadow-sm transition-colors hover:bg-royal-50 hover:text-royal-700"><IconChevronLeft className="h-5 w-5" /></Link>
        <div className="min-w-0"><p className="text-[11px] font-bold uppercase tracking-[0.16em] text-royal-600">Fiche client</p><h1 className="provisit-page-title mt-1 truncate">{client.nom}</h1><p className="mt-1 text-xs text-ink-400">{client.centre || "Informations et historique des visites"}</p></div>
      </div>

      {error && <p role="alert" className="rounded-xl bg-flame-50 px-3 py-2 text-xs text-flame-700">{error}</p>}

      <Card className="border border-ink-100 bg-white shadow-sm">
        <div className="flex items-center justify-between">
          <PotentielBadge potentiel={client.potentiel} />
          <span className="text-xs font-semibold text-ink-500">Secteur {client.secteur}</span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
          <div><p className="text-[11px] text-ink-400">Spécialité</p><p className="font-semibold text-ink-700">{client.specialite}</p></div>
          <div><p className="text-[11px] text-ink-400">Centre</p><p className="font-semibold text-ink-700">{client.centre || '—'}</p></div>
          <div><p className="text-[11px] text-ink-400">Contacts</p><p className="font-semibold text-ink-700">{client.contacts || '—'}</p></div>
          <div><p className="text-[11px] text-ink-400">Jour habituel</p><p className="font-semibold text-ink-700">{client.jour_heure_habituel || '—'}</p></div>
        </div>
        {client.observations && <p className="mt-3 rounded-xl bg-ink-50 p-3 text-xs text-ink-600">{client.observations}</p>}
      </Card>

      <Card className="border border-ink-100 bg-white shadow-sm">
        <p className="text-sm font-bold text-ink-800 mb-3">Respect de la fréquence de visite</p>
        <div className="flex items-center justify-between text-sm">
          <span className="text-ink-500">Ce mois</span>
          <span className={`font-bold ${freq?.frequence_respectee ? 'text-emerald-600' : 'text-flame-600'}`}>
            {freq?.visites_mois_courant ?? 0} / {freq?.frequence_visite_mensuelle ?? '—'} visite(s)
          </span>
        </div>
        <div className="mt-2 h-2 rounded-full bg-ink-100 overflow-hidden">
          <div className={`h-full rounded-full ${freq?.frequence_respectee ? 'bg-emerald-500' : 'bg-flame-500'}`} style={{ width: `${Math.min(100, ((freq?.visites_mois_courant ?? 0) / (freq?.frequence_visite_mensuelle || 1)) * 100)}%` }} />
        </div>
        <div className="mt-3 flex items-center justify-between text-xs text-ink-400">
          <span>Dernière visite : {freq?.derniere_visite ? dayjs(freq.derniere_visite).format('DD/MM/YYYY') : 'jamais'}</span>
          {freq?.prochaine_visite_due && <span>Prochaine due : {dayjs(freq.prochaine_visite_due).format('DD/MM')}</span>}
        </div>
      </Card>

      {freq && !freq.frequence_respectee && (
        <Card className="border border-flame-200 bg-flame-50/50">
          <div className="flex items-center gap-2 mb-2">
            <IconAlert className="h-4 w-4 text-flame-600 flex-shrink-0" />
            <p className="text-sm font-bold text-flame-700">Fréquence non respectée ce mois — justification requise</p>
          </div>
          <textarea value={justificationTexte} onChange={(e) => setJustificationTexte(e.target.value)} rows={3} placeholder="Expliquez pourquoi ce client n'a pas été visité selon la fréquence attendue…" className="w-full rounded-xl border border-flame-200 bg-white px-3 py-2 text-sm outline-none focus:border-flame-400 focus:ring-4 focus:ring-flame-100" />
          <div className="mt-2 flex items-center justify-between gap-2">
            {justification && <p className="text-[10px] text-ink-400">Enregistrée le {dayjs(justification.updated_at).format('DD/MM/YYYY à HH:mm')}</p>}
            <Button size="sm" loading={savingJustification} disabled={!justificationTexte.trim()} onClick={enregistrerJustification} className="ml-auto">{justification ? 'Mettre à jour' : 'Enregistrer la justification'}</Button>
          </div>
        </Card>
      )}

      <Card>
        <p className="text-sm font-bold text-ink-800 mb-3">Historique des visites</p>
        {visites.length === 0 && <p className="text-xs text-ink-400">Aucune visite enregistrée pour ce client.</p>}
        <div className="space-y-2.5">
          {visites.map(v => (
            <div key={v.id} className="flex items-center gap-3 rounded-xl bg-ink-50 p-3">
              <div className="rounded-lg bg-white p-1.5 text-ink-400 shadow-softer"><IconClock className="h-3.5 w-3.5" /></div>
              <div className="flex-1">
                <p className="text-xs font-semibold text-ink-700">{dayjs(v.jour).format('dddd D MMMM YYYY')}</p>
                <p className="text-[11px] text-ink-400">{v.type_visite === 'MEDICAL' ? 'Visite médicale' : 'Visite pharmacie'}{v.hors_programme && ' · Hors programme'}</p>
              </div>
              {v.latitude !== null && v.longitude !== null && <IconMapPin className="h-3.5 w-3.5 text-ink-300" />}
            </div>
          ))}
        </div>
      </Card>
    </div>
  )
}
