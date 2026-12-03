import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { Skeleton } from '@/components/ui/Skeleton'
import { StatCard } from '@/components/ui/StatCard'
import { IconPlus, IconTrendingUp, IconPill, IconChevronLeft, IconChevronRight, IconDownload, IconSparkles } from '@/components/ui/icons'
import { provisitApi } from '@/lib/provisitApi'
import { isoWeekMonday } from '@/lib/time'
import { useAuth } from '@/features/auth/AuthProvider'
import AssistantIAVentes from './AssistantIAVentes'
import AssistantChatVentes from './AssistantChatVentes'
type Laboratoire = {id:string;nom:string;actif:number;created_at:string}
type Grossiste = {id:string;nom:string;actif:number;created_at:string}
type Equipe = {id:string;nom:string;actif:number;created_at:string}
interface LigneProduit { produitId: string; nom: string; actif: boolean; pght: number; objectifSemaine: number | null; ventesSemaine: Record<string, number>; cumulMensuel: number; stockGlobal: number | null; approvisionnementEnCours: number | null }
function moisDe(semaineDebut: string) { return dayjs(semaineDebut).startOf('month').format('YYYY-MM-DD') }
function semainesDuMois(semaineDebut: string): string[] { const ref = dayjs(semaineDebut); const moisRef = ref.month(); const finMois = ref.endOf('month'); const semaines: string[] = []; let curseur = ref.startOf('month').startOf('isoWeek'); while (curseur.isBefore(finMois) || curseur.isSame(finMois, 'day')) { if (curseur.month() === moisRef) semaines.push(curseur.format('YYYY-MM-DD')); curseur = curseur.add(1, 'week') } return semaines }
function tauxTone(taux: number | null): 'success' | 'warning' | 'danger' | 'neutral' { if (taux === null) return 'neutral'; if (taux >= 100) return 'success'; if (taux >= 70) return 'warning'; return 'danger' }

export default function PilotageVentes() {
  const { profile, session } = useAuth(); const isAdmin = profile?.role === 'admin'
  const [laboratoires, setLaboratoires] = useState<Laboratoire[]>([]); const [grossistes, setGrossistes] = useState<Grossiste[]>([]); const [equipes, setEquipes] = useState<Equipe[]>([]); const [labActif, setLabActif] = useState<string>(''); const [semaineDebut, setSemaineDebut] = useState(() => isoWeekMonday().format('YYYY-MM-DD')); const [lignes, setLignes] = useState<LigneProduit[]>([]); const [loading, setLoading] = useState(true); const [erreur, setErreur] = useState<string | null>(null)
  const [ajoutOpen, setAjoutOpen] = useState(false); const [ajoutNom, setAjoutNom] = useState(''); const [ajoutEquipe, setAjoutEquipe] = useState(''); const [ajoutPght, setAjoutPght] = useState(''); const [ajoutSaving, setAjoutSaving] = useState(false); const [ajoutErreur, setAjoutErreur] = useState<string | null>(null)
  const [assistantOpen, setAssistantOpen] = useState(false); const [chatOpen, setChatOpen] = useState(false)
  const mois = moisDe(semaineDebut); const semaines = useMemo(() => semainesDuMois(semaineDebut), [semaineDebut])
  useEffect(() => {
    if(!session?.access_token)return
    let active=true
    provisitApi<{laboratoires:Laboratoire[];grossistes:Grossiste[];equipes:Equipe[]}>(
      '/api/management/sales-dashboard?week='+semaineDebut+'&month='+mois,
      {token:session.access_token}
    ).then(data=>{
      if(!active)return
      setLaboratoires(data.laboratoires??[])
      setGrossistes(data.grossistes??[])
      setEquipes(data.equipes??[])
      if(data.laboratoires?.length)setLabActif(current=>current||data.laboratoires[0].id)
    }).catch(error=>{if(active)setErreur(error instanceof Error?error.message:'Chargement des filtres impossible.')})
    return()=>{active=false}
  },[session?.access_token])
  async function charger() {
    if(!session?.access_token||!labActif)return
    setLoading(true);setErreur(null)
    try{
      const data=await provisitApi<{lignes:LigneProduit[]}>(
        '/api/management/sales-dashboard?lab='+encodeURIComponent(labActif)+'&week='+semaineDebut+'&month='+mois,
        {token:session.access_token}
      )
      setLignes(data.lignes??[])
    }catch(error){
      setErreur(error instanceof Error?error.message:'Chargement du pilotage impossible.')
    }finally{setLoading(false)}
  }
  useEffect(() => { void charger() }, [labActif, semaineDebut, session?.access_token])
  async function saveVente(produitId:string,grossisteId:string,valeur:number){
    if(!session?.access_token)return
    try{await provisitApi('/api/management/sales-dashboard',{token:session.access_token,body:{action:'sale',produit_id:produitId,grossiste_id:grossisteId,semaine_debut:semaineDebut,quantite:valeur}});await charger()}
    catch(error){setErreur(error instanceof Error?error.message:'Vente non enregistrée.')}
  }
  async function saveObjectif(produitId:string,valeur:number|null){
    if(!session?.access_token)return
    try{await provisitApi('/api/management/sales-dashboard',{token:session.access_token,body:{action:'goal',produit_id:produitId,semaine_debut:semaineDebut,objectif_quantite:valeur}});await charger()}
    catch(error){setErreur(error instanceof Error?error.message:'Objectif non enregistré.')}
  }
  async function savePght(produitId:string,valeur:number){
    if(!session?.access_token)return
    try{await provisitApi('/api/management/sales-dashboard',{token:session.access_token,body:{action:'pght',produit_id:produitId,pght:valeur}});await charger()}
    catch(error){setErreur(error instanceof Error?error.message:'PGHT non enregistré.')}
  }
  function ouvrirAjout() { setAjoutNom(''); setAjoutEquipe(equipes[0]?.id ?? ''); setAjoutPght(''); setAjoutErreur(null); setAjoutOpen(true) }
  async function enregistrerAjout() {
    const nom=ajoutNom.trim(),pght=Number(ajoutPght)
    if(!nom){setAjoutErreur('Le nom du produit est requis.');return}
    if(!ajoutEquipe){setAjoutErreur("L'équipe est requise.");return}
    if(!ajoutPght||pght<=0){setAjoutErreur('Le PGHT doit être un nombre positif.');return}
    if(!session?.access_token||!labActif)return
    setAjoutSaving(true);setAjoutErreur(null)
    try{
      await provisitApi('/api/management/sales-dashboard',{token:session.access_token,body:{action:'create_product',nom,equipe_id:ajoutEquipe,laboratoire_id:labActif,pght}})
      setAjoutSaving(false);setAjoutOpen(false);await charger()
    }catch(error){
      setAjoutSaving(false);setAjoutErreur(error instanceof Error?error.message:'Erreur lors de la création du produit.')
    }
  }

  function telechargerVentes() {
    const headers = ['Produit', 'PGHT (€)', 'Objectif semaine', ...grossistes.map((g) => `Ventes ${g.nom} — semaine`), 'Total semaine', 'Cumul mensuel']
    const rows = lignes.map((l) => {
      const total = Object.values(l.ventesSemaine).reduce((s, v) => s + v, 0)
      return [l.nom, l.pght, l.objectifSemaine ?? '', ...grossistes.map((g) => l.ventesSemaine[g.id] ?? 0), total, l.cumulMensuel]
    })
    const csv = [headers, ...rows].map((row) => row.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\\r\\n')
    const blob = new Blob([new Uint8Array([0xEF, 0xBB, 0xBF]), csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `ventes-${dayjs(semaineDebut).format('YYYY-MM-DD')}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }
  const totaux = useMemo(() => { let caObjectif = 0, caRealise = 0; for (const l of lignes) { caObjectif += (l.objectifSemaine ?? 0) * l.pght; caRealise += Object.values(l.ventesSemaine).reduce((s, v) => s + v, 0) * l.pght }; const tauxMoyen = caObjectif > 0 ? (caRealise / caObjectif) * 100 : null; return { caObjectif, caRealise, tauxMoyen } }, [lignes])
  return (<div className="space-y-6"><div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-xl font-extrabold text-ink-800 font-display">Pilotage hebdomadaire des ventes</h1><p className="text-sm text-ink-400 mt-0.5">Taux de réalisation par produit et par grossiste</p></div><div className="flex flex-wrap gap-2">{<Button variant="ghost" onClick={telechargerVentes} disabled={loading || lignes.length === 0}><IconDownload className="h-4 w-4" /> Télécharger les ventes</Button>}{isAdmin && <Button onClick={ouvrirAjout} disabled={!labActif}><IconPlus className="h-4 w-4" /> Ajouter un produit</Button>}</div></div>{laboratoires.length > 0 && <div className="flex flex-wrap gap-2">{laboratoires.map((l) => <button key={l.id} onClick={() => setLabActif(l.id)} className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${labActif === l.id ? 'bg-royal-600 text-white' : 'bg-ink-100 text-ink-500 hover:bg-ink-200'}`}>{l.nom}</button>)}</div>}<Card className="flex items-center justify-between p-3"><button onClick={() => setSemaineDebut(dayjs(semaineDebut).subtract(1, 'week').format('YYYY-MM-DD'))} className="rounded-full p-2 text-ink-400 hover:bg-ink-100"><IconChevronLeft className="h-4 w-4" /></button><div className="text-center"><p className="text-sm font-bold text-ink-800">Semaine du {dayjs(semaineDebut).format('DD/MM/YYYY')}</p><p className="text-[11px] text-ink-400">{dayjs(mois).format('MMMM YYYY')} · {semaines.length} semaine(s) ce mois-ci</p></div><button onClick={() => setSemaineDebut(dayjs(semaineDebut).add(1, 'week').format('YYYY-MM-DD'))} className="rounded-full p-2 text-ink-400 hover:bg-ink-100"><IconChevronRight className="h-4 w-4" /></button></Card><div className="grid grid-cols-2 gap-4"><StatCard label="CA objectif semaine (€)" value={totaux.caObjectif} decimals={0} suffix=" €" tone="royal" icon={<IconPill className="h-4 w-4" />} /><StatCard label="CA réalisé semaine (€)" value={totaux.caRealise} decimals={0} suffix=" €" tone="emerald" icon={<IconTrendingUp className="h-4 w-4" />} /></div>{totaux.tauxMoyen !== null && <p className="text-xs text-ink-500">Taux de réalisation hebdomadaire (pondéré CA) : <Badge tone={tauxTone(totaux.tauxMoyen)}>{Math.round(totaux.tauxMoyen)}%</Badge></p>}{erreur && <p className="text-xs font-semibold text-red-500">{erreur}</p>}<Card className="overflow-x-auto">{loading ? <div className="p-5 space-y-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div> : lignes.length === 0 ? <p className="p-8 text-center text-sm text-ink-400">Aucun produit pour ce laboratoire. Ajoutez-en un pour commencer.</p> : <table className="w-full text-xs"><thead><tr className="border-b border-ink-100 text-left font-semibold text-ink-400 uppercase tracking-wide"><th rowSpan={2} className="sticky left-0 z-10 bg-white px-4 py-2 align-bottom">Produit</th><th rowSpan={2} className="px-2 py-2 align-bottom">PGHT (€)</th><th rowSpan={2} className="px-2 py-2 align-bottom">Objectif sem.</th><th rowSpan={2} className="px-2 py-2 align-bottom">Stock grossistes</th><th rowSpan={2} className="px-2 py-2 align-bottom">Appro. en cours</th><th colSpan={grossistes.length} className="px-2 py-1.5 text-center border-l border-ink-100">Ventes — semaine</th><th rowSpan={2} className="px-2 py-2 align-bottom">Total sem.</th><th rowSpan={2} className="px-2 py-2 align-bottom">Réal. semaine / cumul</th></tr><tr className="border-b border-ink-100 text-left font-semibold text-ink-400">{grossistes.map((g) => <th key={`v-${g.id}`} className="px-1.5 py-1.5 font-medium border-l border-ink-50 first:border-l-ink-100"><div className="flex items-center gap-1">{g.nom}</div></th>)}</tr></thead><tbody>{lignes.map((l) => { const totalSemaine = Object.values(l.ventesSemaine).reduce((s, v) => s + v, 0); const objectifHebdo = l.objectifSemaine; const tauxSemaine = objectifHebdo && objectifHebdo > 0 ? (totalSemaine / objectifHebdo) * 100 : null; const tauxMois = null; return <tr key={l.produitId} className="border-b border-ink-50 last:border-0 hover:bg-ink-50/40"><td className="sticky left-0 z-10 bg-white px-4 py-2 font-semibold text-ink-700 whitespace-nowrap">{l.nom}{!l.actif && <span className="ml-1.5 text-ink-300 font-normal">(inactif)</span>}</td><td className="px-2 py-2">{isAdmin ? <input key={`pght-${l.produitId}`} type="number" step="any" defaultValue={l.pght} onBlur={(e) => { const v = Number(e.target.value); if (!isNaN(v) && v !== l.pght) savePght(l.produitId, v) }} className="w-16 rounded-lg border border-ink-100 px-1.5 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-royal-300" /> : <span className="text-ink-500">{l.pght}</span>}</td><td className="px-2 py-2"><input key={`obj-${l.produitId}-${mois}`} type="number" step="any" defaultValue={l.objectifSemaine ?? ''} placeholder="—" onBlur={(e) => { const raw = e.target.value.trim(); const v = raw === '' ? null : Number(raw); if ((v === null || (!isNaN(v) && v >= 0)) && v !== l.objectifSemaine) saveObjectif(l.produitId, v) }} className="w-16 rounded-lg border border-ink-100 px-1.5 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-royal-300" /></td><td className="px-2 py-2 font-semibold tabular-nums">{l.stockGlobal === null ? "—" : l.stockGlobal.toLocaleString("fr-FR")}</td><td className="px-2 py-2 tabular-nums">{l.approvisionnementEnCours === null ? "—" : l.approvisionnementEnCours.toLocaleString("fr-FR")}</td>{grossistes.map((g) => <td key={`v-${g.id}`} className="px-1.5 py-2 border-l border-ink-50"><input key={`vv-${l.produitId}-${g.id}-${semaineDebut}`} type="number" step="any" defaultValue={l.ventesSemaine[g.id] ?? ''} placeholder="0" onBlur={(e) => { const v = Number(e.target.value || 0); if (!isNaN(v) && v !== (l.ventesSemaine[g.id] ?? 0)) saveVente(l.produitId, g.id, v) }} className="w-14 rounded-lg border border-ink-100 px-1.5 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-royal-300" /></td>)}<td className="px-2 py-2 font-semibold text-ink-700">{totalSemaine}</td><td className="px-2 py-2"><div className="flex flex-col gap-1"><Badge tone={tauxTone(tauxSemaine)} className="w-fit">{tauxSemaine !== null ? `S: ${Math.round(tauxSemaine)}%` : 'S: —'}</Badge></div></td></tr> })}</tbody></table>}</Card><Modal open={ajoutOpen} onClose={() => setAjoutOpen(false)} title="Ajouter un produit au laboratoire"><div className="space-y-4"><div><label className="text-xs font-semibold text-ink-500">Nom du produit</label><input value={ajoutNom} onChange={(e) => setAjoutNom(e.target.value)} placeholder="Ex : Ambrolite GS Syrup" className="mt-1 w-full rounded-xl2 border border-ink-100 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-royal-300" autoFocus /></div><div><label className="text-xs font-semibold text-ink-500">Équipe</label><select value={ajoutEquipe} onChange={(e) => setAjoutEquipe(e.target.value)} className="mt-1 w-full rounded-xl2 border border-ink-100 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-royal-300"><option value="">— Choisir —</option>{equipes.map((e) => <option key={e.id} value={e.id}>{e.nom}</option>)}</select></div><div className="grid grid-cols-1 gap-3"><div><label className="text-xs font-semibold text-ink-500">PGHT (prix unitaire en €)</label><input value={ajoutPght} onChange={(e) => setAjoutPght(e.target.value)} type="number" step="any" className="mt-1 w-full rounded-xl2 border border-ink-100 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-royal-300" /></div></div>{ajoutErreur && <p className="text-xs font-semibold text-red-500">{ajoutErreur}</p>}<div className="flex justify-end gap-2 pt-2"><Button variant="ghost" onClick={() => setAjoutOpen(false)}>Annuler</Button><Button onClick={enregistrerAjout} disabled={ajoutSaving}>{ajoutSaving ? 'Enregistrement...' : 'Ajouter'}</Button></div></div></Modal><Modal open={chatOpen} onClose={() => setChatOpen(false)} title="Assistant IA — Pilotage des ventes" maxWidth="max-w-5xl"><AssistantChatVentes /></Modal><Modal open={assistantOpen} onClose={() => setAssistantOpen(false)} title="Import intelligent des ventes" maxWidth="max-w-3xl"><AssistantIAVentes grossistes={grossistes.map((g) => ({ id: g.id, nom: g.nom }))} laboratoires={laboratoires.map((l) => ({ id: l.id, nom: l.nom }))} semaineDebut={semaineDebut} onImported={charger} /></Modal>{isAdmin && <div className="fixed bottom-5 right-4 z-40 flex flex-col items-end gap-2 sm:bottom-6 sm:right-5"><button type="button" onClick={() => setChatOpen(true)} className="flex items-center gap-2 rounded-full bg-gradient-to-r from-royal-700 to-royal-500 px-4 py-3 text-sm font-bold text-white shadow-xl shadow-royal-900/25 transition hover:-translate-y-0.5 hover:shadow-2xl focus:outline-none focus:ring-4 focus:ring-royal-200" aria-label="Ouvrir l'agent IA du pilotage des ventes"><IconSparkles className="h-5 w-5" /><span>Agent IA</span></button><button type="button" onClick={() => setAssistantOpen(true)} className="flex items-center gap-2 rounded-full border border-ink-100 bg-white px-4 py-2.5 text-xs font-bold text-ink-600 shadow-lg transition hover:-translate-y-0.5 hover:bg-ink-50 focus:outline-none focus:ring-4 focus:ring-ink-100" aria-label="Ouvrir l'import intelligent des ventes"><IconDownload className="h-4 w-4" /><span>Import ventes</span></button></div>}</div>)
}
