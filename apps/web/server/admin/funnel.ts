// The Funnel page: how far the devices first seen in a range got, step by step, from the one
// definition in stages.ts. Also the day helpers the other insights modules share.

import { z } from 'zod'
import { prisma } from '../prisma'
import {
  FUNNEL,
  MILESTONE_LABEL,
  OUTCOMES,
  deviceMilestones,
  reached,
  type DeviceMilestones,
  type FunnelStep,
  type Outcome,
} from './stages'

// ---------------------------------------------------------------- days (UTC)

export const DAY_MS = 86_400_000

export function midnightUtc(d: Date): number {
  return Math.floor(d.getTime() / DAY_MS) * DAY_MS
}

/** The first instant of a `days`-long range that ends today (UTC). */
export function rangeStart(days: number, now: Date = new Date()): Date {
  return new Date(midnightUtc(now) - (days - 1) * DAY_MS)
}

/** "2026-11-24" for the UTC day `d` falls on. */
export function dayKey(d: Date | number): string {
  return new Date(typeof d === 'number' ? d : d.getTime()).toISOString().slice(0, 10)
}

/** Every UTC day key in the range, oldest first. */
export function dayKeys(days: number, now: Date = new Date()): string[] {
  const start = rangeStart(days, now).getTime()
  return Array.from({ length: days }, (_, i) => dayKey(start + i * DAY_MS))
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  const hi = s[mid]
  const lo = s[mid - 1]
  if (hi === undefined) return null
  return s.length % 2 === 1 || lo === undefined ? hi : (lo + hi) / 2
}

/** Funnel step counts for a set of devices (implied earlier steps count, see `reached`). */
export function stepCounts(ms: DeviceMilestones[]): Record<FunnelStep, number> {
  const out: Record<FunnelStep, number> = { opened: 0, consent_shown: 0, consented: 0, story: 0, picture: 0, second_story: 0 }
  for (const m of ms) for (const s of FUNNEL) if (reached(m, s)) out[s] += 1
  return out
}

// ---------------------------------------------------------------- funnel

export const FUNNEL_PLATFORMS = ['all', 'ios', 'web'] as const
export const funnelInput = z.object({
  days: z.number().int().min(1).max(365),
  platform: z.enum(FUNNEL_PLATFORMS).default('ios'),
})
export type FunnelInput = z.infer<typeof funnelInput>

/** Devices listed under each "stopped here" step. */
export const STOPPED_CAP = 50

export interface FunnelStepOut {
  step: FunnelStep
  label: string
  devices: number
  /** Share of the previous step (1 for the first). */
  ofPrevious: number
  /** Share of the devices that opened the app. */
  ofOpened: number
  /** Median seconds from the previous step to this one, over devices with both times recorded. */
  medianSecFromPrevious: number | null
  /** Devices whose furthest step is this one (newest first, capped at STOPPED_CAP). */
  stopped: { deviceId: string; code: string; platform: string; firstSeen: string }[]
  stoppedTotal: number
}

export interface FunnelOutcomeOut {
  outcome: Outcome
  label: string
  devices: number
  /** Share of the devices that started a story. */
  ofStory: number
}

export interface FunnelCohortOut {
  day: string
  steps: Record<FunnelStep, number>
  paid: number
}

export interface FunnelOut {
  days: number
  platform: FunnelInput['platform']
  since: string
  steps: FunnelStepOut[]
  outcomes: FunnelOutcomeOut[]
  /** Install days, newest first. */
  cohorts: FunnelCohortOut[]
}

const share = (n: number, of: number): number => (of > 0 ? n / of : 0)

export async function funnel(input: FunnelInput, now: Date = new Date()): Promise<FunnelOut> {
  const since = rangeStart(input.days, now)
  const ms = await deviceMilestones({ since, platform: input.platform === 'all' ? undefined : input.platform })
  const counts = stepCounts(ms)
  const opened = counts.opened

  // Who stopped where: one device list, then codes for the ones we show.
  const stoppedBy = new Map<FunnelStep, DeviceMilestones[]>(FUNNEL.map((s) => [s, []]))
  for (const m of ms) stoppedBy.get(m.stage)?.push(m)
  const shownIds = FUNNEL.flatMap((s) => (stoppedBy.get(s) ?? []).slice(0, STOPPED_CAP).map((m) => m.deviceId))
  const devices = shownIds.length
    ? await prisma.device.findMany({ where: { id: { in: shownIds } }, select: { id: true, code: true, platform: true } })
    : []
  const byId = new Map(devices.map((d) => [d.id, d]))

  const steps: FunnelStepOut[] = FUNNEL.map((step, i) => {
    const prev = i > 0 ? FUNNEL[i - 1] : undefined
    const n = counts[step]
    const gaps: number[] = []
    if (prev) {
      for (const m of ms) {
        const a = m.at[prev]
        const b = m.at[step]
        if (a && b && b.getTime() >= a.getTime()) gaps.push((b.getTime() - a.getTime()) / 1000)
      }
    }
    const stopped = stoppedBy.get(step) ?? []
    return {
      step,
      label: MILESTONE_LABEL[step],
      devices: n,
      ofPrevious: prev ? share(n, counts[prev]) : 1,
      ofOpened: share(n, opened),
      medianSecFromPrevious: median(gaps),
      stopped: stopped.slice(0, STOPPED_CAP).flatMap((m) => {
        const d = byId.get(m.deviceId)
        const opened = m.at.opened
        return d && opened ? [{ deviceId: d.id, code: d.code, platform: d.platform, firstSeen: opened.toISOString() }] : []
      }),
      stoppedTotal: stopped.length,
    }
  })

  const storied = ms.filter((m) => reached(m, 'story'))
  const outcomes: FunnelOutcomeOut[] = OUTCOMES.map((outcome) => {
    const n = storied.filter((m) => m.at[outcome] !== null).length
    return { outcome, label: MILESTONE_LABEL[outcome], devices: n, ofStory: share(n, storied.length) }
  })

  const byDay = new Map<string, DeviceMilestones[]>()
  for (const m of ms) {
    if (!m.at.opened) continue
    const k = dayKey(m.at.opened)
    const list = byDay.get(k)
    if (list) list.push(m)
    else byDay.set(k, [m])
  }
  const cohorts: FunnelCohortOut[] = dayKeys(input.days, now)
    .reverse()
    .map((day) => {
      const list = byDay.get(day) ?? []
      return { day, steps: stepCounts(list), paid: list.filter((m) => m.at.paid !== null).length }
    })

  return { days: input.days, platform: input.platform, since: since.toISOString(), steps, outcomes, cohorts }
}
