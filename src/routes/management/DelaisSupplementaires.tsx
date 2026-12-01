import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/features/auth/AuthProvider'
import dayjs from 'dayjs'

type Supervisor = { id: string; full_name: string }
type Extension = {
  id: string
  type_plan: 'VAD' | 'ACTIVITE'
  superviseur_id: string
  mois: string
  nouvelle_limite: string
  motif: string
  created_at: string
  profiles?: { full_name: string } | null
  admin?: { full_name: string } | null
}

function localDateTime(value: Date) {
  const offset = value.getTimezoneOffset()
  return new Date(value.getTime() - offset * 60000).toISOString().slice(0, 16)
}

export default function DelaisSupplementaires() {
  const { profile } = useAuth()
  const [supervisors, setSupervisors] = useState<Supervisor[]>([])
  const [extensions, setExtensions] = useState<Extension[]>([])
  const [supervisorId, setSupervisorId] = useState('')
  const [typePlan, setTypePlan] = useState<'VAD' | 'ACTIVITE'>('VAD')
  const [month, setMonth] = useState(dayjs().add(1, 'month').startOf('month').format('YYYY-MM'))
  const [deadline, setDeadline] = useState(localDateTime(new Date(Date.now() + 86400000)))
  const [reason, setReason] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  async function load() {
    const [{ data: people }, { data: rows, error }] = await Promise.all([
      supabase.from('profiles').select('id,full_name').eq('role', 'superviseur').eq('actif', true).order('full_name'),
      (supabase.from('delais_supplementaires_mensuels' as any)
        .select('*, profiles:profiles!delais_supplementaires_mensuels_superviseur_id_fkey(full_name), admin:profiles!delais_supplementaires_mensuels_accorde_par_fkey(full_name)')
        .order('mois', { ascending: false }) as any)
    ])
    setSupervisors((people ?? []) as Supervisor[])
    if (error) setNotice(error.message)
    setExtensions((rows ?? []) as Extension[])
    setSupervisorId(current => current || people?.[0]?.id || '')
    setLoading(false)
  }

  useEffect(() => { if (profile?.role === 'admin') void load() }, [profile?.id, profile?.role])

  async function grant() {
    if (!profile?.id || !supervisorId || !month || !deadline || !reason.trim()) {
      setNotice('Complétez le superviseur, le mois, la nouvelle échéance et le motif.')
      return
    }
    const until = new Date(deadline)
    if (!Number.isFinite(until.getTime()) || until.getTime() <= Date.now()) {
      setNotice('La nouvelle échéance doit être située dans le futur.')
      return
    }
    setSaving(true)
    setNotice('')
    const { error } = await (supabase.from('delais_supplementaires_mensuels' as any).upsert({
      type_plan: typePlan,
      superviseur_id: supervisorId,
      mois: month + '-01',
      nouvelle_limite: until.toISOString(),
      motif: reason.trim(),
      accorde_par: profile.id,
      updated_at: new Date().toISOString()
    }, { onConflict: 'type_plan,superviseur_id,mois' }) as any)
    setSaving(false)
    if (error) { setNotice(error.message); return }
    setNotice('Délai supplémentaire accordé. Le superviseur peut maintenant soumettre son plan jusqu’à cette échéance.')
    setReason('')
    await load()
  }

  async function revoke(row: Extension) {
    setSaving(true)
    setNotice('')
    const { error } = await (supabase.from('delais_supplementaires_mensuels' as any).delete().eq('id', row.id) as any)
    setSaving(false)
    if (error) { setNotice(error.message); return }
    setNotice('Dérogation retirée.')
    await load()
  }

  if (profile?.role !== 'admin') return null

  return <Card className="space-y-4">
    <div>
      <p className="text-sm font-bold text-ink-800">Délais supplémentaires de soumission</p>
      <p className="mt-1 text-xs text-ink-500">Accordez exceptionnellement du temps à un superviseur pour son plan VAD ou son plan d’activité mensuel. La dérogation ne concerne que la personne et le mois sélectionnés.</p>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block text-xs font-semibold text-ink-500">Superviseur
        <select value={supervisorId} onChange={e => setSupervisorId(e.target.value)} className="mt-1 w-full rounded-xl border border-ink-200 bg-white px-3 py-2.5 text-sm">
          <option value="">Choisir un superviseur</option>
          {supervisors.map(s => <option key={s.id} value={s.id}>{s.full_name}</option>)}
        </select>
      </label>
      <label className="block text-xs font-semibold text-ink-500">Type de plan
        <select value={typePlan} onChange={e => setTypePlan(e.target.value as 'VAD' | 'ACTIVITE')} className="mt-1 w-full rounded-xl border border-ink-200 bg-white px-3 py-2.5 text-sm">
          <option value="VAD">Plan VAD mensuel</option>
          <option value="ACTIVITE">Plan d’activité mensuel</option>
        </select>
      </label>
      <label className="block text-xs font-semibold text-ink-500">Mois concerné
        <input type="month" value={month} onChange={e => setMonth(e.target.value)} className="mt-1 w-full rounded-xl border border-ink-200 px-3 py-2.5 text-sm" />
      </label>
      <label className="block text-xs font-semibold text-ink-500">Nouvelle date et heure limites
        <input type="datetime-local" min={localDateTime(new Date())} value={deadline} onChange={e => setDeadline(e.target.value)} className="mt-1 w-full rounded-xl border border-ink-200 px-3 py-2.5 text-sm" />
      </label>
    </div>
    <label className="block text-xs font-semibold text-ink-500">Motif de la dérogation
      <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} placeholder="Ex. : absence autorisée, difficulté exceptionnelle, retard justifié…" className="mt-1 w-full rounded-xl border border-ink-200 px-3 py-2.5 text-sm" />
    </label>
    <Button onClick={() => void grant()} loading={saving} disabled={!supervisorId || !reason.trim() || !deadline}>Accorder le délai supplémentaire</Button>
    {notice && <p role="status" className="rounded-xl bg-ink-50 p-3 text-xs text-ink-600">{notice}</p>}
    <div className="space-y-2 border-t border-ink-100 pt-3">
      <p className="text-xs font-bold text-ink-700">Historique des dérogations</p>
      {loading ? <p className="text-xs text-ink-400">Chargement…</p> : extensions.length === 0 ? <p className="text-xs text-ink-400">Aucun délai supplémentaire accordé.</p> : extensions.map(row => (
        <div key={row.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-ink-100 p-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink-800">{row.profiles?.full_name ?? 'Superviseur'} · {row.type_plan === 'VAD' ? 'Plan VAD' : 'Plan d’activité'}</p>
            <p className="text-xs text-ink-500">{dayjs(row.mois).format('MMMM YYYY')} · Jusqu’au {dayjs(row.nouvelle_limite).format('DD/MM/YYYY à HH:mm')}</p>
            <p className="mt-1 text-xs text-ink-500">Motif : {row.motif}</p><p className="text-[11px] text-ink-400">Accordé par : {row.admin?.full_name ?? 'Administrateur'}</p>
          </div>
          <Button size="sm" variant="danger" onClick={() => void revoke(row)} loading={saving}>Retirer</Button>
        </div>
      ))}
    </div>
  </Card>
}
