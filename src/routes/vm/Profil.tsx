import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Switch } from '@/components/ui/Switch'
import { AvatarUpload } from '@/components/ui/AvatarUpload'
import { IconLogout, IconUsers, IconMapPin, IconLock, IconBell } from '@/components/ui/icons'
import { useAuth } from '@/features/auth/AuthProvider'
import { provisitApi } from '@/lib/provisitApi'
import { isBiometricAvailable, hasBiometricEnrolled, enrollBiometric, clearBiometricEnrollment } from '@/lib/biometric'
import { isPushSupported, isSubscribedToPush, subscribeToPush, unsubscribeFromPush } from '@/lib/pushNotifications'

export default function Profil() {
  const { profile, signOut } = useAuth()
  const [equipeNom, setEquipeNom] = useState('')
  const [visitesMois, setVisitesMois] = useState(0)
  const [historique, setHistorique] = useState<{ jour: string; realisees: number }[]>([])
  const [bioAvailable, setBioAvailable] = useState(false)
  const [bioEnrolled, setBioEnrolled] = useState(false)
  const [pushSupported, setPushSupported] = useState(false)
  const [pushEnabled, setPushEnabled] = useState(false)
  const [pushBusy, setPushBusy] = useState(false)
  const [pushError, setPushError] = useState('')

  useEffect(() => {
    if (!profile) return
    const token = localStorage.getItem('provisit_access_token') || ''
    provisitApi<{ team_name: string | null; history: { jour: string; visites_realisees: number }[]; realisees_mois: number }>('/api/profile/summary', { token })
      .then(data => {
        setEquipeNom(data.team_name || '—')
        setHistorique((data.history ?? []).map(row => ({ jour: row.jour, realisees: row.visites_realisees })))
        setVisitesMois(data.realisees_mois ?? 0)
      })
      .catch(() => { setEquipeNom('—'); setHistorique([]); setVisitesMois(0) })

    isBiometricAvailable().then(setBioAvailable)
    setBioEnrolled(hasBiometricEnrolled())

    setPushSupported(isPushSupported())
    isSubscribedToPush(profile.id).then(setPushEnabled)
  }, [profile])

  async function togglePush() {
    if (!profile) return
    setPushBusy(true)
    setPushError('')
    if (pushEnabled) {
      await unsubscribeFromPush(profile.id)
      setPushEnabled(false)
    } else {
      const res = await subscribeToPush(profile.id)
      if (res.ok) setPushEnabled(true)
      else setPushError(res.error ?? 'Échec de l\'activation.')
    }
    setPushBusy(false)
  }

  async function toggleBiometric() {
    if (!profile) return
    if (bioEnrolled) {
      clearBiometricEnrollment()
      setBioEnrolled(false)
    } else {
      const ok = await enrollBiometric(profile.id, profile.full_name)
      setBioEnrolled(ok)
    }
  }

  if (!profile) return null

  return (
    <div className="space-y-5 mt-2 pb-6">
      <Card className="flex flex-col items-center text-center py-7">
        <AvatarUpload size={76} />
        <p className="mt-3 text-lg font-extrabold text-[#163E63]">{profile.full_name}</p>
        <p className="text-xs text-ink-400 capitalize">{profile.role === 'vm' ? 'Visiteur médical' : profile.role}</p>
        <div className="mt-4 rounded-2xl bg-royal-50 px-6 py-3">
          <p className="text-2xl font-extrabold tabular-nums text-royal-700">{visitesMois}</p>
          <p className="text-[11px] font-semibold text-royal-600">visites réalisées ce mois</p>
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-3">
        <Card className="flex items-center gap-3 py-4">
          <div className="rounded-xl bg-royal-50 p-2 text-royal-600"><IconUsers className="h-5 w-5" /></div>
          <div><p className="text-[11px] text-ink-400">Équipe</p><p className="text-sm font-bold text-ink-800">{equipeNom}</p></div>
        </Card>
        <Card className="flex items-center gap-3 py-4">
          <div className="rounded-xl bg-emerald-50 p-2 text-emerald-600"><IconMapPin className="h-5 w-5" /></div>
          <div><p className="text-[11px] text-ink-400">Secteur</p><p className="text-sm font-bold text-ink-800">{profile.secteur ?? '—'}</p></div>
        </Card>
      </div>

      <Card>
        <p className="text-sm font-bold text-ink-800 mb-3">Historique (14 derniers jours)</p>
        <div className="flex items-end gap-1.5 h-20">
          {historique.slice().reverse().map((h) => (
            <div key={h.jour} className="flex-1 flex flex-col items-center gap-1">
              <div
                className="w-full rounded-t-md bg-gradient-to-t from-royal-600 to-emerald-500"
                style={{ height: `${Math.min(100, h.realisees * 5)}%`, minHeight: h.realisees > 0 ? 4 : 0 }}
              />
            </div>
          ))}
        </div>
      </Card>

      {bioAvailable && (
        <Card className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-ink-100 p-2 text-ink-600"><IconLock className="h-5 w-5" /></div>
            <div>
              <p className="text-sm font-bold text-ink-800">Déverrouillage biométrique</p>
              <p className="text-[11px] text-ink-400">Face ID / empreinte sur cet appareil</p>
            </div>
          </div>
          <Switch checked={bioEnrolled} onChange={toggleBiometric} label="Déverrouillage biométrique" />
        </Card>
      )}

      {(
        <Card>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-ink-100 p-2 text-ink-600"><IconBell className="h-5 w-5" /></div>
              <div>
                <p className="text-sm font-bold text-ink-800">Notifications push</p>
                <p className="text-[11px] text-ink-400">{pushSupported ? 'Rappels et alertes même app fermée' : 'Notifications Android : activation native à configurer'}</p>
              </div>
            </div>
            <Switch checked={pushEnabled} onChange={togglePush} disabled={!pushSupported} loading={pushBusy} label="Notifications push" />
          </div>
          {!pushSupported && <p className="mt-3 text-xs leading-relaxed text-amber-700">Le réglage reste visible, mais les notifications push ne sont pas encore disponibles sur cette installation. L’activation nécessitera une mise à jour native Android.</p>}
          {pushError && <p className="mt-2 text-[11px] text-red-500">{pushError}</p>}
        </Card>
      )}

      <Button variant="secondary" fullWidth icon={<IconLogout className="h-4 w-4" />} onClick={signOut}>
        Se déconnecter
      </Button>
    </div>
  )
}
