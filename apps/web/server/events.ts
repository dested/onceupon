import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Device, Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { log } from './logger'
import { ApiError } from './app-api-types'
import {
  EVENT_BATCH_MAX,
  type AppEventKind,
  type AnyEventProps,
  type AppEventProps,
  type EventKind,
  type ServerEventKind,
  type ServerEventProps,
} from '../../../packages/shared/src/events'
import type { AppApi } from '../../../packages/shared/src/api'

/**
 * The analytics event store (`event` table): the studio's events arrive through `events.track`
 * (ingestAppEvents), the server writes its own at every touchpoint (recordServerEvent). Types live in
 * packages/shared/src/events.ts; every prop is validated here with a schema that must match its type.
 *
 * No story words, ever: every prop is a count, an id, an enum, a duration or our own short code, and
 * every string is bounded. Unknown keys are stripped (zod objects strip by default), so nothing rides
 * along beside the typed fields. Analytics never break a request: recording logs and moves on.
 */

/** Every event's props are one flat object of primitives (what the JSON column stores). */
export type FlatProps = Record<string, string | number | boolean | null>

// ---------------------------------------------------------------- bounded building blocks

/** A non-negative number up to `max`, rounded (app clocks send fractional ms). */
const count = (max: number): z.ZodType<number, z.ZodTypeDef, unknown> =>
  z.number().finite().min(0).max(max).transform((n) => Math.round(n))
/** A short code (our own error codes, ApiErrorCode, 'slow' | 'network'): ≤ 40 chars of a safe alphabet. */
const code = z.string().max(40).regex(/^[A-Za-z0-9_.:-]*$/)
/** A short free-form string we build ourselves (a version, a build id): cut to `max`, never rejected. */
const cut = (max: number): z.ZodType<string, z.ZodTypeDef, unknown> => z.string().transform((s) => s.slice(0, max))

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const earsVendor = z.enum(['deepgram', 'openai', 'apple', 'browser'])
const endReason = z.enum(['the-end', 'sleepy', 'silence'])
const empty: z.ZodType<Record<string, never>, z.ZodTypeDef, unknown> = z.object({})

// ---------------------------------------------------------------- app events (the studio sends these)

export const APP_EVENT_PROPS: { [K in AppEventKind]: z.ZodType<AppEventProps[K], z.ZodTypeDef, unknown> } = {
  app_open: z.object({
    cold: z.boolean(),
    firstLaunch: z.boolean(),
    shell: cut(40).nullable(),
    build: cut(64),
    online: z.boolean(),
  }),
  app_foreground: empty,
  app_background: z.object({ foregroundMs: count(30 * DAY) }),
  screen: z.object({ name: z.enum(['story', 'shelf', 'replay', 'intro', 'parent', 'paywall', 'share', 'settings']) }),
  intro_page: z.object({ page: count(100) }),
  intro_end: z.object({ finished: z.boolean(), pagesSeen: count(100) }),
  consent_card: z.object({ action: z.enum(['shown', 'accepted', 'declined']) }),
  gate: z.object({
    action: z.enum(['shown', 'passed', 'failed', 'closed']),
    purpose: z.enum(['mic', 'purchase', 'link', 'parent', 'other']),
  }),
  mic_permission: z.object({ result: z.enum(['granted', 'denied', 'error']) }),
  mic: z.object({ action: z.enum(['open', 'pause']) }),
  ears: z.object({ vendor: earsVendor, action: z.enum(['ready', 'error']), code: code.nullable() }),
  story_new: empty,
  page_turn: z.object({ page: count(10_000) }),
  typed: z.object({ action: z.enum(['open', 'send']), words: count(10_000) }),
  draw_error: z.object({ code, afterMs: count(10 * MINUTE) }),
  paywall: z.object({ action: z.enum(['shown', 'closed']), reason: z.enum(['sleepy', 'parent', 'rebuy']) }),
  purchase: z.object({
    action: z.enum(['start', 'success', 'cancel', 'fail']),
    packId: code,
    code: code.nullable(),
  }),
  restore: z.object({ result: z.enum(['ok', 'none', 'fail']), credited: count(10_000) }),
  gift_redeem: z.object({ result: z.enum(['ok', 'fail']), code: code.nullable() }),
  shelf: z.object({ stories: count(1_000_000) }),
  replay_open: empty,
  story_delete: empty,
  share: z.object({ action: z.enum(['card', 'link', 'sheet', 'unpublish']), withVoice: z.boolean() }),
  offline: z.object({ online: z.boolean() }),
  js_error: z.object({
    kind: z.enum(['error', 'rejection']),
    message: cut(200),
    source: cut(200).nullable(),
    line: count(10_000_000).nullable(),
  }),
}

// ---------------------------------------------------------------- server events (written here)

export const SERVER_EVENT_PROPS: { [K in ServerEventKind]: z.ZodType<ServerEventProps[K], z.ZodTypeDef, unknown> } = {
  device_new: z.object({ platform: cut(16), appVersion: cut(64).nullable(), storefront: cut(16).nullable() }),
  consent: z.object({ aiConsent: z.boolean().nullable(), shareVoice: z.boolean().nullable() }),
  story_start: z.object({ ears: earsVendor, model: cut(64), remainingSec: count(10_000_000) }),
  story_end: z.object({
    reason: endReason.nullable(),
    chargedSec: count(10_000_000),
    listenedMs: count(10_000_000_000),
    typedSec: count(10_000_000),
    calls: count(100_000),
  }),
  draw: z.object({
    callId: cut(64),
    outcome: z.enum(['drew', 'pass', 'skip', 'error']),
    lines: count(100_000),
    error: cut(40).nullable(),
    firstTokenMs: count(10 * MINUTE).nullable(),
    totalMs: count(60 * MINUTE),
    costMicros: count(1_000_000_000),
    model: cut(64),
    restart: z.boolean(),
  }),
  typed_charged: z.object({ chargedSec: count(100_000) }),
  exhausted: z.object({ remainingSec: count(10_000_000) }),
  refused: z.object({ code, where: z.enum(['draw', 'session', 'typed', 'ears']) }),
  grant: z.object({ kind: code, seconds: count(10_000_000) }),
  purchase_credited: z.object({
    channel: code,
    packId: code,
    grossCents: count(100_000_000),
    environment: cut(16).nullable(),
  }),
  gift_redeemed: z.object({ packId: code, seconds: count(10_000_000) }),
  share_created: z.object({ shareId: cut(64), hasVoice: z.boolean() }),
  share_unpublished: z.object({ shareId: cut(64) }),
  attribution: z.object({
    status: z.enum(['attributed', 'organic', 'error']),
    campaignId: z.number().int().nullable(),
    adGroupId: z.number().int().nullable(),
    keywordId: z.number().int().nullable(),
    conversionType: cut(40).nullable(),
  }),
}

/** Every kind's props schema in one map (the admin reads stored props back through it). */
export const EVENT_PROPS: { [K in EventKind]: z.ZodType<AnyEventProps[K], z.ZodTypeDef, unknown> } = {
  ...APP_EVENT_PROPS,
  ...SERVER_EVENT_PROPS,
}

const hasKey = <T extends object>(map: T, key: string): key is Extract<keyof T, string> =>
  Object.prototype.hasOwnProperty.call(map, key)

/** Validate one app event's props by kind: null for an unknown kind or props that don't fit. */
export function parseAppProps(kind: string, props: unknown): FlatProps | null {
  if (!hasKey(APP_EVENT_PROPS, kind)) return null
  const schema: z.ZodType<FlatProps, z.ZodTypeDef, unknown> = APP_EVENT_PROPS[kind]
  const parsed = schema.safeParse(props)
  return parsed.success ? parsed.data : null
}

const errText = (e: unknown): string => (e instanceof Error ? e.message.trim().split('\n').pop() || e.name : String(e))

// ---------------------------------------------------------------- server events

export interface ServerEventOpts {
  sessionId?: string | null
  /** Idempotency key; default `${kind}:<uuid>`. Use `<kind>:<row id>` when a row id exists (the backfill does too). */
  uid?: string
  at?: Date
}

/**
 * The row for one server event, or null when its props don't validate (logged: that is our bug, and
 * analytics never break a request). Exposed for writers that must insert inside their own transaction.
 */
export function serverEventRow<K extends ServerEventKind>(
  deviceId: string,
  kind: K,
  props: ServerEventProps[K],
  opts: ServerEventOpts = {}
): Prisma.EventCreateManyInput | null {
  const schema: z.ZodType<FlatProps, z.ZodTypeDef, unknown> = SERVER_EVENT_PROPS[kind]
  const parsed = schema.safeParse(props)
  if (!parsed.success) {
    log.error(`[events] ${kind} props invalid: ${parsed.error.issues[0]?.path.join('.') ?? '?'} ${parsed.error.issues[0]?.message ?? ''}`)
    return null
  }
  return {
    uid: opts.uid ?? `${kind}:${randomUUID()}`,
    deviceId,
    source: 'server',
    kind,
    sessionId: opts.sessionId ?? null,
    at: opts.at ?? new Date(),
    // Explicit, never the column default: CURRENT_TIMESTAMP follows the DB session's time zone.
    receivedAt: new Date(),
    props: parsed.data,
  }
}

/**
 * Record one server event after the real write succeeded. Validates, inserts (a repeated uid is a
 * no-op), never throws.
 */
export async function recordServerEvent<K extends ServerEventKind>(
  deviceId: string,
  kind: K,
  props: ServerEventProps[K],
  opts: ServerEventOpts = {}
): Promise<void> {
  try {
    const row = serverEventRow(deviceId, kind, props, opts)
    if (!row) return
    await prisma.event.createMany({ data: [row], skipDuplicates: true })
  } catch (e) {
    log.error(`[events] record ${kind} failed: ${errText(e)}`)
  }
}

/**
 * Insert one server event inside a caller's transaction without risking it: a savepoint around the
 * insert, so a failed insert rolls back to it instead of aborting the caller's transaction.
 */
export async function recordServerEventInTx<K extends ServerEventKind>(
  tx: Prisma.TransactionClient,
  deviceId: string,
  kind: K,
  props: ServerEventProps[K],
  opts: ServerEventOpts = {}
): Promise<void> {
  const row = serverEventRow(deviceId, kind, props, opts)
  if (!row) return
  await tx.$executeRaw`SAVEPOINT server_event`
  try {
    await tx.event.createMany({ data: [row], skipDuplicates: true })
    await tx.$executeRaw`RELEASE SAVEPOINT server_event`
  } catch (e) {
    log.error(`[events] record ${kind} in tx failed: ${errText(e)}`)
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT server_event`
  }
}

// ---------------------------------------------------------------- app events (events.track)

/** App clocks are clamped: more than this far ahead, or `MAX_BEHIND_MS` behind, uses the receive time. */
export const MAX_AHEAD_MS = 60_000
export const MAX_BEHIND_MS = 60 * DAY

/** The envelope around each event; props are validated per kind afterwards (parseAppProps). */
const envelopeSchema = z.object({
  // The app's own uuid, stored as the row's uid. No colon: it can never collide with a server uid
  // (`<kind>:<row id>`), so an app can't pre-empt a server event.
  uid: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  seq: z.number().int().min(0).max(2_147_483_647),
  at: z.number().finite(),
  appSession: z.string().min(1).max(64),
  sessionId: z.string().min(1).max(64).nullable(),
  kind: z.string().min(1).max(40),
  props: z.unknown(),
})

/**
 * The batch's outer shape only (`AppApi['events.track']['input']` on the wire). Each event stays
 * `unknown` here so one bad event is dropped on its own instead of failing the batch: ingestAppEvents
 * validates them one by one. Over EVENT_BATCH_MAX is a bad_request.
 */
export const trackInput = z.object({
  appVersion: z.string().max(64).nullable(),
  events: z.array(z.unknown()).max(EVENT_BATCH_MAX),
})
export type TrackInput = z.infer<typeof trackInput>

/** Clamp an app timestamp (epoch ms) to something believable, else the receive time. */
export function clampAt(at: number, receivedAt: Date): Date {
  const now = receivedAt.getTime()
  if (at > now + MAX_AHEAD_MS || at < now - MAX_BEHIND_MS) return receivedAt
  return new Date(at)
}

/**
 * Store a batch of app events. Every envelope is validated on its own: a bad one (unknown kind, props
 * that don't fit their type) is dropped and counted, never the batch. Retries are free: rows dedupe on
 * the app's own uid. Bumps the device's lastSeenAt. A blocked device's events are still taken.
 */
export async function ingestAppEvents(
  device: Device,
  input: TrackInput
): Promise<AppApi['events.track']['output']> {
  if (input.events.length > EVENT_BATCH_MAX) {
    throw new ApiError(400, 'bad_request', `at most ${EVENT_BATCH_MAX} events per batch`)
  }
  const receivedAt = new Date()
  const appVersion = input.appVersion ? input.appVersion.slice(0, 64) : null
  const rows: Prisma.EventCreateManyInput[] = []
  let dropped = 0
  for (const raw of input.events) {
    const env = envelopeSchema.safeParse(raw)
    const props = env.success ? parseAppProps(env.data.kind, env.data.props) : null
    if (!env.success || !props) {
      dropped++
      continue
    }
    rows.push({
      uid: env.data.uid,
      deviceId: device.id,
      source: 'app',
      kind: env.data.kind,
      appSession: env.data.appSession,
      sessionId: env.data.sessionId,
      seq: env.data.seq,
      at: clampAt(env.data.at, receivedAt),
      receivedAt,
      appVersion,
      props,
    })
  }
  if (dropped > 0) log.warn(`[events] device ${device.code}: dropped ${dropped} of ${input.events.length} app events`)
  if (rows.length > 0) await prisma.event.createMany({ data: rows, skipDuplicates: true })
  await prisma.device.update({ where: { id: device.id }, data: { lastSeenAt: receivedAt } })
  return { ok: true, accepted: rows.length }
}
