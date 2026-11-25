import '../test/setup'
import { beforeEach, describe, expect, test } from 'bun:test'
import { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { resetDb } from '../test/harness'
import { acquisition, readAdLabels, setAdLabel } from './acquisition'

const DAY = 86_400_000
const now = new Date()
const ago = (ms: number) => new Date(now.getTime() - ms)

let n = 0
async function device(platform: string, attribution: Prisma.InputJsonValue | typeof Prisma.DbNull, createdAt = ago(DAY)) {
  n += 1
  return prisma.device.create({
    data: { code: `ACQ${n}`, installId: `acq-${n}`, tokenHash: `acq-${n}`, platform, attribution, createdAt, lastSeenAt: createdAt },
  })
}
const ad = (adGroupId: number, keywordId: number) => ({
  attribution: true,
  orgId: 1,
  campaignId: 7001,
  adGroupId,
  keywordId,
  conversionType: 'Download',
  countryOrRegion: 'US',
})

beforeEach(async () => {
  await resetDb()
})

describe('acquisition', () => {
  test('groups devices by source and Apple Ads campaign / ad group / keyword, with real money only', async () => {
    const a1 = await device('ios', ad(10, 100))
    await device('ios', ad(10, 100))
    const a3 = await device('ios', ad(10, 101), ago(60 * DAY)) // outside 30 days, still in the all-time ads table
    await device('ios', { attribution: false })
    await device('ios', Prisma.DbNull)
    await device('web', Prisma.DbNull)
    const purchase = (deviceId: string, externalId: string, environment: string) =>
      prisma.purchase.create({
        data: { deviceId, channel: 'iap', packId: 'pack_40', seconds: 2400, grossCents: 999, feeCents: 150, netCents: 849, externalId, environment },
      })
    await purchase(a1.id, 'tx-prod', 'Production')
    await purchase(a3.id, 'tx-sandbox', 'Sandbox')

    const out = await acquisition({ days: 30 }, now)
    const bySource = Object.fromEntries(out.sources.map((s) => [s.source, s.devices]))
    expect(bySource).toEqual({ apple_ads: 2, organic: 1, unknown: 1, web: 1 })
    expect(out.sources.find((s) => s.source === 'apple_ads')?.paidCents).toBe(999)
    expect(out.installsPerDay).toHaveLength(30)
    expect(out.installsPerDay.reduce((sum, d) => sum + d.apple_ads + d.organic + d.unknown + d.web, 0)).toBe(5)

    const rows = out.ads.map((r) => [r.key, r.installs, r.paidCents, r.paidDevices])
    expect(rows).toEqual([
      ['campaign:7001', 3, 999, 1],
      ['adgroup:10', 3, 999, 1],
      ['keyword:100', 2, 999, 1],
      ['keyword:101', 1, 0, 0],
    ])
    expect(out.ads[0]?.cpiCents).toBeNull()
  })

  test('typed names and spend: stored in the adLabels flag, audited, and used for CPI', async () => {
    await device('ios', ad(10, 100))
    await device('ios', ad(10, 100))
    await setAdLabel({ level: 'campaign', id: 7001, name: 'Search - US', spendUsd: 30 }, 'admin@test.local')
    await setAdLabel({ level: 'keyword', id: 999, name: 'nobody yet', spendUsd: null }, 'admin@test.local')

    const out = await acquisition({ days: 30 }, now)
    const campaign = out.ads.find((r) => r.key === 'campaign:7001')
    expect(campaign?.name).toBe('Search - US')
    expect(campaign?.spendUsd).toBe(30)
    expect(campaign?.cpiCents).toBe(1500)
    const audit = await prisma.auditLog.findMany({ where: { action: 'ads.label' }, orderBy: { createdAt: 'asc' } })
    expect(audit.map((a) => a.target)).toEqual(['campaign:7001', 'keyword:999'])

    // Clearing both removes the entry; a malformed row reads as empty instead of throwing.
    await setAdLabel({ level: 'keyword', id: 999, name: '', spendUsd: null }, 'admin@test.local')
    expect(Object.keys(await readAdLabels())).toEqual(['campaign:7001'])
    await prisma.flag.update({ where: { key: 'adLabels' }, data: { value: { 'campaign:x': 5 } } })
    expect(await readAdLabels()).toEqual({})
  })
})
