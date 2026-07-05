import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { preloadSessionPanels } from './components/session/sessionPanelPreload.ts'
import { initializeTheme } from './services/theme.ts'
import 'leaflet/dist/leaflet.css'
import './index.css'

initializeTheme()
preloadSessionPanels()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
