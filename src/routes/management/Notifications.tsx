import { useCallback, useEffect, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { IconBell, IconCheckCircle } from '@/components/ui/icons'
import { provisitApi } from '@/lib/provisitApi'
import { useAuth } from '@/features/auth/AuthProvider'

type NotificationRow = {
  id: string
  type: string
  titre: string
  corps: string | null
  lue: boolean
  metadata: Record<string, unknown>
  created_at: string
}

export default function ManagementNotifications() {
  const { profile } = useAuth()
  const [rows, setRows] = useState<NotificationRow[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [testSending, setTestSending] = useState(false)
  const [testResult, setTestResult] = useState('')

  const load = useCallback(async () => {
    const token = localStorage.getItem('provisit_access_token')
    if (!profile?.id || !token) { setRows([]); setLoading(false); return }
    setLoading(true)
    try {
      const result = await provisitApi<{ data: NotificationRow[] }>('/api/notifications', { token })
      setRows(Array.isArray(result.data) ? result.data : [])
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chargement des notifications impossible.')
    } finally {
      setLoading(false)
    }
  }, [profile?.id])
  useEffect(() => { void load() }, [load])

  async function markRead(id: string) {
    const token = localStorage.getItem('provisit_access_token')
    if (!token) return
    setBusy(true)
    try {
      await provisitApi('/api/notifications', { token, method: 'PATCH', body: { ids: [id] } })
      setRows(current => current.map(row => row.id === id ? { ...row, lue: true } : row))
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Mise à jour impossible.')
    } finally { setBusy(false) }
  }

  async function markAllRead() {
    const unread = rows.filter(row => !row.lue)
    const token = localStorage.getItem('provisit_access_token')
    if (!unread.length || !token) return
    setBusy(true)
    try {
      await provisitApi('/api/notifications', { token, method: 'PATCH', body: { all: true } })
      setRows(current => current.map(row => ({ ...row, lue: true })))
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Mise à jour impossible.')
    } finally { setBusy(false) }
  }

  const unread = rows.filter(row => !row.lue).length

  async function sendTestNotification() {
    if (!profile?.id || profile.role !== 'admin') return
    setTestSending(true)
    setTestResult('')
    const token = localStorage.getItem('provisit_access_token')
    if (!token) {
      setTestResult('Session Provisit introuvable. Reconnectez-vous.')
      setTestSending(false)
      return
    }
    try {
      const data = await provisitApi<{ sent: number; total: number; message?: string }>('/api/push/send-fcm', {
        token,
        body: {
          target_name: 'Chadrac',
          title: 'Provisit — notification pour Chadrac',
          body: 'Tu as reçu une notification push de Provisit.'
        }
      })
      if (data.sent > 0) setTestResult(`Firebase a accepté la notification (${data.sent}/${data.total}). Vérifie sa réception sur le téléphone.`)
      else setTestResult(data.message ?? 'Aucun appareil Android enregistré pour Chadrac.')
    } catch (err) {
      setTestResult(err instanceof Error ? err.message : "Échec de l'envoi de la notification.")
    } finally {
      setTestSending(false)
    }
  }

  return <div className="space-y-5">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h1 className="text-xl font-bold text-ink-800 font-display">Notifications</h1>
        <p className="text-sm text-ink-400">Alertes et rappels destinés à votre compte.</p>
      </div>
      <div className="flex items-center gap-2">
        <Badge tone={unread ? 'info' : 'success'}>{unread} non lue{unread > 1 ? 's' : ''}</Badge>
        <Button size="sm" variant="secondary" onClick={markAllRead} disabled={!unread || busy}>Tout marquer comme lu</Button>
      </div>
    </div>
    {profile?.role === 'admin' && <Card className="space-y-3 border border-royal-100 bg-royal-50/40">
      <div>
        <p className="text-sm font-semibold text-ink-800">Envoyer une notification à Chadrac</p>
        <p className="mt-1 text-xs text-ink-500">La notification push est envoyée directement sur le téléphone Android enregistré de Chadrac.</p>
      </div>
      <Button size="sm" onClick={sendTestNotification} disabled={testSending}>{testSending ? 'Envoi en cours…' : 'Envoyer à Chadrac'}</Button>
      {testResult && <p role="status" className="text-sm text-ink-700">{testResult}</p>}
    </Card>}
    {error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
    {loading ? <Card><p className="text-sm text-ink-400">Chargement des notifications…</p></Card>
      : rows.length === 0 ? <Card className="flex flex-col items-center py-12 text-center"><IconBell className="h-8 w-8 text-ink-300"/><p className="mt-3 text-sm font-semibold text-ink-600">Aucune notification</p><p className="mt-1 text-xs text-ink-400">Les alertes importantes apparaîtront ici.</p></Card>
      : <div className="space-y-3">{rows.map(row => {
        return <Card key={row.id} className={!row.lue ? 'border border-royal-200' : ''}>
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-royal-50 text-royal-700"><IconBell className="h-5 w-5"/></div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><p className="text-sm font-bold text-ink-800">{row.titre}</p>{!row.lue && <Badge tone="info">Nouvelle</Badge>}</div>
              {row.corps && <p className="mt-1 text-sm leading-relaxed text-ink-600">{row.corps}</p>}
              <p className="mt-2 text-[11px] text-ink-400">{new Date(row.created_at).toLocaleString('fr-FR', { timeZone: 'Africa/Porto-Novo' })}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {!row.lue && <Button size="sm" variant="secondary" onClick={() => markRead(row.id)} disabled={busy}><IconCheckCircle className="h-4 w-4"/> Marquer comme lue</Button>}
              </div>
            </div>
          </div>
        </Card>
      })}</div>}
  </div>
}
