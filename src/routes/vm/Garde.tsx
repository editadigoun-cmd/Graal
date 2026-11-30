import { useCallback, useEffect, useRef, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { PotentielBadge } from '@/components/ui/Badge'
import { Skeleton } from '@/components/ui/Skeleton'
import { IconChevronLeft, IconCamera, IconCheckCircle, IconMoon, IconPlus, IconMapPin } from '@/components/ui/icons'
import { useAuth } from '@/features/auth/AuthProvider'
import { useGeolocation } from '@/hooks/useGeolocation'
import { supabase } from '@/lib/supabase'
import { compresserPhoto } from '@/lib/imageCompression'
import { todayBenin } from '@/lib/time'
import { GeoHeader, FieldLabel, ErrorBanner, selectClass, MedicalFields, PharmacieFields } from '@/routes/vm/VisiteDetail'
import type { Database } from '@/types/database'
import dayjs from 'dayjs'

type ClientRow = Database['public']['Tables']['clients']['Row']
type GardeRow = Database['public']['Tables']['gardes']['Row']
type VisiteAvecClient = Database['public']['Tables']['visites']['Row'] & {
  clients: Pick<ClientRow, 'nom' | 'centre' | 'potentiel'> | null
}

// Après la clôture de sa journée, le VM peut visiter des clients de son portefeuille en
// heures de garde (hors créneau habituel 8h-19h). La session de garde s'ouvre automatiquement
// dès qu'il accède à cet écran une fois clôturé, et se referme quand il capture sa fiche de
// fin de garde (photo + position), ce qui notifie son superviseur.
export default function Garde() {
  const { session } = useAuth()
  const jour = todayBenin().format('YYYY-MM-DD')

  const [loading, setLoading] = useState(true)
  const [clotureFaite, setClotureFaite] = useState(false)
  const [garde, setGarde] = useState<GardeRow | null>(null)
  const [visites, setVisites] = useState<VisiteAvecClient[]>([])
  const [ecran, setEcran] = useState<'liste' | 'nouvelle' | 'terminer'>('liste')

  const charger = useCallback(async () => {
    if (!session) return
    setLoading(true)
    const { data: cloture } = await supabase.from('clotures_journalieres').select('statut')
      .eq('vm_id', session.user.id).eq('jour', jour).maybeSingle()
    const estCloturee = cloture?.statut === 'CLOTUREE' || cloture?.statut === 'CLOTUREE_FORCEE'
    setClotureFaite(estCloturee)

    if (!estCloturee) {
      setGarde(null)
      setVisites([])
      setLoading(false)
      return
    }

    let { data: g } = await supabase.from('gardes').select('*').eq('vm_id', session.user.id).eq('jour', jour).maybeSingle()
    if (!g) {
      await supabase.from('gardes').upsert({ vm_id: session.user.id, jour }, { onConflict: 'vm_id,jour', ignoreDuplicates: true })
      const { data: fetched } = await supabase.from('gardes').select('*').eq('vm_id', session.user.id).eq('jour', jour).maybeSingle()
      g = fetched ?? null
    }
    setGarde(g)

    if (g) {
      const { data: v } = await supabase.from('visites').select('*, clients(nom, centre, potentiel)')
        .eq('garde_id', g.id).order('horodatage', { ascending: false })
      setVisites((v as unknown as VisiteAvecClient[]) ?? [])
    } else {
      setVisites([])
    }
    setLoading(false)
  }, [session, jour])

  useEffect(() => { charger() }, [charger])

  if (loading) return <div className="space-y-3 mt-2"><Skeleton className="h-24" /><Skeleton className="h-40" /></div>

  if (!clotureFaite) {
    return (
      <div className="mt-10 flex flex-col items-center text-center px-4">
        <div className="rounded-full bg-ink-100 p-4"><IconMoon className="h-10 w-10 text-ink-400" /></div>
        <p className="mt-4 text-lg font-bold text-ink-800 font-display">Garde indisponible</p>
        <p className="mt-1 text-sm text-ink-400 max-w-xs">
          La visite de garde s'active automatiquement une fois votre journée clôturée (19h).
        </p>
      </div>
    )
  }

  if (ecran === 'nouvelle' && garde) {
    return <NouvelleVisiteGarde gardeId={garde.id} jour={jour} onCancel={() => setEcran('liste')} onDone={() => { setEcran('liste'); charger() }} />
  }

  if (ecran === 'terminer') {
    return <TerminerGarde onCancel={() => setEcran('liste')} onDone={() => { setEcran('liste'); charger() }} />
  }

  if (garde?.statut === 'TERMINEE') {
    return (
      <div className="space-y-5 mt-2 pb-6">
        <div className="mt-6 flex flex-col items-center text-center px-4">
          <div className="rounded-full bg-emerald-50 p-4"><IconCheckCircle className="h-10 w-10 text-emerald-600" /></div>
          <p className="mt-4 text-lg font-bold text-ink-800 font-display">Garde terminée</p>
          <p className="mt-1 text-sm text-ink-400 max-w-xs">
            {visites.length} visite{visites.length > 1 ? 's' : ''} de garde enregistrée{visites.length > 1 ? 's' : ''}
            {garde.terminee_at ? ` · clôturée à ${dayjs(garde.terminee_at).format('HH:mm')}` : ''}.
          </p>
        </div>
        {visites.length > 0 && (
          <div className="space-y-2.5">
            {visites.map((v) => <VisiteGardeCard key={v.id} v={v} />)}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5 mt-2 pb-6">
      <div className="flex items-center gap-2">
        <IconMoon className="h-5 w-5 text-royal-600" />
        <h1 className="provisit-page-title">Visite de garde</h1>
      </div>

      <Card className="bg-gradient-to-br from-royal-600 to-royal-700 text-white text-center py-6">
        <p className="text-3xl font-extrabold font-display">{visites.length}</p>
        <p className="text-sm text-white/80 mt-1">visite{visites.length > 1 ? 's' : ''} de garde aujourd'hui</p>
      </Card>

      <div className="grid grid-cols-1 gap-2.5">
        <button onClick={() => setEcran('nouvelle')} className="flex items-center gap-3 rounded-2xl bg-royal-600 px-4 py-3.5 text-white">
          <IconPlus className="h-5 w-5" />
          <span className="text-sm font-bold">Ajouter une visite de garde</span>
        </button>
        <button onClick={() => setEcran('terminer')} className="flex items-center gap-3 rounded-2xl border-2 border-dashed border-flame-300 bg-flame-50 px-4 py-3.5 text-flame-700">
          <IconCamera className="h-5 w-5" />
          <span className="text-sm font-bold">Terminer la garde</span>
        </button>
      </div>

      {visites.length > 0 && (
        <div className="space-y-2.5">
          <p className="text-xs font-semibold text-ink-400 uppercase tracking-wide pt-2">Visites de garde du jour</p>
          {visites.map((v) => <VisiteGardeCard key={v.id} v={v} />)}
        </div>
      )}
    </div>
  )
}

function VisiteGardeCard({ v }: { v: VisiteAvecClient }) {
  return (
    <Card className="flex items-center gap-3 py-3.5">
      <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-royal-50 text-royal-600">
        <IconMoon className="h-4.5 w-4.5" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-ink-800 truncate">{v.clients?.nom ?? 'Client'}</p>
        <div className="mt-1 flex items-center gap-2">
          {v.clients?.potentiel && <PotentielBadge potentiel={v.clients.potentiel} compact />}
          <span className="text-[11px] text-ink-400">{v.type_visite === 'MEDICAL' ? 'Médical' : 'Pharmacie'} · {dayjs(v.horodatage).format('HH:mm')}</span>
        </div>
      </div>
    </Card>
  )
}

function NouvelleVisiteGarde({ gardeId, jour, onDone, onCancel }: { gardeId: string; jour: string; onDone: () => void; onCancel: () => void }) {
  const { session } = useAuth()
  const geo = useGeolocation()
  const [clients, setClients] = useState<ClientRow[]>([])
  const [clientId, setClientId] = useState('')
  const [typeVisite, setTypeVisite] = useState<'MEDICAL' | 'PHARMACIE'>('MEDICAL')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!session) return
    supabase.from('portefeuille').select('clients(*)').eq('vm_id', session.user.id)
      .then(({ data }) => setClients(((data ?? []).map((p: any) => p.clients).filter(Boolean) as ClientRow[]).sort((a, b) => a.nom.localeCompare(b.nom))))
  }, [session])

  const client = clients.find((c) => c.id === clientId)

  async function handleSave(fields: Record<string, unknown>, produitsIds: string[]) {
    if (!session || !clientId) { setError('Sélectionnez un client.'); return }
    if (geo.status !== 'ok' || geo.latitude === null || geo.longitude === null) { setError('Position GPS requise pour enregistrer la visite.'); return }
    setSaving(true)
    setError(null)

    const payload = {
      client_id: clientId, vm_id: session.user.id, jour, type_visite: typeVisite,
      garde_id: gardeId, latitude: geo.latitude, longitude: geo.longitude,
      ...fields
    }

    const { data: visite, error: insertError } = await supabase.from('visites').insert(payload).select('id').single()
    if (insertError) { setError(insertError.message); setSaving(false); return }
    if (produitsIds.length && visite) {
      await supabase.from('visite_produits').insert(produitsIds.map((pid) => ({ visite_id: visite.id, produit_id: pid })))
    }
    setSaving(false)
    onDone()
  }

  return (
    <div className="space-y-5 mt-2 pb-6">
      <div className="flex items-center gap-2">
        <button onClick={onCancel} className="rounded-full p-1.5 hover:bg-ink-100"><IconChevronLeft className="h-5 w-5" /></button>
        <h1 className="provisit-page-title">Nouvelle visite de garde</h1>
      </div>

      <GeoHeader />
      {error && <ErrorBanner message={error} />}

      <Card>
        <FieldLabel>Client</FieldLabel>
        <select value={clientId} onChange={(e) => setClientId(e.target.value)} className={selectClass}>
          <option value="">Sélectionner un client…</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.nom}{c.centre ? ` — ${c.centre}` : ''}</option>)}
        </select>
        {client && <div className="mt-2"><PotentielBadge potentiel={client.potentiel} compact /></div>}

        <FieldLabel className="mt-4">Type de visite</FieldLabel>
        <div className="grid grid-cols-2 gap-2">
          {(['MEDICAL', 'PHARMACIE'] as const).map((t) => (
            <button key={t} onClick={() => setTypeVisite(t)}
              className={`rounded-xl py-2.5 text-sm font-semibold ${typeVisite === t ? 'bg-royal-600 text-white' : 'bg-ink-100 text-ink-500'}`}>
              {t === 'MEDICAL' ? 'Médical' : 'Pharmacie'}
            </button>
          ))}
        </div>
      </Card>

      {typeVisite === 'MEDICAL'
        ? <MedicalFields onSubmit={handleSave} saving={saving} hideCard />
        : <PharmacieFields onSubmit={handleSave} saving={saving} hideCard />}
    </div>
  )
}

function TerminerGarde({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { session } = useAuth()
  const geo = useGeolocation()
  const [photos, setPhotos] = useState<File[]>([])
  const [photoPreviews, setPhotoPreviews] = useState<string[]>([])
  const previewUrlsRef = useRef<string[]>([])
  const [cameraOpen, setCameraOpen] = useState(false)
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const video = videoRef.current
    if (!video || !cameraStream) return
    video.srcObject = cameraStream
    void video.play().catch(() => setError('Impossible d’afficher le flux de la caméra.'))
  }, [cameraStream, cameraOpen])
  useEffect(() => () => { cameraStream?.getTracks().forEach((track) => track.stop()) }, [cameraStream])
  useEffect(() => () => { previewUrlsRef.current.forEach((preview) => URL.revokeObjectURL(preview)) }, [])
  async function handlePhoto() {
    setError(null)
    try {
      const stream = await navigator.mediaDevices?.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1600 }, height: { ideal: 1200 } } })
      if (!stream) throw new Error('Caméra indisponible. Vérifiez les autorisations et HTTPS.')
      setCameraStream(stream)
      setCameraOpen(true)
    } catch (e) { setError(e instanceof Error ? e.message : 'Impossible d’accéder à la caméra.') }
  }
  function capturerPhoto() {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || !video.videoWidth || !video.videoHeight) { setError('La caméra n’est pas encore prête.'); return }
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const context = canvas.getContext('2d')
    if (!context) { setError('Impossible de préparer la photo.'); return }
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    canvas.toBlob((blob) => {
      if (!blob) { setError('La photo n’a pas pu être créée.'); return }
      const file = new File([blob], 'garde-' + Date.now() + '.jpg', { type: 'image/jpeg' })
      const preview = URL.createObjectURL(file)
      previewUrlsRef.current.push(preview)
      setPhotos(current => [...current, file])
      setPhotoPreviews(current => [...current, preview])
      cameraStream?.getTracks().forEach((track) => track.stop())
      setCameraStream(null)
      setCameraOpen(false)
      setError(null)
    }, 'image/jpeg', 0.88)
  }
  function annulerCamera() {
    cameraStream?.getTracks().forEach((track) => track.stop())
    setCameraStream(null)
    setCameraOpen(false)
  }
  async function valider() {
    if (!session) { setError('Session utilisateur introuvable.'); return }
    if (photos.length === 0) { setError('Au moins une photo de fin de garde est obligatoire.'); return }
    if (geo.status !== 'ok' || geo.latitude === null || geo.longitude === null) { setError('Position GPS requise pour terminer la garde.'); return }
    setSaving(true)
    setError(null)

    try {
      const jour = todayBenin().format('YYYY-MM-DD')
      const paths: string[] = []
      for (const [index, originalPhoto] of photos.entries()) {
        const photo = await compresserPhoto(originalPhoto)
        const extension = 'jpg'
        const path = session.user.id + '/garde-' + jour + '-' + Date.now() + '-' + (index + 1) + '.' + extension
        const { error: uploadError } = await supabase.storage.from('fiches-papier').upload(path, photo, { contentType: photo.type || 'image/jpeg' })
        if (uploadError) throw new Error('Envoi de la photo ' + (index + 1) + ' impossible : ' + uploadError.message)
        paths.push(path)
      }

      const { error: rpcError } = await supabase.rpc('terminer_garde', {
        p_photo_paths: paths, p_photo_latitude: geo.latitude, p_photo_longitude: geo.longitude
      })
      if (rpcError) throw new Error('Photo envoyée, mais enregistrement de la fin de garde impossible : ' + rpcError.message)

      setSaving(false)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'La clôture de garde a échoué.')
      setSaving(false)
    }
  }

  return (
    <div className="space-y-5 mt-2 pb-6">
      <div className="flex items-center gap-2">
        <button onClick={onCancel} className="rounded-full p-1.5 hover:bg-ink-100"><IconChevronLeft className="h-5 w-5" /></button>
        <h1 className="provisit-page-title">Terminer la garde</h1>
      </div>

      <div className="flex items-center gap-4 rounded-2xl bg-ink-50 px-4 py-2.5 text-[11px] text-ink-500">
        <div className="flex items-center gap-1.5">
          <IconMapPin className="h-3.5 w-3.5" />
          {geo.status === 'ok' && `${geo.latitude?.toFixed(4)}, ${geo.longitude?.toFixed(4)}`}
          {geo.status === 'locating' && 'Localisation…'}
          {(geo.status === 'denied' || geo.status === 'error') && <span className="text-red-500">GPS indisponible</span>}
        </div>
      </div>
      {error && <ErrorBanner message={error} />}

      <Card>
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-sm font-bold text-ink-800">Photo de fin de garde</p>
          <span className="text-xs text-ink-400">{photos.length} photo{photos.length > 1 ? 's' : ''}</span>
        </div>
        {photoPreviews.length > 0 && (
          <div className="mb-3 grid grid-cols-2 gap-2">
            {photoPreviews.map((src, index) => (
              <div key={src} className="relative">
                <img src={src} alt={'Photo de fin de garde ' + (index + 1)} className="h-32 w-full rounded-xl object-cover" />
                <button type="button" onClick={() => { setPhotos(current => current.filter((_, i) => i !== index)); setPhotoPreviews(current => current.filter((_, i) => i !== index)) }} className="absolute right-2 top-2 rounded-full bg-black/70 px-2 py-1 text-xs font-bold text-white">Retirer</button>
                <span className="absolute bottom-2 left-2 rounded-md bg-black/60 px-2 py-1 text-[10px] text-white">Photo {index + 1}</span>
              </div>
            ))}
          </div>
        )}
        {cameraOpen ? (
          <div className="space-y-3">
            <video ref={videoRef} autoPlay playsInline muted className="w-full rounded-xl bg-black aspect-[4/3] object-cover" />
            <canvas ref={canvasRef} className="hidden" />
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={annulerCamera} className="rounded-xl bg-ink-100 py-3 text-sm font-semibold text-ink-600">Annuler</button>
              <button type="button" onClick={capturerPhoto} className="rounded-xl bg-royal-600 py-3 text-sm font-semibold text-white">Capturer la photo</button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={handlePhoto} className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-royal-200 py-6 text-royal-600">
            <IconCamera className="h-7 w-7" />
            <span className="text-sm font-semibold">{photos.length ? 'Ajouter une autre photo' : 'Activer la caméra et prendre une photo'}</span>
            <span className="text-[11px] text-ink-400">La caméra s’ouvre directement dans Provisit</span>
          </button>
        )}
      </Card>

      <Button fullWidth loading={saving} onClick={valider} disabled={photos.length === 0 || saving}>Confirmer la fin de garde ({photos.length} photo{photos.length > 1 ? 's' : ''})</Button>
    </div>
  )
}
