import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/features/auth/AuthProvider'
import DelaisSupplementaires from './DelaisSupplementaires'

type Vm = { id: string; full_name: string; equipe_id: string | null }
type Quota = { id: string; superviseur_id: string; vm_id: string; mois: string; jours: number; statut: string; commentaire_superviseur: string | null; commentaire_admin: string | null; profiles?: { full_name: string } | null; vm?: { full_name: string } | null }
type SessionRow = { id: string; superviseur_id: string; vm_id: string; jour: string; mode: string; statut: string; started_at: string | null; ended_at: string | null; supervisor?: { full_name: string } | null; vm?: { full_name: string } | null }

export default function QuotasVad() {
 const { profile } = useAuth()
 const db = supabase as any
 const [mois,setMois] = useState(dayjs().add(1,'month').startOf('month').format('YYYY-MM-DD'))
 const [vms,setVms] = useState<Vm[]>([])
 const [rows,setRows] = useState<Quota[]>([])
 const [currentRows,setCurrentRows] = useState<Quota[]>([])
 const [sessionRows,setSessionRows] = useState<SessionRow[]>([])
 const [values,setValues] = useState<Record<string,number>>({})
 const [comments,setComments] = useState('')
 const [adminReasons,setAdminReasons] = useState<Record<string,string>>({})
 const [loading,setLoading] = useState(true)
 const [saving,setSaving] = useState(false)
 const [notice,setNotice] = useState('')
 const [delaiSupplementaire,setDelaiSupplementaire] = useState<string|null>(null)
 const [clock,setClock] = useState(Date.now())
 useEffect(()=>{const timer=window.setInterval(()=>setClock(Date.now()),1000);return()=>window.clearInterval(timer)},[])
 const deadlineNormale=new Date(dayjs(mois).subtract(1,'month').date(25).hour(21).minute(0).second(0).millisecond(0).format('YYYY-MM-DDTHH:mm:ss')+'+01:00')
 const deadline=delaiSupplementaire&&new Date(delaiSupplementaire).getTime()>clock?new Date(delaiSupplementaire):deadlineNormale
 const remaining=Math.max(0,deadline.getTime()-clock)
 const countdown=remaining>0?`${Math.floor(remaining/86400000)} j ${Math.floor(remaining%86400000/3600000)} h ${Math.floor(remaining%3600000/60000)} min ${Math.floor(remaining%60000/1000)} s`:'Délai dépassé'
 const late=clock>deadline.getTime()

 async function load() {
  if (!profile?.id) return
  setLoading(true)
  const [{data: teams},{data: allVms},{data: quotas},{data: quotasActuels},{data: vadActuels},{data: delai}] = await Promise.all([
   supabase.from('superviseur_equipes').select('equipe_id').eq('superviseur_id',profile.id),
   supabase.from('profiles').select('id,full_name,equipe_id').eq('role','vm').eq('actif',true).order('full_name'),
   db.from('vad_duo_quotas_mensuels').select('*, profiles!vad_duo_quotas_mensuels_superviseur_id_fkey(full_name), vm:profiles!vad_duo_quotas_mensuels_vm_id_fkey(full_name)').eq('mois',mois).order('created_at'),
   (profile.role==='admin' || profile.role==='superviseur_obs') ? db.from('vad_duo_quotas_mensuels').select('*, profiles!vad_duo_quotas_mensuels_superviseur_id_fkey(full_name), vm:profiles!vad_duo_quotas_mensuels_vm_id_fkey(full_name)').eq('mois',mois).order('created_at') : Promise.resolve({data:[]}),
   (profile.role==='admin' || profile.role==='superviseur_obs') ? db.from('vad_duo_journaliers').select('id,superviseur_id,vm_id,jour,mode,statut,started_at,ended_at,supervisor:profiles!vad_duo_journaliers_superviseur_id_fkey(full_name),vm:profiles!vad_duo_journaliers_vm_id_fkey(full_name)').gte('jour',mois).lt('jour',dayjs(mois).add(1,'month').format('YYYY-MM-DD')).order('jour',{ascending:false}) : Promise.resolve({data:[]}),
   profile.role==='superviseur' ? db.from('delais_supplementaires_mensuels').select('nouvelle_limite').eq('type_plan','VAD').eq('superviseur_id',profile.id).eq('mois',mois).maybeSingle() : Promise.resolve({data:null})
  ])
  const teamIds=(teams??[]).map((x:any)=>x.equipe_id)
  const visible=(profile.role==='admin'?(allVms??[]):(allVms??[]).filter((v:any)=>v.equipe_id && teamIds.includes(v.equipe_id))) as Vm[]
  setVms(visible)
  const filtered=(quotas??[]) as Quota[]
  setRows(filtered)
  setCurrentRows((quotasActuels??[]) as Quota[])
  setSessionRows((vadActuels??[]) as SessionRow[])
  setDelaiSupplementaire(delai?.nouvelle_limite ?? null)
  setValues(Object.fromEntries(filtered.map(q=>[q.vm_id,q.jours])))
  setLoading(false)
 }
 useEffect(()=>{void load()},[profile?.id,profile?.role,mois])
 const isAdmin=profile?.role==='admin'
 const isObserver=profile?.role==='superviseur_obs'
 const pending=rows.filter(r=>r.statut==='SOUMIS')
 const mine=rows.filter(r=>r.superviseur_id===profile?.id)
 const statusLabel=(s:string)=>s==='VALIDE'?'Validé':s==='SOUMIS'?'En attente de validation':s==='REFUSE'?'Refusé':'Brouillon'
 async function submit() {
  if(!profile?.id)return
  if(late&&profile.role!=='admin'&&!mine.some(q=>q.statut==='REFUSE')){setNotice('Délai dépassé : seules les propositions retournées pour correction peuvent être resoumises.');return}
  if(!vms.length||vms.some(v=>values[v.id]===undefined||!Number.isInteger(Number(values[v.id]))||Number(values[v.id])<0||Number(values[v.id])>31)){setNotice('Complétez les quotas de tous les VM avant soumission.');return}
  setSaving(true);setNotice('')
  const editableVms=vms.filter(v=>{const existing=mine.find(q=>q.vm_id===v.id);return !existing||existing.statut==='BROUILLON'||existing.statut==='REFUSE'});if(!editableVms.length){setSaving(false);setNotice('Aucune proposition à soumettre ou à corriger.');return};const payload=editableVms.map(v=>({superviseur_id:profile.id,vm_id:v.id,mois,jours:Math.max(0,Math.min(31,Number(values[v.id]))),statut:'SOUMIS',commentaire_superviseur:comments||null,commentaire_admin:null,valide_par:null,valide_le:null,soumis_le:new Date().toISOString()}))
  const {error}=await db.from('vad_duo_quotas_mensuels').upsert(payload,{onConflict:'superviseur_id,vm_id,mois'})
  setSaving(false)
  if(error){setNotice(error.message);return}
  setNotice('Proposition soumise à l’administrateur pour validation.')
  await load()
 }
 async function decide(row:Quota,statut:'VALIDE'|'REFUSE') {
  const reason=(adminReasons[row.id]??'').trim()
  if(statut==='REFUSE'&&!reason){setNotice('Le motif du refus est obligatoire.');return}
  setSaving(true);setNotice('')
  const {error}=await db.from('vad_duo_quotas_mensuels').update({statut,commentaire_admin:statut==='REFUSE'?reason:null,valide_par:profile?.id,valide_le:new Date().toISOString()}).eq('id',row.id)
  setSaving(false)
  if(error){setNotice(error.message);return}
  setNotice(statut==='VALIDE'?'Quota validé. Il sera appliqué pour le mois concerné.':'Proposition refusée. Le superviseur peut consulter le motif et corriger sa proposition.')
  await load()
 }
 if(loading)return <div className="py-10 text-center text-sm text-ink-400">Chargement des quotas mensuels…</div>
 return <div className="space-y-5 pb-8">
  <div><p className="text-[11px] font-bold uppercase tracking-[0.16em] text-royal-600">Terrain · TIL</p><h1 className="mt-1 text-xl font-extrabold text-ink-800 font-display">{isObserver ? 'Suivi des quotas VAD' : 'Quotas mensuels VAD'}</h1><p className="mt-1 text-sm text-ink-400">{isObserver ? 'Consultation des propositions et des validations des équipes attribuées.' : 'Proposition du superviseur et validation administrative avant application.'}</p></div>
  {!isAdmin && !isObserver && <Card className={`space-y-2 border ${late?'border-red-200 bg-red-50':'border-amber-100 bg-amber-50'}`}><p className="text-sm font-bold text-ink-800">Mois concerné : {dayjs(mois).format('MMMM YYYY')}</p><p className="text-xs text-ink-500">Définissez les quotas VAD pour chaque VM, puis soumettez la proposition à l’administrateur.</p><p className="text-xs font-semibold">{delaiSupplementaire && deadline.getTime()>deadlineNormale.getTime()?'Dérogation administrative : échéance prolongée':'Échéance normale : 25 du mois précédent à 21h00 (Bénin)'}</p><p className="text-sm font-bold">{countdown}</p>{late&&<p className="text-xs text-red-700">Après l’échéance, seules les propositions refusées peuvent être corrigées et resoumises.</p>}</Card>}
  {isAdmin || isObserver ? <div className="space-y-4">{(isAdmin || isObserver) && <Card className="space-y-3"><div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"><div><p className="text-sm font-bold text-ink-800">{isObserver ? 'Consultation des plans VAD' : 'Validation des plans VAD'}</p><p className="text-xs text-ink-500">{isObserver ? 'Consultez les quotas et leur statut pour le mois sélectionné.' : 'Filtrez les quotas et propositions par mois, puis traitez les dossiers en attente.'}</p></div><label className="text-xs font-semibold text-ink-500">Mois à consulter<input type="month" value={dayjs(mois).format('YYYY-MM')} onChange={e=>e.target.value&&setMois(dayjs(e.target.value+'-01').format('YYYY-MM-DD'))} className="mt-1 block rounded-xl border border-ink-200 bg-white px-3 py-2 text-sm text-ink-800" /></label></div><div className="grid grid-cols-2 gap-3"><div className="rounded-xl bg-amber-50 p-3"><p className="text-xs text-amber-700">{isObserver ? 'En attente' : 'À valider'}</p><p className="text-2xl font-bold text-amber-800">{pending.length}</p></div><div className="rounded-xl bg-emerald-50 p-3"><p className="text-xs text-emerald-700">Déjà validés</p><p className="text-2xl font-bold text-emerald-800">{rows.filter(r=>r.statut==='VALIDE').length}</p></div></div></Card>}<DelaisSupplementaires />
   <Card className="space-y-3">
    <div><p className="text-sm font-bold text-ink-800">Suivi VAD du mois sélectionné · {dayjs(mois).format('MMMM YYYY')}</p><p className="text-xs text-ink-400">Consultation uniquement : quotas validés, VAD programmés, en cours et terminés par superviseur et par VM.</p></div>
    {currentRows.length===0?<p className="text-xs text-ink-400">Aucun quota mensuel enregistré pour ce mois.</p>:currentRows.map(q=>{const related=sessionRows.filter(s=>s.superviseur_id===q.superviseur_id&&s.vm_id===q.vm_id);const done=related.filter(s=>s.statut==='TERMINE').length;const active=related.filter(s=>s.statut==='EN_COURS').length;const planned=related.filter(s=>s.statut==='PROGRAMME').length;return <div key={q.id} className="rounded-xl border border-ink-100 p-3"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-bold text-ink-800">{q.vm?.full_name??q.vm_id}</p><p className="text-xs text-ink-400">{q.profiles?.full_name??'Superviseur'} · {statusLabel(q.statut)}</p></div><strong className="text-base text-royal-700">{q.statut==='VALIDE'?q.jours:'—'} <span className="text-xs font-normal text-ink-400">jour(s) validés</span></strong></div><p className="mt-2 text-xs text-ink-600">{planned} programmé(s) · {active} en cours · {done} terminé(s)</p></div>})}
   </Card>
   <Card className="space-y-3">
    <p className="text-sm font-bold text-ink-800">VAD enregistrés · {dayjs(mois).format('MMMM YYYY')}</p>
    {sessionRows.length===0?<p className="text-xs text-ink-400">Aucun VAD enregistré pour ce mois.</p>:sessionRows.map(s=><div key={s.id} className="flex items-center justify-between gap-3 border-b border-ink-100 py-2"><div><p className="text-xs font-semibold text-ink-800">{s.vm?.full_name??s.vm_id}</p><p className="text-[11px] text-ink-400">{s.supervisor?.full_name??'Superviseur'} · {dayjs(s.jour).format('DD/MM/YYYY')} · {s.mode==='COTONOU'?'Cotonou':'Hors Cotonou'}</p></div><strong className={s.statut==='TERMINE'?'text-emerald-600':'text-amber-600'}>{s.statut==='TERMINE'?'Terminé':s.statut==='EN_COURS'?'En cours':'Programmé'}</strong></div>)}
   </Card>
   <Card className="space-y-3"><p className="text-sm font-bold text-ink-800">Quotas enregistrés pour {dayjs(mois).format('MMMM YYYY')}</p>{rows.length===0?<p className="text-xs text-ink-400">Aucun quota enregistré pour ce mois.</p>:rows.map(q=><div key={q.id} className="flex items-center justify-between gap-3 border-b border-ink-100 py-2"><div><p className="text-xs font-semibold text-ink-800">{q.vm?.full_name??q.vm_id}</p><p className="text-[11px] text-ink-400">{q.profiles?.full_name??'Superviseur'}</p></div><div className="text-right"><p className="text-sm font-bold text-royal-700">{q.jours} jour(s)</p><p className="text-[11px] text-ink-400">{statusLabel(q.statut)}</p></div></div>)}</Card>
   {(isAdmin || isObserver) && <div className="space-y-3"><p className="text-sm font-bold text-ink-800">{isObserver ? 'Propositions VAD de vos équipes' : 'Propositions à valider pour'} {dayjs(mois).format('MMMM YYYY')}</p>{pending.length===0?<Card className="py-8 text-center text-sm text-ink-400">Aucune proposition en attente pour ce mois.</Card>:pending.map(q=><Card key={q.id} className="space-y-3"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-bold text-ink-800">{q.vm?.full_name??q.vm_id}</p><p className="text-xs text-ink-400">Proposé par {q.profiles?.full_name??'Superviseur'}</p></div><strong className="text-lg text-royal-700">{q.jours} jour(s)</strong></div>{q.commentaire_superviseur&&<p className="rounded-lg bg-ink-50 p-3 text-xs text-ink-600">{q.commentaire_superviseur}</p>}{isAdmin ? <><div><label className="mb-1 block text-xs font-semibold text-ink-500">Commentaire de l’administrateur</label><textarea value={adminReasons[q.id]??''} onChange={e=>setAdminReasons(old=>({...old,[q.id]:e.target.value}))} rows={2} className="w-full rounded-xl border border-ink-200 px-3 py-2 text-sm" placeholder="Motif obligatoire si vous refusez la proposition…"/></div><div className="flex gap-2"><Button onClick={()=>void decide(q,'VALIDE')} loading={saving}>Valider</Button><Button variant="danger" onClick={()=>void decide(q,'REFUSE')} loading={saving} disabled={!(adminReasons[q.id]??'').trim()}>Refuser</Button></div></> : q.commentaire_admin && <p className="rounded-lg bg-ink-50 p-3 text-xs text-ink-600">Retour administratif : {q.commentaire_admin}</p>}</Card>)}</div>}
  </div>
  : <><Card className="space-y-3"><div className="grid gap-3 sm:grid-cols-2">{vms.map(v=>{const existing=mine.find(q=>q.vm_id===v.id);const locked=existing?.statut==='SOUMIS'||existing?.statut==='VALIDE';return <label key={v.id} className="block rounded-xl border border-ink-100 p-3"><span className="block text-sm font-semibold text-ink-700">{v.full_name}</span><span className="mt-2 flex items-center gap-2"><input type="number" min="0" max="31" disabled={locked} value={values[v.id]??''} onChange={e=>setValues(old=>({...old,[v.id]:Number(e.target.value)}))} className="w-20 rounded-lg border border-ink-200 px-2 py-2 text-sm"/><span className="text-xs text-ink-400">jour(s) prévu(s) · {existing?statusLabel(existing.statut):'À préparer'}</span></span>{existing?.statut==='REFUSE'&&existing.commentaire_admin&&<span className="mt-2 block text-xs text-red-600">Motif : {existing.commentaire_admin}</span>}</label>})}</div><div><label className="mb-1 block text-xs font-semibold text-ink-500">Commentaire général (facultatif)</label><textarea value={comments} onChange={e=>setComments(e.target.value)} rows={3} className="w-full rounded-xl border border-ink-200 px-3 py-2 text-sm" placeholder="Justification des quotas proposés…"/></div><Button onClick={()=>void submit()} loading={saving} disabled={!vms.length||vms.some(v=>values[v.id]===undefined||!Number.isInteger(Number(values[v.id]))||Number(values[v.id])<0||Number(values[v.id])>31)||(late&&!mine.some(q=>q.statut==='REFUSE'))||!vms.some(v=>{const q=mine.find(x=>x.vm_id===v.id);return !q||q.statut==='BROUILLON'||q.statut==='REFUSE'})}>Soumettre la proposition du mois prochain</Button></Card><Card><p className="mb-2 text-sm font-bold text-ink-800">État de la proposition</p>{mine.length?mine.map(q=><div key={q.id} className="flex justify-between border-b border-ink-100 py-2 text-xs"><span>{vms.find(v=>v.id===q.vm_id)?.full_name??q.vm_id} · {q.jours} jour(s)</span><strong>{statusLabel(q.statut)}</strong></div>):<p className="text-xs text-ink-400">Aucune proposition enregistrée pour ce mois.</p>}</Card></>}
  {notice&&<p role="status" className="rounded-xl bg-ink-50 p-3 text-xs text-ink-600">{notice}</p>}
 </div>
}
