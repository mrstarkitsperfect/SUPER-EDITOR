import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import App from './App.tsx'

// Only things meant to be dragged (media, styles, sounds) can be dragged; images, links and highlighted text can't.
window.addEventListener('dragstart', (e) => {
  const el = e.target as HTMLElement | null
  if (!el || !(el instanceof Element) || !el.closest('[draggable="true"]')) e.preventDefault()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
