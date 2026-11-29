import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useLocation } from 'react-router-dom'
import { IconSparkles, IconX } from '@/components/ui/icons'
import AssistantChatVentes from '@/routes/management/AssistantChatVentes'

export function AgentProvisitLauncher() {
  const [open, setOpen] = useState(false)
  const location = useLocation()

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Ouvrir Agent Provisit"
        title="Agent Provisit"
        className="fixed bottom-[calc(env(safe-area-inset-bottom)+5.5rem)] right-4 z-[60] flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-royal-700 to-royal-500 text-white shadow-xl shadow-royal-900/25 ring-1 ring-white/30 transition hover:scale-[1.03] active:scale-95 md:bottom-6 md:right-6"
      >
        <IconSparkles className="h-6 w-6" />
        <span className="absolute -right-1 -top-1 h-3.5 w-3.5 rounded-full border-2 border-white bg-emerald-400" />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="fixed inset-0 z-[70] flex items-end justify-center bg-ink-950/40 p-0 backdrop-blur-sm sm:items-center sm:p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false) }}
          >
            <motion.section
              role="dialog"
              aria-modal="true"
              aria-label="Agent Provisit"
              className="flex h-[92dvh] max-h-[900px] w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl border border-white/60 bg-white shadow-2xl sm:rounded-3xl"
              initial={{ y: 32, opacity: 0, scale: 0.98 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ y: 24, opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.2 }}
            >
              <div className="flex items-center justify-between border-b border-ink-100 bg-white px-4 py-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-royal-50 text-royal-700"><IconSparkles className="h-5 w-5" /></div>
                  <div>
                    <p className="text-sm font-extrabold text-ink-800">Agent Provisit</p>
                    <p className="text-[11px] text-ink-400">Assistant intelligent de votre espace</p>
                  </div>
                </div>
                <button type="button" onClick={() => setOpen(false)} className="rounded-xl p-2 text-ink-400 transition hover:bg-ink-50 hover:text-ink-700" aria-label="Fermer Agent Provisit"><IconX className="h-5 w-5" /></button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden p-2 sm:p-3">
                <AssistantChatVentes pagePath={location.pathname} />
              </div>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
