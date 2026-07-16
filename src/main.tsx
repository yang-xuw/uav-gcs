import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { preloadSessionPanels } from './components/session/workspace/sessionPanelRegistry.ts'
import { initializeAppPreferences } from './services/appPreferences.ts'
import 'leaflet/dist/leaflet.css'
import './index.css'

initializeAppPreferences()
preloadSessionPanels()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
