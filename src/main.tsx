import { createRoot } from 'react-dom/client'
import '@fontsource-variable/manrope'
import './motionform/styles/tokens.css'
import './motionform/styles/components.css'
import './styles/app.css'
import { App } from './App'

const scheme = window.matchMedia('(prefers-color-scheme: light)')
function applyTheme() {
  document.documentElement.dataset.theme = scheme.matches ? 'light' : 'dark'
}
applyTheme()
if ('__TAURI_INTERNALS__' in window) document.documentElement.dataset.native = ''
scheme.addEventListener('change', applyTheme)

createRoot(document.getElementById('root')!).render(<App />)
