import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './styles/modern.css'
import { detectMode, setMode } from './lib/mode'

// Eerst bepalen of we de demo draaien (geen eigen data gevonden); daarna pas de app laden.
async function start() {
  setMode(await detectMode())
  const { default: App } = await import('./App.tsx')
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void start()
