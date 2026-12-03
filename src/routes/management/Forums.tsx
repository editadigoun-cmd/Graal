import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Avatar } from '@/components/ui/Avatar'
import { useAuth } from '@/features/auth/AuthProvider'
import { provisitApi } from '@/lib/provisitApi'

type Forum = { id: string; nom: string | null; type: string; created_at: string; conversation_participants: { profile_id: string }[] }
type Person = { id: string; full_name: string | null; role: string; avatar_url: string | null; actif: boolean | null }

export default function ManagementForums() {
  const { profile, session } = useAuth()
  const [forums, setForums] = useState<Forum[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [selected, setSelected] = useState('')
  const [nom, setNom] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [memberId, setMemberId] = useState('')
  const [error, setError] = useState('')

  async function load() {
    if (!session?.access_token) return
    setLoading(true)
    try {
      const data = await provisitApi<{forums:Forum[];people:Person[]}>('/api/management/forums', { token: session.access_token })
      setForums(data.forums ?? [])
      setPeople(data.people ?? [])
      setError('')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Chargement impossible.')
    } finally { setLoading(false) }
  }

  useEffect(() => { if (profile?.role === 'admin') void load() }, [profile?.role, session?.access_token])

  async function action(method:'POST'|'PATCH'|'DELETE', body:Record<string,unknown>) {
    if (!session?.access_token) return
    setSaving(true); setError('')
    try {
      await provisitApi('/api/management/forums', { token: session.access_token, method, body })
      await load()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Opération impossible.')
    } finally { setSaving(false) }
  }
  async function createForum(e:React.FormEvent) {
    e.preventDefault()
    if (!nom.trim()) return
    await action('POST',{action:'create',nom:nom.trim()})
    setNom('')
  }
  async function renameForum() {
    if (!selected || !nom.trim()) return
    await action('PATCH',{action:'rename',id:selected,nom:nom.trim()})
  }
  async function addMember() {
    if (!selected || !memberId) return
    await action('POST',{action:'member',conversation_id:selected,profile_id:memberId})
    setMemberId('')
  }
  async function removeMember(id:string) {
    if (!selected || !confirm('Retirer ce membre du forum ?')) return
    await action('DELETE',{action:'member',conversation_id:selected,profile_id:id})
  }
  async function deleteForum() {
    if (!selected || !confirm('Supprimer définitivement ce forum et ses messages ?')) return
    await action('DELETE',{action:'delete',id:selected})
    setSelected(''); setNom('')
  }

  const current = forums.find(f => f.id === selected)
  const members = (current?.conversation_participants ?? []).map(p => people.find(x => x.id === p.profile_id)).filter(Boolean) as Person[]

  if (profile?.role !== 'admin') return <p className="text-sm text-ink-500">Accès réservé à l'administration.</p>

  return <div className="space-y-5">
    <div><h1 className="text-xl font-bold text-ink-900">Gestion des forums</h1><p className="mt-1 text-sm text-ink-500">Retrouver tous les forums et groupes de discussion, puis gérer leurs membres.</p></div>
    {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    <Card className="p-4">
      <form onSubmit={createForum} className="flex flex-col gap-3 sm:flex-row">
        <input value={nom} onChange={e => setNom(e.target.value)} placeholder="Nom du nouveau forum" className="min-w-0 flex-1 rounded-xl border border-ink-200 px-3 py-2 text-sm" />
        <button disabled={saving || !nom.trim()} className="rounded-xl bg-royal-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Créer un forum</button>
      </form>
    </Card>
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <Card className="p-3">
        <h2 className="px-2 pb-3 text-sm font-bold text-ink-800">Forums et groupes existants</h2>
        {loading ? <p className="p-3 text-sm text-ink-400">Chargement…</p> : forums.length === 0 ? <p className="p-3 text-sm text-ink-400">Aucun forum créé.</p> : forums.map(f => <button key={f.id} onClick={() => { setSelected(f.id); setNom(f.nom ?? '') }} className={`mb-1 flex w-full items-center justify-between rounded-xl p-3 text-left ${selected === f.id ? 'bg-royal-50 text-royal-700' : 'hover:bg-ink-50'}`}><span className="text-sm font-semibold">{f.nom || 'Forum sans nom'}</span><span className="text-xs text-ink-400">{f.conversation_participants?.length ?? 0} membres</span></button>)}
      </Card>
      <Card className="p-4">
        {!current ? <p className="py-8 text-center text-sm text-ink-400">Sélectionnez un forum pour gérer ses membres.</p> : <>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input value={nom} onChange={e => setNom(e.target.value)} className="min-w-0 flex-1 rounded-xl border border-ink-200 px-3 py-2 text-sm" aria-label="Nom du forum" />
            <button onClick={renameForum} disabled={saving || !nom.trim()} className="rounded-xl bg-royal-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Enregistrer</button>
            <button onClick={deleteForum} disabled={saving} className="rounded-xl border border-red-200 px-3 py-2 text-xs font-semibold text-red-600">Supprimer</button>
          </div>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row">
            <select value={memberId} onChange={e => setMemberId(e.target.value)} className="min-w-0 flex-1 rounded-xl border border-ink-200 px-3 py-2 text-sm">
              <option value="">Ajouter un collaborateur…</option>
              {people.filter(p => !members.some(m => m.id === p.id)).map(p => <option key={p.id} value={p.id}>{p.full_name || p.id} — {p.role}</option>)}
            </select>
            <button onClick={addMember} disabled={saving || !memberId} className="rounded-xl bg-ink-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">Ajouter</button>
          </div>
          <div className="mt-5 space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wide text-ink-400">Membres ({members.length})</h3>
            {members.map(m => <div key={m.id} className="flex items-center gap-3 rounded-xl border border-ink-100 p-2">
              <Avatar name={m.full_name || ''} url={m.avatar_url} size={34} />
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-ink-800">{m.full_name || 'Collaborateur'}</p><p className="text-[10px] text-ink-400">{m.role}</p></div>
              <button onClick={() => removeMember(m.id)} className="rounded-lg px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50">Retirer</button>
            </div>)}
          </div>
        </>}
      </Card>
    </div>
  </div>
}
