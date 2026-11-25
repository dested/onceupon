import { z } from 'zod'
import { bridgeCall, installBridge, onBridgeEvent } from '~/backend/bridge'
import { HOSTED, NATIVE } from '~/backend/config'
import {
  initDevice,
  onDeviceReady,
  retryDeviceNow,
  sendAttributionOnce,
  shellVersion,
} from '~/backend/device'
import {
  installTracking,
  safeErrorMessage,
  STUDIO_BUILD,
  track,
  type EventTracker,
} from '~/backend/track'
import { loadConsent } from '~/backend/consent'
import { getKv, initStorage, setKv } from '~/story/storage'
import { appStore } from '~/story/store'
import { setAwake } from '~/backend/awake'

const netSchema = z.object({ online: z.boolean() })

/**
 * Runs before the first render: bridge and storage cache (local, fast). The device account (hosted
 * only) is network, so it starts here but is not awaited: the first paint and the shell's `ready`
 * never wait on the server. Calls that need the token wait for it inside api().
 */
export async function boot(opts: { app: boolean }): Promise<void> {
  installBridge()
  await initStorage()
  // kv lives in the storage backend, so registration starts once it is picked. The share player (and
  // the admin's replay) is not the app: it registers no device and sends no events.
  if (HOSTED && opts.app) {
    const tracker = installTracking()
    void loadConsent()
    void appOpen()
    void initDevice()
    trackLifecycle(tracker)
  }

  window.addEventListener('online', () => {
    appStore.set({ online: true })
    retryDeviceNow()
  })
  window.addEventListener('offline', () => appStore.set({ online: false }))
  onBridgeEvent('net', (d) => {
    const parsed = netSchema.safeParse(d)
    if (!parsed.success) return
    appStore.set({ online: parsed.data.online })
    if (parsed.data.online) retryDeviceNow()
  })
  onBridgeEvent('foreground', () => retryDeviceNow())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') retryDeviceNow()
  })
  // Keep the screen on while the mic is open or a replay is playing (a child watching should not see
  // the iPad dim). One place, driven by state, so every path that stops listening also releases it.
  let awake = false
  appStore.subscribe(() => {
    const s = appStore.get()
    const want = s.listening || s.micStarting || (s.screen === 'replay' && s.replayPlaying)
    if (want !== awake) {
      awake = want
      setAwake(want)
    }
  })

  // StoryScreen already pauses on visibilitychange; trackLifecycle() records the background.

  if (NATIVE) {
    requestAnimationFrame(() => {
      void bridgeCall('ready', {})
    })
  }
}

/** The cold `app_open`. First launch = no device token yet and never launched before. */
async function appOpen(): Promise<void> {
  const [token, launched, shell] = await Promise.all([
    getKv('deviceToken'),
    getKv('launchedAt'),
    shellVersion(),
  ])
  const firstLaunch = token === null && launched === null
  if (launched === null) void setKv('launchedAt', String(Date.now()))
  track('app_open', {
    cold: true,
    firstLaunch,
    shell,
    build: STUDIO_BUILD,
    online: appStore.get().online,
  })
}

/** At most this many `js_error`s per launch, so an error in a frame loop can't flood the queue. */
const JS_ERRORS_PER_LAUNCH = 20

/**
 * App events for the launch lifecycle: foreground/background (bridge events, visibilitychange and
 * pagehide all land here; the tracker makes them idempotent), a warm `app_open` after 30 min away,
 * offline/online as the app shows it, uncaught errors, and the flush + Apple Ads attribution once
 * the device is registered.
 */
function trackLifecycle(tracker: EventTracker): void {
  const toBackground = (): void => {
    const foregroundMs = tracker.background()
    if (foregroundMs !== null) track('app_background', { foregroundMs })
    tracker.flushOnExit()
  }
  const toForeground = (): void => {
    const back = tracker.resume()
    if (back === null) return
    if (back.warm) void appOpenWarm()
    else track('app_foreground', {})
    void tracker.flush({ now: true })
  }
  const appOpenWarm = async (): Promise<void> => {
    const shell = await shellVersion()
    track('app_open', {
      cold: false,
      firstLaunch: false,
      shell,
      build: STUDIO_BUILD,
      online: appStore.get().online,
    })
  }
  onBridgeEvent('background', toBackground)
  onBridgeEvent('foreground', toForeground)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') toBackground()
    else toForeground()
  })
  window.addEventListener('pagehide', toBackground)

  let online = appStore.get().online
  appStore.subscribe(() => {
    const now = appStore.get().online
    if (now === online) return
    online = now
    track('offline', { online: now })
    if (now) void tracker.flush({ now: true })
  })

  let errors = 0
  const source = (url: string): string | null => (url ? (url.split(/[?#]/, 1)[0] ?? null) : null)
  window.addEventListener('error', (ev) => {
    if (++errors > JS_ERRORS_PER_LAUNCH) return
    const message = ev.error instanceof Error ? safeErrorMessage(ev.error) : 'Script error'
    track('js_error', {
      kind: 'error',
      message,
      source: source(ev.filename),
      line: ev.lineno || null,
    })
  })
  window.addEventListener('unhandledrejection', (ev) => {
    if (++errors > JS_ERRORS_PER_LAUNCH) return
    track('js_error', {
      kind: 'rejection',
      message: safeErrorMessage(ev.reason),
      source: null,
      line: null,
    })
  })

  onDeviceReady(() => {
    void tracker.flush({ now: true })
    void sendAttributionOnce()
  })
}
