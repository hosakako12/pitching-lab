import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { usePitchStore } from './store/usePitchStore'

// lets scripts/shoot.mjs pose the hand for screenshots; stripped from production builds
if (import.meta.env.DEV) Object.assign(window, { __pitch: usePitchStore })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
