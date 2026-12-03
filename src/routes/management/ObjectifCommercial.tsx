import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { Card } from '@/components/ui/Card'
import { useAuth } from '@/features/auth/AuthProvider'
import { provisitApi } from '@/lib/provisitApi'

type Month = { key: string; label: string }
type Row = { id: string; nom: string; pght: number; goals: Record<string, number | null>; actual: Record<string, number> }
const monthNames = ['Avril','Mai','Juin','Juillet','Août','Septembre','Octobre','Novembre','Décembre','Janvier','Février','Mars']
function fiscalMonths(startYear: number): Month[] { return monthNames.map((label, i) => ({ key: dayjs(new Date(i < 9 ? startYear : startYear + 1, (i < 9 ? i + 3 : i - 9), 1)).format('YYYY-MM-DD'), label })) }
function money(n: number) { return n.toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' €' }
function csvDownload(name: string, rows: (string|number)[][]) { const csv = rows.map(r => r.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(';')).join('\r\n'); const blob = new Blob([new Uint8Array([0xef,0xbb,0xbf]),csv], {type:'text/csv;charset=utf-8'}); const url = URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=name; a.click(); URL.revokeObjectURL(url) }
export default function ObjectifCommercial() {
  const { session } = useAuth()
  const [labs,setLabs]=useState<{id:string;nom:string}[]>([]); const [lab,setLab]=useState(''); const [year,setYear]=useState(dayjs().month()>=3?dayjs().year():dayjs().year()-1); const [mode,setMode]=useState<'units'|'ca'>('units'); const [rows,setRows]=useState<Row[]>([]); const [loading,setLoading]=useState(false); const [error,setError]=useState('')
  const months=useMemo(()=>fiscalMonths(year),[year])
  useEffect(()=>{
    if(!session?.access_token)return
    let active=true
    provisitApi<{labs:{id:string;nom:string}[]}>('/api/management/monthly-goals?from='+dayjs().format('YYYY-MM')+'&to='+dayjs().format('YYYY-MM'),{token:session.access_token})
      .then(data=>{if(active){setLabs(data.labs??[]);if(data.labs?.length)setLab(v=>v||data.labs[0].id)}})
      .catch(e=>{if(active)setError(e instanceof Error?e.message:'Chargement des laboratoires impossible.')})
    return()=>{active=false}
  },[session?.access_token])
  useEffect(()=>{
    if(!lab||!session?.access_token)return
    let alive=true
    async function load(){
      setLoading(true);setError('')
      try{
        const data=await provisitApi<{products:{id:string;nom:string;pght:number|string}[];objectives:{produit_id:string;mois:string;objectif_quantite:number|string}[];sales:{produit_id:string;semaine_debut:string;quantite:number|string}[]}>(
          '/api/management/monthly-goals?lab='+encodeURIComponent(lab)+'&from='+months[0].key.slice(0,7)+'&to='+months[11].key.slice(0,7),
          {token:session!.access_token}
        )
        if(!alive)return
        const goalMap=new Map(data.objectives.map(o=>[o.produit_id+'|'+o.mois,Number(o.objectif_quantite)]))
        const actualMap=new Map<string,number>()
        for(const sale of data.sales){
          const m=dayjs(sale.semaine_debut).startOf('month').format('YYYY-MM-DD')
          const key=sale.produit_id+'|'+m
          actualMap.set(key,(actualMap.get(key)??0)+Number(sale.quantite))
        }
        const next:Row[]=data.products.map(p=>({
          id:p.id,nom:p.nom,pght:Number(p.pght),
          goals:Object.fromEntries(months.map(m=>[m.key,goalMap.get(p.id+'|'+m.key)??null])),
          actual:Object.fromEntries(months.map(m=>[m.key,actualMap.get(p.id+'|'+m.key)??0]))
        })).sort((a,b)=>a.nom.localeCompare(b.nom))
        setRows(next)
      }catch(e){if(alive)setError(e instanceof Error?e.message:'Erreur de chargement.')}
      finally{if(alive)setLoading(false)}
    }
    void load()
    return()=>{alive=false}
  },[lab,year,months,session?.access_token])
  async function saveGoal(productId:string,month:string,value:number|null){
    if(!session?.access_token)return
    try{
      await provisitApi('/api/management/monthly-goals',{token:session.access_token,method:value===null?'DELETE':'POST',body:{produit_id:productId,mois:month,objectif_quantite:value}})
      setRows(prev=>prev.map(r=>r.id===productId?{...r,goals:{...r.goals,[month]:value}}:r))
    }catch(e){setError(e instanceof Error?e.message:'Objectif non enregistré.')}
  }
  const totals=useMemo(()=>months.map(m=>rows.reduce((acc,r)=>acc+((r.goals[m.key]??0)*(mode==='ca'?r.pght:1)),0)),[months,rows,mode])
  return <div className="space-y-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-xl font-extrabold text-ink-800 font-display">Objectif commercial</h1><p className="text-sm text-ink-400">Budget annuel par produit · exercice fiscal Avril → Mars</p></div><button onClick={()=>csvDownload('objectifs-commerciaux-'+year+'.csv',[['Produit',...months.map(m=>m.label),'Total'],...rows.map(r=>[r.nom,...months.map(m=>mode==='ca'?(r.goals[m.key]??'')===''?'':Number(r.goals[m.key])*r.pght:r.goals[m.key]??''),months.reduce((s,m)=>s+(r.goals[m.key]??0),0)])])} className="rounded-xl border px-3 py-2 text-sm font-semibold">Exporter CSV</button></div>
  <Card className="p-4"><div className="flex flex-wrap items-end gap-3"><label className="text-xs font-semibold text-ink-500">Laboratoire<select value={lab} onChange={e=>setLab(e.target.value)} className="mt-1 block min-w-44 rounded-xl border p-2 text-sm">{labs.map(l=><option key={l.id} value={l.id}>{l.nom}</option>)}</select></label><label className="text-xs font-semibold text-ink-500">Exercice fiscal<select value={year} onChange={e=>setYear(Number(e.target.value))} className="mt-1 block rounded-xl border p-2 text-sm">{Array.from({length:7},(_,i)=>dayjs().year()-4+i).map(y=><option key={y} value={y}>{y}/{y+1}</option>)}</select></label><div className="ml-auto flex rounded-lg border p-1 text-sm"><button onClick={()=>setMode('units')} className={'rounded-md px-3 py-1.5 '+(mode==='units'?'bg-teal-700 text-white':'')}>Unités</button><button onClick={()=>setMode('ca')} className={'rounded-md px-3 py-1.5 '+(mode==='ca'?'bg-teal-700 text-white':'')}>Chiffre d'affaires (€)</button></div></div><p className="mt-3 text-xs text-ink-400">Les objectifs sont saisis en unités. Le mode CA affiche et calcule leur valeur en euros à partir du PGHT.</p></Card>
  {error&&<p className="text-sm text-red-600">{error}</p>}<Card className="overflow-x-auto p-0">{loading?<p className="p-8 text-center">Chargement…</p>:<table className="min-w-full text-xs"><thead><tr className="bg-ink-50"><th className="sticky left-0 bg-ink-50 p-3 text-left">Produit</th>{months.map(m=><th key={m.key} className="min-w-24 p-2 text-center">{m.label}</th>)}<th className="p-2 text-right">Total</th></tr></thead><tbody>{rows.map(r=><tr key={r.id} className="border-t hover:bg-ink-50/60"><td className="sticky left-0 bg-white p-3 font-semibold">{r.nom}<div className="text-[10px] text-ink-400">PGHT {money(r.pght)}</div></td>{months.map(m=><td key={m.key} className="p-1.5 text-center"><input type="number" min="0" step="any" value={r.goals[m.key] == null ? '' : mode==='ca' ? Number(r.goals[m.key])*r.pght : r.goals[m.key] ?? ''} onChange={e=>{const raw=e.target.value;const val=raw===''?null:Number(raw);setRows(prev=>prev.map(x=>x.id===r.id?{...x,goals:{...x.goals,[m.key]:mode==='ca'&&val!==null?(r.pght?val/r.pght:0):val}}:x))}} onBlur={e=>{const raw=e.target.value.trim();const val=raw===''?null:Number(raw);saveGoal(r.id,m.key,mode==='ca'&&val!==null?(r.pght?val/r.pght:0):val)}} className="w-20 rounded-md border border-ink-100 px-1.5 py-1 text-right"/></td>)}<td className="p-2 text-right font-bold">{mode==='ca'?money(months.reduce((s,m)=>s+(r.goals[m.key]??0)*r.pght,0)):months.reduce((s,m)=>s+(r.goals[m.key]??0),0).toLocaleString('fr-FR')}</td></tr>)}</tbody><tfoot><tr className="border-t-2 bg-ink-50 font-bold"><td className="sticky left-0 bg-ink-50 p-3">TOTAL OBJECTIF</td>{totals.map((t,i)=><td key={i} className="p-2 text-center">{mode==='ca'?money(t):t.toLocaleString('fr-FR')}</td>)}<td className="p-2 text-right">{mode==='ca'?money(totals.reduce((s,v)=>s+v,0)):totals.reduce((s,v)=>s+v,0).toLocaleString('fr-FR')}</td></tr></tfoot></table>}</Card></div>
}
