import { useEffect, useMemo, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { Skeleton } from '@/components/ui/Skeleton'
import { IconCalendar, IconPlus } from '@/components/ui/icons'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/features/auth/AuthProvider'
import { nowBenin } from '@/lib/time'
import type { Database } from '@/types/database'
import dayjs from 'dayjs'
import DelaisSupplementaires from './DelaisSupplementaires'

type Equipe = Database['public']['Tables']['equipes']['Row']
type Plan = Database['public']['Tables']['plans_activites_mensuels']['Row'] & { statut?: 'BROUILLON' | 'SOUMIS' | 'VALIDE' | 'REFUSE' | 'ARCHIVE'; motif_rejet?: string | null; valide_at?: string | null; valide_par?: string | null; profiles?: { full_name: string } | null }

function moisOptions() {
  // Mois courant + 3 suivants (le plan porte "sur le mois suivant", soumis avant le 25 du mois précédent)
  return Array.from({ length: 4 }, (_, i) => nowBenin().startOf('month').add(i, 'month').format('YYYY-MM-DD'))
}

export default function ManagementPlanActivites() {
  const { profile } = useAuth()
  const [equipes, setEquipes] = useState<Equipe[]>([])
  const [supervisedIds, setSupervisedIds] = useState<string[]>([])
  const [plans, setPlans] = useState<Plan[]>([])
  const [loading, setLoading] = useState(true)
  const [mois, setMois] = useState(moisOptions()[1])
  const [equipeId, setEquipeId] = useState('')
  const [texte, setTexte] = useState('')
  const [fichiersSelectionnes, setFichiersSelectionnes] = useState<File[]>([])
  const [fichiersUrls, setFichiersUrls] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [clock, setClock] = useState(Date.now())
  const [motifs, setMotifs] = useState<Record<string, string>>({})
  const [delaiSupplementaire, setDelaiSupplementaire] = useState<string | null>(null)
  useEffect(() => { const timer = window.setInterval(() => setClock(Date.now()), 1000); return () => window.clearInterval(timer) }, [])
  const deadlineNormale = new Date(dayjs(mois).subtract(1, 'month').date(25).hour(23).minute(59).second(59).millisecond(0).format('YYYY-MM-DDTHH:mm:ss') + '+01:00')
  const deadline = delaiSupplementaire && new Date(delaiSupplementaire).getTime() > clock ? new Date(delaiSupplementaire) : deadlineNormale
  const remaining = Math.max(0, deadline.getTime() - clock)
  const countdown = remaining > 0 ? `${Math.floor(remaining / 86400000)} j ${Math.floor(remaining % 86400000 / 3600000)} h ${Math.floor(remaining % 3600000 / 60000)} min ${Math.floor(remaining % 60000 / 1000)} s` : 'Délai dépassé'
  const late = clock > deadline.getTime()
  const planSelectionne = plans.find((p) => p.equipe_id === equipeId && p.mois === mois)
  const planVerrouille = !!planSelectionne && !['BROUILLON', 'REFUSE'].includes(planSelectionne.statut ?? 'SOUMIS')

  const isAdmin = profile?.role === 'admin'
  const isObserver = profile?.role === 'superviseur_obs'

  async function load() {
    const [{ data: eq }, { data: pl }, se, delai] = await Promise.all([
      supabase.from('equipes').select('*').order('nom'),
      (supabase.from('plans_activites_mensuels' as any).select('*, profiles:profiles!plans_activites_mensuels_superviseur_id_fkey(full_name)').order('mois', { ascending: false }) as any),
      (profile?.role === 'superviseur' || profile?.role === 'superviseur_obs')
        ? supabase.from('superviseur_equipes').select('equipe_id').eq('superviseur_id', profile.id)
        : Promise.resolve({ data: [] as { equipe_id: string }[] }),
      profile?.role === 'superviseur'
        ? (supabase.from('delais_supplementaires_mensuels' as any).select('nouvelle_limite').eq('type_plan', 'ACTIVITE').eq('superviseur_id', profile.id).eq('mois', mois).maybeSingle() as any)
        : Promise.resolve({ data: null })
    ])
    setEquipes(eq ?? [])
    setPlans(pl ?? [])
    setDelaiSupplementaire(delai.data?.nouvelle_limite ?? null)
    const fichiers = (pl ?? []).flatMap((p: Plan) => {
      const contenu = p.contenu as { fichiers?: { path: string }[] } | null
      return (contenu?.fichiers ?? []).map((f) => f.path)
    })
    const urls = await Promise.all(fichiers.map(async (filePath: string) => {
      const { data } = await supabase.storage.from('plans-activites').createSignedUrl(filePath, 3600)
      return data?.signedUrl ? [filePath, data.signedUrl] as const : null
    }))
    setFichiersUrls(Object.fromEntries(urls.filter((v): v is readonly [string, string] => !!v)))
    setSupervisedIds((se.data ?? []).map((s) => s.equipe_id))
    setLoading(false)
  }

  useEffect(() => { load() }, [profile?.id, mois])

  const equipesVisibles = useMemo(
    () => isAdmin ? equipes : equipes.filter((e) => supervisedIds.includes(e.id)),
    [equipes, isAdmin, supervisedIds]
  )

  useEffect(() => {
    if (!equipeId && equipesVisibles.length > 0) setEquipeId(equipesVisibles[0].id)
  }, [equipesVisibles, equipeId])

  useEffect(() => {
    const existant = plans.find((p) => p.equipe_id === equipeId && p.mois === mois)
    const contenu = existant?.contenu as { texte?: string } | null
    setTexte(contenu?.texte ?? '')
    setFichiersSelectionnes([])
  }, [equipeId, mois, plans])

  async function soumettre(e: React.FormEvent) {
    e.preventDefault()
    if (!equipeId || !profile) return
    if (!texte.trim()) { setNotice({type:'error',text:'Le plan doit être renseigné avant soumission.'}); return }
    if (late && profile.role !== 'admin') { setNotice({type:'error',text:'Le délai de soumission est dépassé. Contactez un administrateur.'}); return }
    setSaving(true)
    setNotice(null)
    const existant = plans.find((p) => p.equipe_id === equipeId && p.mois === mois)
    if (existant && !['BROUILLON', 'REFUSE'].includes(existant.statut ?? 'SOUMIS')) {
      setSaving(false)
      setNotice({ type: 'error', text: 'Ce plan est déjà soumis ou validé et ne peut plus être modifié.' })
      return
    }
    const contenuExistant = existant?.contenu as { fichiers?: { path: string; name: string; type: string; size: number }[] } | null
    const fichiersExistants = contenuExistant?.fichiers ?? []
    if (fichiersExistants.length + fichiersSelectionnes.length > 5) {
      setSaving(false)
      setNotice({ type: 'error', text: 'Vous pouvez joindre 5 fichiers maximum au total.' })
      return
    }
    if (fichiersSelectionnes.some((file) => file.size > 20 * 1024 * 1024)) {
      setSaving(false)
      setNotice({ type: 'error', text: 'Chaque fichier doit faire 20 Mo maximum.' })
      return
    }
    const nouveauxFichiers: { path: string; name: string; type: string; size: number }[] = []
    for (const [index, file] of fichiersSelectionnes.entries()) {
      const safeName = file.name.normalize('NFKD').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-100)
      const storagePath = `${profile.id}/${mois}/${Date.now()}-${index}-${safeName}`
      const { error: uploadError } = await supabase.storage.from('plans-activites').upload(storagePath, file, { contentType: file.type, upsert: false })
      if (uploadError) {
        if (nouveauxFichiers.length) await supabase.storage.from('plans-activites').remove(nouveauxFichiers.map((f) => f.path))
        setSaving(false)
        setNotice({ type: 'error', text: `Impossible d'ajouter ${file.name} : ${uploadError.message}` })
        return
      }
      nouveauxFichiers.push({ path: storagePath, name: file.name, type: file.type, size: file.size })
    }
    const payload: any = {
      id: existant?.id, equipe_id: equipeId, superviseur_id: profile.id, mois,
      contenu: { texte, fichiers: [...fichiersExistants, ...nouveauxFichiers] },
      statut: 'SOUMIS', motif_rejet: null, soumis_at: new Date().toISOString(), valide_at: null, valide_par: null
    }
    // upsert plutôt que select-puis-insert/update : deux superviseurs (ou deux onglets) soumettant
    // en même temps pour la même équipe/mois ne se heurtent alors plus à la contrainte unique.
    const { error } = await (supabase.from('plans_activites_mensuels' as any).upsert(payload, { onConflict: 'equipe_id,mois' }) as any)
    setSaving(false)
    if (error) {
      if (nouveauxFichiers.length) await supabase.storage.from('plans-activites').remove(nouveauxFichiers.map((f) => f.path))
      setNotice({ type: 'error', text: error.message })
    } else {
      setFichiersSelectionnes([])
      setNotice({ type: 'success', text: 'Plan et pièces jointes soumis à l’administrateur pour validation.' })
      setFormOpen(false)
      load()
    }
  }

  async function decision(plan: Plan, statut: 'VALIDE' | 'REFUSE') {
    const motif = (motifs[plan.id] ?? '').trim()
    if (statut === 'REFUSE' && !motif) { setNotice({ type: 'error', text: 'Le motif du retour pour correction est obligatoire.' }); return }
    setSaving(true); setNotice(null)
    const { error } = await (supabase.from('plans_activites_mensuels' as any).update({
      statut, motif_rejet: statut === 'REFUSE' ? motif : null,
      valide_at: new Date().toISOString(), valide_par: profile?.id
    }).eq('id', plan.id) as any)
    setSaving(false)
    if (error) { setNotice({ type: 'error', text: error.message }); return }
    setNotice({ type: 'success', text: statut === 'VALIDE' ? 'Plan d’activité validé.' : 'Plan renvoyé au superviseur pour correction.' })
    await load()
  }

  if (loading) return <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-64" /></div>

  const equipeNomById = Object.fromEntries(equipes.map((e) => [e.id, e.nom]))
  const plansDuMois = plans.filter((p) => p.mois === mois && (isAdmin || supervisedIds.includes(p.equipe_id)))
  const plansEnAttente = plansDuMois.filter((p) => p.statut === 'SOUMIS')

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-ink-800 font-display">Plan d'activités mensuel</h1>
        <p className="text-sm text-ink-400">
          À soumettre par équipe au plus tard le 25 du mois en cours pour le mois suivant — sans plan validé,
          l'équipe ne peut programmer aucune activité pour le mois concerné.
        </p>
      </div>

      {equipesVisibles.length === 0 ? (
        <Card className="text-sm text-ink-400 text-center py-8">
          Aucune équipe ne vous est rattachée pour le moment. Contactez un administrateur.
        </Card>
      ) : (
        <div className="space-y-4">
          <Card className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-sm font-bold text-ink-800">Plans d'action mensuels</p>
              <p className="mt-1 text-xs text-ink-400">{isAdmin ? 'Contrôlez les plans soumis et rendez votre décision.' : 'Soumettez le plan mensuel de votre équipe. Il sera appliqué uniquement après validation administrative.'}</p>
            </div>
            {profile?.role === 'superviseur' && <Button size="sm" icon={<IconPlus className="h-4 w-4" />} onClick={() => setFormOpen(true)}>
              Nouveau plan
            </Button>}
          </Card>
          {notice && (
            <p className={`text-xs rounded-xl px-3 py-2.5 ${notice.type === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'}`}>
              {notice.text}
            </p>
          )}
        </div>
      )}

      {isAdmin && <div className="space-y-3">
        <Card className="space-y-3">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div><p className="text-sm font-bold text-ink-800">Validation des plans d’activité</p><p className="text-xs text-ink-500">Choisissez un mois pour isoler les dossiers à examiner.</p></div>
            <label className="text-xs font-semibold text-ink-500">Mois à consulter
              <input type="month" value={dayjs(mois).format('YYYY-MM')} onChange={e => e.target.value && setMois(dayjs(e.target.value + '-01').format('YYYY-MM-DD'))} className="mt-1 block rounded-xl border border-ink-200 bg-white px-3 py-2 text-sm text-ink-800" />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl bg-amber-50 p-3"><p className="text-xs text-amber-700">À valider</p><p className="text-2xl font-bold text-amber-800">{plansEnAttente.length}</p></div>
            <div className="rounded-xl bg-emerald-50 p-3"><p className="text-xs text-emerald-700">Déjà validés</p><p className="text-2xl font-bold text-emerald-800">{plansDuMois.filter(p => p.statut === 'VALIDE').length}</p></div>
          </div>
        </Card>
        <DelaisSupplementaires />
      </div>}

      {profile?.role === 'superviseur' && <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title="Plan d'action mensuel"
        description="Renseignez le plan de l'équipe sélectionnée pour le mois concerné."
        maxWidth="max-w-2xl"
      >
        <form onSubmit={soumettre} className="space-y-4">
          <div className={`rounded-xl p-3 ${late ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}><p className="text-xs font-semibold">Échéance : le 25 du mois précédent à 23h59 (Bénin)</p><p className="mt-1 text-sm font-bold">{countdown}</p>{late && profile?.role !== 'admin' && <p className="text-xs mt-1">Soumission verrouillée. Demandez une dérogation à l’administrateur.</p>}</div>
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-ink-500">Équipe</label>
              <select value={equipeId} onChange={(e) => setEquipeId(e.target.value)}
                className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-royal-400 focus:ring-4 focus:ring-royal-100">
                {equipesVisibles.map((e) => <option key={e.id} value={e.id}>{e.nom}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-ink-500">Mois concerné</label>
              <select value={mois} onChange={(e) => setMois(e.target.value)}
                className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-royal-400 focus:ring-4 focus:ring-royal-100">
                {moisOptions().map((m) => <option key={m} value={m}>{dayjs(m).format('MMMM YYYY')}</option>)}
              </select>
            </div>
          </div>
          {planSelectionne?.statut === 'REFUSE' && planSelectionne.motif_rejet && <div className="rounded-xl border border-red-200 bg-red-50 p-3"><p className="text-xs font-bold text-red-800">Correction demandée par l’administrateur</p><p className="mt-1 whitespace-pre-wrap text-sm text-red-700">{planSelectionne.motif_rejet}</p></div>}
          {planVerrouille && <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">Ce plan est déjà soumis ou validé. Il ne peut être modifié que si l’administrateur le retourne pour correction.</p>}
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink-500">Contenu du plan</label>
            <textarea value={texte} onChange={(e) => setTexte(e.target.value)} rows={7} required
              placeholder="Objectifs, actions prévues, formations, challenges, points d'attention pour le mois…"
              className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-royal-400 focus:ring-4 focus:ring-royal-100" />
          </div>
          <div className="space-y-2 rounded-xl border border-dashed border-ink-200 p-3">
            <label className="block text-xs font-semibold text-ink-600">Documents à joindre (facultatif)</label>
            <input
              type="file"
              multiple
              accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png,.webp"
              onChange={(e) => {
                const ajout = Array.from(e.target.files ?? [])
                setFichiersSelectionnes((actuels) => [...actuels, ...ajout].slice(0, Math.max(0, 5 - ((planSelectionne?.contenu as any)?.fichiers?.length ?? 0))))
                e.currentTarget.value = ''
              }}
              className="block w-full text-xs text-ink-600 file:mr-3 file:rounded-lg file:border-0 file:bg-royal-50 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-royal-700"
            />
            <p className="text-[11px] text-ink-400">PDF, Word, Excel, PowerPoint ou images · 20 Mo maximum par fichier · 5 fichiers maximum.</p>
            {((planSelectionne?.contenu as any)?.fichiers ?? []).map((file: { path: string; name: string }) => (
              <p key={file.path} className="text-xs text-ink-500">Déjà joint : {file.name}</p>
            ))}
            {fichiersSelectionnes.map((file, index) => (
              <div key={`${file.name}-${file.lastModified}-${index}`} className="flex items-center justify-between gap-2 text-xs text-ink-600">
                <span className="truncate">{file.name}</span>
                <button type="button" onClick={() => setFichiersSelectionnes((actuels) => actuels.filter((_, i) => i !== index))} className="text-red-600">Retirer</button>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setFormOpen(false)}>Annuler</Button>
            <Button type="submit" loading={saving} disabled={!texte.trim() || planVerrouille || (late && profile?.role !== 'admin')}>Soumettre le plan</Button>
          </div>
        </form>
      </Modal>}

      <div>
        <p className="text-sm font-bold text-ink-600 mb-3">{isAdmin ? 'État des plans par équipe' : 'État de vos plans par équipe'}</p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {equipesVisibles.map((eq) => {
            const soumisPourMois = plans.filter((p) => p.equipe_id === eq.id && p.mois === mois)
            const dernier = soumisPourMois[0]
            return (
              <Card key={eq.id} className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-ink-800">{eq.nom}</p>
                  <p className="text-[11px] text-ink-400">
                    {dernier ? `Dernier plan : ${dayjs(dernier.mois).format('MMMM YYYY')}` : 'Aucun plan soumis'}
                  </p>
                </div>
                {dernier ? (
                  <Badge tone={dernier.statut === 'VALIDE' ? 'success' : dernier.statut === 'SOUMIS' ? 'info' : dernier.statut === 'REFUSE' ? 'danger' : 'neutral'}>{dernier.statut === 'VALIDE' ? 'Validé' : dernier.statut === 'SOUMIS' ? 'En attente' : dernier.statut === 'REFUSE' ? 'À corriger' : dernier.statut === 'ARCHIVE' ? 'Historique' : 'Brouillon'}</Badge>
                ) : (
                  <Badge tone="warning"><IconCalendar className="h-3 w-3 mr-1 inline" />Manquant</Badge>
                )}
              </Card>
            )
          })}
        </div>
      </div>

      {plansDuMois.length > 0 && (
        <Card className="overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-ink-100 bg-ink-50/60 text-xs text-ink-500">
                  <th className="px-4 py-3 text-left font-semibold">Équipe</th>
                  <th className="px-4 py-3 text-left font-semibold">Soumis par</th>
                  <th className="px-4 py-3 text-left font-semibold">Mois</th>
                  <th className="px-4 py-3 text-left font-semibold">Soumis le</th>
                  <th className="px-4 py-3 text-left font-semibold">Statut</th>
                  <th className="px-4 py-3 text-left font-semibold">Contenu / décision</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {plansDuMois.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 font-semibold text-ink-800">{equipeNomById[p.equipe_id]}</td>
                    <td className="px-4 py-3 text-ink-600">{p.profiles?.full_name ?? 'Superviseur'}</td>
                    <td className="px-4 py-3 text-ink-500">{dayjs(p.mois).format('MMMM YYYY')}</td>
                    <td className="px-4 py-3 text-ink-500">{dayjs(p.soumis_at).format('DD/MM/YYYY HH:mm')}</td>
                    <td className="px-4 py-3">{p.statut === 'VALIDE' ? <Badge tone="success">Validé</Badge> : p.statut === 'SOUMIS' ? <Badge tone="info">À valider</Badge> : p.statut === 'REFUSE' ? <Badge tone="danger">À corriger</Badge> : p.statut === 'ARCHIVE' ? <Badge tone="neutral">Historique</Badge> : <Badge tone="warning">Brouillon</Badge>}</td>
                    <td className="px-4 py-3 min-w-[280px]">
                      <p className="max-w-md whitespace-pre-wrap text-xs text-ink-600">{(p.contenu as { texte?: string } | null)?.texte ?? '—'}</p>
                      {((p.contenu as any)?.fichiers ?? []).length > 0 && <div className="mt-2 space-y-1">
                        <p className="text-[11px] font-semibold text-ink-500">Pièces jointes</p>
                        {((p.contenu as any).fichiers as { path: string; name: string }[]).map((file) => (
                          <p key={file.path} className="text-xs"><a href={fichiersUrls[file.path] ?? '#'} target="_blank" rel="noreferrer" className="text-royal-700 underline">{file.name}</a></p>
                        ))}
                      </div>}
                      {p.statut === 'REFUSE' && p.motif_rejet && <p className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-700">Motif : {p.motif_rejet}</p>}
                      {isAdmin && p.statut === 'SOUMIS' && <div className="mt-2 space-y-2">
                        <textarea value={motifs[p.id] ?? ''} onChange={e => setMotifs(v => ({ ...v, [p.id]: e.target.value }))} rows={2} placeholder="Motif obligatoire si vous demandez une correction…" className="w-full rounded-lg border border-ink-200 px-2 py-1.5 text-xs" />
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" onClick={() => void decision(p, 'VALIDE')} loading={saving}>Valider le plan</Button>
                          <Button size="sm" variant="danger" onClick={() => void decision(p, 'REFUSE')} loading={saving} disabled={!(motifs[p.id] ?? '').trim()}>Demander une correction</Button>
                        </div>
                      </div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {isAdmin && plansDuMois.length === 0 && <Card className="py-8 text-center text-sm text-ink-400">Aucun plan d’activité enregistré pour {dayjs(mois).format('MMMM YYYY')}.</Card>}
    </div>
  )
}
