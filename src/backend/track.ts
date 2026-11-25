import { z } from 'zod'
import { EVENT_BATCH_MAX, EVENT_QUEUE_MAX } from '../../packages/shared/src/events'
import type {
  AppEventEnvelope,
  AppEventKind,
  AppEventProps,
} from '../../packages/shared/src/events'
import { api, ApiError } from './api'
import { getDeviceToken, shellVersion } from './device'
import { getKv, setKv } from '~/story/storage'

/**
 * App events for the live admin (packages/shared/src/events.ts → `events.track` → the `event` table).
 * `track(kind, props)` never throws, never blocks and never logs: it stamps the envelope (uid, per-install
 * seq, clock, launch session, story session) and queues it. The queue is persisted (kv, debounced) so a
 * killed app loses nothing, capped at EVENT_QUEUE_MAX (oldest dropped), and flushed every 10 s, at 50
 * queued, on background (keepalive) and once the device token exists. Failures back off 2 s → 5 min with
 * jitter (a 429 waits at least 30 s); a 400 drops the batch, since resending can't fix it.
 *
 * Hosted only: boot calls `installTracking()` only when HOSTED, so in the BYO-key dev app and the lab `track()` is a no-op
 * there. No story words, ever: props are counts, ids, enums, durations and our own codes.
 *
 * `EventTracker` holds the rules with every effect injected (clock, timers, kv, transport) for the tests;
 * the module functions below wire one instance to the real world.
 */

export const FLUSH_EVERY_MS = 10_000
export const FLUSH_AT = 50
export const BACKOFF_MIN_MS = 2_000
export const BACKOFF_MAX_MS = 5 * 60_000
export const RATE_LIMITED_MIN_MS = 30_000
export const PERSIST_DEBOUNCE_MS = 1_000
/** Browsers cap keepalive bodies at 64 KiB in flight; stay well under it. */
export const KEEPALIVE_MAX_BYTES = 48_000
/** Back after this long in the background = a new launch session (and a warm `app_open`). */
export const AWAY_NEW_SESSION_MS = 30 * 60_000

export type SendOutcome = { ok: true } | { ok: false; status: number }

export interface TrackerDeps {
  /** POST one batch to `events.track`. Never rejects: a network failure is `{ ok: false, status: 0 }`. */
  send(events: AppEventEnvelope[], keepalive: boolean): Promise<SendOutcome>
  /** The device token exists (events wait in the queue until it does). */
  canSend(): boolean
  load(): Promise<string | null>
  save(json: string): Promise<void>
  now(): number
  /** Run `fn` after `ms`; returns a cancel function. */
  later(fn: () => void, ms: number): () => void
  random(): number
  uuid(): string
}

export interface TrackOpts {
  /** The StorySession this event belongs to; omitted = the current one (meter), null = none. */
  sessionId?: string | null
}

// Every app kind, checked against events.ts at compile time (a new kind must be added here).
const APP_KINDS: { [K in AppEventKind]: true } = {
  app_open: true,
  app_foreground: true,
  app_background: true,
  screen: true,
  intro_page: true,
  intro_end: true,
  consent_card: true,
  gate: true,
  mic_permission: true,
  mic: true,
  ears: true,
  story_new: true,
  page_turn: true,
  typed: true,
  draw_error: true,
  paywall: true,
  purchase: true,
  restore: true,
  gift_redeem: true,
  shelf: true,
  replay_open: true,
  story_delete: true,
  share: true,
  offline: true,
  js_error: true,
}

function isAppKind(k: string): k is AppEventKind {
  return Object.hasOwn(APP_KINDS, k)
}

const envelopeShape = z.object({
  uid: z.string().min(1),
  seq: z.number().int(),
  at: z.number(),
  appSession: z.string().min(1),
  sessionId: z.string().nullable(),
  kind: z.string().refine(isAppKind),
  props: z.record(z.string(), z.unknown()),
})

/**
 * The one guard for queued events, at both boundaries: what track() builds (the generic signature
 * already ties `props` to `kind`; TS can't carry that correlation into the union) and what comes back
 * from kv. Props are validated per kind by the server, which rejects the batch (400 → dropped).
 */
export function isEnvelope(v: unknown): v is AppEventEnvelope {
  return envelopeShape.safeParse(v).success
}

const persistedSchema = z.object({
  seq: z.number().int().nonnegative(),
  queue: z.array(z.unknown()),
})

const QUEUE_KEY = 'events.queue'

/** The server's bound on a `code` prop (server/events.ts): ≤ 40 chars of this alphabet, or the event is dropped. */
const CODE_MAX = 40
const CODE_UNSAFE = /[^A-Za-z0-9_.:-]+/g

/** A short code the server will always take: unsafe characters become '-', cut to 40, never empty. */
export function eventCode(raw: string): string {
  return raw.replace(CODE_UNSAFE, '-').slice(0, CODE_MAX) || 'unknown'
}

/**
 * Every `code` prop goes through eventCode() here, in one place, so an error code that turns out to be
 * a sentence (a StoreKit or shell message) still arrives instead of failing validation.
 */
function withSafeCode(props: object): object {
  if (!('code' in props) || typeof props.code !== 'string') return props
  return { ...props, code: eventCode(props.code) }
}

export class EventTracker {
  private queue: AppEventEnvelope[] = []
  /** Events tracked before the persisted seq is known; numbered on load. */
  private early: Array<(seq: number) => unknown> = []
  private seq = 0
  private loaded = false
  private inFlight = new Set<string>()
  private flushing = false
  private failures = 0
  private blockedUntil = 0
  private cancelFlushTimer: (() => void) | null = null
  private cancelSaveTimer: (() => void) | null = null
  private storySession: string | null = null
  private _appSession: string
  private foreground = true
  private foregroundAt: number
  private backgroundAt = 0

  constructor(private deps: TrackerDeps) {
    this._appSession = deps.uuid()
    this.foregroundAt = deps.now()
  }

  get appSession(): string {
    return this._appSession
  }
  get size(): number {
    return this.queue.length + this.early.length
  }
  /** For tests and the debug report: what's waiting. */
  pending(): readonly AppEventEnvelope[] {
    return this.queue
  }

  /** Restore the persisted seq + queue, number anything tracked meanwhile, and start the flush clock. */
  async load(): Promise<void> {
    let raw: string | null = null
    try {
      raw = await this.deps.load()
    } catch {
      raw = null
    }
    if (raw !== null) {
      let parsed: unknown = null
      try {
        parsed = JSON.parse(raw)
      } catch {
        parsed = null
      }
      const state = persistedSchema.safeParse(parsed)
      if (state.success) {
        this.seq = Math.max(this.seq, state.data.seq)
        const known = new Set(this.queue.map((e) => e.uid))
        const restored = state.data.queue.filter(isEnvelope).filter((e) => !known.has(e.uid))
        this.queue = [...restored, ...this.queue]
      }
    }
    this.loaded = true
    for (const make of this.early) this.push(make(++this.seq))
    this.early = []
    this.trim()
    this.scheduleSave()
    this.scheduleFlush(FLUSH_EVERY_MS)
  }

  setStorySession(id: string | null): void {
    this.storySession = id
  }

  /** Clear the story session if it is still `id` (a late stop of an old story leaves a newer one alone). */
  clearStorySession(id: string): void {
    if (this.storySession === id) this.storySession = null
  }

  track<K extends AppEventKind>(kind: K, props: AppEventProps[K], opts?: TrackOpts): void {
    try {
      const base = {
        uid: this.deps.uuid(),
        at: this.deps.now(),
        appSession: this._appSession,
        sessionId: opts?.sessionId === undefined ? this.storySession : opts.sessionId,
        kind,
        props: withSafeCode(props),
      }
      const make = (seq: number): unknown => ({ ...base, seq })
      if (!this.loaded) {
        this.early.push(make)
        return
      }
      this.push(make(++this.seq))
      this.trim()
      this.scheduleSave()
      if (this.queue.length >= FLUSH_AT) this.scheduleFlush(0)
    } catch {
      // tracking never breaks the app
    }
  }

  private push(e: unknown): void {
    if (isEnvelope(e)) this.queue.push(e)
  }

  private trim(): void {
    const over = this.queue.length - EVENT_QUEUE_MAX
    if (over > 0) this.queue.splice(0, over)
  }

  // ------------------------------------------------------------------ lifecycle

  /**
   * The app went to the background (bridge `background`, `visibilitychange` hidden, `pagehide`).
   * Idempotent. Returns how long it was in front, or null if it already was in the background.
   */
  background(): number | null {
    if (!this.foreground) return null
    this.foreground = false
    const now = this.deps.now()
    this.backgroundAt = now
    return now - this.foregroundAt
  }

  /**
   * Back in front. Idempotent. `warm` = it was away long enough that this is a new launch session.
   * Returns null if it already was in front.
   */
  resume(): { warm: boolean } | null {
    if (this.foreground) return null
    this.foreground = true
    const now = this.deps.now()
    this.foregroundAt = now
    const warm = now - this.backgroundAt >= AWAY_NEW_SESSION_MS
    if (warm) this._appSession = this.deps.uuid()
    return { warm }
  }

  // ------------------------------------------------------------------ persistence

  private scheduleSave(): void {
    if (this.cancelSaveTimer) return
    this.cancelSaveTimer = this.deps.later(() => {
      this.cancelSaveTimer = null
      void this.saveNow()
    }, PERSIST_DEBOUNCE_MS)
  }

  async saveNow(): Promise<void> {
    this.cancelSaveTimer?.()
    this.cancelSaveTimer = null
    if (!this.loaded) return
    try {
      await this.deps.save(JSON.stringify({ seq: this.seq, queue: this.queue }))
    } catch {
      // storage full or the shell is gone; the queue lives on in memory
    }
  }

  // ------------------------------------------------------------------ flushing

  private scheduleFlush(ms: number): void {
    this.cancelFlushTimer?.()
    this.cancelFlushTimer = this.deps.later(() => {
      this.cancelFlushTimer = null
      void this.flush()
    }, ms)
  }

  /** Delay before retry number `failures` (1-based): 2 s doubling to 5 min, with ±25% jitter. */
  static backoffMs(failures: number, random: number): number {
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.max(0, failures - 1))
    return Math.round(base * (0.75 + random * 0.5))
  }

  /**
   * Send what's queued, a batch at a time, until the queue is empty or a send fails. Re-arms the clock:
   * every 10 s normally, the backoff after a failure. `now` skips the backoff wait (the device just
   * registered, the network came back).
   */
  async flush(opts?: { now?: boolean }): Promise<void> {
    if (!this.loaded || this.flushing) return
    if (!opts?.now && this.deps.now() < this.blockedUntil) {
      this.scheduleFlush(this.blockedUntil - this.deps.now())
      return
    }
    if (!this.deps.canSend()) {
      this.scheduleFlush(FLUSH_EVERY_MS)
      return
    }
    this.flushing = true
    try {
      while (this.queue.length > 0) {
        const batch = this.queue.slice(0, EVENT_BATCH_MAX)
        const result = await this.sendBatch(batch, false)
        if (!result.ok && result.status !== 400) {
          this.failures++
          const wait = EventTracker.backoffMs(this.failures, this.deps.random())
          const ms = result.status === 429 ? Math.max(RATE_LIMITED_MIN_MS, wait) : wait
          this.blockedUntil = this.deps.now() + ms
          this.scheduleFlush(ms)
          return
        }
        // Sent, or a 400 (the server will never take it): either way it leaves the queue.
        this.failures = 0
        this.blockedUntil = 0
        this.remove(batch)
        this.scheduleSave()
      }
      this.scheduleFlush(FLUSH_EVERY_MS)
    } finally {
      this.flushing = false
    }
  }

  /**
   * The app is going away (background, pagehide): persist now, and fire one keepalive batch of what
   * isn't already in flight, small enough for the browser's keepalive budget. Ignores the backoff:
   * it may be the last chance. A failure leaves the events queued for next time.
   */
  flushOnExit(): void {
    if (!this.loaded) return
    void this.saveNow()
    if (!this.deps.canSend()) return
    const batch: AppEventEnvelope[] = []
    let bytes = 2
    for (const e of this.queue) {
      if (this.inFlight.has(e.uid)) continue
      const size = JSON.stringify(e).length + 1
      if (bytes + size > KEEPALIVE_MAX_BYTES || batch.length >= EVENT_BATCH_MAX) break
      batch.push(e)
      bytes += size
    }
    if (batch.length === 0) return
    void this.sendBatch(batch, true).then((r) => {
      if (r.ok || r.status === 400) {
        this.remove(batch)
        void this.saveNow()
      }
    })
  }

  private async sendBatch(batch: AppEventEnvelope[], keepalive: boolean): Promise<SendOutcome> {
    for (const e of batch) this.inFlight.add(e.uid)
    try {
      return await this.deps.send(batch, keepalive)
    } catch {
      return { ok: false, status: 0 }
    } finally {
      for (const e of batch) this.inFlight.delete(e.uid)
    }
  }

  private remove(batch: AppEventEnvelope[]): void {
    const sent = new Set(batch.map((e) => e.uid))
    this.queue = this.queue.filter((e) => !sent.has(e.uid))
  }
}

// ------------------------------------------------------------------ the app's tracker

let tracker: EventTracker | null = null

/** Queue one app event. A no-op until installTracking() ran (never, outside hosted mode). Never throws. */
export function track<K extends AppEventKind>(
  kind: K,
  props: AppEventProps[K],
  opts?: TrackOpts
): void {
  tracker?.track(kind, props, opts)
}

/** The StorySession that events default to (the meter sets it on start and clears it on stop). */
export function setStorySession(id: string | null): void {
  tracker?.setStorySession(id)
}

export function clearStorySession(id: string): void {
  tracker?.clearStorySession(id)
}

/** The live tracker (boot wires lifecycle to it); null outside hosted mode. */
export function getTracker(): EventTracker | null {
  return tracker
}

/**
 * Hosted mode only (boot calls it once storage is up): one tracker over the real clock, kv and
 * `events.track`, stamped with the shell's version. Loading the persisted queue runs in the
 * background; events tracked meanwhile are numbered when it lands. Idempotent.
 */
export function installTracking(): EventTracker {
  if (tracker) return tracker
  const t = new EventTracker({
    send: async (events, keepalive) => {
      try {
        await api('events.track', { appVersion: await shellVersion(), events }, { keepalive })
        return { ok: true }
      } catch (e) {
        return { ok: false, status: e instanceof ApiError ? e.status : 0 }
      }
    },
    canSend: () => getDeviceToken() !== null,
    load: () => getKv(QUEUE_KEY),
    save: (json) => setKv(QUEUE_KEY, json),
    now: () => Date.now(),
    later: (fn, ms) => {
      const id = window.setTimeout(fn, ms)
      return () => window.clearTimeout(id)
    },
    random: () => Math.random(),
    uuid: () => crypto.randomUUID(),
  })
  tracker = t
  void t.load()
  return t
}

// vite.config.ts `define`: the short git sha, else the build time. Absent under `bun test`.
declare const __STUDIO_BUILD__: string | undefined

/** The studio build that's running, for `app_open.build`. */
export const STUDIO_BUILD: string =
  typeof __STUDIO_BUILD__ === 'string' ? __STUDIO_BUILD__ : import.meta.env.DEV ? 'dev' : 'unknown'

/** Errors whose message the JS engine writes (never our code interpolating a model token). */
const ENGINE_ERRORS = new Set([
  'TypeError',
  'ReferenceError',
  'RangeError',
  'URIError',
  'EvalError',
])

/**
 * A `js_error` message that can't carry story words. Our own errors interpolate model tokens and
 * server text (the dialect parsers, providers), so a plain or custom Error reports its name only, an
 * ApiError its status and code. Engine errors keep their first line with anything quoted blanked
 * (engines quote the offending token), parser and validation errors (SyntaxError, ZodError) their
 * name. Capped at 200 chars.
 */
export function safeErrorMessage(e: unknown): string {
  if (e instanceof ApiError) return `ApiError ${e.status} ${e.code}`
  if (e instanceof DOMException) return e.name
  if (e instanceof Error) {
    if (!ENGINE_ERRORS.has(e.name)) return e.name.slice(0, 200)
    return `${e.name}: ${redactQuoted(e.message)}`.slice(0, 200)
  }
  return typeof e
}

function redactQuoted(m: string): string {
  const first = m.split('\n', 1)[0] ?? ''
  return first
    .replace(/(\p{L})'(\p{L})/gu, '$1ʼ$2')
    .replace(/"[^"]*"|'[^']*'|`[^`]*`|“[^”]*”|‘[^’]*’/g, '…')
    .replace(/["'`“”‘’].*$/, '…')
}
