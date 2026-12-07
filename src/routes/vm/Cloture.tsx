import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { IconCamera, IconCheckCircle, IconAlert, IconMoon, IconChevronRight } from '@/components/ui/icons'
import { useAuth } from '@/features/auth/AuthProvider'
import { useGeolocation } from '@/hooks/useGeolocation'
import { useVisitesDuJour } from '@/features/data/useVisitesDuJour'
import { useOfflineClotureSync } from '@/hooks/useOfflineClotureSync'
import { savePendingCloture, getPendingCloture, type MotifLocal } from '@/lib/offlineCloture'
// Les référentiels de clôture sont servis par l’API Cloudflare.
import { provisitApi, provisitUpload } from '@/lib/provisitApi'
import { compresserPhoto } from '@/lib/imageCompression'
import { todayBenin, isoWeekMonday } from '@/lib/time'

type Motif = { id: string; libelle: string; ordre: number; actif: boolean }

const MOTIFS_SECOURS: Motif[] = [
  { id: '82edec9d-6c9a-4ea4-bfd7-159eca846095', libelle: 'Absent / fermé', ordre: 1, actif: true },
  { id: '85282ce7-f87c-4c11-aa78-447d1951158c', libelle: 'Reporté à la demande du client', ordre: 2, actif: true },
  { id: '242b2f87-9d32-4bf6-a961-28c6874aecf6', libelle: 'Client indisponible', ordre: 3, actif: true },
  { id: 'f335eaf0-ed56-46ab-b209-23a03a013877', libelle: 'Problème de transport', ordre: 4, actif: true },
  { id: '73950bc3-bcb6-4ef0-9677-219222fe1d5d', libelle: 'Urgence secteur', ordre: 5, actif: true },
  { id: '7c112ca0-570a-4041-908e-e211147b9a8d', libelle: 'Autre', ordre: 6, actif: true },
]

export default function Cloture() {
  const navigate = useNavigate()
  const { session } = useAuth()
  const [odypharm2, setOdypharm2] = useState(false)
  const [rapport, setRapport] = useState({ points_forts: '', constat_prescription: '', points_faibles: '', commandes_obtenues: '', ventes_obtenues: '' })
  const geo = useGeolocation()
  const { lignes, loading } = useVisitesDuJour()
  const { hasPending } = useOfflineClotureSync()
  const [motifs, setMotifs] = useState<Motif[]>(MOTIFS_SECOURS)
  const [motifChoisi, setMotifChoisi] = useState<Record<string, string>>({})
  const [commentaires, setCommentaires] = useState<Record<string, string>>({})
  const [reportSelection, setReportSelection] = useState<Record<string, string>>({})
  const [motifsLocaux, setMotifsLocaux] = useState<Record<string, MotifLocal>>({})
  const [saving, setSaving] = useState<string | null>(null)
  const [photos, setPhotos] = useState<File[]>([])
  const [photoPreviews, setPhotoPreviews] = useState<string[]>([])
  const [cloturing, setCloturing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [doneOffline, setDoneOffline] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!session?.access_token) return
    let active = true
    provisitApi<{odypharm2:boolean;motifs:Motif[]}>('/api/vm/closure/config',{token:session.access_token})
      .then(data => {
        if (!active) return
        setOdypharm2(!!data.odypharm2)
        const disponibles = (data.motifs ?? []).filter(m => m.actif && !m.libelle.toLowerCase().includes('clôture forcée'))
        setMotifs(disponibles.length ? disponibles : MOTIFS_SECOURS)
      })
      .catch(err => {
        if (active) {
          setMotifs(MOTIFS_SECOURS)
          setError('Les motifs habituels n’ont pas pu être chargés. Une liste de secours est affichée ; réessaie de charger la page si le problème persiste.')
        }
      })
    return () => { active = false }
  }, [session?.access_token])

  useEffect(() => {
    if (!session?.access_token) return
    let active = true
    provisitApi<{motifs:{programme_ligne_id:string;motif_id:string;commentaire:string|null}[];reports:{programme_ligne_id:string;jour_report:string}[]}>('/api/vm/closure/progress',{token:session.access_token})
      .then(data => {
        if (!active) return
        const savedMotifs: Record<string, MotifLocal> = {}
        const savedComments: Record<string,string> = {}
        for (const item of data.motifs ?? []) {
          savedMotifs[item.programme_ligne_id] = { programmeLigneId:item.programme_ligne_id, motifId:item.motif_id, commentaire:item.commentaire }
          if (item.commentaire) savedComments[item.programme_ligne_id] = item.commentaire
        }
        const savedReports: Record<string,string> = {}
        for (const item of data.reports ?? []) savedReports[item.programme_ligne_id] = item.jour_report
        setMotifsLocaux(savedMotifs); setCommentaires(v => ({...v,...savedComments})); setReportSelection(savedReports)
      })
      .catch(() => { if (active) setError('Les motifs déjà enregistrés n’ont pas pu être rechargés. Vérifie la connexion avant de poursuivre.') })
    return () => { active = false }
  }, [session?.access_token])



  useEffect(() => {
    getPendingCloture().then((p) => setDoneOffline(!!p))
  }, [hasPending])

  const manquantes = lignes.filter((l) => l.statut_reel === 'NON_FAITE' || l.statut_reel === 'EN_ATTENTE')
  const realisees = lignes.filter((l) => l.statut_reel === 'REALISEE')
  const dejaMotivees = new Set([
    ...lignes.filter((l) => l.statut_reel === 'NON_FAITE').map((l) => l.programme_ligne_id),
    ...Object.keys(motifsLocaux)
  ])

  async function enregistrerMotif(ligneId: string) {
    if (!motifChoisi[ligneId] || !session) return
    setSaving(ligneId); setError(null)
    try {
      await provisitApi('/api/vm/closure/progress',{token:session.access_token,method:'POST',body:{type:'motif',programme_ligne_id:ligneId,motif_id:motifChoisi[ligneId],commentaire:commentaires[ligneId]||''}})
      setMotifsLocaux(m => ({...m,[ligneId]:{programmeLigneId:ligneId,motifId:motifChoisi[ligneId],commentaire:commentaires[ligneId]||null}}))
    } catch(err) { setError(err instanceof Error ? err.message : 'Impossible d’enregistrer ce motif dans Cloudflare.') }
    finally { setSaving(null) }
  }

  function handlePhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setPhotos((current) => [...current, f])
    setPhotoPreviews((current) => [...current, URL.createObjectURL(f)])
  }

  function retirerPhoto(index: number) {
    setPhotos((current) => current.filter((_, i) => i !== index))
    setPhotoPreviews((current) => {
      const url = current[index]
      if (url) URL.revokeObjectURL(url)
      return current.filter((_, i) => i !== index)
    })
  }

  const datesReportables = Array.from({ length: 5 }, (_, i) => isoWeekMonday().add(i, 'day'))
    .filter((d) => d.isAfter(todayBenin(), 'day'))
  const reportsSelectionnes = Object.entries(reportSelection).filter(([, date]) => !!date)
  const restantesSansMotif = manquantes.filter((l) => {
    const ligneId = l.programme_ligne_id
    if (!ligneId) return true
    const ligneEtendue = l as typeof l & { reportee?: boolean; date_report?: string | null }
    const reportDuJour = datesReportables.length > 0 && ligneEtendue.reportee && ligneEtendue.date_report === todayBenin().format('YYYY-MM-DD')
    return !reportSelection[ligneId] && (!dejaMotivees.has(ligneId) || reportDuJour)
  })

  async function handleCloture() {
    if (!session) return
    if (restantesSansMotif.length > 0) { setError('Chaque visite manquante doit avoir un motif ou être reportée. Une visite déjà reportée mais non réalisée doit être reportée à nouveau.'); return }
    if (!rapport.points_forts.trim() || !rapport.constat_prescription.trim() || (odypharm2 ? (!rapport.commandes_obtenues.trim() || !rapport.ventes_obtenues.trim()) : !rapport.points_faibles.trim())) { setError('Complète tous les champs du rapport journalier avant de clôturer.'); return }
    if (photos.length === 0) { setError('Prends au moins une photo de la fiche papier avec la caméra.'); return }
    if (geo.status !== 'ok' || geo.latitude === null || geo.longitude === null) { setError('Position GPS requise pour clôturer.'); return }
    const latitude = geo.latitude
    const longitude = geo.longitude
    const jour = todayBenin().format('YYYY-MM-DD')

    setCloturing(true)
    setError(null)
    const rapportPayload = odypharm2
      ? { type_rapport: 'PHARMACIE_ODY2' as const, points_forts: rapport.points_forts.trim(), constat_prescription: rapport.constat_prescription.trim(), commandes_obtenues: rapport.commandes_obtenues.trim(), ventes_obtenues: rapport.ventes_obtenues.trim() }
      : { type_rapport: 'MEDICAL_PHARMACIE' as const, points_forts: rapport.points_forts.trim(), constat_prescription: rapport.constat_prescription.trim(), points_faibles: rapport.points_faibles.trim() }

    if (!navigator.onLine) {
      await savePendingCloture({
        jour, photoBlobs: photos, photoTypes: photos.map((p) => p.type), latitude, longitude,
        motifsLocaux: Object.values(motifsLocaux), reports: reportsSelectionnes.map(([programme_ligne_id, jour_report]) => ({ programme_ligne_id, jour_report })), rapport: rapportPayload, createdAt: new Date().toISOString()
      })
      setCloturing(false)
      setDoneOffline(true)
      return
    }

    try {
      const token = localStorage.getItem('provisit_access_token')
      if (!token) throw new Error('Session Cloudflare introuvable. Reconnecte-toi avant de clôturer.')
      const paths: string[] = []
      for (let i = 0; i < photos.length; i++) {
        const photo = await compresserPhoto(photos[i])
        const uploaded = await provisitUpload<{ path: string }>(
          '/api/vm/closure/photos', photo, `fiche-${i + 1}.jpg`, { jour }, token
        )
        if (!uploaded.path) throw new Error('Le stockage Cloudflare n’a pas retourné le chemin de la photo.')
        paths.push(uploaded.path)
      }
      const payload = {
        jour, latitude, longitude, photo_paths: paths,
        motifsLocaux: [],
        reports: [],
        rapport: rapportPayload
      }
      // A mobile connection can drop after D1 has committed. The API now treats
      // an already-closed day as a successful retry, so retry only transport errors.
      try {
        await provisitApi('/api/vm/closure/sync', { token, method: 'POST', body: payload })
      } catch (firstError) {
        const message = firstError instanceof Error ? firstError.message : ''
        if (!/Impossible de joindre le serveur|met trop de temps|Failed to fetch/i.test(message)) throw firstError
        await new Promise(resolve => window.setTimeout(resolve, 700))
        await provisitApi('/api/vm/closure/sync', { token, method: 'POST', body: payload })
      }
      setCloturing(false)
      setDone(true)
    } catch (err) {
      setCloturing(false)
      setError(err instanceof Error ? err.message : 'La clôture Cloudflare a échoué.')
    }
  }

  if (loading) return null

  if (done) {
    return (
      <div className="space-y-4">
        <div className="mt-10 flex flex-col items-center text-center">
          <div className="rounded-full bg-emerald-50 p-4"><IconCheckCircle className="h-10 w-10 text-emerald-600" /></div>
          <p className="mt-4 text-lg font-bold text-ink-800 font-display">Journée clôturée</p>
          <p className="mt-1 text-sm text-ink-400">Vos résultats alimentent votre score de performance.</p>
          <Button className="mt-6" onClick={() => navigate('/app')}>Retour à l'accueil</Button>
        </div>
        <button onClick={() => navigate('/app/garde')} className="flex w-full items-center gap-3 rounded-2xl border-2 border-dashed border-royal-300 bg-royal-50 p-4 text-left">
          <IconMoon className="h-5 w-5 text-royal-600 flex-shrink-0" />
          <div className="flex-1">
            <p className="text-sm font-bold text-royal-700">Visite de garde</p>
            <p className="text-[11px] text-royal-600/80">Client de votre portefeuille visité en heures de garde</p>
          </div>
          <IconChevronRight className="h-4 w-4 text-royal-500" />
        </button>
      </div>
    )
  }

  if (doneOffline) {
    return (
      <div className="mt-10 flex flex-col items-center text-center">
        <div className="rounded-full bg-flame-50 p-4"><IconAlert className="h-10 w-10 text-flame-600" /></div>
        <p className="mt-4 text-lg font-bold text-ink-800 font-display">Clôture en attente de synchronisation</p>
        <p className="mt-1 text-sm text-ink-400 max-w-xs">
          Votre clôture (photo et motifs) est enregistrée sur cet appareil et sera transmise automatiquement dès que le réseau sera rétabli.
        </p>
        <Button className="mt-6" onClick={() => navigate('/app')}>Retour à l'accueil</Button>
      </div>
    )
  }

  return (
    <div className="space-y-4 mt-2 pb-4">
      <h1 className="text-lg font-bold text-ink-800 font-display">Clôture de journée</h1>

      <Card className="bg-gradient-to-br from-royal-600 to-royal-700 text-white text-center py-6">
        <p className="text-3xl font-extrabold font-display">{realisees.length}/{lignes.length}</p>
        <p className="text-sm text-white/80 mt-1">visites faites, {manquantes.length} manquante{manquantes.length > 1 ? 's' : ''}</p>
      </Card>

      {error && (
        <div className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-xs text-red-600">
          <IconAlert className="h-4 w-4 flex-shrink-0 mt-0.5" /><span>{error}</span>
        </div>
      )}

      {manquantes.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-bold text-ink-800">Motif des visites manquantes</p>
          {manquantes.map((l) => {
            const motive = dejaMotivees.has(l.programme_ligne_id)
            return (
              <Card key={l.programme_ligne_id} className={motive ? 'bg-emerald-50/50' : undefined}>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-sm font-semibold text-ink-800">{l.client_nom}</p>
                  {motive && <IconCheckCircle className="h-4 w-4 text-emerald-600" />}
                </div>
                {datesReportables.length > 0 && (
                  <div className="mb-3 rounded-xl border border-royal-100 bg-royal-50 p-3">
                    <label className="mb-1 block text-xs font-semibold text-royal-800">Reporter cette visite vers un autre jour</label>
                    <select
                      value={reportSelection[l.programme_ligne_id!] ?? ''}
                      onChange={async (e) => {
                        const target = e.target.value
                        if (target) {
                          const total = Object.values(reportSelection).filter(Boolean).length
                          const sameDay = Object.entries(reportSelection).filter(([id, date]) => id !== l.programme_ligne_id && date === target).length
                          if (!reportSelection[l.programme_ligne_id!] && total >= 7) { setError('Maximum 7 visites reportées dans la semaine.'); return }
                          if (sameDay >= 2) { setError('Maximum 2 visites reportées vers le même jour.'); return }
                        }
                        setError(null)
                        const ligneId = l.programme_ligne_id!
                        try {
                          if (target) await provisitApi('/api/vm/closure/progress',{token:session!.access_token,method:'POST',body:{type:'report',programme_ligne_id:ligneId,jour_report:target}})
                          else await provisitApi('/api/vm/closure/progress',{token:session!.access_token,method:'DELETE',body:{programme_ligne_id:ligneId}})
                          setReportSelection(s => { const next={...s}; if(target) next[ligneId]=target; else delete next[ligneId]; return next })
                          setMotifsLocaux(m => { const next={...m}; if(target) delete next[ligneId]; return next })
                        } catch(err) { setError(err instanceof Error ? err.message : 'Impossible d’enregistrer le report dans Cloudflare.') }
                      }}
                      className="w-full rounded-xl border border-royal-200 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">Ne pas reporter</option>
                      {datesReportables.map((d) => <option key={d.format('YYYY-MM-DD')} value={d.format('YYYY-MM-DD')}>{d.format('dddd D MMMM')}</option>)}
                    </select>
                    {reportSelection[l.programme_ligne_id!] && <p className="mt-1 text-[11px] text-royal-700">Cette visite apparaîtra à part dans les visites du {reportSelection[l.programme_ligne_id!] ? datesReportables.find((d) => d.format('YYYY-MM-DD') === reportSelection[l.programme_ligne_id!])?.format('dddd D MMMM') : ''}. Aucun motif n'est nécessaire pour ce report.</p>}
                  </div>
                )}
                {!motive && !reportSelection[l.programme_ligne_id!] && (
                  <>
                    <select
                      value={motifChoisi[l.programme_ligne_id!] ?? ''}
                      onChange={(e) => setMotifChoisi((m) => ({ ...m, [l.programme_ligne_id!]: e.target.value }))}
                      className="w-full rounded-xl border border-ink-200 px-3 py-2 text-sm mb-2"
                    >
                      <option value="">Sélectionner un motif…</option>
                      {motifs.map((m) => <option key={m.id} value={m.id}>{m.libelle}</option>)}
                    </select>
                    <div className="flex gap-2">
                      <input
                        value={commentaires[l.programme_ligne_id!] ?? ''}
                        onChange={(e) => setCommentaires((c) => ({ ...c, [l.programme_ligne_id!]: e.target.value }))}
                        placeholder="Précision (optionnel)"
                        className="flex-1 rounded-xl border border-ink-200 px-3 py-2 text-sm"
                      />
                      <Button size="sm" loading={saving === l.programme_ligne_id}
                        disabled={!motifChoisi[l.programme_ligne_id!]}
                        onClick={() => enregistrerMotif(l.programme_ligne_id!)}>OK</Button>
                    </div>
                  </>
                )}
              </Card>
            )
          })}
        </div>
      )}

      <Card>
        <div className="mb-4">
          <p className="text-base font-bold text-ink-800">Rapport journalier</p>
          <p className="text-xs text-ink-400 mt-1">{odypharm2 ? 'Rapport pharmacie · ODYPHARM2' : 'Rapport des activités médicales et pharmacies'}</p>
        </div>
        <div className="space-y-4">
          <label className="block text-sm font-semibold text-ink-700">Points forts
            <textarea value={rapport.points_forts} onChange={e => setRapport(v => ({ ...v, points_forts: e.target.value }))} rows={3} placeholder="Résultats positifs, échanges, opportunités…" className="mt-2 w-full rounded-xl border border-ink-200 p-3 text-sm font-normal" />
          </label>
          {odypharm2 ? <>
            <label className="block text-sm font-semibold text-ink-700">Commandes obtenues
              <textarea value={rapport.commandes_obtenues} onChange={e => setRapport(v => ({ ...v, commandes_obtenues: e.target.value }))} rows={3} placeholder="Détail des commandes obtenues…" className="mt-2 w-full rounded-xl border border-ink-200 p-3 text-sm font-normal" />
            </label>
            <label className="block text-sm font-semibold text-ink-700">Ventes obtenues
              <textarea value={rapport.ventes_obtenues} onChange={e => setRapport(v => ({ ...v, ventes_obtenues: e.target.value }))} rows={3} placeholder="Détail des ventes réalisées…" className="mt-2 w-full rounded-xl border border-ink-200 p-3 text-sm font-normal" />
            </label>
          </> : <label className="block text-sm font-semibold text-ink-700">Points faibles
            <textarea value={rapport.points_faibles} onChange={e => setRapport(v => ({ ...v, points_faibles: e.target.value }))} rows={3} placeholder="Difficultés, objections, visites non abouties…" className="mt-2 w-full rounded-xl border border-ink-200 p-3 text-sm font-normal" />
          </label>}
          <label className="block text-sm font-semibold text-ink-700">Constat de prescription
            <textarea value={rapport.constat_prescription} onChange={e => setRapport(v => ({ ...v, constat_prescription: e.target.value }))} rows={3} placeholder="Observations sur les habitudes et tendances de prescription…" className="mt-2 w-full rounded-xl border border-ink-200 p-3 text-sm font-normal" />
          </label>
        </div>
      </Card>

      <Card>
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-sm font-bold text-ink-800">Photos de la fiche papier</p>
          <span className="text-xs text-ink-400">{photos.length} photo{photos.length > 1 ? 's' : ''}</span>
        </div>
        <input key={photos.length} ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onClick={(e) => { e.currentTarget.value = "" }} onChange={handlePhoto} />
        {photoPreviews.length > 0 && (
          <div className="mb-3 grid grid-cols-2 gap-3">
            {photoPreviews.map((src, index) => (
              <div key={src} className="relative">
                <img src={src} alt={`Photo de clôture ${index + 1}`} className="h-36 w-full rounded-xl object-cover" />
                <span className="absolute left-2 top-2 rounded-full bg-ink-800/75 px-2 py-1 text-[10px] text-white">{index + 1}</span>
                <button type="button" onClick={() => retirerPhoto(index)} className="absolute right-2 top-2 rounded-full bg-white px-2 py-1 text-xs font-bold shadow" aria-label={`Supprimer la photo ${index + 1}`}>×</button>
              </div>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-royal-200 py-6 text-royal-600"
        >
          <IconCamera className="h-7 w-7" />
          <span className="text-sm font-semibold">{photos.length ? 'Prendre une autre photo' : 'Ouvrir la caméra et prendre une photo'}</span>
          <span className="text-[11px] text-ink-400">La galerie n’est pas utilisée : chaque ajout ouvre la caméra</span>
        </button>
      </Card>

      <Button fullWidth loading={cloturing} onClick={handleCloture} disabled={restantesSansMotif.length > 0 || photos.length === 0}>
        Valider la clôture
      </Button>
    </div>
  )
}
