import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { IconChevronLeft, IconSend, IconPaperclip, IconMic, IconX, IconDownload, IconClipboard, IconAlert, IconPlay, IconPause, IconPhone, IconPhoneOff, IconPlus } from '@/components/ui/icons'
import { CallOverlay } from '@/components/calls/CallOverlay'
import { useAuth } from '@/features/auth/AuthProvider'
import { provisitApi, provisitUpload, provisitDownload } from '@/lib/provisitApi'
import { BENIN_TZ, nowBenin } from '@/lib/time'
import type { Database } from '@/types/database'
import dayjs from 'dayjs'
import * as pdfjsLib from 'pdfjs-dist'
import { Capacitor, registerPlugin } from '@capacitor/core'


type NativeAttachmentPlugin = {
  saveAttachment(options: { filename: string; mimeType: string; data: string }): Promise<{ saved: boolean; filename: string; location: string }>
}
const NativeAttachment = registerPlugin<NativeAttachmentPlugin>('NativePdf')

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("Impossible de lire la pièce jointe."))
    reader.onload = () => {
      const value = String(reader.result || '')
      resolve(value.slice(value.indexOf(',') + 1))
    }
    reader.readAsDataURL(blob)
  })
}

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()

function PdfPreview({ url, filename }: { url: string; filename: string }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let documentTask: ReturnType<typeof pdfjsLib.getDocument> | null = null
    const container = containerRef.current
    if (!container) return
    container.replaceChildren()
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const response = await fetch(url)
        if (!response.ok) throw new Error('Le PDF ne peut pas être chargé.')
        const data = await response.arrayBuffer()
        if (cancelled) return
        documentTask = pdfjsLib.getDocument({ data })
        const pdf = await documentTask.promise
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
          if (cancelled || !container) break
          const page = await pdf.getPage(pageNumber)
          const viewport = page.getViewport({ scale: Math.min(1.5, Math.max(1, (container.clientWidth || 720) / page.getViewport({ scale: 1 }).width)) })
          const canvas = window.document.createElement('canvas')
          const context = canvas.getContext('2d')
          if (!context) throw new Error('Impossible de préparer l’aperçu PDF.')
          const ratio = window.devicePixelRatio || 1
          canvas.width = Math.floor(viewport.width * ratio)
          canvas.height = Math.floor(viewport.height * ratio)
          canvas.style.width = viewport.width + 'px'
          canvas.style.height = viewport.height + 'px'
          canvas.className = 'mx-auto mb-3 max-w-full rounded-lg bg-white shadow'
          container.appendChild(canvas)
          await page.render({ canvasContext: context, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined }).promise
        }
        if (!cancelled) setLoading(false)
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : 'Aperçu PDF indisponible.')
          setLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
      void documentTask?.destroy()
      container.replaceChildren()
    }
  }, [url])

  return <div className="max-h-[65vh] overflow-auto rounded-xl bg-ink-100 p-2">
    {loading && <p className="py-8 text-center text-sm text-ink-500">Chargement du PDF…</p>}
    {error && <p className="py-8 text-center text-sm text-red-600">{error}</p>}
    <div ref={containerRef} aria-label={'Aperçu de ' + filename} />
  </div>
}

type Message = Database['public']['Tables']['messages']['Row']
type Appel = Database['public']['Tables']['appels_programmes']['Row']
type Enregistrement = Database['public']['Tables']['appel_enregistrements']['Row']

function formatDuree(s: number) {
  if (!isFinite(s) || s < 0) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

const NB_BARRES = 32

// Décode le fichier audio pour en extraire l'amplitude par tranche, afin d'afficher une vague
// statique façon WhatsApp au lieu d'une simple barre de progression linéaire.
function useWaveform(url: string, bars = NB_BARRES) {
  const [peaks, setPeaks] = useState<number[] | null>(null)

  useEffect(() => {
    let annule = false
    setPeaks(null)
    fetch(url)
      .then((r) => r.arrayBuffer())
      .then((buf) => {
        const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
        const ctx = new AudioCtx()
        return ctx.decodeAudioData(buf).finally(() => ctx.close())
      })
      .then((audioBuffer) => {
        if (annule) return
        const data = audioBuffer.getChannelData(0)
        const blockSize = Math.max(1, Math.floor(data.length / bars))
        const result: number[] = []
        for (let i = 0; i < bars; i++) {
          let somme = 0
          const debut = i * blockSize
          for (let j = 0; j < blockSize && debut + j < data.length; j++) somme += Math.abs(data[debut + j])
          result.push(somme / blockSize)
        }
        const max = Math.max(...result, 0.01)
        setPeaks(result.map((v) => Math.max(0.12, v / max)))
      })
      .catch(() => setPeaks(null))
    return () => { annule = true }
  }, [url, bars])

  return peaks
}

function AudioBubble({ url, mine }: { url: string; mine: boolean }) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)
  const peaks = useWaveform(url)

  function toggle() {
    const audio = audioRef.current
    if (!audio) return
    if (playing) audio.pause()
    else audio.play()
  }

  function chercher(e: React.MouseEvent<HTMLDivElement>) {
    const audio = audioRef.current
    if (!audio || !duration) return
    const rect = e.currentTarget.getBoundingClientRect()
    const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    audio.currentTime = fraction * duration
    setCurrent(audio.currentTime)
  }

  const progress = duration > 0 ? current / duration : 0
  const barres = peaks ?? Array.from({ length: NB_BARRES }, () => 0.25)

  return (
    <div className="flex items-center gap-3 min-w-[210px]">
      <audio
        ref={audioRef} src={url} preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); setCurrent(0) }}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        className="hidden"
      />
      <button
        onClick={toggle}
        className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full transition active:scale-95 ${mine ? 'bg-white/20 text-white' : 'bg-royal-600 text-white'}`}
      >
        {playing ? <IconPause className="h-4 w-4" /> : <IconPlay className="h-4 w-4 ml-0.5" />}
      </button>
      <div className="flex-1 min-w-0">
        <div className="flex h-6 cursor-pointer items-center gap-[2px]" onClick={chercher}>
          {barres.map((h, i) => {
            const joue = i / barres.length < progress
            return (
              <span
                key={i}
                className={`w-[3px] flex-shrink-0 rounded-full transition-colors ${joue ? (mine ? 'bg-white' : 'bg-royal-500') : (mine ? 'bg-white/35' : 'bg-ink-200')}`}
                style={{ height: `${Math.max(15, h * 100)}%` }}
              />
            )
          })}
        </div>
        <p className={`mt-1 text-[10px] ${mine ? 'text-white/70' : 'text-ink-400'}`}>{formatDuree(playing || current > 0 ? current : duration)}</p>
      </div>
    </div>
  )
}

// Vague animée réagissant en direct au niveau du micro pendant l'enregistrement (façon
// WhatsApp), via l'amplitude du flux audio (Web Audio API).
function RecordingWaveform({ stream }: { stream: MediaStream }) {
  const NB = 24
  const [niveaux, setNiveaux] = useState<number[]>(() => Array(NB).fill(0.15))

  useEffect(() => {
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new AudioCtx()
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 256
    source.connect(analyser)
    const data = new Uint8Array(analyser.frequencyBinCount)
    let raf = 0
    let compteur = 0

    function tick() {
      compteur++
      if (compteur % 2 === 0) {
        analyser.getByteTimeDomainData(data)
        let somme = 0
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128
          somme += v * v
        }
        const rms = Math.sqrt(somme / data.length)
        setNiveaux((prev) => [...prev.slice(1), Math.min(1, rms * 4.5)])
      }
      raf = requestAnimationFrame(tick)
    }
    tick()

    return () => {
      cancelAnimationFrame(raf)
      source.disconnect()
      ctx.close()
    }
  }, [stream])

  return (
    <div className="flex flex-1 items-center gap-[2px]">
      {niveaux.map((v, i) => (
        <span key={i} className="w-[3px] flex-shrink-0 rounded-full bg-flame-500 transition-[height]" style={{ height: `${Math.max(15, v * 100)}%` }} />
      ))}
    </div>
  )
}

export default function Conversation() {
  const { conversationId } = useParams()
  const { session, profile } = useAuth()
  const estVm = profile?.role === 'vm'
  const base = estVm ? '/app/messages' : '/admin/messages'
  const [messages, setMessages] = useState<Message[]>([])
  const [texte, setTexte] = useState('')
  const [titre, setTitre] = useState('Conversation')
  const [estGroupe, setEstGroupe] = useState(false)
  const [convType, setConvType] = useState('DIRECT')
  const [equipeId, setEquipeId] = useState<string | null>(null)
  const [supervisedIds, setSupervisedIds] = useState<string[]>([])
  const [nomsParId, setNomsParId] = useState<Record<string, string>>({})
  const [avatarsParId, setAvatarsParId] = useState<Record<string, string | null>>({})
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({})
  const [attachmentErrors, setAttachmentErrors] = useState<Record<string, string>>({})
  const [envoiEnCours, setEnvoiEnCours] = useState(false)
  const [enregistrement, setEnregistrement] = useState(false)
  const [recordingStream, setRecordingStream] = useState<MediaStream | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [pieceApercu, setPieceApercu] = useState<{ url: string; filename: string; mimeType: string } | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const attachmentLoadsRef = useRef<Set<string>>(new Set())

  const [appels, setAppels] = useState<Appel[]>([])
  const [enregistrements, setEnregistrements] = useState<Record<string, Enregistrement[]>>({})
  const [joiningId, setJoiningId] = useState<string | null>(null)
  const [endingId, setEndingId] = useState<string | null>(null)
  const [activeCall, setActiveCall] = useState<{ appelId: string; url: string } | null>(null)
  const [showSchedule, setShowSchedule] = useState(false)
  const [scheduleTitre, setScheduleTitre] = useState('')
  const [scheduleMotif, setScheduleMotif] = useState('')
  const [scheduleDate, setScheduleDate] = useState('')
  const [scheduleHeure, setScheduleHeure] = useState('')
  const [scheduleSaving, setScheduleSaving] = useState(false)
  const [incomingCall, setIncomingCall] = useState<Appel | null>(null)
  const [callingNow, setCallingNow] = useState(false)
  const [scheduleErreur, setScheduleErreur] = useState<string | null>(null)

  const peutProgrammer = profile?.role === 'admin'
    || (profile?.role === 'superviseur' && (convType !== 'EQUIPE' || (!!equipeId && supervisedIds.includes(equipeId))))
  const peutVoirEnregistrements = profile?.role === 'admin' || profile?.role === 'superviseur'

  async function marquerLu(msgs: Message[]) {
    if (!session?.access_token) return
    const ids=msgs.filter(m=>m.sender_id!==session.user.id).map(m=>m.id)
    if(!ids.length)return
    try{await provisitApi('/api/messaging',{token:session.access_token,body:{action:'mark_read',message_ids:ids}})}catch(error){console.error(error)}
  }

  async function chargerConversation(){
    if(!conversationId||!session?.access_token)return
    try{
      const data=await provisitApi<{conversation:any;participants:any[];messages:Message[];calls:Appel[];recordings:Enregistrement[];supervisedIds:string[]}>(
        '/api/messaging?conversation_id='+encodeURIComponent(conversationId),
        {token:session.access_token}
      )
      setMessages(data.messages??[])
      await marquerLu(data.messages??[])
      const people=data.participants??[]
      const others=people.filter(p=>p.profile_id!==session.user.id)
      setTitre(data.conversation?.type==='FORUM_MANAGER'?'Superviseurs & Administration':(data.conversation?.nom||others.map(p=>p.full_name).filter(Boolean).join(', ')||'Conversation'))
      setEstGroupe(data.conversation?.type!=='DIRECT')
      setConvType(data.conversation?.type??'DIRECT')
      setEquipeId(data.conversation?.equipe_id??null)
      setNomsParId(Object.fromEntries(people.map(p=>[p.profile_id,p.full_name??'Membre'])))
      setAvatarsParId(Object.fromEntries(people.map(p=>[p.profile_id,p.avatar_url??null])))
      setSupervisedIds(data.supervisedIds??[])
      const calls=data.calls??[]
      setAppels(calls)
      const groups:Record<string,Enregistrement[]>={}
      for(const recording of data.recordings??[])(groups[recording.appel_id]??=[]).push(recording)
      setEnregistrements(groups)
      const incoming=calls.find(a=>a.programme_par!==session.user.id&&a.statut!=='ANNULE'&&a.statut!=='TERMINE'&&dayjs(a.date_heure).diff(dayjs(),'minute')<=2&&dayjs(a.date_heure).diff(dayjs(),'minute')>=-10)
      setIncomingCall(incoming??null)
    }catch(error){setErreur(error instanceof Error?error.message:'Impossible de charger la conversation.')}
  }

  useEffect(()=>{
    if(!conversationId||!session?.access_token)return
    let active=true
    const load=async()=>{if(active)await chargerConversation()}
    void load()
    const poll=globalThis.setInterval(()=>{void load()},8000)
    return()=>{active=false;globalThis.clearInterval(poll)}
  },[conversationId,session?.access_token])

  async function loadAppels(){
    await chargerConversation()
  }

  async function programmerAppel(){
    if(!conversationId||!scheduleTitre.trim()||!scheduleDate||!scheduleHeure||!session?.access_token)return
    setScheduleSaving(true);setScheduleErreur(null)
    const dateHeure=dayjs.tz(scheduleDate+' '+scheduleHeure,BENIN_TZ)
    if(dateHeure.isBefore(nowBenin())){setScheduleErreur("La date et l'heure doivent être dans le futur.");setScheduleSaving(false);return}
    try{
      await provisitApi('/api/messaging',{token:session.access_token,body:{action:'schedule_call',conversation_id:conversationId,titre:scheduleTitre.trim(),motif:scheduleMotif.trim(),date_heure:dateHeure.toISOString()}})
      setShowSchedule(false);setScheduleTitre('');setScheduleMotif('');setScheduleDate('');setScheduleHeure('')
      await loadAppels()
    }catch(error){setScheduleErreur(error instanceof Error?error.message:'Programmation impossible.')}
    finally{setScheduleSaving(false)}
  }

  async function appelerMaintenant(){
    if(!conversationId||!session?.access_token||!peutProgrammer||callingNow)return
    setCallingNow(true);setErreur(null)
    try{
      const data=await provisitApi<{id:string}>('/api/messaging',{token:session.access_token,body:{action:'schedule_call',conversation_id:conversationId,titre:'Appel immédiat',motif:'Appel lancé depuis le forum',date_heure:new Date().toISOString()}})
      await rejoindre(data.id)
    }catch(error){setErreur(error instanceof Error?error.message:"Impossible de lancer l'appel.")}
    finally{setCallingNow(false)}
  }

  async function rejoindre(appelId:string){
    if(!session?.access_token)return
    setJoiningId(appelId);setErreur(null)
    try{
      const data=await provisitApi<{url:string;recording_actif:boolean;avertissement?:string}>('/api/messaging',{token:session.access_token,body:{action:'join_call',appel_id:appelId}})
      if(data.avertissement)setErreur(data.avertissement)
      setActiveCall({appelId,url:data.url})
      await loadAppels()
    }catch(error){setErreur(error instanceof Error?error.message:"Impossible de rejoindre l'appel.")}
    finally{setJoiningId(null)}
  }

  async function terminerAppel(appelId:string){
    if(!session?.access_token)return
    setEndingId(appelId);setErreur(null)
    try{await provisitApi('/api/messaging',{token:session.access_token,body:{action:'end_call',appel_id:appelId}});await loadAppels()}
    catch(error){setErreur(error instanceof Error?error.message:'Impossible de terminer cet appel.')}
    finally{setEndingId(null)}
  }

  useEffect(()=>{
    const token=session?.access_token
    if(!token)return
    const paths=[...new Set(messages.map(m=>m.piece_jointe_path).filter((path):path is string=>!!path))]
    for(const path of paths){
      if(signedUrls[path]||attachmentErrors[path]||attachmentLoadsRef.current.has(path))continue
      // A polling refresh replaces the messages array every few seconds. Keep each
      // attachment request alive across those refreshes instead of cancelling/restarting it.
      attachmentLoadsRef.current.add(path)
      void (async()=>{
        try{
          const blob=await provisitDownload('/api/messaging/files?path='+encodeURIComponent(path),token)
          if(!blob.size)throw new Error('Le fichier reçu est vide.')
          setSignedUrls(cur=>cur[path]?cur:{...cur,[path]:URL.createObjectURL(blob)})
        }catch(error){
          setAttachmentErrors(cur=>cur[path]?cur:{...cur,[path]:error instanceof Error?error.message:'Téléchargement impossible.'})
        }finally{
          attachmentLoadsRef.current.delete(path)
        }
      })()
    }
  },[messages,session?.access_token,signedUrls,attachmentErrors])

  async function telechargerPieceJointe(path: string, filename: string, mimeType = 'application/octet-stream') {
    if (!session?.access_token) return
    setErreur(null)
    try {
      const blob = await provisitDownload('/api/messaging/files?path=' + encodeURIComponent(path), session.access_token)
      if (!blob.size) throw new Error('Le fichier reçu est vide.')
      const safeName = filename.replace(/[\\\\/:*?"<>|]/g, '_') || 'piece-jointe'
      if (Capacitor.isNativePlatform()) {
        const data = await blobToBase64(blob)
        const result = await NativeAttachment.saveAttachment({
          filename: safeName,
          mimeType: blob.type || mimeType,
          data
        })
        setInfo('Fichier enregistré dans ' + result.location + '.')
      } else {
        const objectUrl = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = objectUrl
        link.download = safeName
        link.rel = 'noopener'
        document.body.appendChild(link)
        link.click()
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000)
      }
    } catch (error) {
      setErreur(error instanceof Error ? error.message : 'Téléchargement impossible.')
    }
  }

  function ouvrirApercu(url: string, filename: string) {
    const ext = filename.split('.').pop()?.toLowerCase() ?? ''
    const mimeType = ext === 'pdf' ? 'application/pdf' : ['png','jpg','jpeg','gif','webp'].includes(ext) ? 'image/' + (ext === 'jpg' ? 'jpeg' : ext) : ['mp3','mpeg'].includes(ext) ? 'audio/mpeg' : ext === 'wav' ? 'audio/wav' : ['mp4','webm'].includes(ext) ? 'video/' + ext : ['txt','csv'].includes(ext) ? 'text/plain' : ''
    setPieceApercu({ url, filename, mimeType })
  }

  function rechargerPieceJointe(path:string){
    setAttachmentErrors(cur=>{const next={...cur};delete next[path];return next})
  }

  async function envoyer(){
    if(!texte.trim()||!session?.access_token||!conversationId)return
    const contenu=texte;setTexte('');setErreur(null)
    try{await provisitApi('/api/messaging',{token:session.access_token,body:{action:'send_message',conversation_id:conversationId,contenu,type:'text'}});await chargerConversation()}
    catch(error){setErreur(error instanceof Error?error.message:'Message non envoyé.');setTexte(contenu)}
  }

  async function envoyerFichier(file:File){
    if(!session?.access_token||!conversationId)return
    setEnvoiEnCours(true);setErreur(null)
    try{
      const uploaded=await provisitUpload<{path:string}>('/api/messaging/files',file,file.name,{conversation_id:conversationId},session.access_token)
      const type=file.type.startsWith('image/')?'image':'fichier'
      await provisitApi('/api/messaging',{token:session.access_token,body:{action:'send_message',conversation_id:conversationId,contenu:file.name,type,piece_jointe_path:uploaded.path}})
      await chargerConversation()
    }catch(error){setErreur(error instanceof Error?error.message:'Fichier non envoyé.')}
    finally{setEnvoiEnCours(false)}
  }

  function onFichierChoisi(e:React.ChangeEvent<HTMLInputElement>){
    const file=e.target.files?.[0];e.target.value='';if(file)void envoyerFichier(file)
  }

  async function toggleEnregistrement(){
    if(enregistrement){mediaRecorderRef.current?.stop();setEnregistrement(false);setRecordingStream(null);return}
    setErreur(null)
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true})
      const recorder=new MediaRecorder(stream);audioChunksRef.current=[]
      recorder.ondataavailable=e=>{if(e.data.size>0)audioChunksRef.current.push(e.data)}
      recorder.onstop=async()=>{
        stream.getTracks().forEach(t=>t.stop());setRecordingStream(null)
        const blob=new Blob(audioChunksRef.current,{type:'audio/webm'})
        if(!session?.access_token||!conversationId)return
        setEnvoiEnCours(true)
        try{
          const file=new File([blob],'message-vocal.webm',{type:'audio/webm'})
          const uploaded=await provisitUpload<{path:string}>('/api/messaging/files',file,file.name,{conversation_id:conversationId},session.access_token)
          await provisitApi('/api/messaging',{token:session.access_token,body:{action:'send_message',conversation_id:conversationId,contenu:'Message vocal',type:'audio',piece_jointe_path:uploaded.path}})
          await chargerConversation()
        }catch(error){setErreur(error instanceof Error?error.message:'Message vocal non envoyé.')}
        finally{setEnvoiEnCours(false)}
      }
      recorder.start();mediaRecorderRef.current=recorder;setRecordingStream(stream);setEnregistrement(true)
    }catch{setErreur("Microphone inaccessible — vérifiez les autorisations de l'appareil.")}
  }
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages.length])
  return (
    <div className={estVm
      ? 'fixed inset-0 z-50 flex flex-col graal-surface'
      : 'flex h-[75vh] min-h-[420px] flex-col overflow-hidden rounded-xl3 border border-ink-100 bg-white shadow-soft'
    }>
      <div className={`flex items-center gap-2 border-b border-ink-100/60 bg-white/70 px-4 py-3 backdrop-blur ${estVm ? 'pt-[calc(env(safe-area-inset-top)+0.75rem)]' : ''}`}>
        <Link to={base} className="rounded-full p-1.5 hover:bg-ink-100"><IconChevronLeft className="h-5 w-5" /></Link>
        <p className="font-bold text-ink-800">{titre}</p>
      </div>

      {estGroupe && (
        <div className="border-b border-ink-100/60 bg-ink-50/60 px-4 py-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-xs font-bold text-ink-600"><IconPhone className="h-3.5 w-3.5" /> Appels du forum</p>
            {peutProgrammer && <div className="flex items-center gap-3">
              <button onClick={appelerMaintenant} disabled={callingNow} className="flex items-center gap-1 text-xs font-bold text-emerald-600 disabled:opacity-50"><IconPhone className="h-3.5 w-3.5" /> {callingNow ? 'Lancement…' : 'Appeler maintenant'}</button>
              <button onClick={() => setShowSchedule(true)} className="flex items-center gap-1 text-xs font-semibold text-royal-600"><IconPlus className="h-3.5 w-3.5" /> Programmer</button>
            </div>}
          </div>
          {incomingCall && <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2"><div className="min-w-0"><p className="text-xs font-bold text-emerald-800">Appel entrant</p><p className="text-[11px] text-emerald-700">{nomsParId[incomingCall.programme_par] ?? 'Un membre'} vous appelle</p></div><div className="flex gap-2"><button onClick={() => setIncomingCall(null)} className="rounded-lg px-2 py-1 text-xs text-ink-500">Ignorer</button><Button size="sm" onClick={() => { setIncomingCall(null); rejoindre(incomingCall.id) }}><IconPhone className="h-3 w-3" /> Répondre</Button></div></div>}

          {appels.filter((a) => a.statut === 'PROGRAMME' || a.statut === 'EN_COURS').length === 0 ? (
            <p className="text-[11px] text-ink-400">Aucun appel programmé.</p>
          ) : (
            <div className="space-y-1.5">
              {appels.filter((a) => a.statut === 'PROGRAMME' || a.statut === 'EN_COURS').map((a) => {
                const peutTerminer = a.statut === 'EN_COURS' && (profile?.role === 'admin' || a.programme_par === session?.user.id)
                return (
                  <div key={a.id} className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink-800 truncate">{a.titre}</p>
                      <p className="text-[10px] text-ink-400 truncate">
                        {dayjs(a.date_heure).format('DD/MM/YYYY HH:mm')}{a.motif ? ` · ${a.motif}` : ''}
                        {a.statut === 'EN_COURS' && <span className="ml-1 font-semibold text-emerald-600">· en cours</span>}
                      </p>
                    </div>
                    <div className="flex flex-shrink-0 items-center gap-1.5">
                      {peutTerminer && (
                        <button
                          onClick={() => terminerAppel(a.id)} disabled={endingId === a.id}
                          title="Terminer l'appel pour tout le monde"
                          className="flex h-8 w-8 items-center justify-center rounded-full bg-flame-50 text-flame-600 transition disabled:opacity-40"
                        >
                          <IconPhoneOff className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <Button size="sm" loading={joiningId === a.id} icon={<IconPhone className="h-3 w-3" />} onClick={() => rejoindre(a.id)}>
                        Rejoindre
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {peutVoirEnregistrements && appels.some((a) => a.statut === 'TERMINE') && (
            <div className="border-t border-ink-100 pt-2 space-y-1">
              <p className="text-[11px] font-semibold text-ink-500">Enregistrements</p>
              {appels.filter((a) => a.statut === 'TERMINE').map((a) => {
                const enrs = enregistrements[a.id] ?? []
                // Un enregistrement met généralement quelques minutes à être traité par
                // Daily.co après la fin de l'appel — au-delà de 2h, on considère qu'il n'y en
                // aura pas plutôt que d'afficher indéfiniment "en attente".
                const depasseDelai = dayjs(a.date_heure).isBefore(dayjs().subtract(2, 'hour'))
                return (
                  <div key={a.id} className="flex items-center justify-between gap-2 text-[11px] text-ink-500">
                    <span className="truncate">{a.titre} — {dayjs(a.date_heure).format('DD/MM/YYYY')}</span>
                    <div className="flex flex-shrink-0 gap-2">
                      {enrs.length === 0 && a.recording_actif === false && (
                        <span className="text-ink-300 italic">non enregistré</span>
                      )}
                      {enrs.length === 0 && a.recording_actif !== false && (
                        <span className="text-ink-300 italic">{depasseDelai ? 'indisponible' : 'en attente'}</span>
                      )}
                      {enrs.map((e) => (
                        <a key={e.id} href={e.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-royal-600 underline">Écouter</a>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-2">
        {messages.map((m) => {
          const mine = m.sender_id === session?.user.id
          const url = m.piece_jointe_path ? signedUrls[m.piece_jointe_path] : undefined
          return (
            <motion.div key={m.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[75%] rounded-2xl px-4 py-2.5 text-sm shadow-softer ${mine ? 'bg-royal-600 text-white rounded-br-md' : 'bg-white text-ink-800 rounded-bl-md'}`}>
                {estGroupe && !mine && (
                  <div className="mb-1 flex items-center gap-2">
                    {avatarsParId[m.sender_id] ? <img src={avatarsParId[m.sender_id]!} alt="" className="h-6 w-6 rounded-full object-cover" /> : <span className="flex h-6 w-6 items-center justify-center rounded-full bg-royal-100 text-[10px] font-bold text-royal-700">{(nomsParId[m.sender_id] ?? 'M').slice(0,1).toUpperCase()}</span>}
                    <p className="text-[11px] font-bold text-royal-500">{nomsParId[m.sender_id] ?? 'Membre'}</p>
                  </div>
                )}
                {m.type === 'image' && url ? (
                  <div className="space-y-1">
                    <a href={url} target="_blank" rel="noopener noreferrer">
                      <img src={url} alt={m.contenu ?? 'Image'} className="max-w-full rounded-xl mb-1" />
                    </a>
                    <button type="button" onClick={() => void telechargerPieceJointe(m.piece_jointe_path!, m.contenu ?? 'image')} className={`flex items-center gap-1 text-[11px] font-semibold ${mine ? 'text-white/90' : 'text-royal-600'}`}>
                      <IconDownload className="h-3.5 w-3.5" /> Télécharger l'image
                    </button>
                  </div>
                ) : m.type === 'audio' && url ? (
                  <div className="space-y-1">
                    <AudioBubble url={url} mine={mine} />
                    <button type="button" onClick={() => void telechargerPieceJointe(m.piece_jointe_path!, 'message-vocal.webm', 'audio/webm')} className={`flex items-center gap-1 text-[11px] font-semibold ${mine ? 'text-white/90' : 'text-royal-600'}`}>
                      <IconDownload className="h-3.5 w-3.5" /> Télécharger l'audio
                    </button>
                  </div>
                ) : m.type === 'fichier' && url ? (
                  <div className="flex min-w-[190px] items-center gap-3">
                    <IconClipboard className="h-5 w-5 flex-shrink-0" />
                    <div className="min-w-0 flex-1">
                      <button type="button" onClick={() => ouvrirApercu(url, m.contenu ?? 'fichier')} className="block max-w-full truncate text-left font-semibold underline">{m.contenu ?? 'Fichier'}</button>
                      <p className={`text-[10px] ${mine ? 'text-white/65' : 'text-ink-400'}`}>Cliquer pour consulter</p>
                    </div>
                    <button type="button" title="Télécharger" onClick={() => void telechargerPieceJointe(m.piece_jointe_path!, m.contenu ?? 'fichier')} className="rounded-full p-2 hover:bg-black/10"><IconDownload className="h-4 w-4" /></button>
                  </div>
                ) : m.piece_jointe_path && !url && attachmentErrors[m.piece_jointe_path] ? (
                  <div className="space-y-1">
                    <p className="text-xs text-red-200">Impossible de charger la pièce jointe : {attachmentErrors[m.piece_jointe_path]}</p>
                    <button type="button" onClick={() => rechargerPieceJointe(m.piece_jointe_path!)} className="text-xs font-semibold underline">Réessayer</button>
                  </div>
                ) : m.piece_jointe_path && !url ? (
                  <p className="italic opacity-70">Chargement de la pièce jointe…</p>
                ) : (
                  <p>{m.contenu}</p>
                )}
                <p className={`mt-1 text-[10px] ${mine ? 'text-white/60' : 'text-ink-300'}`}>{dayjs(m.created_at).format('HH:mm')}</p>
              </div>
            </motion.div>
          )
        })}
        <div ref={bottomRef} />
      </div>

      {info && <div className="bg-emerald-50 px-4 py-2 text-xs text-emerald-700">{info}<button onClick={() => setInfo(null)} className="ml-2 underline">Fermer</button></div>}
      {erreur && (
        <div className="flex items-center gap-2 bg-red-50 px-4 py-2 text-xs text-red-600">
          <IconAlert className="h-3.5 w-3.5 flex-shrink-0" /><span>{erreur}</span>
          <button onClick={() => setErreur(null)} className="ml-auto"><IconX className="h-3.5 w-3.5" /></button>
        </div>
      )}

      <div className="flex items-center gap-2 bg-white/80 px-3 py-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] backdrop-blur">
        <input ref={fileInputRef} type="file" className="hidden" onChange={onFichierChoisi} />
        <button
          onClick={() => fileInputRef.current?.click()} disabled={envoiEnCours || enregistrement}
          className="text-ink-400 disabled:opacity-40"
        >
          <IconPaperclip className="h-5 w-5" />
        </button>
        {enregistrement ? (
          <div className="flex-1 flex h-10 items-center gap-2 rounded-full border border-flame-300 bg-flame-50 px-4 text-sm text-flame-600">
            <span className="h-2 w-2 flex-shrink-0 rounded-full bg-flame-500 animate-pulse" />
            {recordingStream ? <RecordingWaveform stream={recordingStream} /> : <span>Enregistrement en cours…</span>}
          </div>
        ) : (
          <input
            value={texte} onChange={(e) => setTexte(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && envoyer()}
            placeholder="Message…"
            disabled={envoiEnCours}
            className="flex-1 rounded-full border border-ink-200 bg-white px-4 py-2.5 text-sm outline-none focus:border-royal-400 disabled:opacity-60"
          />
        )}
        {texte.trim() && !enregistrement ? (
          <button onClick={envoyer} className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-royal-600 text-white active:scale-95 transition">
            <IconSend className="h-4 w-4" />
          </button>
        ) : (
          <button
            onClick={toggleEnregistrement} disabled={envoiEnCours}
            className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full text-white active:scale-95 transition disabled:opacity-40 ${enregistrement ? 'bg-flame-600' : 'bg-royal-600'}`}
          >
            {enregistrement ? <IconX className="h-4 w-4" /> : <IconMic className="h-4 w-4" />}
          </button>
        )}
      </div>

      <Modal open={showSchedule} onClose={() => setShowSchedule(false)} title="Programmer un appel" description={titre}>
        <div className="space-y-3">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink-500">Titre</label>
            <input
              value={scheduleTitre} onChange={(e) => setScheduleTitre(e.target.value)}
              placeholder="Ex : Point hebdomadaire"
              className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-royal-400 focus:ring-4 focus:ring-royal-100"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink-500">Motif (optionnel)</label>
            <input
              value={scheduleMotif} onChange={(e) => setScheduleMotif(e.target.value)}
              placeholder="Ex : Suivi des objectifs du mois"
              className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-royal-400 focus:ring-4 focus:ring-royal-100"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-ink-500">Date</label>
              <input
                type="date" value={scheduleDate} onChange={(e) => setScheduleDate(e.target.value)}
                className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-royal-400 focus:ring-4 focus:ring-royal-100"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-ink-500">Heure</label>
              <input
                type="time" value={scheduleHeure} onChange={(e) => setScheduleHeure(e.target.value)}
                className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-royal-400 focus:ring-4 focus:ring-royal-100"
              />
            </div>
          </div>
          <p className="text-[11px] text-ink-400">
            Les participants du forum recevront un rappel automatique 1h, 30min et 5min avant l'appel.
          </p>
          {scheduleErreur && <p className="text-xs text-red-600">{scheduleErreur}</p>}
          <Button
            fullWidth loading={scheduleSaving} onClick={programmerAppel}
            disabled={!scheduleTitre.trim() || !scheduleDate || !scheduleHeure}
          >
            Programmer l'appel
          </Button>
        </div>
      </Modal>

      <Modal open={!!pieceApercu} onClose={() => setPieceApercu(null)} title={pieceApercu?.filename ?? 'Aperçu du document'} description="Consultation sans téléchargement" maxWidth="max-w-5xl">
        {pieceApercu && <div className="space-y-3">
          {pieceApercu.mimeType.startsWith('image/') ? <img src={pieceApercu.url} alt={pieceApercu.filename} className="mx-auto max-h-[65vh] max-w-full rounded-xl object-contain" />
            : pieceApercu.mimeType === 'application/pdf' ? <PdfPreview url={pieceApercu.url} filename={pieceApercu.filename} />
            : pieceApercu.mimeType.startsWith('audio/') ? <audio src={pieceApercu.url} controls className="w-full" />
            : pieceApercu.mimeType.startsWith('video/') ? <video src={pieceApercu.url} controls className="max-h-[65vh] w-full rounded-xl" />
            : pieceApercu.mimeType === 'text/plain' ? <iframe src={pieceApercu.url} title={pieceApercu.filename} className="h-[65vh] w-full rounded-xl border border-ink-100 bg-white" />
            : <div className="rounded-xl bg-ink-50 p-6 text-center"><IconClipboard className="mx-auto mb-2 h-8 w-8 text-ink-400" /><p className="font-semibold text-ink-700">Aperçu intégré indisponible pour ce format</p><p className="mt-1 text-sm text-ink-500">Téléchargez le document pour l’ouvrir avec votre application habituelle.</p></div>}
          <div className="flex justify-end"><a href={pieceApercu.url} download={pieceApercu.filename} className="inline-flex items-center gap-2 rounded-xl bg-royal-600 px-4 py-2 text-sm font-semibold text-white"><IconDownload className="h-4 w-4" />Télécharger</a></div>
        </div>}
      </Modal>
      {activeCall && (
        <CallOverlay
          roomUrl={activeCall.url}
          userName={profile?.full_name ?? 'Utilisateur'}
          onLeave={() => { setActiveCall(null); loadAppels() }}
        />
      )}
    </div>
  )
}
