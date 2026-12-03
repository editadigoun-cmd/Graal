import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Card } from '@/components/ui/Card'
import { PotentielBadge } from '@/components/ui/Badge'
import { Skeleton } from '@/components/ui/Skeleton'
import { IconChevronLeft, IconMapPin } from '@/components/ui/icons'
import { useAuth } from '@/features/auth/AuthProvider'
import { useGeolocation } from '@/hooks/useGeolocation'
import { provisitApi } from '@/lib/provisitApi'
import { todayBenin } from '@/lib/time'
import { MedicalFields, PharmacieFields, ErrorBanner } from '@/routes/vm/VisiteDetail'

type Ligne = { id:string; programme_id:string; client_id:string; jour:string; type_visite:string; clients:{id:string;nom:string;centre:string|null;specialite:string|null;potentiel:string|null}|null }

export default function SupervisorVisiteDetail() {
 const { ligneId } = useParams()
 const navigate = useNavigate()
 const { profile } = useAuth()
 const geo = useGeolocation()
 const [ligne,setLigne] = useState<Ligne|null>(null)
 const [loading,setLoading] = useState(true)
 const [saving,setSaving] = useState(false)
 const [error,setError] = useState<string|null>(null)

 useEffect(()=>{
  let active=true
  async function load(){
   if(!profile?.id||!ligneId){setLoading(false);return}
   try{
    const token=localStorage.getItem('provisit_access_token')
    if(!token)throw new Error('Session Provisit expirée. Reconnectez-vous.')
    const result=await provisitApi<{data:Ligne}>(`/api/supervisor/visits/${encodeURIComponent(ligneId)}`,{token})
    if(active)setLigne(result.data)
   }catch(e){if(active)setError(e instanceof Error?e.message:'Impossible de charger la visite.')}
   finally{if(active)setLoading(false)}
  }
  void load()
  return()=>{active=false}
 },[profile?.id,ligneId])

 async function save(fields:Record<string,unknown>,products:string[]){
  if(!profile?.id||!ligne)return
  if(geo.status!=='ok'||geo.latitude===null||geo.longitude===null){setError('Position GPS requise pour enregistrer la visite.');return}
  setSaving(true);setError(null)
  try{
   const token=localStorage.getItem('provisit_access_token')
   if(!token)throw new Error('Session Provisit expirée. Reconnectez-vous.')
   const payload={programme_ligne_id:ligne.id,client_id:ligne.client_id,vm_id:profile.id,jour:todayBenin().format('YYYY-MM-DD'),type_visite:ligne.type_visite,statut:'REALISEE',latitude:geo.latitude,longitude:geo.longitude,...fields,produits_ids:products}
   await provisitApi('/api/supervisor/visits',{token,method:'POST',body:payload})
   navigate('/admin/visites',{replace:true})
  }catch(e){setError(e instanceof Error?e.message:'Impossible d’enregistrer la visite.')}
  finally{setSaving(false)}
 }

 if(loading)return <div className="space-y-3 py-8"><Skeleton className="h-20"/><Skeleton className="h-64"/></div>
 if(!ligne)return <div className="space-y-3"><button onClick={()=>navigate('/admin/visites')} className="text-sm text-royal-700">← Retour aux visites</button><ErrorBanner message={error??'Visite introuvable.'}/></div>
 return <div className="space-y-5 pb-8">
  <button onClick={()=>navigate('/admin/visites')} className="flex items-center gap-2 text-sm font-semibold text-royal-700"><IconChevronLeft className="h-4 w-4"/>Retour aux visites</button>
  <Card><div className="flex items-center justify-between gap-3"><div><p className="text-[11px] font-bold uppercase tracking-wide text-royal-600">Visite programmée</p><h1 className="text-lg font-extrabold text-ink-800">{ligne.clients?.nom}</h1><p className="text-xs text-ink-400">{ligne.clients?.centre??'Centre non renseigné'} · {ligne.clients?.specialite??'Spécialité non renseignée'}</p></div>{ligne.clients?.potentiel&&<PotentielBadge potentiel={ligne.clients.potentiel} compact/>}</div></Card>
  <div className="flex items-center gap-2 rounded-xl border border-ink-100 px-3 py-2 text-xs"><IconMapPin className="h-4 w-4 text-royal-600"/>{geo.status==='ok'?'Position GPS acquise':geo.status==='locating'?'Acquisition GPS…':'Position GPS requise'}</div>
  {error&&<ErrorBanner message={error}/>}
  {ligne.type_visite==='MEDICAL'?<MedicalFields onSubmit={save} saving={saving}/>:<PharmacieFields onSubmit={save} saving={saving}/>}
 </div>
}
