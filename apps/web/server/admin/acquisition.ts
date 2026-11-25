// The Acquisition page: where devices came from (Apple Ads, organic, unknown, web), installs per day
// by source, and the Apple Ads table per campaign / ad group / keyword with typed names and spend.
//
// We have no Apple Ads API (Sal declined a second Apple Account), so names and spend are typed by
// hand into one hidden Flag row, `adLabels`, read and written here the way prompt-allowlist.ts handles
// `knownPromptHashes`. It is not a FLAG_DEFAULTS key, so the flags page neither shows nor edits it.

import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { log } from '../logger'
import { logAudit } from '../admin-queries'
import { deviceMilestones, type FunnelStep } from './stages'
import { deviceSource, type SourceKind } from './people'
import { dayKey, dayKeys, rangeStart, stepCounts } from './funnel'

// ---------------------------------------------------------------- typed names + spend

export const AD_LABELS_KEY = 'adLabels'
export const AD_LEVELS = ['campaign', 'adgroup', 'keyword'] as const
export type AdLevel = (typeof AD_LEVELS)[number]

const labelKey = z.string().regex(/^(campaign|adgroup|keyword):\d+$/)
const adLabel = z.object({
  name: z.string().trim().max(120).nullable(),
  spendUsd: z.number().min(0).max(10_000_000).nullable(),
})
export const adLabelsSchema = z.record(labelKey, adLabel)
export type AdLabels = z.infer<typeof adLabelsSchema>
export type AdLabel = z.infer<typeof adLabel>

export const setAdLabelInput = z.object({
  level: z.enum(AD_LEVELS),
  id: z.number().int().positive(),
  name: z.string().trim().max(120).nullable(),
  spendUsd: z.number().min(0).max(10_000_000).nullable(),
})
export type SetAdLabelInput = z.infer<typeof setAdLabelInput>

export async function readAdLabels(): Promise<AdLabels> {
  const row = await prisma.flag.findUnique({ where: { key: AD_LABELS_KEY } })
  if (!row) return {}
  const parsed = adLabelsSchema.safeParse(row.value)
  if (parsed.success) return parsed.data
  log.error(`[admin] ${AD_LABELS_KEY} is malformed; showing ids without names until it is saved again`)
  return {}
}

/** Name and/or spend for one campaign, ad group or keyword. Empty name and null spend removes the entry. */
export async function setAdLabel(input: SetAdLabelInput, actor: string): Promise<AdLabels> {
  const key = `${input.level}:${input.id}`
  const labels = await readAdLabels()
  const name = input.name && input.name.length > 0 ? input.name : null
  const next: AdLabels = { ...labels }
  if (name === null && input.spendUsd === null) delete next[key]
  else next[key] = { name, spendUsd: input.spendUsd }
  await prisma.flag.upsert({
    where: { key: AD_LABELS_KEY },
    create: { key: AD_LABELS_KEY, value: next, updatedBy: actor },
    update: { value: next, updatedBy: actor, updatedAt: new Date() },
  })
  await logAudit(actor, 'ads.label', key, { name, spendUsd: input.spendUsd })
  return next
}

// ---------------------------------------------------------------- acquisition

export const acquisitionInput = z.object({ days: z.number().int().min(1).max(365) })
export type AcquisitionInput = z.infer<typeof acquisitionInput>

export const SOURCES: readonly SourceKind[] = ['apple_ads', 'organic', 'unknown', 'web']
export const SOURCE_LABEL: Record<SourceKind, string> = {
  apple_ads: 'Apple Ads',
  organic: 'Organic',
  unknown: 'Pending or unknown',
  web: 'Web',
}

export interface SourceOut {
  source: SourceKind
  label: string
  devices: number
  steps: Record<FunnelStep, number>
  paidDevices: number
  paidCents: number
}

export interface AdRowOut {
  level: AdLevel
  id: number
  /** `campaign:1`, `adgroup:2`, `keyword:3` (the adLabels key). */
  key: string
  parentKey: string | null
  name: string | null
  installs: number
  steps: Record<FunnelStep, number>
  paidDevices: number
  paidCents: number
  spendUsd: number | null
  /** Typed spend / installs, in cents; null without spend or installs. */
  cpiCents: number | null
}

export interface AcquisitionOut {
  days: number
  since: string
  sources: SourceOut[]
  /** Oldest first, one row per UTC day, zero-filled. */
  installsPerDay: Array<{ day: string } & Record<SourceKind, number>>
  /** All-time Apple Ads rows (typed spend is all-time too), each campaign then its ad groups then keywords. */
  ads: AdRowOut[]
}

const deviceRow = z.object({ id: z.string(), platform: z.string(), attribution: z.unknown(), created_at: z.date() })
const paidRow = z.object({ device_id: z.string(), cents: z.number().int() })

/** Real money per device (App Store sandbox is not money; refunds don't count). Mirrors admin-queries REAL_MONEY. */
async function paidCentsByDevice(deviceIds: string[]): Promise<Map<string, number>> {
  if (deviceIds.length === 0) return new Map()
  const raw = await prisma.$queryRaw<unknown[]>`
    SELECT p.device_id, sum(p.gross_cents)::int AS cents FROM purchase p
    WHERE p.device_id IN (${Prisma.join(deviceIds)})
      AND p.refunded_at IS NULL AND (p.channel <> 'iap' OR p.environment = 'Production')
    GROUP BY p.device_id`
  return new Map(z.array(paidRow).parse(raw).map((r) => [r.device_id, r.cents]))
}

interface Tally {
  ids: string[]
}

export async function acquisition(input: AcquisitionInput, now: Date = new Date()): Promise<AcquisitionOut> {
  const since = rangeStart(input.days, now)
  const [rangeRaw, adsRaw, labels] = await Promise.all([
    prisma.$queryRaw<unknown[]>`SELECT id, platform, attribution, created_at FROM device WHERE created_at >= ${since}`,
    prisma.$queryRaw<unknown[]>`
      SELECT id, platform, attribution, created_at FROM device
      WHERE attribution IS NOT NULL AND attribution->>'attribution' = 'true'`,
    readAdLabels(),
  ])
  const inRange = z.array(deviceRow).parse(rangeRaw)
  const attributed = z.array(deviceRow).parse(adsRaw)

  const allIds = [...new Set([...inRange.map((d) => d.id), ...attributed.map((d) => d.id)])]
  const [milestones, paid] = await Promise.all([deviceMilestones({ deviceIds: allIds }), paidCentsByDevice(allIds)])
  const msById = new Map(milestones.map((m) => [m.deviceId, m]))

  const summarize = (ids: string[]) => {
    const ms = ids.flatMap((id) => {
      const m = msById.get(id)
      return m ? [m] : []
    })
    return {
      steps: stepCounts(ms),
      paidDevices: ms.filter((m) => m.at.paid !== null).length,
      paidCents: ids.reduce((sum, id) => sum + (paid.get(id) ?? 0), 0),
    }
  }

  // Sources and installs per day, over the range.
  const bySource = new Map<SourceKind, Tally>(SOURCES.map((s) => [s, { ids: [] }]))
  const perDay = new Map<string, Record<SourceKind, number>>(
    dayKeys(input.days, now).map((d) => [d, { apple_ads: 0, organic: 0, unknown: 0, web: 0 }])
  )
  for (const d of inRange) {
    const src = deviceSource(d.platform, d.attribution).kind
    bySource.get(src)?.ids.push(d.id)
    const day = perDay.get(dayKey(d.created_at))
    if (day) day[src] += 1
  }
  const sources: SourceOut[] = SOURCES.map((source) => {
    const ids = bySource.get(source)?.ids ?? []
    return { source, label: SOURCE_LABEL[source], devices: ids.length, ...summarize(ids) }
  })
  const installsPerDay = [...perDay.entries()].map(([day, n]) => ({ day, ...n }))

  // Apple Ads, all time: campaign > ad group > keyword.
  type Node = { level: AdLevel; id: number; parentKey: string | null; ids: string[] }
  const nodes = new Map<string, Node>()
  const touch = (level: AdLevel, id: number, parentKey: string | null, deviceId: string): string => {
    const key = `${level}:${id}`
    const n = nodes.get(key)
    if (n) n.ids.push(deviceId)
    else nodes.set(key, { level, id, parentKey, ids: [deviceId] })
    return key
  }
  for (const d of attributed) {
    const src = deviceSource(d.platform, d.attribution)
    if (src.kind !== 'apple_ads' || src.campaignId === null) continue
    const c = touch('campaign', src.campaignId, null, d.id)
    if (src.adGroupId === null) continue
    const g = touch('adgroup', src.adGroupId, c, d.id)
    if (src.keywordId !== null) touch('keyword', src.keywordId, g, d.id)
  }
  // Typed rows nobody installed from yet still show (a name or spend with zero installs).
  for (const key of Object.keys(labels)) {
    if (nodes.has(key)) continue
    const [level, rawId] = key.split(':')
    const id = Number(rawId)
    if (level === 'campaign' && Number.isSafeInteger(id)) nodes.set(key, { level, id, parentKey: null, ids: [] })
  }

  const toRow = (key: string, n: Node): AdRowOut => {
    const label = labels[key]
    const spendUsd = label?.spendUsd ?? null
    const installs = n.ids.length
    return {
      level: n.level,
      id: n.id,
      key,
      parentKey: n.parentKey,
      name: label?.name ?? null,
      installs,
      ...summarize(n.ids),
      spendUsd,
      cpiCents: spendUsd !== null && installs > 0 ? Math.round((spendUsd * 100) / installs) : null,
    }
  }
  const children = (parentKey: string | null): Array<[string, Node]> =>
    [...nodes.entries()].filter(([, n]) => n.parentKey === parentKey).sort((a, b) => b[1].ids.length - a[1].ids.length)
  const ads: AdRowOut[] = []
  const walk = (parentKey: string | null): void => {
    for (const [key, n] of children(parentKey)) {
      ads.push(toRow(key, n))
      walk(key)
    }
  }
  walk(null)

  return { days: input.days, since: since.toISOString(), sources, installsPerDay, ads }
}

