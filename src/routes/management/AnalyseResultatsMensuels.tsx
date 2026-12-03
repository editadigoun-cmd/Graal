import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { Card } from '@/components/ui/Card'
import { useAuth } from '@/features/auth/AuthProvider'
import { provisitApi } from '@/lib/provisitApi'

type Lab = { id: string; nom: string }
type Grossiste = { id: string; nom: string }
type Product = { id: string; nom: string; pght: number }
type Sale = { produit_id: string; grossiste_id: string; semaine_debut: string; quantite: number | string }
type SalesResponse = { labs: Lab[]; grossistes: Grossiste[]; products: Product[]; sales: Sale[]; monthlySnapshots: Array<{produit_id:string;grossiste_id:string;report_month:string;quantite_cumulee:number|string}> }

const months = ['Avril','Mai','Juin','Juillet','Août','Septembre','Octobre','Novembre','Décembre','Janvier','Février','Mars']
function fiscalKeys(year:number) {
  return months.map((name,i) => {
    const date = new Date(i < 9 ? year : year + 1, i < 9 ? i + 3 : i - 9, 1)
    return { name, ym: dayjs(date).format('YYYY-MM') }
  })
}
function fmt(n:number) { return n.toLocaleString('fr-FR',{maximumFractionDigits:1}) }
function exportCsv(name:string,rows:(string|number)[][]) {
  const data=rows.map(r=>r.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(';')).join('\r\n')
  const blob=new Blob([new Uint8Array([0xef,0xbb,0xbf]),data],{type:'text/csv;charset=utf-8'})
  const url=URL.createObjectURL(blob),a=document.createElement('a')
  a.href=url;a.download=name;a.click();URL.revokeObjectURL(url)
}

export default function AnalyseResultatsMensuels() {
  const { session } = useAuth()
  const [labs,setLabs]=useState<Lab[]>([])
  const [grossistes,setGrossistes]=useState<Grossiste[]>([])
  const [lab,setLab]=useState('all')
  const [grossiste,setGrossiste]=useState('')
  const [year,setYear]=useState(dayjs().month()>=3?dayjs().year():dayjs().year()-1)
  const [month,setMonth]=useState(dayjs().format('YYYY-MM'))
  const [product,setProduct]=useState('')
  const [products,setProducts]=useState<Product[]>([])
  const [sales,setSales]=useState<Sale[]>([])
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [view,setView]=useState<'detail'|'vmm'|'chart'>('detail')
  const fiscal=useMemo(()=>fiscalKeys(year),[year])
  const monthRef=useMemo(()=>dayjs(month+'-01'),[month])
  const monthsWindow=useMemo(()=>Array.from({length:12},(_,i)=>monthRef.subtract(i+1,'month').format('YYYY-MM')),[monthRef])

  useEffect(()=>{
    if(!session?.access_token)return
    let alive=true
    provisitApi<{labs:Lab[];grossistes:Grossiste[]}>('/api/management/sales-weekly',{token:session.access_token})
      .then(data=>{if(!alive)return;setLabs(data.labs??[]);setGrossistes(data.grossistes??[])})
      .catch(e=>{if(alive)setError(e instanceof Error?e.message:'Chargement des filtres impossible.')})
    return()=>{alive=false}
  },[session?.access_token])

  useEffect(()=>{
    if(!session?.access_token)return
    let alive=true
    async function load(){
      setLoading(true);setError('')
      try{
        const from=monthRef.subtract(12,'month').format('YYYY-MM')
        const to=monthRef.format('YYYY-MM')
        const data=await provisitApi<SalesResponse>('/api/management/sales-weekly?lab='+encodeURIComponent(lab)+'&from='+from+'&to='+to,{token:session!.access_token})
        if(!alive)return
        const next=(data.products??[]).map(p=>({...p,pght:Number(p.pght)||0})).sort((a,b)=>a.nom.localeCompare(b.nom))
        setProducts(next)
        if(product&&!next.some(p=>p.id===product))setProduct('')
        const snapshots=data.monthlySnapshots??[]
        const snapshotKeys=new Set(snapshots.map(s=>s.produit_id+'|'+s.grossiste_id+'|'+dayjs(s.report_month).format('YYYY-MM')))
        const weekly=(data.sales??[]).filter(s=>!snapshotKeys.has(s.produit_id+'|'+s.grossiste_id+'|'+dayjs(s.semaine_debut).format('YYYY-MM')))
        const cumulative=snapshots.map(s=>({produit_id:s.produit_id,grossiste_id:s.grossiste_id,semaine_debut:dayjs(s.report_month).format('YYYY-MM-DD'),quantite:Number(s.quantite_cumulee)||0}))
        setSales([...weekly,...cumulative])
      }catch(e){if(alive){setProducts([]);setSales([]);setError(e instanceof Error?e.message:'Impossible de charger les résultats.')}}
      finally{if(alive)setLoading(false)}
    }
    load()
    return()=>{alive=false}
  },[lab,monthRef,session?.access_token])

  const filtered=sales.filter(s=>(!grossiste||s.grossiste_id===grossiste)&&(!product||s.produit_id===product))
  const byMonth=new Map<string,number>()
  for(const s of filtered){const key=dayjs(s.semaine_debut).format('YYYY-MM');byMonth.set(key,(byMonth.get(key)??0)+Number(s.quantite||0))}
  const productRows=products.filter(p=>!product||p.id===product).map(p=>{
    const qtyFor=(ym:string)=>filtered.filter(s=>s.produit_id===p.id&&dayjs(s.semaine_debut).format('YYYY-MM')===ym).reduce((sum,s)=>sum+Number(s.quantite||0),0)
    const current=qtyFor(month)
    const avg=(count:number)=>monthsWindow.slice(0,count).reduce((sum,ym)=>sum+qtyFor(ym),0)/count
    return {...p,current,ca:current*p.pght,avg3:avg(3),avg6:avg(6),avg12:avg(12)}
  })
  const totals=productRows.reduce((a,p)=>({qty:a.qty+p.current,ca:a.ca+p.ca,avg3:a.avg3+p.avg3,avg6:a.avg6+p.avg6,avg12:a.avg12+p.avg12}),{qty:0,ca:0,avg3:0,avg6:0,avg12:0})
  const chartData=fiscal.map(m=>byMonth.get(m.ym)??0)
  const chartMax=Math.max(1,...chartData)

  return <div className="space-y-5">
    <header><h1 className="text-xl font-extrabold text-ink-800 font-display">Analyse résultats mensuels</h1><p className="text-sm text-ink-400">Résultats consolidés par produit, grossiste et laboratoire · PGHT en euros</p></header>
    {error&&<p role="alert" className="rounded-xl bg-flame-50 px-3 py-2 text-sm text-flame-700">{error}</p>}
    <Card className="p-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="text-xs font-semibold text-ink-500">Laboratoire<select value={lab} onChange={e=>setLab(e.target.value)} className="mt-1 block w-full rounded-xl border p-2.5 text-sm"><option value="all">Tous les labos</option>{labs.map(l=><option key={l.id} value={l.id}>{l.nom}</option>)}</select></label>
        <label className="text-xs font-semibold text-ink-500">Grossiste<select value={grossiste} onChange={e=>setGrossiste(e.target.value)} className="mt-1 block w-full rounded-xl border p-2.5 text-sm"><option value="">Tous les grossistes</option>{grossistes.map(g=><option key={g.id} value={g.id}>{g.nom}</option>)}</select></label>
        <label className="text-xs font-semibold text-ink-500">Exercice fiscal<select value={year} onChange={e=>setYear(Number(e.target.value))} className="mt-1 block w-full rounded-xl border p-2.5 text-sm">{Array.from({length:7},(_,i)=>dayjs().year()-4+i).map(y=><option key={y} value={y}>{y}/{y+1}</option>)}</select></label>
        <label className="text-xs font-semibold text-ink-500">Mois de référence<select value={month} onChange={e=>setMonth(e.target.value)} className="mt-1 block w-full rounded-xl border p-2.5 text-sm">{fiscal.map(m=><option key={m.ym} value={m.ym}>{m.name}</option>)}</select></label>
        <label className="text-xs font-semibold text-ink-500">Produit<select value={product} onChange={e=>setProduct(e.target.value)} className="mt-1 block w-full rounded-xl border p-2.5 text-sm"><option value="">Tous les produits</option>{products.map(p=><option key={p.id} value={p.id}>{p.nom}</option>)}</select></label>
        <div className="flex items-end"><button onClick={()=>exportCsv('analyse-ventes-'+month+'.csv',[['Produit','Quantité du mois','Moyenne 3 mois','Moyenne 6 mois','Moyenne 12 mois','CA (€)'],...productRows.map(p=>[p.nom,p.current,p.avg3,p.avg6,p.avg12,p.ca])])} className="w-full rounded-xl border px-3 py-2.5 text-sm font-semibold">Exporter CSV</button></div>
      </div>
      <p className="mt-3 text-xs text-ink-400">Les moyennes 3/6/12 sont calculées sur les mois précédant strictement le mois de référence.</p>
    </Card>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Card className="p-4"><p className="text-xs text-ink-400">Quantités du mois</p><p className="mt-1 text-xl font-bold">{fmt(totals.qty)}</p></Card>
      <Card className="p-4"><p className="text-xs text-ink-400">CA du mois</p><p className="mt-1 text-xl font-bold">{fmt(totals.ca)} €</p></Card>
      <Card className="p-4"><p className="text-xs text-ink-400">VMM 3 mois</p><p className="mt-1 text-xl font-bold">{fmt(totals.avg3)}</p></Card>
      <Card className="p-4"><p className="text-xs text-ink-400">VMM 12 mois</p><p className="mt-1 text-xl font-bold">{fmt(totals.avg12)}</p></Card>
    </div>
    <Card className="p-3"><div className="flex flex-wrap gap-2">
      <button onClick={()=>setView('detail')} className={'rounded-lg px-3 py-2 text-sm '+(view==='detail'?'bg-teal-700 text-white':'border')}>Détail par produit</button>
      <button onClick={()=>setView('vmm')} className={'rounded-lg px-3 py-2 text-sm '+(view==='vmm'?'bg-teal-700 text-white':'border')}>Ventes moyenne mensuelle (VMM)</button>
      <button onClick={()=>setView('chart')} className={'rounded-lg px-3 py-2 text-sm '+(view==='chart'?'bg-teal-700 text-white':'border')}>CA graphique Laboratoire</button>
    </div></Card>
    <Card className="p-0 overflow-x-auto">
      {loading?<p className="p-8 text-center text-sm">Chargement des résultats…</p>:view==='chart'?<div className="p-4"><h2 className="font-bold">Évolution de l'exercice {year}/{year+1}</h2><div className="mt-5 flex h-64 min-w-[650px] items-end gap-2 border-b px-2">{fiscal.map((m,i)=><div key={m.ym} className="flex h-full flex-1 flex-col items-center justify-end gap-1"><span className="text-[10px]">{fmt(chartData[i])}</span><div className="w-full max-w-12 rounded-t-md bg-teal-600" style={{height:Math.max(3,chartData[i]/chartMax*180)}}/><span className="mb-1 text-[10px] text-ink-400">{m.name.slice(0,3)}</span></div>)}</div></div>:<table className="min-w-full text-xs">
        <thead><tr className="bg-ink-50"><th className="p-3 text-left">Produit</th><th className="p-3 text-right">Mois réf.</th><th className="p-3 text-right">Moy. 3 mois</th><th className="p-3 text-right">Moy. 6 mois</th><th className="p-3 text-right">Moy. 12 mois</th>{view==='detail'&&<th className="p-3 text-right">CA (€)</th>}</tr></thead>
        <tbody>{productRows.map(p=><tr key={p.id} className="border-t hover:bg-ink-50/50"><td className="p-3 font-medium">{p.nom}</td><td className="p-3 text-right">{fmt(p.current)}</td><td className="p-3 text-right">{fmt(p.avg3)}</td><td className="p-3 text-right">{fmt(p.avg6)}</td><td className="p-3 text-right">{fmt(p.avg12)}</td>{view==='detail'&&<td className="p-3 text-right font-semibold">{fmt(p.ca)}</td>}</tr>)}</tbody>
        <tfoot><tr className="border-t-2 bg-ink-50 font-bold"><td className="p-3">TOTAL</td><td className="p-3 text-right">{fmt(totals.qty)}</td><td className="p-3 text-right">{fmt(totals.avg3)}</td><td className="p-3 text-right">{fmt(totals.avg6)}</td><td className="p-3 text-right">{fmt(totals.avg12)}</td>{view==='detail'&&<td className="p-3 text-right">{fmt(totals.ca)} €</td>}</tr></tfoot>
      </table>}
    </Card>
  </div>
}
