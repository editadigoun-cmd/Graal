import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { useAuth } from '@/features/auth/AuthProvider'
import { provisitApi } from '@/lib/provisitApi'

type Row={client_id:string;vm_id:string;mois:string;client_nom:string;vm_nom:string;nb_programmations_mois:number;niveau:string;frequence_visite_mensuelle:number}

export default function ControleFrequenceClients(){
 const {profile,session}=useAuth()
 const [rows,setRows]=useState<Row[]>([])
 const [loading,setLoading]=useState(true)
 const [error,setError]=useState('')
 useEffect(()=>{
  if(!profile?.id||!session?.access_token)return
  let active=true
  setLoading(true);setError('')
  provisitApi<{data:Row[]}>('/api/management/client-frequency',{token:session.access_token})
   .then(data=>{if(active)setRows(data.data??[])})
   .catch(e=>{if(active)setError(e instanceof Error?e.message:'Chargement impossible.')})
   .finally(()=>{if(active)setLoading(false)})
  return()=>{active=false}
 },[profile?.id,session?.access_token])
 return <div className="space-y-6">
  <div><h1 className="text-xl font-extrabold text-ink-800 font-display">Fréquence des clients</h1><p className="text-sm text-ink-400">Fréquence de programmation des clients des VM de votre équipe, sur le mois en cours.</p></div>
  {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
  <Card className="overflow-hidden">{loading?<p className="p-5 text-sm text-ink-400">Chargement...</p>:rows.length===0?<p className="p-5 text-sm text-ink-400">Aucun dépassement de fréquence détecté.</p>:<div className="divide-y divide-ink-100">{rows.map(r=><div key={r.client_id+'-'+r.vm_id+'-'+r.mois} className="flex items-center justify-between gap-3 p-4"><div><p className="font-semibold text-ink-700">{r.client_nom}</p><p className="text-xs text-ink-400">{r.vm_nom} · fréquence prévue : {r.frequence_visite_mensuelle}/mois</p></div><span className="rounded-full bg-ink-100 px-3 py-1 text-xs font-semibold">{r.nb_programmations_mois} programmation(s) · {r.niveau}</span></div>)}</div>}</Card>
 </div>
}
