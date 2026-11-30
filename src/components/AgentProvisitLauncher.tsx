import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useLocation } from 'react-router-dom'
import { IconSparkles } from '@/components/ui/icons'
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
            className="fixed inset-0 z-[70] flex items-stretch justify-center bg-[#07152d]/70 p-0 backdrop-blur-md"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false) }}
          >
            <motion.section
              role="dialog"
              aria-modal="true"
              aria-label="Agent Provisit"
              className="flex h-[100dvh] w-full max-w-[1440px] flex-col overflow-hidden border-0 bg-[#f6f8fc] shadow-2xl sm:h-[96dvh] sm:rounded-[28px] sm:border sm:border-white/30"
              initial={{ y: 18, opacity: 0, scale: 0.99 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ y: 24, opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.2 }}
            >
              <div className="relative flex items-center justify-between border-b border-slate-200/80 bg-white px-5 py-4 sm:px-7">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#173e91] to-[#3977dc] text-white shadow-lg shadow-blue-900/20"><IconSparkles className="h-5 w-5" /></div>
                  <div>
                    <p className="text-base font-extrabold tracking-tight text-slate-900">Agent Provisit</p>
                    <p className="text-xs text-slate-500">Votre copilote intelligent · sécurisé par vos droits Provisit</p>
                  </div>
                </div>
                <button type="button" onClick={() => setOpen(false)} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800" aria-label="Retour à Provisit"><span aria-hidden="true" className="text-lg leading-none">←</span><span>Retour</span></button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden p-2 sm:p-5">
                <AssistantChatVentes pagePath={location.pathname} />
              </div>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
