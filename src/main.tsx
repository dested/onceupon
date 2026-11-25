import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app'
import { boot } from './boot'
import { parsePlayerParam, SharePlayer } from './ui/SharePlayer'
import { installViewport } from './ui/viewport'

installViewport()
const root = document.getElementById('app')
if (!root) throw new Error('#app missing')
// `?player=<shareId>` turns the same single-file build into the public story player (share pages);
// `?player=admin:<sessionId>` is the admin's replay of one story. Neither is the app: no device, no events.
const playerParam = new URLSearchParams(location.search).get('player')
const player = playerParam ? parsePlayerParam(playerParam) : null
void boot({ app: player === null }).then(() => {
  createRoot(root).render(
    <StrictMode>{player ? <SharePlayer source={player} /> : <App />}</StrictMode>
  )
})
