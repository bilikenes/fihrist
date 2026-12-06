import { getCurrentWindow } from '@tauri-apps/api/window'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/manrope'
import './motionform/styles/tokens.css'
import './motionform/styles/components.css'
import './styles/app.css'
import './styles/quick.css'
import { App } from './App'
import { QuickSearch } from './QuickSearch'

const inTauri = '__TAURI_INTERNALS__' in window
// Aynı sayfa iki pencerede açılır; hangisi olduğunu pencere etiketi söyler.
// Tarayıcıda denerken ?view=quick ile hızlı arama görülebilir.
const view = inTauri ? getCurrentWindow().label : new URLSearchParams(location.search).get('view') ?? 'main'

const scheme = window.matchMedia('(prefers-color-scheme: light)')
function applyTheme() {
  document.documentElement.dataset.theme = scheme.matches ? 'light' : 'dark'
}
applyTheme()
if (inTauri) document.documentElement.dataset.native = ''
document.documentElement.dataset.view = view === 'quick' ? 'quick' : 'main'
scheme.addEventListener('change', applyTheme)

createRoot(document.getElementById('root')!).render(view === 'quick' ? <QuickSearch /> : <App />)
