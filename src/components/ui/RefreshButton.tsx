import { useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { CapacitorUpdater } from '@capgo/capacitor-updater'
import { IconRefresh } from '@/components/ui/icons'

export function RefreshButton({ compact = false }: { compact?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  async function actualiser() {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      if (Capacitor.isNativePlatform()) {
        const [latest, current] = await Promise.all([
          CapacitorUpdater.getLatest(),
          CapacitorUpdater.current()
        ])
        if (latest.error) throw new Error(latest.error)
        if (latest.version && latest.version !== current.bundle.version && latest.url) {
          const bundle = await CapacitorUpdater.download({
            url: latest.url,
            version: latest.version,
            ...(latest.checksum ? { checksum: latest.checksum } : {}),
            ...(latest.sessionKey ? { sessionKey: latest.sessionKey } : {}),
            ...(latest.manifest ? { manifest: latest.manifest } : {})
          })
          await CapacitorUpdater.set({ id: bundle.id })
          return
        }
        await CapacitorUpdater.reload()
        return
      }
      window.location.reload()
    } catch (error) {
      console.error('[Provisit] Actualisation impossible:', error)
      setMessage(error instanceof Error ? error.message : 'Actualisation impossible. Réessayez.')
      setBusy(false)
    }
  }

  return (
    <div className="relative flex flex-col items-end">
      <button
        type="button"
        onClick={actualiser}
        disabled={busy}
        aria-label="Actualiser les données et rechercher une mise à jour"
        title="Actualiser / rechercher une mise à jour"
        className={`flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-[#F3F7FA] px-3 text-[#163E63] shadow-sm transition hover:bg-[#EAF5F1] active:scale-95 disabled:opacity-60 ${compact ? 'w-10 px-0' : ''}`}
      >
        <IconRefresh className={`h-5 w-5 ${busy ? 'animate-spin' : ''}`} />
        {!compact && <span className="text-xs font-bold">{busy ? 'Actualisation…' : 'Actualiser'}</span>}
      </button>
      {message && <span role="status" className="absolute right-0 top-12 z-50 w-64 rounded-xl bg-red-50 p-2 text-[11px] text-red-700 shadow-lg">{message}</span>}
    </div>
  )
}
