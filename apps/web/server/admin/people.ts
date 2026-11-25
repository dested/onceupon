// People (one row per device) and the device page. Funnel placement comes from stages.ts, the one
// definition of how far a device got. Money: `spendCents` is what the drawing calls cost us,
// `paidCents` is real money only (App Store sandbox purchases left out, same rule as admin-queries).
// Dates leave as ISO strings; story words never leave (share titles and child names stay behind).

import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import {
  FUNNEL,
  MILESTONE_LABEL,
  OUTCOMES,
  deviceMilestones,
  reached,
  type DeviceMilestones,
  type FunnelStep,
  type Milestone,
  type Outcome,
} from './stages'
import { platformSchema } from './activity'

// ---------------------------------------------------------------- shared SQL

/** A real drawing. Mirrors stages.ts `DREW_SQL` (not exported there) on a `call_log c`. */
const DREW = Prisma.sql`c.error IS NULL AND c.skip = false AND c.output_tokens > 8`
/** Real money: App Store sandbox (TestFlight, App Review) is not money. Mirrors admin-queries REAL_MONEY. */
const REAL_MONEY = Prisma.sql`p.refunded_at IS NULL AND (p.channel <> 'iap' OR p.environment = 'Production')`

// ---------------------------------------------------------------- source (Apple Ads attribution)

export type SourceKind = 'apple_ads' | 'organic' | 'unknown' | 'web'

export interface DeviceSource {
  kind: SourceKind
  campaignId: number | null
  adGroupId: number | null
  keywordId: number | null
}

const appleAttributed = z.object({
  attribution: z.literal(true),
  campaignId: z.number().nullish(),
  adGroupId: z.number().nullish(),
  keywordId: z.number().nullish(),
})
const appleOrganic = z.object({ attribution: z.literal(false) })

/**
 * Where a device came from, read off `device.attribution` (Apple's AdServices payload, or
 * `{attribution:false}` for a 404). Web devices are "web"; an iOS device with no answer yet is "unknown".
 */
export function deviceSource(platform: string, attribution: unknown): DeviceSource {
  const none = { campaignId: null, adGroupId: null, keywordId: null }
  const ad = appleAttributed.safeParse(attribution)
  if (ad.success) {
    return {
      kind: 'apple_ads',
      campaignId: ad.data.campaignId ?? null,
      adGroupId: ad.data.adGroupId ?? null,
      keywordId: ad.data.keywordId ?? null,
    }
  }
  if (appleOrganic.safeParse(attribution).success) return { kind: 'organic', ...none }
  return { kind: platform === 'web' ? 'web' : 'unknown', ...none }
}

// ---------------------------------------------------------------- people list

export const PEOPLE_SORTS = ['last_seen', 'first_seen', 'stories', 'minutes', 'pictures', 'spend', 'paid'] as const
export type PeopleSort = (typeof PEOPLE_SORTS)[number]
export const PEOPLE_PAGE = 50

export const peopleInput = z.object({
  q: z.string().trim().max(64).default(''),
  platform: platformSchema.optional(),
  /** active: every app device plus web devices with at least one story (hides the web bots). */
  show: z.enum(['active', 'all']).default('active'),
  sort: z.enum(PEOPLE_SORTS).default('last_seen'),
  page: z.number().int().min(0).max(10_000).default(0),
})
export type PeopleInput = z.infer<typeof peopleInput>

// Constant SQL per sort key (never interpolated from input).
const ORDER: Record<PeopleSort, Prisma.Sql> = {
  last_seen: Prisma.sql`last_seen DESC`,
  first_seen: Prisma.sql`created_at DESC`,
  stories: Prisma.sql`stories DESC, last_seen DESC`,
  minutes: Prisma.sql`charged_sec DESC, last_seen DESC`,
  pictures: Prisma.sql`pictures DESC, last_seen DESC`,
  spend: Prisma.sql`spend_cents DESC, last_seen DESC`,
  paid: Prisma.sql`paid_cents DESC, last_seen DESC`,
}

const peopleRow = z.object({
  id: z.string(),
  code: z.string(),
  platform: z.string(),
  storefront: z.string().nullable(),
  app_version: z.string().nullable(),
  created_at: z.date(),
  last_seen: z.date(),
  comped: z.boolean(),
  blocked: z.boolean(),
  paying: z.boolean(),
  attribution: z.unknown(),
  stories: z.number().int(),
  charged_sec: z.number().int(),
  pictures: z.number().int(),
  refusals: z.number().int(),
  spend_cents: z.number().int(),
  paid_cents: z.number().int(),
  total: z.number().int(),
})

export interface PersonRow {
  id: string
  code: string
  platform: string
  storefront: string | null
  appVersion: string | null
  firstSeen: string
  lastSeen: string
  stage: FunnelStep
  stageLabel: string
  outcomes: Outcome[]
  stories: number
  chargedSec: number
  pictures: number
  refusals: number
  spendCents: number
  paidCents: number
  source: DeviceSource
  comped: boolean
  blocked: boolean
  paying: boolean
}

export interface PeopleOut {
  rows: PersonRow[]
  total: number
  page: number
  pageSize: number
}

/** Per-device aggregates (lateral joins keep each one an index lookup on device_id). */
function aggregates(where: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    SELECT d.id, d.code, d.platform, d.storefront, d.app_version, d.created_at, d.comped, d.blocked, d.paying,
      d.attribution,
      s.stories, s.charged_sec, cl.pictures, cl.refusals, cl.spend_cents, pay.paid_cents,
      GREATEST(d.last_seen_at, s.last_beat, cl.last_call, ev.last_event) AS last_seen
    FROM device d
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS stories, COALESCE(sum(x.charged_sec), 0)::int AS charged_sec, max(x.last_beat_at) AS last_beat
      FROM story_session x WHERE x.device_id = d.id) s ON true
    LEFT JOIN LATERAL (
      SELECT (count(*) FILTER (WHERE ${DREW}))::int AS pictures, (count(*) FILTER (WHERE c.skip))::int AS refusals,
        round(COALESCE(sum(c.cost_micros), 0) / 10000.0)::int AS spend_cents, max(c.created_at) AS last_call
      FROM call_log c WHERE c.device_id = d.id) cl ON true
    LEFT JOIN LATERAL (SELECT max(e.at) AS last_event FROM event e WHERE e.device_id = d.id) ev ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(p.gross_cents), 0)::int AS paid_cents
      FROM purchase p WHERE p.device_id = d.id AND ${REAL_MONEY}) pay ON true
    WHERE ${where}`
}

export async function people(input: PeopleInput): Promise<PeopleOut> {
  const where: Prisma.Sql[] = [Prisma.sql`true`]
  const q = input.q.toUpperCase().replace(/[\\%_]/g, '')
  if (q) where.push(Prisma.sql`(d.code LIKE ${`${q}%`} OR d.id = ${input.q})`)
  if (input.platform) where.push(Prisma.sql`d.platform = ${input.platform}`)
  const outer =
    input.show === 'active' ? Prisma.sql`WHERE a.platform <> 'web' OR a.stories > 0` : Prisma.empty

  const raw = await prisma.$queryRaw<unknown[]>`
    SELECT a.*, (count(*) OVER ())::int AS total
    FROM (${aggregates(Prisma.join(where, ' AND '))}) a
    ${outer}
    ORDER BY ${ORDER[input.sort]}, a.id
    LIMIT ${PEOPLE_PAGE} OFFSET ${input.page * PEOPLE_PAGE}`
  const rows = z.array(peopleRow).parse(raw)
  const milestones = rows.length ? await deviceMilestones({ deviceIds: rows.map((r) => r.id) }) : []
  const byId = new Map(milestones.map((m) => [m.deviceId, m]))

  return {
    total: rows[0]?.total ?? (input.page > 0 ? await countOnly(where, outer) : 0),
    page: input.page,
    pageSize: PEOPLE_PAGE,
    rows: rows.map((r) => {
      const m = byId.get(r.id)
      const stage = m?.stage ?? 'opened'
      return {
        id: r.id,
        code: r.code,
        platform: r.platform,
        storefront: r.storefront,
        appVersion: r.app_version,
        firstSeen: r.created_at.toISOString(),
        lastSeen: r.last_seen.toISOString(),
        stage,
        stageLabel: MILESTONE_LABEL[stage],
        outcomes: m ? OUTCOMES.filter((o) => m.at[o] !== null) : [],
        stories: r.stories,
        chargedSec: r.charged_sec,
        pictures: r.pictures,
        refusals: r.refusals,
        spendCents: r.spend_cents,
        paidCents: r.paid_cents,
        source: deviceSource(r.platform, r.attribution),
        comped: r.comped,
        blocked: r.blocked,
        paying: r.paying,
      }
    }),
  }
}

/** The total when the requested page is past the end (the window count has no row to ride on). */
async function countOnly(where: Prisma.Sql[], outer: Prisma.Sql): Promise<number> {
  const raw = await prisma.$queryRaw<unknown[]>`
    SELECT count(*)::int AS n FROM (${aggregates(Prisma.join(where, ' AND '))}) a ${outer}`
  return z.array(z.object({ n: z.number().int() })).parse(raw)[0]?.n ?? 0
}

// ---------------------------------------------------------------- one device

export const deviceInput = z.object({ deviceId: z.string().min(1).max(64) })

export type CallOutcome = 'drew' | 'pass' | 'skip' | 'error'

const storyRow = z.object({
  id: z.string(),
  status: z.string(),
  ears_vendor: z.string(),
  end_reason: z.string().nullable(),
  charged_sec: z.number().int(),
  listened_ms: z.number().int(),
  typed_sec: z.number().int(),
  started_at: z.date(),
  last_beat_at: z.date(),
  ended_at: z.date().nullable(),
  calls: z.number().int(),
  drew: z.number().int(),
  pass: z.number().int(),
  skip: z.number().int(),
  error: z.number().int(),
  picture_lines: z.number().int(),
  spend_cents: z.number().int(),
})

export interface MilestoneOut {
  key: Milestone
  label: string
  /** When it was first recorded (null when only implied, or not reached). */
  at: string | null
  reached: boolean
}

function milestonesOut(m: DeviceMilestones | undefined): MilestoneOut[] {
  const funnel = FUNNEL.map((key) => ({
    key,
    label: MILESTONE_LABEL[key],
    at: m?.at[key]?.toISOString() ?? null,
    reached: m ? reached(m, key) : key === 'opened',
  }))
  const outcomes = OUTCOMES.map((key) => {
    const at = m?.at[key] ?? null
    return { key, label: MILESTONE_LABEL[key], at: at?.toISOString() ?? null, reached: at !== null }
  })
  return [...funnel, ...outcomes]
}

export async function device(deviceId: string) {
  const d = await prisma.device.findUnique({ where: { id: deviceId } })
  if (!d) return null

  const [storiesRaw, refusals, purchases, shares, aggRaw, milestones, eventCount] = await Promise.all([
    prisma.$queryRaw<unknown[]>`
      SELECT s.id, s.status, s.ears_vendor, s.end_reason, s.charged_sec, s.listened_ms, s.typed_sec,
        s.started_at, s.last_beat_at, s.ended_at,
        count(c.id)::int AS calls,
        (count(c.id) FILTER (WHERE ${DREW}))::int AS drew,
        (count(c.id) FILTER (WHERE c.error IS NULL AND c.skip = false AND c.output_tokens <= 8))::int AS pass,
        (count(c.id) FILTER (WHERE c.error IS NULL AND c.skip))::int AS skip,
        (count(c.id) FILTER (WHERE c.error IS NOT NULL))::int AS error,
        (count(c.id) FILTER (WHERE c.picture IS NOT NULL AND c.picture <> ''))::int AS picture_lines,
        round(COALESCE(sum(c.cost_micros), 0) / 10000.0)::int AS spend_cents
      FROM story_session s
      LEFT JOIN call_log c ON c.session_id = s.id
      WHERE s.device_id = ${deviceId}
      GROUP BY s.id
      ORDER BY s.started_at DESC
      LIMIT 200`,
    prisma.callLog.findMany({
      where: { deviceId, skip: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, createdAt: true, skipWords: true, sessionId: true },
    }),
    prisma.purchase.findMany({ where: { deviceId }, orderBy: { createdAt: 'desc' } }),
    prisma.share.findMany({
      where: { deviceId },
      orderBy: { createdAt: 'desc' },
      // Never the title or child name: those are story words.
      select: { id: true, createdAt: true, expiresAt: true, unpublishedAt: true, views: true, voiceMime: true },
    }),
    prisma.$queryRaw<unknown[]>`SELECT a.* FROM (${aggregates(Prisma.sql`d.id = ${deviceId}`)}) a`,
    deviceMilestones({ deviceIds: [deviceId] }),
    prisma.event.count({ where: { deviceId } }),
  ])

  const agg = z.array(peopleRow.omit({ total: true })).parse(aggRaw)[0]
  const m = milestones[0]
  const stage = m?.stage ?? 'opened'
  const stories = z.array(storyRow).parse(storiesRaw)
  const listenedMs = stories.reduce((a, s) => a + s.listened_ms, 0)

  return {
    device: {
      id: d.id,
      code: d.code,
      platform: d.platform,
      storefront: d.storefront,
      appVersion: d.appVersion,
      firstSeen: d.createdAt.toISOString(),
      lastSeen: (agg?.last_seen ?? d.lastSeenAt).toISOString(),
      balanceSec: d.balanceSec,
      comped: d.comped,
      compedReason: d.compedReason,
      blocked: d.blocked,
      blockedReason: d.blockedReason,
      paying: d.paying,
      aiConsentAt: d.aiConsentAt?.toISOString() ?? null,
      shareVoice: d.shareVoice,
      stage,
      stageLabel: MILESTONE_LABEL[stage],
      source: deviceSource(d.platform, d.attribution),
    },
    stats: {
      stories: agg?.stories ?? 0,
      chargedSec: agg?.charged_sec ?? 0,
      listenedMs,
      pictures: agg?.pictures ?? 0,
      refusals: agg?.refusals ?? 0,
      spendCents: agg?.spend_cents ?? 0,
      paidCents: agg?.paid_cents ?? 0,
      shares: shares.length,
      events: eventCount,
    },
    milestones: milestonesOut(m),
    stories: stories.map((s) => ({
      id: s.id,
      status: s.status,
      ears: s.ears_vendor,
      endReason: s.end_reason,
      startedAt: s.started_at.toISOString(),
      lengthMs: (s.ended_at ?? s.last_beat_at).getTime() - s.started_at.getTime(),
      chargedSec: s.charged_sec,
      listenedMs: s.listened_ms,
      typedSec: s.typed_sec,
      calls: s.calls,
      outcomes: { drew: s.drew, pass: s.pass, skip: s.skip, error: s.error } satisfies Record<CallOutcome, number>,
      spendCents: s.spend_cents,
      hasPicture: s.picture_lines > 0,
    })),
    refusals: refusals.map((r) => ({
      callId: r.id,
      at: r.createdAt.toISOString(),
      sessionId: r.sessionId,
      /** Masked words; null once retention cleared them. */
      words: r.skipWords,
    })),
    purchases: purchases.map((p) => ({
      id: p.id,
      channel: p.channel,
      packId: p.packId,
      seconds: p.seconds,
      grossCents: p.grossCents,
      environment: p.environment,
      realMoney: p.refundedAt === null && (p.channel !== 'iap' || p.environment === 'Production'),
      refundedAt: p.refundedAt?.toISOString() ?? null,
      createdAt: p.createdAt.toISOString(),
    })),
    shares: shares.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      unpublishedAt: s.unpublishedAt?.toISOString() ?? null,
      views: s.views,
      hasVoice: s.voiceMime !== null,
    })),
    /** Apple's AdServices payload as stored (ids, no words). */
    attribution: jsonOut(d.attribution),
  }
}

/** Widen Prisma's deeply-recursive JsonValue to `unknown` for the wire (avoids TS depth limits). */
function jsonOut(v: Prisma.JsonValue): unknown {
  return v
}
