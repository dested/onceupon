// How far each device got: the one definition behind the People "stage" column, the Funnel page and
// the Acquisition funnels. Milestone times come from the real tables (device, story_session,
// call_log, purchase) plus app events, so devices from before events existed still place correctly.
//
// FUNNEL is the main path, in order; a later milestone implies the earlier ones (a device that
// consented saw the card, even if it predates the consent_card event). OUTCOMES are independent.

import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'

export const FUNNEL = ['opened', 'consent_shown', 'consented', 'story', 'picture', 'second_story'] as const
export const OUTCOMES = ['returned', 'paywall', 'paid'] as const
export type FunnelStep = (typeof FUNNEL)[number]
export type Outcome = (typeof OUTCOMES)[number]
export type Milestone = FunnelStep | Outcome

export const MILESTONE_LABEL: Record<Milestone, string> = {
  opened: 'Opened the app',
  consent_shown: 'Saw the grown-up card',
  consented: 'Grown-up said yes',
  story: 'Started a story',
  picture: 'Got a picture',
  second_story: 'Told a second story',
  returned: 'Came back later',
  paywall: 'Ran out of minutes',
  paid: 'Bought minutes',
}

/** A real drawing on a `call_log c`: no error, not refused, more than a one-word `pass` line. */
export const DREW_SQL = Prisma.sql`c.error IS NULL AND c.skip = false AND c.output_tokens > 8`
/** "Came back": a story or an app open at least this long after the device first appeared. */
const RETURN_AFTER = Prisma.sql`interval '6 hours'`

const row = z.object({
  device_id: z.string(),
  opened: z.date(),
  consent_shown: z.date().nullable(),
  consented: z.date().nullable(),
  story: z.date().nullable(),
  picture: z.date().nullable(),
  second_story: z.date().nullable(),
  returned: z.date().nullable(),
  paywall: z.date().nullable(),
  paid: z.date().nullable(),
})

export interface DeviceMilestones {
  deviceId: string
  /** When each milestone was first reached (as recorded; see `reached` for the implied path). */
  at: Record<Milestone, Date | null>
  /** The furthest FUNNEL step reached, counting implied earlier steps. */
  stage: FunnelStep
}

export interface MilestoneFilter {
  /** Only these devices. */
  deviceIds?: string[]
  /** Devices first seen at or after this time. */
  since?: Date
  /** Devices first seen before this time. */
  until?: Date
  platform?: string
}

/** Has the device reached `step` on the main path (directly, or implied by a later step)? */
export function reached(m: DeviceMilestones, step: FunnelStep): boolean {
  return FUNNEL.indexOf(m.stage) >= FUNNEL.indexOf(step)
}

function stageOf(at: Record<Milestone, Date | null>): FunnelStep {
  for (let i = FUNNEL.length - 1; i >= 0; i--) {
    const step = FUNNEL[i]
    if (step !== undefined && at[step] !== null) return step
  }
  return 'opened'
}

/** Milestones for every device matching the filter. One query; zod-checked rows. */
export async function deviceMilestones(f: MilestoneFilter = {}): Promise<DeviceMilestones[]> {
  const where: Prisma.Sql[] = [Prisma.sql`true`]
  if (f.deviceIds) where.push(f.deviceIds.length ? Prisma.sql`d.id IN (${Prisma.join(f.deviceIds)})` : Prisma.sql`false`)
  if (f.since) where.push(Prisma.sql`d.created_at >= ${f.since}`)
  if (f.until) where.push(Prisma.sql`d.created_at < ${f.until}`)
  if (f.platform) where.push(Prisma.sql`d.platform = ${f.platform}`)

  const raw = await prisma.$queryRaw<unknown[]>`
    SELECT
      d.id AS device_id,
      d.created_at AS opened,
      (SELECT min(e.at) FROM event e
         WHERE e.device_id = d.id AND e.kind = 'consent_card' AND e.props->>'action' = 'shown') AS consent_shown,
      d.ai_consent_at AS consented,
      (SELECT min(s.started_at) FROM story_session s WHERE s.device_id = d.id) AS story,
      (SELECT min(c.created_at) FROM call_log c WHERE c.device_id = d.id AND ${DREW_SQL}) AS picture,
      (SELECT s.started_at FROM story_session s
         WHERE s.device_id = d.id AND s.charged_sec > 0
         ORDER BY s.started_at OFFSET 1 LIMIT 1) AS second_story,
      LEAST(
        (SELECT min(s.started_at) FROM story_session s
           WHERE s.device_id = d.id AND s.started_at >= d.created_at + ${RETURN_AFTER}),
        (SELECT min(e.at) FROM event e
           WHERE e.device_id = d.id AND e.kind = 'app_open' AND e.at >= d.created_at + ${RETURN_AFTER})
      ) AS returned,
      LEAST(
        (SELECT min(e.at) FROM event e
           WHERE e.device_id = d.id AND (e.kind = 'exhausted' OR (e.kind = 'paywall' AND e.props->>'action' = 'shown'))),
        (SELECT min(s.last_beat_at) FROM story_session s WHERE s.device_id = d.id AND s.status = 'exhausted')
      ) AS paywall,
      (SELECT min(p.created_at) FROM purchase p
         WHERE p.device_id = d.id AND p.refunded_at IS NULL
           AND (p.channel <> 'iap' OR p.environment = 'Production')) AS paid
    FROM device d
    WHERE ${Prisma.join(where, ' AND ')}
    ORDER BY d.created_at DESC`

  return z
    .array(row)
    .parse(raw)
    .map((r) => {
      const at: Record<Milestone, Date | null> = {
        opened: r.opened,
        consent_shown: r.consent_shown,
        consented: r.consented,
        story: r.story,
        picture: r.picture,
        second_story: r.second_story,
        returned: r.returned,
        paywall: r.paywall,
        paid: r.paid,
      }
      return { deviceId: r.device_id, at, stage: stageOf(at) }
    })
}
