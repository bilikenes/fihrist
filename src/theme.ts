// Tema tercihi: sistem / açık / koyu. Her iki pencere (ana ve hızlı arama) aynı tercihi kullanır.
export type ThemeChoice = 'system' | 'light' | 'dark'

const KEY = 'fihrist-theme'
const scheme = window.matchMedia('(prefers-color-scheme: light)')

export function storedTheme(): ThemeChoice {
  try {
    const value = localStorage.getItem(KEY)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

export function applyTheme(choice: ThemeChoice = storedTheme()) {
  const light = choice === 'system' ? scheme.matches : choice === 'light'
  document.documentElement.dataset.theme = light ? 'light' : 'dark'
}

/** Sistem teması değişince ve başka pencerede tercih değişince bu pencereyi günceller. */
export function watchTheme() {
  applyTheme()
  scheme.addEventListener('change', () => applyTheme())
  window.addEventListener('storage', event => {
    if (event.key === KEY) applyTheme()
  })
}

export function saveTheme(choice: ThemeChoice) {
  try {
    localStorage.setItem(KEY, choice)
  } catch {
    // Kaydedilemese de bu oturumda geçerli olur.
  }
  applyTheme(choice)
}
