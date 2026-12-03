import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { Card } from '@/components/ui/Card'
import { provisitApi } from '@/lib/provisitApi'
import { useAuth } from '@/features/auth/AuthProvider'
type Lab={id:string;nom:string};type Grossiste={id:string;nom:string};type Product={id:string;nom:string;pght:number};type Sale={produit_id:string;grossiste_id:string;semaine_debut:string;quantite:number};type StockRow={produit_id:string;grossiste_id:string;semaine_debut:string;quantite:number}
function fmt(n:number){return n.toLocaleString('fr-FR',{maximumFractionDigits:1})}
function weeksOfMonth(ym:string){const d=dayjs(ym+'-01');return Array.from({length:5},(_,i)=>({label:'S'+(i+1),start:d.add(i*7,'day').startOf('day').format('YYYY-MM-DD'),from:i*7+1,to:Math.min(i*7+7,d.daysInMonth())})).filter(w=>w.from<=d.daysInMonth())}
export default function RapportVentesHebdomadaire(){
 const [labs,setLabs]=useState<Lab[]>([]),[lab,setLab]=useState(''),[grossistes,setGrossistes]=useState<Grossiste[]>([]),[grossiste,setGrossiste]=useState(''),[month,setMonth]=useState(dayjs().format('YYYY-MM')),[products,setProducts]=useState<Product[]>([]),[sales,setSales]=useState<Sale[]>([]),[stockRows,setStockRows]=useState<StockRow[]>([]),[loading,setLoading]=useState(false)
 const weeks=useMemo(()=>weeksOfMonth(month),[month])
 const {session}=useAuth()
 useEffect(()=>{
  const accessToken=session?.access_token
  if(!accessToken)return
  let alive=true
  async function load(){
   setLoading(true)
   try{
    const data=await provisitApi<{labs:Lab[];grossistes:Grossiste[];products:Product[];sales:Sale[];stockRows:StockRow[]}>(`/api/management/sales-weekly?month=${encodeURIComponent(month)}&lab=${encodeURIComponent(lab)}`,{token:accessToken})
    if(!alive)return
    setLabs(data.labs??[]);setGrossistes(data.grossistes??[])
    if(!lab&&(data.labs??[]).length){setLab(data.labs[0].id);return}
    setProducts((data.products??[]).map(p=>({...p,pght:Number(p.pght)})))
    setSales((data.sales??[]).map(x=>({...x,quantite:Number(x.quantite)})))
    setStockRows((data.stockRows??[]).map(x=>({...x,quantite:Number(x.quantite)})))
   }catch(error){console.error('Weekly sales report load failed',error)}
   finally{if(alive)setLoading(false)}
  }
  void load()
  return()=>{alive=false}
 },[session?.access_token,lab,month])
 const filtered=sales.filter(s=>!grossiste||s.grossiste_id===grossiste)
 const stockMap=new Map<string,number>();for(const x of stockRows){if(grossiste&&x.grossiste_id!==grossiste)continue;const key=x.produit_id+'|'+x.grossiste_id;if(!stockMap.has(key))stockMap.set(key,x.quantite)}const rows=products.map(p=>{const byWeek=weeks.map(w=>filtered.filter(s=>s.produit_id===p.id&&dayjs(s.semaine_debut).date()>=w.from&&dayjs(s.semaine_debut).date()<=w.to).reduce((a,s)=>a+s.quantite,0));const stock=Array.from(stockMap.entries()).filter(([k])=>k.startsWith(p.id+'|')).reduce((a,[,v])=>a+v,0);return{...p,stock,byWeek,total:byWeek.reduce((a,b)=>a+b,0),ca:byWeek.reduce((a,b)=>a+b,0)*p.pght}}).filter(p=>p.total>0||p.stock>0)
 const totals=weeks.map((_,i)=>rows.reduce((a,p)=>a+p.byWeek[i],0)),grand=rows.reduce((a,p)=>a+p.total,0),ca=rows.reduce((a,p)=>a+p.ca,0)
 function exportCsv(){const output=[['Produit','PGHT (€)',...weeks.map(w=>w.label+' '+w.from+'-'+w.to),'Total mois','CA (€)'],...rows.map(p=>[p.nom,p.pght,...p.byWeek,p.total,p.ca]),['TOTAL','',...totals,grand,ca]];const csv=output.map(r=>r.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(';')).join('\r\n');const blob=new Blob([new Uint8Array([239,187,191]),csv],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='rapport-ventes-'+month+'.csv';a.click();URL.revokeObjectURL(url)}
 return <div className="space-y-5"><header><h1 className="text-xl font-extrabold text-ink-800">Rapport hebdomadaire des ventes</h1><p className="text-sm text-ink-400">Synthèse des ventes par produit, semaine et grossiste.</p></header><Card className="p-4"><div className="grid grid-cols-1 gap-3 sm:grid-cols-3"><label className="text-xs font-semibold text-ink-500">Laboratoire<select value={lab} onChange={e=>setLab(e.target.value)} className="mt-1 block w-full rounded-xl border p-2.5 text-sm">{labs.map(l=><option key={l.id} value={l.id}>{l.nom}</option>)}</select></label><label className="text-xs font-semibold text-ink-500">Grossiste<select value={grossiste} onChange={e=>setGrossiste(e.target.value)} className="mt-1 block w-full rounded-xl border p-2.5 text-sm"><option value="">Tous</option>{grossistes.map(g=><option key={g.id} value={g.id}>{g.nom}</option>)}</select></label><label className="text-xs font-semibold text-ink-500">Mois de référence<input type="month" value={month} onChange={e=>setMonth(e.target.value)} className="mt-1 block w-full rounded-xl border p-2.5 text-sm"/></label></div><div className="mt-3 flex justify-end"><button onClick={exportCsv} className="rounded-xl border px-3 py-2 text-sm">Exporter CSV</button></div></Card><div className="grid grid-cols-2 gap-3"><Card className="p-4"><p className="text-xs text-ink-400">Unités du mois</p><p className="mt-1 text-xl font-bold">{fmt(grand)}</p></Card><Card className="p-4"><p className="text-xs text-ink-400">CA du mois</p><p className="mt-1 text-xl font-bold">{fmt(ca)} €</p></Card></div><Card className="overflow-x-auto"><div className="p-4"><h2 className="font-bold">Ventes hebdomadaires — {dayjs(month+'-01').format('MMMM YYYY')}</h2><p className="text-xs text-ink-400">Semaines calendaires regroupées selon les tranches du mois (1–7, 8–14, etc.).</p>{loading&&<p className="mt-2 text-sm text-ink-400">Chargement…</p>}</div><table className="min-w-full text-xs"><thead><tr className="bg-ink-50"><th className="p-3 text-left" rowSpan={2}>Produit</th><th className="p-3 text-right" rowSpan={2}>Stock total</th><th className="p-3 text-right" rowSpan={2}>PGHT (€)</th>{weeks.map(w=><th key={w.label} className="p-3 text-center">{w.label} ({w.from}–{w.to})</th>)}<th className="p-3 text-right" rowSpan={2}>Total</th></tr><tr className="bg-ink-50">{weeks.map(w=><th key={w.label} className="p-2 text-right">Qté</th>)}</tr></thead><tbody>{rows.map(p=><tr key={p.id} className="border-t"><td className="p-3">{p.nom}</td><td className="p-3 text-right">{fmt(p.stock)}</td><td className="p-3 text-right">{fmt(p.pght)}</td>{p.byWeek.map((v,i)=><td key={i} className="p-3 text-right">{v?fmt(v):'–'}</td>)}<td className="p-3 text-right font-semibold">{fmt(p.total)}</td></tr>)}</tbody><tfoot><tr className="border-t-2 bg-ink-50 font-bold"><td className="p-3">TOTAL</td><td className="p-3 text-right">{rows.reduce((sum,p)=>sum+p.stock,0)}</td><td></td>{totals.map((v,i)=><td key={i} className="p-3 text-right">{fmt(v)}</td>)}<td className="p-3 text-right">{fmt(grand)}</td></tr></tfoot></table><div className="p-3 text-xs text-ink-400">Stock total : dernier relevé disponible par grossiste, consolidé au niveau du produit.</div></Card></div>
}
