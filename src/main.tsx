import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { KioskApp } from './KioskApp'
import { PhraseDock } from './PhraseDock'
import './index.css'

const kiosk = window.location.pathname === '/kiosk' || window.location.pathname.startsWith('/kiosk/')
if (kiosk) document.documentElement.dataset.kiosk = '1'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {kiosk ? <KioskApp /> : (
      <>
        <App />
        <PhraseDock />
      </>
    )}
  </React.StrictMode>,
)
