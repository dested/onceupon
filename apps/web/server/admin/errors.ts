// The Errors page: drawing calls that failed (normalised from call_log.error), the server's
// refusals (`refused` events), app crashes (`js_error`, grouped by message + source), and the app's
// own `draw_error` and `ears` failures. Every group carries the devices it hit, for links.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { prisma } from '../prisma'
import { dayKey, dayKeys, median, rangeStart } from './funnel'

export const errorsInput = z.object({ days: z.number().int().min(1).max(365) })
export type ErrorsInput = z.infer<typeof errorsInput>

// ---------------------------------------------------------------- call_log.error

export const CALL_ERROR_CODES = ['overloaded', 'aborted', 'slow', 'refusal', 'other'] as const
export type CallErrorCode = (typeof CALL_ERROR_CODES)[number]
export const CALL_ERROR_LABEL: Record<CallErrorCode, string> = {
  overloaded: 'Overloaded',
  aborted: 'Aborted',
  slow: 'Too slow',
  refusal: 'Model refused',
  other: 'Other',
}

/**
 * The relay stores `slow`, `aborted` and `refusal` as written, and anything else as the SDK's error
 * text (`529 {"type":"error","error":{"type":"overloaded_error",…}}`). Events carry the short form.
 */
export function normaliseCallError(error: string): CallErrorCode {
  const e = error.trim().toLowerCase()
  if (e === 'slow') return 'slow'
  if (e === 'aborted' || e.startsWith('aborterror') || e.includes('request was aborted')) return 'aborted'
  if (e === 'refusal') return 'refusal'
  if (e.includes('overloaded') || e.startsWith('529')) return 'overloaded'
  return 'other'
}

// ---------------------------------------------------------------- shapes

/** Devices listed per group. */
export const DEVICES_CAP = 50

export interface DeviceLink {
  deviceId: string
  code: string
}

interface GroupBase {
  count: number
  devices: number
  /** The devices it hit, most hits first, capped at DEVICES_CAP. */
  deviceLinks: DeviceLink[]
  firstSeen: string
  lastSeen: string
}

export type CallErrorDay = { day: string; calls: number; failed: number } & Record<CallErrorCode, number>

export interface ErrorsOut {
  days: number
  since: string
  calls: {
    total: number
    failed: number
    /** failed / total, 0 without calls. */
    failedShare: number
    /** Oldest first, zero-filled. */
    perDay: CallErrorDay[]
    byCode: Array<GroupBase & { code: CallErrorCode; label: string }>
  }
  refusals: Array<GroupBase & { code: string; where: string }>
  crashes: Array<
    GroupBase & {
      fingerprint: string
      kind: 'error' | 'rejection'
      message: string
      source: string | null
      line: number | null
      appVersions: string[]
    }
  >
  drawErrors: Array<GroupBase & { code: string; medianAfterMs: number | null }>
  earsErrors: Array<GroupBase & { vendor: string; code: string }>
}

// ---------------------------------------------------------------- grouping

class Groups<Meta> {
  private map = new Map<string, { meta: Meta; count: number; byDevice: Map<string, number>; first: number; last: number; extra: number[]; versions: Set<string> }>()

  add(key: string, meta: Meta, deviceId: string, at: Date, n = 1, extra?: number, version?: string | null): void {
    const t = at.getTime()
    let g = this.map.get(key)
    if (!g) {
      g = { meta, count: 0, byDevice: new Map(), first: t, last: t, extra: [], versions: new Set() }
      this.map.set(key, g)
    }
    g.count += n
    g.byDevice.set(deviceId, (g.byDevice.get(deviceId) ?? 0) + n)
    g.first = Math.min(g.first, t)
    g.last = Math.max(g.last, t)
    if (extra !== undefined) g.extra.push(extra)
    if (version) g.versions.add(version)
  }

  deviceIds(): string[] {
    return [...this.map.values()].flatMap((g) =>
      [...g.byDevice.entries()].sort((a, b) => b[1] - a[1]).slice(0, DEVICES_CAP).map(([id]) => id)
    )
  }

  out<T>(codes: Map<string, string>, shape: (meta: Meta, g: { extra: number[]; versions: string[] }) => T): Array<GroupBase & T> {
    return [...this.map.values()]
      .sort((a, b) => b.count - a.count || b.last - a.last)
      .map((g) => ({
        count: g.count,
        devices: g.byDevice.size,
        deviceLinks: [...g.byDevice.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, DEVICES_CAP)
          .map(([deviceId]) => ({ deviceId, code: codes.get(deviceId) ?? deviceId.slice(0, 8) })),
        firstSeen: new Date(g.first).toISOString(),
        lastSeen: new Date(g.last).toISOString(),
        ...shape(g.meta, { extra: g.extra, versions: [...g.versions].sort() }),
      }))
  }
}

const totalsRow = z.object({ day: z.date(), n: z.number().int() })
const errorRow = z.object({ day: z.date(), error: z.string(), device_id: z.string(), n: z.number().int(), last: z.date(), first: z.date() })

const refusedProps = z.object({ code: z.string(), where: z.string() })
const crashProps = z.object({
  kind: z.enum(['error', 'rejection']),
  message: z.string(),
  source: z.string().nullable(),
  line: z.number().nullable(),
})
const drawErrorProps = z.object({ code: z.string(), afterMs: z.number() })
const earsProps = z.object({ vendor: z.string(), action: z.string(), code: z.string().nullable() })

/** The cap on error events read per request (they are rare; this bounds a crash storm). */
const EVENT_SCAN_CAP = 20_000

export function crashFingerprint(message: string, source: string | null): string {
  return createHash('sha1').update(`${message}\u0000${source ?? ''}`).digest('hex').slice(0, 10)
}

export async function errors(input: ErrorsInput, now: Date = new Date()): Promise<ErrorsOut> {
  const since = rangeStart(input.days, now)
  const [totalsRaw, errorsRaw, events] = await Promise.all([
    prisma.$queryRaw<unknown[]>`
      SELECT date_trunc('day', created_at) AS day, count(*)::int AS n
      FROM call_log WHERE created_at >= ${since} GROUP BY 1`,
    prisma.$queryRaw<unknown[]>`
      SELECT date_trunc('day', created_at) AS day, error, device_id, count(*)::int AS n,
             max(created_at) AS last, min(created_at) AS first
      FROM call_log WHERE created_at >= ${since} AND error IS NOT NULL GROUP BY 1, 2, 3`,
    prisma.event.findMany({
      where: { kind: { in: ['refused', 'js_error', 'draw_error', 'ears'] }, at: { gte: since } },
      select: { deviceId: true, kind: true, props: true, at: true, appVersion: true },
      orderBy: { at: 'desc' },
      take: EVENT_SCAN_CAP,
    }),
  ])

  const perDay = new Map<string, CallErrorDay>(
    dayKeys(input.days, now).map((day) => [day, { day, calls: 0, failed: 0, overloaded: 0, aborted: 0, slow: 0, refusal: 0, other: 0 }])
  )
  let total = 0
  for (const r of z.array(totalsRow).parse(totalsRaw)) {
    total += r.n
    const d = perDay.get(dayKey(r.day))
    if (d) d.calls += r.n
  }
  let failed = 0
  const byCode = new Groups<CallErrorCode>()
  for (const r of z.array(errorRow).parse(errorsRaw)) {
    const code = normaliseCallError(r.error)
    failed += r.n
    const d = perDay.get(dayKey(r.day))
    if (d) {
      d.failed += r.n
      d[code] += r.n
    }
    byCode.add(code, code, r.device_id, r.first, 0)
    byCode.add(code, code, r.device_id, r.last, r.n)
  }

  const refusals = new Groups<{ code: string; where: string }>()
  const crashes = new Groups<z.infer<typeof crashProps> & { fingerprint: string }>()
  const drawErrors = new Groups<string>()
  const earsErrors = new Groups<{ vendor: string; code: string }>()
  for (const e of events) {
    if (e.kind === 'refused') {
      const p = refusedProps.safeParse(e.props)
      if (p.success) refusals.add(`${p.data.code}|${p.data.where}`, p.data, e.deviceId, e.at)
    } else if (e.kind === 'js_error') {
      const p = crashProps.safeParse(e.props)
      if (!p.success) continue
      const fingerprint = crashFingerprint(p.data.message, p.data.source)
      crashes.add(fingerprint, { ...p.data, fingerprint }, e.deviceId, e.at, 1, undefined, e.appVersion)
    } else if (e.kind === 'draw_error') {
      const p = drawErrorProps.safeParse(e.props)
      if (p.success) drawErrors.add(p.data.code, p.data.code, e.deviceId, e.at, 1, p.data.afterMs)
    } else if (e.kind === 'ears') {
      const p = earsProps.safeParse(e.props)
      if (p.success && p.data.action === 'error') {
        const code = p.data.code ?? 'unknown'
        earsErrors.add(`${p.data.vendor}|${code}`, { vendor: p.data.vendor, code }, e.deviceId, e.at)
      }
    }
  }

  const ids = [
    ...new Set([...byCode.deviceIds(), ...refusals.deviceIds(), ...crashes.deviceIds(), ...drawErrors.deviceIds(), ...earsErrors.deviceIds()]),
  ]
  const rows = ids.length ? await prisma.device.findMany({ where: { id: { in: ids } }, select: { id: true, code: true } }) : []
  const codes = new Map(rows.map((d) => [d.id, d.code]))

  return {
    days: input.days,
    since: since.toISOString(),
    calls: {
      total,
      failed,
      failedShare: total > 0 ? failed / total : 0,
      perDay: [...perDay.values()],
      byCode: byCode.out(codes, (code) => ({ code, label: CALL_ERROR_LABEL[code] })),
    },
    refusals: refusals.out(codes, (m) => ({ code: m.code, where: m.where })),
    crashes: crashes.out(codes, (m, g) => ({
      fingerprint: m.fingerprint,
      kind: m.kind,
      message: m.message,
      source: m.source,
      line: m.line,
      appVersions: g.versions,
    })),
    drawErrors: drawErrors.out(codes, (code, g) => ({ code, medianAfterMs: median(g.extra) })),
    earsErrors: earsErrors.out(codes, (m) => ({ vendor: m.vendor, code: m.code })),
  }
}
