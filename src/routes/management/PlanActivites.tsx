import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { Skeleton } from '@/components/ui/Skeleton'
import { IconCalendar, IconPlus } from '@/components/ui/icons'
import { useAuth } from '@/features/auth/AuthProvider'
import DelaisSupplementaires from './DelaisSupplementaires'
import { provisitApi, provisitDownload, provisitUpload } from '@/lib/provisitApi'

type Equipe={id:string;nom:string;actif:number}
type Attachment={path:string;name:string;type:string;size:number}
type Plan={id:string;equipe_id:string;superviseur_id:string;mois:string;contenu:{texte?:string;fichiers?:Attachment[]};statut:'BROUILLON'|'SOUMIS'|'VALIDE'|'REFUSE'|'ARCHIVE';motif_rejet:string|null;soumis_at:string;valide_at:string|null;valide_par:string|null;superviseur_nom?:string|null}
type Payload={equipes:Equipe[];supervisedIds:string[];plans:Plan[];deadline:string|null}

function moisOptions(){return Array.from({length:4},(_,i)=>dayjs().startOf('month').add(i,'month').format('YYYY-MM-DD'))}

export default function ManagementPlanActivites(){
 const {profile,session}=useAuth()
 const token=session?.access_token||''
 const [equipes,setEquipes]=useState<Equipe[]>([])
 const [supervisedIds,setSupervisedIds]=useState<string[]>([])
 const [plans,setPlans]=useState<Plan[]>([])
 const [loading,setLoading]=useState(true)
 const [mois,setMois]=useState(moisOptions()[1])
 const [equipeId,setEquipeId]=useState('')
 const [texte,setTexte]=useState('')
 const [fichiersSelectionnes,setFichiersSelectionnes]=useState<File[]>([])
 const [saving,setSaving]=useState(false)
 const [notice,setNotice]=useState<{type:'success'|'error';text:string}|null>(null)
 const [formOpen,setFormOpen]=useState(false)
 const [motifs,setMotifs]=useState<Record<string,string>>({})
 const [delaiSupplementaire,setDelaiSupplementaire]=useState<string|null>(null)
 const [clock,setClock]=useState(Date.now())
 const isAdmin=profile?.role==='admin'
 const isObserver=profile?.role==='superviseur_obs'
 useEffect(()=>{const timer=window.setInterval(()=>setClock(Date.now()),1000);return()=>window.clearInterval(timer)},[])
 const deadlineNormale=new Date(dayjs(mois).subtract(1,'month').date(25).hour(23).minute(59).second(59).millisecond(0).format('YYYY-MM-DDTHH:mm:ss')+'+01:00')
 const deadline=delaiSupplementaire&&new Date(delaiSupplementaire).getTime()>clock?new Date(delaiSupplementaire):deadlineNormale
 const remaining=Math.max(0,deadline.getTime()-clock)
 const countdown=remaining>0?`${Math.floor(remaining/86400000)} j ${Math.floor(remaining%86400000/3600000)} h ${Math.floor(remaining%3600000/60000)} min ${Math.floor(remaining%60000/1000)} s`:'Délai dépassé'
 const late=clock>deadline.getTime()
 const equipesVisibles=useMemo(()=>isAdmin?equipes:equipes.filter(e=>supervisedIds.includes(e.id)),[equipes,isAdmin,supervisedIds])
 const planSelectionne=plans.find(p=>p.equipe_id===equipeId&&p.mois===mois)
 const planVerrouille=!!planSelectionne&&!['BROUILLON','REFUSE'].includes(planSelectionne.statut||'SOUMIS')
 const plansDuMois=plans.filter(p=>p.mois===mois&&(isAdmin||supervisedIds.includes(p.equipe_id)))
 const plansEnAttente=plansDuMois.filter(p=>p.statut==='SOUMIS')
 const load=async()=>{
  if(!token||!profile?.id)return
  setLoading(true)
  try{
   const data=await provisitApi<Payload>(`/api/management/activity-plans?month=${encodeURIComponent(mois)}`,{token})
   setEquipes(data.equipes||[]);setSupervisedIds(data.supervisedIds||[]);setPlans(data.plans||[]);setDelaiSupplementaire(data.deadline||null)
   const visible=isAdmin?(data.equipes||[]):(data.equipes||[]).filter(e=>(data.supervisedIds||[]).includes(e.id))
   if(!equipeId&&visible.length)setEquipeId(visible[0].id)
  }catch(e){setNotice({type:'error',text:e instanceof Error?e.message:'Chargement des plans impossible.'})}
  finally{setLoading(false)}
 }
 useEffect(()=>{void load()},[token,profile?.id,profile?.role,mois])
 useEffect(()=>{
  const p=plans.find(x=>x.equipe_id===equipeId&&x.mois===mois)
  setTexte(p?.contenu?.texte||'');setFichiersSelectionnes([])
 },[equipeId,mois,plans])
 async function soumettre(e:React.FormEvent){
  e.preventDefault()
  if(!token||!equipeId||!profile)return
  if(!texte.trim()){setNotice({type:'error',text:'Le plan doit être renseigné avant soumission.'});return}
  if(late){setNotice({type:'error',text:'Le délai de soumission est dépassé. Contactez un administrateur.'});return}
  if(planVerrouille){setNotice({type:'error',text:'Ce plan est déjà soumis ou validé et ne peut plus être modifié.'});return}
  const existants=planSelectionne?.contenu?.fichiers||[]
  if(existants.length+fichiersSelectionnes.length>5){setNotice({type:'error',text:'Vous pouvez joindre 5 fichiers maximum au total.'});return}
  if(fichiersSelectionnes.some(f=>f.size>20*1024*1024)){setNotice({type:'error',text:'Chaque fichier doit faire 20 Mo maximum.'});return}
  setSaving(true);setNotice(null)
  try{
   const uploaded:Attachment[]=[]
   for(const file of fichiersSelectionnes){
    const result=await provisitUpload<{file:Attachment}>('/api/management/activity-plans/files',file,file.name,{equipe_id:equipeId,mois},token)
    uploaded.push(result.file)
   }
   await provisitApi('/api/management/activity-plans',{token,body:{action:'submit',equipe_id:equipeId,mois,contenu:{texte,fichiers:[...existants,...uploaded]}}})
   setFichiersSelectionnes([]);setNotice({type:'success',text:'Plan et pièces jointes soumis à l’administrateur pour validation.'});setFormOpen(false);await load()
  }catch(err){setNotice({type:'error',text:err instanceof Error?err.message:'Soumission impossible.'})}
  finally{setSaving(false)}
 }
 async function decision(plan:Plan,statut:'VALIDE'|'REFUSE'){
  const motif=(motifs[plan.id]||'').trim()
  if(statut==='REFUSE'&&!motif){setNotice({type:'error',text:'Le motif du retour pour correction est obligatoire.'});return}
  setSaving(true);setNotice(null)
  try{await provisitApi('/api/management/activity-plans',{token,body:{action:'decision',id:plan.id,statut,motif_rejet:motif}});setNotice({type:'success',text:statut==='VALIDE'?'Plan d’activité validé.':'Plan renvoyé au superviseur pour correction.'});await load()}
  catch(e){setNotice({type:'error',text:e instanceof Error?e.message:'Décision impossible.'})}
  finally{setSaving(false)}
 }
 async function ouvrirFichier(file:Attachment){
  try{const blob=await provisitDownload('/api/management/activity-plans/file?path='+encodeURIComponent(file.path),token);const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=file.name;a.click();URL.revokeObjectURL(url)}
  catch(e){setNotice({type:'error',text:e instanceof Error?e.message:'Téléchargement impossible.'})}
 }
 if(loading)return <div className="space-y-3"><Skeleton className="h-24"/><Skeleton className="h-64"/></div>
 const equipeNomById=Object.fromEntries(equipes.map(e=>[e.id,e.nom]))
 return <div className="space-y-6">
  <div><h1 className="text-xl font-bold text-ink-800 font-display">Plan d'activités mensuel</h1><p className="text-sm text-ink-400">À soumettre par équipe au plus tard le 25 du mois en cours pour le mois suivant — sans plan validé, l'équipe ne peut programmer aucune activité pour le mois concerné.</p></div>
  {notice&&<p className={`rounded-xl px-3 py-2.5 text-xs ${notice.type==='success'?'bg-emerald-50 text-emerald-700':'bg-red-50 text-red-600'}`}>{notice.text}</p>}
  {equipesVisibles.length===0?<Card className="py-8 text-center text-sm text-ink-400">Aucune équipe ne vous est rattachée pour le moment. Contactez un administrateur.</Card>:<>
   <Card className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><div><p className="text-sm font-bold text-ink-800">Plans d'action mensuels</p><p className="mt-1 text-xs text-ink-400">{isAdmin?'Contrôlez les plans soumis et rendez votre décision.':'Soumettez le plan mensuel de votre équipe. Il sera appliqué uniquement après validation administrative.'}</p></div><div className="flex flex-wrap items-center gap-2"><label className="text-xs font-semibold text-ink-500">Mois<input type="month" value={dayjs(mois).format('YYYY-MM')} onChange={e=>e.target.value&&setMois(dayjs(e.target.value+'-01').format('YYYY-MM-DD'))} className="mt-1 block rounded-xl border border-ink-200 bg-white px-3 py-2 text-sm"/></label>{profile?.role==='superviseur'&&<Button size="sm" icon={<IconPlus className="h-4 w-4"/>} onClick={()=>setFormOpen(true)}>Nouveau plan</Button>}</div></Card>
   {isAdmin&&<DelaisSupplementaires/>}
   {isAdmin&&<Card className="space-y-3"><div className="grid grid-cols-2 gap-3"><div className="rounded-xl bg-amber-50 p-3"><p className="text-xs text-amber-700">À valider</p><p className="text-2xl font-bold text-amber-800">{plansEnAttente.length}</p></div><div className="rounded-xl bg-emerald-50 p-3"><p className="text-xs text-emerald-700">Déjà validés</p><p className="text-2xl font-bold text-emerald-800">{plansDuMois.filter(p=>p.statut==='VALIDE').length}</p></div></div></Card>}
   {profile?.role==='superviseur'&&<Modal open={formOpen} onClose={()=>setFormOpen(false)} title="Plan d'action mensuel" description="Renseignez le plan de l'équipe sélectionnée pour le mois concerné." maxWidth="max-w-2xl"><form onSubmit={soumettre} className="space-y-4"><div className={`rounded-xl p-3 ${late?'bg-red-50 text-red-700':'bg-amber-50 text-amber-800'}`}><p className="text-xs font-semibold">Échéance : le 25 du mois précédent à 23h59 (Bénin)</p><p className="mt-1 text-sm font-bold">{countdown}</p></div><div className="grid gap-4 sm:grid-cols-2"><div><label className="mb-1.5 block text-xs font-semibold text-ink-500">Équipe</label><select value={equipeId} onChange={e=>setEquipeId(e.target.value)} className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm">{equipesVisibles.map(eq=><option key={eq.id} value={eq.id}>{eq.nom}</option>)}</select></div><div><label className="mb-1.5 block text-xs font-semibold text-ink-500">Mois concerné</label><select value={mois} onChange={e=>setMois(e.target.value)} className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm">{moisOptions().map(m=><option key={m} value={m}>{dayjs(m).format('MMMM YYYY')}</option>)}</select></div></div>{planSelectionne?.statut==='REFUSE'&&planSelectionne.motif_rejet&&<div className="rounded-xl border border-red-200 bg-red-50 p-3"><p className="text-xs font-bold text-red-800">Correction demandée</p><p className="mt-1 whitespace-pre-wrap text-sm text-red-700">{planSelectionne.motif_rejet}</p></div>}{planVerrouille&&<p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">Ce plan est déjà soumis ou validé et ne peut plus être modifié.</p>}<div><label className="mb-1.5 block text-xs font-semibold text-ink-500">Contenu du plan</label><textarea value={texte} onChange={e=>setTexte(e.target.value)} rows={7} required placeholder="Objectifs, actions prévues, formations, challenges, points d'attention pour le mois…" className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm"/></div><div className="space-y-2 rounded-xl border border-dashed border-ink-200 p-3"><label className="block text-xs font-semibold text-ink-600">Documents à joindre (facultatif)</label><input type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png,.webp" onChange={e=>{const ajout=Array.from(e.target.files||[]);setFichiersSelectionnes(old=>[...old,...ajout].slice(0,Math.max(0,5-(planSelectionne?.contenu?.fichiers?.length||0))));e.currentTarget.value=''}} className="block w-full text-xs text-ink-600"/><p className="text-[11px] text-ink-400">PDF, Word, Excel, PowerPoint ou images · 20 Mo maximum par fichier · 5 fichiers maximum.</p>{(planSelectionne?.contenu?.fichiers||[]).map(file=><button key={file.path} type="button" onClick={()=>void ouvrirFichier(file)} className="block text-left text-xs text-royal-700 underline">Déjà joint : {file.name} · Télécharger</button>)}{fichiersSelectionnes.map((file,i)=><div key={file.name+file.lastModified+i} className="flex items-center justify-between gap-2 text-xs"><span className="truncate">{file.name}</span><button type="button" onClick={()=>setFichiersSelectionnes(old=>old.filter((_,index)=>index!==i))} className="text-red-600">Retirer</button></div>)}</div><div className="flex justify-end gap-2 pt-2"><Button type="button" variant="ghost" onClick={()=>setFormOpen(false)}>Annuler</Button><Button type="submit" loading={saving} disabled={!texte.trim()||planVerrouille||late}>Soumettre le plan</Button></div></form></Modal>}
   <div><p className="mb-3 text-sm font-bold text-ink-600">{isAdmin?'État des plans par équipe':'État de vos plans par équipe'}</p><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{equipesVisibles.map(eq=>{const p=plans.find(x=>x.equipe_id===eq.id&&x.mois===mois);return <Card key={eq.id} className="flex items-center justify-between"><div><p className="text-sm font-semibold text-ink-800">{eq.nom}</p><p className="text-[11px] text-ink-400">{p?'Dernier plan : '+dayjs(p.mois).format('MMMM YYYY'):'Aucun plan soumis'}</p></div>{p?<Badge tone={p.statut==='VALIDE'?'success':p.statut==='SOUMIS'?'info':p.statut==='REFUSE'?'danger':'neutral'}>{p.statut==='VALIDE'?'Validé':p.statut==='SOUMIS'?'En attente':p.statut==='REFUSE'?'À corriger':p.statut==='ARCHIVE'?'Historique':'Brouillon'}</Badge>:<Badge tone="warning"><IconCalendar className="mr-1 inline h-3 w-3"/>Manquant</Badge>}</Card>})}</div></div>
   {plansDuMois.length>0&&<Card className="overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-ink-100 bg-ink-50/60 text-xs text-ink-500"><th className="px-4 py-3 text-left">Équipe</th><th className="px-4 py-3 text-left">Soumis par</th><th className="px-4 py-3 text-left">Soumis le</th><th className="px-4 py-3 text-left">Statut</th><th className="px-4 py-3 text-left">Contenu / décision</th></tr></thead><tbody className="divide-y divide-ink-100">{plansDuMois.map(p=><tr key={p.id}><td className="px-4 py-3 font-semibold">{equipeNomById[p.equipe_id]||'Équipe'}</td><td className="px-4 py-3">{p.superviseur_nom||'Superviseur'}</td><td className="px-4 py-3">{dayjs(p.soumis_at).format('DD/MM/YYYY HH:mm')}</td><td className="px-4 py-3">{p.statut==='VALIDE'?<Badge tone="success">Validé</Badge>:p.statut==='SOUMIS'?<Badge tone="info">À valider</Badge>:p.statut==='REFUSE'?<Badge tone="danger">À corriger</Badge>:<Badge tone="warning">Brouillon</Badge>}</td><td className="min-w-[280px] px-4 py-3"><p className="max-w-md whitespace-pre-wrap text-xs text-ink-600">{p.contenu?.texte||'—'}</p>{(p.contenu?.fichiers||[]).map(file=><button key={file.path} type="button" onClick={()=>void ouvrirFichier(file)} className="mt-1 block text-xs text-royal-700 underline">{file.name} · Télécharger</button>)}{p.statut==='REFUSE'&&p.motif_rejet&&<p className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-700">Motif : {p.motif_rejet}</p>}{isAdmin&&p.statut==='SOUMIS'&&<div className="mt-2 space-y-2"><textarea value={motifs[p.id]||''} onChange={e=>setMotifs(v=>({...v,[p.id]:e.target.value}))} rows={2} placeholder="Motif obligatoire si correction…" className="w-full rounded-lg border border-ink-200 px-2 py-1.5 text-xs"/><div className="flex flex-wrap gap-2"><Button size="sm" onClick={()=>void decision(p,'VALIDE')} loading={saving}>Valider le plan</Button><Button size="sm" variant="danger" onClick={()=>void decision(p,'REFUSE')} loading={saving} disabled={!(motifs[p.id]||'').trim()}>Demander une correction</Button></div></div>}</td></tr>)}</tbody></table></div></Card>}
   {isAdmin&&plansDuMois.length===0&&<Card className="py-8 text-center text-sm text-ink-400">Aucun plan d’activité enregistré pour {dayjs(mois).format('MMMM YYYY')}.</Card>}
  </>}
 </div>
}
