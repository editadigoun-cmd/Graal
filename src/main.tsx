import React, { lazy, Suspense } from 'react'
import { Capacitor } from '@capacitor/core'
import { CapacitorUpdater } from '@capgo/capacitor-updater'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'

const App = lazy(() => import('./App').then((module) => {
  if (Capacitor.isNativePlatform()) {
    void CapacitorUpdater.notifyAppReady().catch((error) => {
      console.warn('[Provisit] Capgo readiness notification failed:', error)
    })
  }
  return module
}))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Suspense fallback={null}>
        <App />
      </Suspense>
    </BrowserRouter>
  </React.StrictMode>
)
