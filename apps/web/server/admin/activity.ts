// The Live feed and device timelines: event rows with their one-line text, read by id cursor.
//
// Ids are the `event` table's autoincrement, so id order is arrival order. Live's first call returns
// the newest rows; later calls pass `after` (the newest id the page holds) and get only what arrived
// since, so the page appends instead of re-fetching. A device timeline reads in `at` order instead
// (backfilled and offline-queued events land late but belong where they happened) and pages
// backwards with an (at, id) keyset `cursor`.
// BigInt ids leave as numbers (they stay far below 2^53) and dates as ISO strings (no transformer).

import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { EVENT_GROUP, EVENT_GROUPS, type EventGroup } from '../../../../packages/shared/src/events'
import { describeEvent, isEventKind } from './describe'

// ---------------------------------------------------------------- inputs

export const eventGroupSchema = z.custom<EventGroup>(
  (v) => typeof v === 'string' && EVENT_GROUPS.some((g) => g === v),
  'unknown event group'
)

export const PLATFORMS = ['ios', 'android', 'web'] as const
export const platformSchema = z.enum(PLATFORMS)

const idCursor = z.number().int().nonnegative()

export const liveInput = z.object({
  /** Only events that arrived after this id (the newest the page has). Omit for the newest rows. */
  after: idCursor.optional(),
  limit: z.number().int().min(1).max(500).default(200),
  groups: z.array(eventGroupSchema).max(EVENT_GROUPS.length).optional(),
  /** Device code, exact or a prefix (case-insensitive). */
  deviceCode: z.string().trim().max(16).optional(),
  platform: platformSchema.optional(),
})
export type LiveInput = z.infer<typeof liveInput>

export const TIMELINE_PAGE = 200

export const timelineInput = z.object({
  deviceId: z.string().min(1).max(64),
  /** Only events before this (at, id) point (the previous page's `next`). Omit for the newest page. */
  cursor: z.object({ atMs: z.number().int().nonnegative(), id: idCursor }).nullish(),
  groups: z.array(eventGroupSchema).max(EVENT_GROUPS.length).optional(),
})
export type TimelineInput = z.infer<typeof timelineInput>

// ---------------------------------------------------------------- rows

const dbRow = z.object({
  id: z.bigint(),
  at: z.date(),
  received_at: z.date(),
  kind: z.string(),
  source: z.string(),
  device_id: z.string(),
  device_code: z.string(),
  platform: z.string(),
  session_id: z.string().nullable(),
  app_version: z.string().nullable(),
  props: z.unknown(),
  /** A `draw` skip: did its CallLog row still exist, and its masked words. */
  is_skip: z.boolean(),
  call_found: z.boolean(),
  skip_words: z.string().nullable(),
})

export interface EventRow {
  id: number
  at: string
  receivedAt: string
  kind: string
  group: EventGroup | null
  source: string
  device: { id: string; code: string; platform: string }
  sessionId: string | null
  appVersion: string | null
  props: unknown
  text: string
}

function toRow(r: z.infer<typeof dbRow>): EventRow {
  return {
    id: Number(r.id),
    at: r.at.toISOString(),
    receivedAt: r.received_at.toISOString(),
    kind: r.kind,
    group: isEventKind(r.kind) ? EVENT_GROUP[r.kind] : null,
    source: r.source,
    device: { id: r.device_id, code: r.device_code, platform: r.platform },
    sessionId: r.session_id,
    appVersion: r.app_version,
    props: r.props,
    // A skip whose CallLog row is gone (retention) reads as expired words, like a nulled one.
    text: describeEvent(r.kind, r.props, r.is_skip ? { skipWords: r.call_found ? r.skip_words : null } : {}),
  }
}

function kindsFor(groups: readonly EventGroup[]): string[] {
  const want = new Set(groups)
  return Object.entries(EVENT_GROUP)
    .filter(([, g]) => want.has(g))
    .map(([k]) => k)
}

/** Event rows with their device and (for `draw` skips) the CallLog's masked words. */
async function eventRows(where: Prisma.Sql[], order: 'id' | 'at', limit: number): Promise<EventRow[]> {
  const orderBy = order === 'id' ? Prisma.sql`e.id DESC` : Prisma.sql`e.at DESC, e.id DESC`
  const raw = await prisma.$queryRaw<unknown[]>`
    SELECT e.id, e.at, e.received_at, e.kind, e.source, e.device_id, d.code AS device_code, d.platform,
      e.session_id, e.app_version, e.props,
      COALESCE(e.kind = 'draw' AND e.props->>'outcome' = 'skip', false) AS is_skip,
      (c.id IS NOT NULL) AS call_found, c.skip_words
    FROM event e
    JOIN device d ON d.id = e.device_id
    LEFT JOIN call_log c
      ON e.kind = 'draw' AND e.props->>'outcome' = 'skip' AND c.id = e.props->>'callId'
    WHERE ${where.length ? Prisma.join(where, ' AND ') : Prisma.sql`true`}
    ORDER BY ${orderBy}
    LIMIT ${limit}`
  return z.array(dbRow).parse(raw).map(toRow)
}

function groupFilter(groups: readonly EventGroup[] | undefined): Prisma.Sql | null {
  if (!groups || groups.length === 0 || groups.length === EVENT_GROUPS.length) return null
  return Prisma.sql`e.kind IN (${Prisma.join(kindsFor(groups))})`
}

// ---------------------------------------------------------------- live

const ACTIVE_EVENT_MS = 2 * 60_000
const ACTIVE_BEAT_MS = 30_000

const minuteRow = z.object({ minute: z.date(), n: z.number().int() })
const activeRow = z.object({ id: z.string(), code: z.string(), platform: z.string() })
const stripRow = z.object({ last5: z.number().int(), lastHour: z.number().int(), newest: z.date().nullable() })

export interface LiveStrip {
  /** Devices with an event in the last 2 min or an open story beat in the last 30 s (up to 24 shown). */
  activeNow: number
  active: { id: string; code: string; platform: string }[]
  eventsLast5Min: number
  eventsLastHour: number
  newestReceivedAt: string | null
  /** 60 one-minute buckets by arrival, oldest first, zero-filled. */
  perMinute: { minute: string; n: number }[]
}

/**
 * The strip above the feed. Always unfiltered: it answers "is anyone here right now". Arrival
 * windows also bound `at` (indexed) so the scan stays small; an offline batch that arrives with old
 * `at` times shows in the feed but not in the per-minute bars.
 */
export async function liveStrip(now: Date = new Date()): Promise<LiveStrip> {
  const hourAgo = new Date(now.getTime() - 60 * 60_000)
  const scanFrom = new Date(now.getTime() - 61 * 60_000)
  const fiveAgo = new Date(now.getTime() - 5 * 60_000)
  const [activeRaw, countsRaw, minutesRaw] = await Promise.all([
    prisma.$queryRaw<unknown[]>`
      SELECT d.id, d.code, d.platform FROM device d
      WHERE d.id IN (
        SELECT e.device_id FROM event e WHERE e.at > ${new Date(now.getTime() - ACTIVE_EVENT_MS)}
        UNION
        SELECT s.device_id FROM story_session s
          WHERE s.status = 'open' AND s.last_beat_at > ${new Date(now.getTime() - ACTIVE_BEAT_MS)}
      )
      ORDER BY d.code`,
    prisma.$queryRaw<unknown[]>`
      SELECT
        (count(*) FILTER (WHERE e.received_at > ${fiveAgo}))::int AS "last5",
        (count(*) FILTER (WHERE e.received_at > ${hourAgo}))::int AS "lastHour",
        (SELECT max(x.received_at) FROM event x WHERE x.id = (SELECT max(id) FROM event)) AS newest
      FROM event e WHERE e.at > ${scanFrom}`,
    prisma.$queryRaw<unknown[]>`
      SELECT date_trunc('minute', e.received_at) AS minute, count(*)::int AS n
      FROM event e
      WHERE e.at > ${scanFrom} AND e.received_at > ${hourAgo}
      GROUP BY 1 ORDER BY 1`,
  ])
  const active = z.array(activeRow).parse(activeRaw)
  const counts = z.array(stripRow).parse(countsRaw)[0] ?? { last5: 0, lastHour: 0, newest: null }
  const byMinute = new Map(z.array(minuteRow).parse(minutesRaw).map((m) => [m.minute.getTime(), m.n]))
  const thisMinute = Math.floor(now.getTime() / 60_000) * 60_000
  const perMinute: LiveStrip['perMinute'] = []
  for (let i = 59; i >= 0; i--) {
    const t = thisMinute - i * 60_000
    perMinute.push({ minute: new Date(t).toISOString(), n: byMinute.get(t) ?? 0 })
  }
  return {
    activeNow: active.length,
    active: active.slice(0, 24),
    eventsLast5Min: counts.last5,
    eventsLastHour: counts.lastHour,
    newestReceivedAt: counts.newest?.toISOString() ?? null,
    perMinute,
  }
}

export interface LiveOut {
  /** Newest first. */
  events: EventRow[]
  /** The cursor for the next poll (the newest id seen, or the one passed in when nothing arrived). */
  cursor: number | null
  /**
   * More arrived since `after` than `limit`: `events` is the newest `limit` and the page should
   * replace its list rather than append (there is a gap).
   */
  gap: boolean
  strip: LiveStrip
}

/** Without a cursor, look back this far (keeps a rare filter from walking the whole table). */
const FIRST_LOOK_DAYS = 7

export async function live(input: LiveInput): Promise<LiveOut> {
  const where: Prisma.Sql[] = []
  const g = groupFilter(input.groups)
  if (g) where.push(g)
  const code = input.deviceCode?.toUpperCase()
  if (code) where.push(Prisma.sql`d.code LIKE ${`${code.replace(/[\\%_]/g, '')}%`}`)
  if (input.platform) where.push(Prisma.sql`d.platform = ${input.platform}`)
  if (input.after !== undefined) where.push(Prisma.sql`e.id > ${BigInt(input.after)}`)
  else if (!code) where.push(Prisma.sql`e.at > ${new Date(Date.now() - FIRST_LOOK_DAYS * 86_400_000)}`)

  const [rows, strip] = await Promise.all([eventRows(where, 'id', input.limit + 1), liveStrip()])
  const gap = input.after !== undefined && rows.length > input.limit
  const events = rows.slice(0, input.limit)
  return { events, cursor: events[0]?.id ?? input.after ?? null, gap, strip }
}

// ---------------------------------------------------------------- timeline

export interface TimelineOut {
  events: EventRow[]
  /** Pass as `cursor` for the next (older) page; null when this was the last. */
  next: { atMs: number; id: number } | null
}

export async function timeline(input: TimelineInput): Promise<TimelineOut> {
  const where: Prisma.Sql[] = [Prisma.sql`e.device_id = ${input.deviceId}`]
  const g = groupFilter(input.groups)
  if (g) where.push(g)
  const c = input.cursor
  if (c) where.push(Prisma.sql`(e.at, e.id) < (${new Date(c.atMs)}, ${BigInt(c.id)})`)
  const rows = await eventRows(where, 'at', TIMELINE_PAGE + 1)
  const events = rows.slice(0, TIMELINE_PAGE)
  const last = events[events.length - 1]
  return {
    events,
    next: rows.length > TIMELINE_PAGE && last ? { atMs: new Date(last.at).getTime(), id: last.id } : null,
  }
}
