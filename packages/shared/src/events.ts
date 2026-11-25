/**
 * Analytics events: what happens in the app (sent by the studio through `events.track`) and on the
 * server (written by server/events.ts). One row each in the `event` table, read by the admin's Live
 * feed, device timelines and funnels.
 *
 * The rule that never bends: **no story words.** No prop carries what a child said or typed, a name,
 * a title, or a model line. Counts, ids, enums, durations and our own error codes only. A `js_error`
 * message is capped and may never be built from story text. The server validates every prop with zod
 * (server/events.ts) against these types and drops unknown kinds.
 *
 * Keep this file dependency-free.
 */
import type { EarsVendor, EndReason } from './api'

// ---------------------------------------------------------------- app events (the studio sends these)

export type ScreenName = 'story' | 'shelf' | 'replay' | 'intro' | 'parent' | 'paywall' | 'share' | 'settings'
export type GatePurpose = 'mic' | 'purchase' | 'link' | 'parent' | 'other'

export interface AppEventProps {
  /** Every launch (cold) and every return after 30 min in the background (warm). */
  app_open: {
    cold: boolean
    /** The first launch on this install. */
    firstLaunch: boolean
    /** Native app version from the shell (e.g. "1.0.0 (5)"), null on the web. */
    shell: string | null
    /** The studio build that's running (vite build id / git sha). */
    build: string
    online: boolean
  }
  app_foreground: Record<string, never>
  app_background: { foregroundMs: number }
  screen: { name: ScreenName }
  intro_page: { page: number }
  intro_end: { finished: boolean; pagesSeen: number }
  /** The grown-up "send story words to Claude" card. */
  consent_card: { action: 'shown' | 'accepted' | 'declined' }
  /** The grown-up gate (spoken-number sum). */
  gate: { action: 'shown' | 'passed' | 'failed' | 'closed'; purpose: GatePurpose }
  mic_permission: { result: 'granted' | 'denied' | 'error' }
  /** The child tapped the mic. */
  mic: { action: 'open' | 'pause' }
  /** On-device or cloud ears came up, or failed. `code` is our own short error code. */
  ears: { vendor: EarsVendor; action: 'ready' | 'error'; code: string | null }
  story_new: Record<string, never>
  page_turn: { page: number }
  /** The typing tray: opened, or a message sent (word count only, never the words). */
  typed: { action: 'open' | 'send'; words: number }
  /** The studio gave up on a drawing it asked for (what the child saw). `code` is an ApiErrorCode or 'slow' | 'network'. */
  draw_error: { code: string; afterMs: number }
  paywall: { action: 'shown' | 'closed'; reason: 'sleepy' | 'parent' | 'rebuy' }
  purchase: { action: 'start' | 'success' | 'cancel' | 'fail'; packId: string; code: string | null }
  restore: { result: 'ok' | 'none' | 'fail'; credited: number }
  gift_redeem: { result: 'ok' | 'fail'; code: string | null }
  shelf: { stories: number }
  replay_open: Record<string, never>
  story_delete: Record<string, never>
  share: { action: 'card' | 'link' | 'sheet' | 'unpublish'; withVoice: boolean }
  offline: { online: boolean }
  /** An uncaught error or rejection. `message` ≤ 200 chars, never built from story text. */
  js_error: { kind: 'error' | 'rejection'; message: string; source: string | null; line: number | null }
}

export type AppEventKind = keyof AppEventProps

/** One app event as the studio queues and sends it. */
export type AppEventEnvelope = {
  [K in AppEventKind]: {
    /** uuid made by the app; the server dedupes on it, so a retried batch never double counts. */
    uid: string
    /** Per-install counter. */
    seq: number
    /** Epoch ms on the app's clock. */
    at: number
    /** The app's launch session id (new at launch or after 30 min in the background). */
    appSession: string
    /** The StorySession id when the event happens inside a story. */
    sessionId: string | null
    kind: K
    props: AppEventProps[K]
  }
}[AppEventKind]

/** Batch limits the server enforces (the studio keeps under them). */
export const EVENT_BATCH_MAX = 200
export const EVENT_QUEUE_MAX = 2000

// ---------------------------------------------------------------- server events (server/events.ts writes these)

export interface ServerEventProps {
  device_new: { platform: string; appVersion: string | null; storefront: string | null }
  consent: { aiConsent: boolean | null; shareVoice: boolean | null }
  story_start: { ears: EarsVendor; model: string; remainingSec: number }
  story_end: { reason: EndReason | null; chargedSec: number; listenedMs: number; typedSec: number; calls: number }
  /** One relayed drawing call (mirrors its CallLog row; `callId` opens the picture and any refused words). */
  draw: {
    callId: string
    outcome: 'drew' | 'pass' | 'skip' | 'error'
    lines: number
    error: string | null
    firstTokenMs: number | null
    totalMs: number
    costMicros: number
    model: string
    restart: boolean
  }
  /** A typed message was charged (the words are never stored). */
  typed_charged: { chargedSec: number }
  /** The balance ran out mid-story. */
  exhausted: { remainingSec: number }
  /** The server said no: relay paused, a cap, no consent, out of minutes, blocked. */
  refused: { code: string; where: 'draw' | 'session' | 'typed' | 'ears' }
  grant: { kind: string; seconds: number }
  /** A pack was credited (IAP verified, Stripe paid). `environment` Sandbox = TestFlight / App Review, not money. */
  purchase_credited: { channel: string; packId: string; grossCents: number; environment: string | null }
  gift_redeemed: { packId: string; seconds: number }
  share_created: { shareId: string; hasVoice: boolean }
  share_unpublished: { shareId: string }
  /** Apple Ads attribution answered: attributed (with ids), organic (404), or error. */
  attribution: {
    status: 'attributed' | 'organic' | 'error'
    campaignId: number | null
    adGroupId: number | null
    keywordId: number | null
    conversionType: string | null
  }
}

export type ServerEventKind = keyof ServerEventProps
export type EventKind = AppEventKind | ServerEventKind
export type AnyEventProps = AppEventProps & ServerEventProps

// ---------------------------------------------------------------- admin grouping (filter chips, colours)

export type EventGroup = 'session' | 'onboarding' | 'story' | 'money' | 'sharing' | 'errors' | 'acquisition'

export const EVENT_GROUP: { [K in EventKind]: EventGroup } = {
  app_open: 'session',
  app_foreground: 'session',
  app_background: 'session',
  screen: 'session',
  offline: 'session',
  intro_page: 'onboarding',
  intro_end: 'onboarding',
  consent_card: 'onboarding',
  consent: 'onboarding',
  gate: 'onboarding',
  mic_permission: 'onboarding',
  mic: 'story',
  ears: 'story',
  story_new: 'story',
  story_start: 'story',
  story_end: 'story',
  page_turn: 'story',
  typed: 'story',
  typed_charged: 'story',
  draw: 'story',
  paywall: 'money',
  purchase: 'money',
  purchase_credited: 'money',
  restore: 'money',
  gift_redeem: 'money',
  gift_redeemed: 'money',
  grant: 'money',
  exhausted: 'money',
  shelf: 'sharing',
  replay_open: 'sharing',
  story_delete: 'sharing',
  share: 'sharing',
  share_created: 'sharing',
  share_unpublished: 'sharing',
  js_error: 'errors',
  draw_error: 'errors',
  refused: 'errors',
  device_new: 'acquisition',
  attribution: 'acquisition',
}

export const EVENT_GROUPS: readonly EventGroup[] = [
  'session',
  'onboarding',
  'story',
  'money',
  'sharing',
  'errors',
  'acquisition',
]
