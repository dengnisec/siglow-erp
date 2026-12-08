import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(<App />)

requestAnimationFrame(() => {
  document.getElementById('boot-splash')?.classList.add('hidden')
})
