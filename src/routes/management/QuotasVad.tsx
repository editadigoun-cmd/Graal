import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { useAuth } from '@/features/auth/AuthProvider'
import DelaisSupplementaires from './DelaisSupplementaires'
import { provisitApi } from '@/lib/provisitApi'

type Vm = { id:string; full_name:string; equipe_id:string|null }
type Quota = { id:string; superviseur_id:string; vm_id:string; mois:string; jours:number; statut:string; commentaire_superviseur:string|null; commentaire_admin:string|null; superviseur_nom?:string|null; vm_nom?:string|null }
type SessionRow = { id:string; superviseur_id:string; vm_id:string; jour:string; mode:string; statut:string; started_at:string|null; ended_at:string|null; superviseur_nom?:string|null; vm_nom?:string|null }
type Payload = { vms:Vm[]; quotas:Quota[]; currentRows:Quota[]; sessions:SessionRow[]; deadline:string|null }

export default function QuotasVad() {
 const { profile, session } = useAuth()
 const token = session?.access_token || ''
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
 const isAdmin=profile?.role==='admin'
 const isObserver=profile?.role==='superviseur_obs'
 const statusLabel=(s:string)=>s==='VALIDE'?'Validé':s==='SOUMIS'?'En attente de validation':s==='REFUSE'?'Refusé':'Brouillon'
 const load=async()=>{
  if(!token||!profile?.id)return
  setLoading(true)
  try{
   const data=await provisitApi<Payload>(`/api/management/vad?month=${encodeURIComponent(mois)}`,{token})
   setVms(data.vms||[]);setRows(data.quotas||[]);setCurrentRows(data.currentRows||[]);setSessionRows(data.sessions||[]);setDelaiSupplementaire(data.deadline||null)
   const mine=(data.quotas||[]).filter(q=>q.superviseur_id===profile.id)
   setValues(Object.fromEntries(mine.map(q=>[q.vm_id,q.jours])))
  }catch(e){setNotice(e instanceof Error?e.message:'Chargement des quotas impossible.')}
  finally{setLoading(false)}
 }
 useEffect(()=>{void load()},[token,profile?.id,profile?.role,mois])
 const mine=useMemo(()=>rows.filter(r=>r.superviseur_id===profile?.id),[rows,profile?.id])
 const pending=rows.filter(r=>r.statut==='SOUMIS')
 async function submit(){
  if(!token)return
  if(late&&!mine.some(q=>q.statut==='REFUSE')){setNotice('Délai dépassé : seules les propositions retournées pour correction peuvent être resoumises.');return}
  if(!vms.length||vms.some(v=>values[v.id]===undefined||!Number.isInteger(Number(values[v.id]))||Number(values[v.id])<0||Number(values[v.id])>31)){setNotice('Complétez les quotas de tous les VM avant soumission.');return}
  const editable=vms.filter(v=>{const q=mine.find(x=>x.vm_id===v.id);return !q||q.statut==='BROUILLON'||q.statut==='REFUSE'})
  if(!editable.length){setNotice('Aucune proposition à soumettre ou à corriger.');return}
  setSaving(true);setNotice('')
  try{
   const result=await provisitApi('/api/management/vad',{token,body:{action:'submit',mois,commentaire:comments,items:editable.map(v=>({vm_id:v.id,jours:Number(values[v.id])}))}})
   setNotice(`Proposition soumise : ${result.submitted} quota(s).`);await load()
  }catch(e){setNotice(e instanceof Error?e.message:'Soumission impossible.')}
  finally{setSaving(false)}
 }
 async function decide(row:Quota,statut:'VALIDE'|'REFUSE'){
  const reason=(adminReasons[row.id]??'').trim()
  if(statut==='REFUSE'&&!reason){setNotice('Le motif du refus est obligatoire.');return}
  setSaving(true);setNotice('')
  try{await provisitApi('/api/management/vad',{token,body:{action:'decision',id:row.id,statut,commentaire_admin:reason}});setNotice(statut==='VALIDE'?'Quota validé.':'Proposition refusée.');await load()}
  catch(e){setNotice(e instanceof Error?e.message:'Décision impossible.')}
  finally{setSaving(false)}
 }
 if(loading)return <div className="py-10 text-center text-sm text-ink-400">Chargement des quotas mensuels…</div>
 return <div className="space-y-5 pb-8">
  <div><p className="text-[11px] font-bold uppercase tracking-[0.16em] text-royal-600">Terrain · TIL</p><h1 className="mt-1 text-xl font-extrabold text-ink-800 font-display">{isObserver?'Suivi des quotas VAD':'Quotas mensuels VAD'}</h1><p className="mt-1 text-sm text-ink-400">{isObserver?'Consultation des propositions et validations des équipes attribuées.':'Proposition du superviseur et validation administrative avant application.'}</p></div>
  {!isAdmin&&!isObserver&&<Card className={`space-y-2 border ${late?'border-red-200 bg-red-50':'border-amber-100 bg-amber-50'}`}><p className="text-sm font-bold text-ink-800">Mois concerné : {dayjs(mois).format('MMMM YYYY')}</p><p className="text-xs text-ink-500">Définissez les quotas VAD de chaque VM puis soumettez-les à l’administration.</p><p className="text-xs font-semibold">{delaiSupplementaire?'Dérogation administrative : échéance prolongée':'Échéance normale : 25 du mois précédent à 21h00 (Bénin)'}</p><p className="text-sm font-bold">{countdown}</p>{late&&<p className="text-xs text-red-700">Seules les propositions refusées peuvent être corrigées et resoumises.</p>}</Card>}
  {isAdmin&&<DelaisSupplementaires/>}
  {(isAdmin||isObserver)&&<Card className="space-y-3"><div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"><div><p className="text-sm font-bold text-ink-800">{isObserver?'Consultation des plans VAD':'Validation des plans VAD'}</p><p className="text-xs text-ink-500">Suivi des quotas et des VAD du mois.</p></div><label className="text-xs font-semibold text-ink-500">Mois à consulter<input type="month" value={dayjs(mois).format('YYYY-MM')} onChange={e=>e.target.value&&setMois(dayjs(e.target.value+'-01').format('YYYY-MM-DD'))} className="mt-1 block rounded-xl border border-ink-200 bg-white px-3 py-2 text-sm text-ink-800"/></label></div><div className="grid grid-cols-2 gap-3"><div className="rounded-xl bg-amber-50 p-3"><p className="text-xs text-amber-700">À valider</p><p className="text-2xl font-bold text-amber-800">{pending.length}</p></div><div className="rounded-xl bg-emerald-50 p-3"><p className="text-xs text-emerald-700">Déjà validés</p><p className="text-2xl font-bold text-emerald-800">{rows.filter(r=>r.statut==='VALIDE').length}</p></div></div></Card>}
  {(isAdmin||isObserver)&&<Card className="space-y-3"><p className="text-sm font-bold text-ink-800">Suivi VAD du mois · {dayjs(mois).format('MMMM YYYY')}</p>{currentRows.length===0?<p className="text-xs text-ink-400">Aucun quota enregistré.</p>:currentRows.map(q=>{const related=sessionRows.filter(s=>s.superviseur_id===q.superviseur_id&&s.vm_id===q.vm_id);return <div key={q.id} className="rounded-xl border border-ink-100 p-3"><div className="flex justify-between gap-3"><div><p className="text-sm font-bold text-ink-800">{q.vm_nom||q.vm_id}</p><p className="text-xs text-ink-400">{q.superviseur_nom||'Superviseur'} · {statusLabel(q.statut)}</p></div><strong className="text-royal-700">{q.statut==='VALIDE'?q.jours:'—'} jour(s)</strong></div><p className="mt-2 text-xs text-ink-600">{related.filter(s=>s.statut==='PROGRAMME').length} programmé(s) · {related.filter(s=>s.statut==='EN_COURS').length} en cours · {related.filter(s=>s.statut==='TERMINE').length} terminé(s)</p></div>})}</Card>}
  {(isAdmin||isObserver)&&<Card className="space-y-3"><p className="text-sm font-bold text-ink-800">VAD enregistrés</p>{sessionRows.length===0?<p className="text-xs text-ink-400">Aucun VAD enregistré pour ce mois.</p>:sessionRows.map(s=><div key={s.id} className="flex items-center justify-between gap-3 border-b border-ink-100 py-2"><div><p className="text-xs font-semibold text-ink-800">{s.vm_nom||s.vm_id}</p><p className="text-[11px] text-ink-400">{s.superviseur_nom||'Superviseur'} · {dayjs(s.jour).format('DD/MM/YYYY')} · {s.mode==='COTONOU'?'Cotonou':'Hors Cotonou'}</p></div><strong className={s.statut==='TERMINE'?'text-emerald-600':'text-amber-600'}>{s.statut==='TERMINE'?'Terminé':s.statut==='EN_COURS'?'En cours':'Programmé'}</strong></div>)}</Card>}
  {(isAdmin||isObserver)&&<Card className="space-y-3"><p className="text-sm font-bold text-ink-800">Propositions VAD · {dayjs(mois).format('MMMM YYYY')}</p>{pending.length===0?<p className="text-xs text-ink-400">Aucune proposition en attente.</p>:pending.map(q=><div key={q.id} className="space-y-3 rounded-xl border border-ink-100 p-3"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-bold text-ink-800">{q.vm_nom||q.vm_id}</p><p className="text-xs text-ink-400">Proposé par {q.superviseur_nom||'Superviseur'}</p></div><strong className="text-royal-700">{q.jours} jour(s)</strong></div>{q.commentaire_superviseur&&<p className="rounded-lg bg-ink-50 p-3 text-xs text-ink-600">{q.commentaire_superviseur}</p>}{isAdmin?<><textarea value={adminReasons[q.id]??''} onChange={e=>setAdminReasons(v=>({...v,[q.id]:e.target.value}))} rows={2} placeholder="Motif obligatoire si refus…" className="w-full rounded-xl border border-ink-200 px-3 py-2 text-sm"/><div className="flex gap-2"><Button onClick={()=>void decide(q,'VALIDE')} loading={saving}>Valider</Button><Button variant="danger" onClick={()=>void decide(q,'REFUSE')} loading={saving} disabled={!(adminReasons[q.id]??'').trim()}>Refuser</Button></div></>:q.commentaire_admin&&<p className="rounded-lg bg-ink-50 p-3 text-xs text-ink-600">Retour administratif : {q.commentaire_admin}</p>}</div>)}</Card>}
  {!isAdmin&&!isObserver&&<><Card className="space-y-3"><div className="grid gap-3 sm:grid-cols-2">{vms.map(v=>{const existing=mine.find(q=>q.vm_id===v.id);const locked=existing?.statut==='SOUMIS'||existing?.statut==='VALIDE';return <label key={v.id} className="block rounded-xl border border-ink-100 p-3"><span className="block text-sm font-semibold text-ink-700">{v.full_name}</span><span className="mt-2 flex items-center gap-2"><input type="number" min="0" max="31" disabled={locked} value={values[v.id]??''} onChange={e=>setValues(old=>({...old,[v.id]:Number(e.target.value)}))} className="w-20 rounded-lg border border-ink-200 px-2 py-2 text-sm"/><span className="text-xs text-ink-400">jour(s) prévu(s) · {existing?statusLabel(existing.statut):'À préparer'}</span></span>{existing?.statut==='REFUSE'&&existing.commentaire_admin&&<span className="mt-2 block text-xs text-red-600">Motif : {existing.commentaire_admin}</span>}</label>})}</div><div><label className="mb-1 block text-xs font-semibold text-ink-500">Commentaire général (facultatif)</label><textarea value={comments} onChange={e=>setComments(e.target.value)} rows={3} className="w-full rounded-xl border border-ink-200 px-3 py-2 text-sm" placeholder="Justification des quotas proposés…"/></div><Button onClick={()=>void submit()} loading={saving} disabled={!vms.length||vms.some(v=>values[v.id]===undefined||!Number.isInteger(Number(values[v.id]))||Number(values[v.id])<0||Number(values[v.id])>31)||(late&&!mine.some(q=>q.statut==='REFUSE'))||!vms.some(v=>{const q=mine.find(x=>x.vm_id===v.id);return !q||q.statut==='BROUILLON'||q.statut==='REFUSE'})}>Soumettre la proposition</Button></Card><Card><p className="mb-2 text-sm font-bold text-ink-800">État de la proposition</p>{mine.length?mine.map(q=><div key={q.id} className="flex justify-between border-b border-ink-100 py-2 text-xs"><span>{vms.find(v=>v.id===q.vm_id)?.full_name??q.vm_id} · {q.jours} jour(s)</span><strong>{statusLabel(q.statut)}</strong></div>):<p className="text-xs text-ink-400">Aucune proposition enregistrée.</p>}</Card></>}
  {notice&&<p role="status" className="rounded-xl bg-ink-50 p-3 text-xs text-ink-600">{notice}</p>}
 </div>
}
