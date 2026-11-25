// The Overview's "right now" strip: who is here, and today's (UTC) numbers so far.

import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { liveStrip } from './activity'
import { midnightUtc } from './funnel'

/** A real drawing (same rule as stages.ts DREW_SQL). */
const DREW = Prisma.sql`error IS NULL AND skip = false AND output_tokens > 8`

export interface NowOut {
  at: string
  /** Same rule as Live: an event in the last 2 min or an open story beat in the last 30 s. */
  activeNow: number
  /** `app_open` events since midnight UTC. */
  opensToday: number
  storiesToday: number
  picturesToday: number
  /** Failed drawing calls plus app crashes (`js_error`) in the last hour. */
  errorsLastHour: number
  /** Model cost since midnight UTC, in cents. */
  spendTodayCents: number
}

const todayRow = z.object({
  opens: z.number().int(),
  stories: z.number().int(),
  pictures: z.number().int(),
  call_errors: z.number().int(),
  crashes: z.number().int(),
  spend_micros: z.number(),
})

export async function rightNow(now: Date = new Date()): Promise<NowOut> {
  const today = new Date(midnightUtc(now))
  const hourAgo = new Date(now.getTime() - 60 * 60_000)
  const [strip, raw] = await Promise.all([
    liveStrip(now),
    prisma.$queryRaw<unknown[]>`
      SELECT
        (SELECT count(*)::int FROM event WHERE kind = 'app_open' AND at >= ${today}) AS opens,
        (SELECT count(*)::int FROM story_session WHERE started_at >= ${today}) AS stories,
        (SELECT count(*)::int FROM call_log WHERE created_at >= ${today} AND ${DREW}) AS pictures,
        (SELECT count(*)::int FROM call_log WHERE created_at >= ${hourAgo} AND error IS NOT NULL) AS call_errors,
        (SELECT count(*)::int FROM event WHERE kind = 'js_error' AND at >= ${hourAgo}) AS crashes,
        (SELECT coalesce(sum(cost_micros), 0)::float8 FROM call_log WHERE created_at >= ${today}) AS spend_micros`,
  ])
  const r = z.array(todayRow).parse(raw)[0]
  return {
    at: now.toISOString(),
    activeNow: strip.activeNow,
    opensToday: r?.opens ?? 0,
    storiesToday: r?.stories ?? 0,
    picturesToday: r?.pictures ?? 0,
    errorsLastHour: (r?.call_errors ?? 0) + (r?.crashes ?? 0),
    spendTodayCents: Math.round((r?.spend_micros ?? 0) / 10_000),
  }
}
