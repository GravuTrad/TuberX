import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import './style.css'

// The window is frameless, so the OS still paints its own controls over the title bar:
// traffic lights on the left on macOS, caption buttons on the right on Windows.
// Tag the platform so the title bar can reserve a safe zone on both sides.
const ua = navigator.userAgent
if (ua.includes('Windows')) document.documentElement.classList.add('is-windows')
else if (ua.includes('Macintosh')) document.documentElement.classList.add('is-mac')

const moduleEntry = performance.now()
createApp(App).use(createPinia()).mount('#app')
const vueMount = performance.now()
// Wait for loadEventEnd without blocking the interface or starting extra work on the critical path.
const report = () => {
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  void window.tuberx?.app.startupTiming({ moduleEntry, vueMount, domInteractive: nav?.domInteractive ?? 0, domContentLoaded: nav?.domContentLoadedEventEnd ?? 0, loadEventEnd: nav?.loadEventEnd ?? 0 }).catch(() => {})
}
if (document.readyState === 'complete') setTimeout(report, 0)
else window.addEventListener('load', () => setTimeout(report, 0), { once: true })
