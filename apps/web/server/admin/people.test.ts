import '../test/setup'
import { beforeEach, describe, expect, test } from 'bun:test'
import { prisma } from '../prisma'
import { resetDb } from '../test/harness'
import { device, deviceSource, people, peopleInput } from './people'

let seq = 0
const HOUR = 3_600_000

async function makeDevice(code: string, platform: string, extra: { attribution?: object; createdAt?: Date } = {}) {
  seq++
  return prisma.device.create({
    data: {
      code,
      platform,
      installId: `inst-${seq}`,
      tokenHash: `hash-${seq}`,
      attribution: extra.attribution,
      createdAt: extra.createdAt,
      lastSeenAt: extra.createdAt,
    },
  })
}

async function story(deviceId: string, chargedSec: number, startedAt = new Date()) {
  return prisma.storySession.create({
    data: { deviceId, storyId: `s-${seq++}`, earsVendor: 'apple', status: 'closed', endReason: 'the-end', chargedSec, startedAt, lastBeatAt: startedAt },
  })
}

beforeEach(async () => {
  await resetDb()
})

describe('people', () => {
  test('active hides web devices with no story; all shows them', async () => {
    await makeDevice('IOSA2222', 'ios')
    await makeDevice('BOTW2222', 'web')
    const webStory = await makeDevice('WEBS2222', 'web')
    await story(webStory.id, 30)

    const active = await people(peopleInput.parse({}))
    expect(active.rows.map((r) => r.code).sort()).toEqual(['IOSA2222', 'WEBS2222'])
    expect(active.total).toBe(2)
    const all = await people(peopleInput.parse({ show: 'all' }))
    expect(all.total).toBe(3)
  })

  test('search by code prefix, platform filter, sort, aggregates and stage', async () => {
    const a = await makeDevice('ABCD2222', 'ios', {
      attribution: { attribution: true, campaignId: 2145180957, adGroupId: 1, keywordId: 9 },
    })
    const b = await makeDevice('ABZZ2222', 'ios', { attribution: { attribution: false } })
    await makeDevice('QQQQ2222', 'android')
    const s = await story(a.id, 120)
    await story(a.id, 60)
    await prisma.callLog.createMany({
      data: [
        { deviceId: a.id, sessionId: s.id, model: 'm', dialect: 'kit', outputTokens: 200, costMicros: 25_000 },
        { deviceId: a.id, sessionId: s.id, model: 'm', dialect: 'kit', skip: true, skipWords: 'x***' },
      ],
    })
    await prisma.purchase.createMany({
      data: [
        { deviceId: a.id, channel: 'iap', packId: 'pack_40', seconds: 2400, grossCents: 499, feeCents: 75, netCents: 424, externalId: 'p1', environment: 'Production' },
        { deviceId: a.id, channel: 'iap', packId: 'pack_40', seconds: 2400, grossCents: 499, feeCents: 75, netCents: 424, externalId: 'p2', environment: 'Sandbox' },
      ],
    })

    const ab = await people(peopleInput.parse({ q: 'ab' }))
    expect(ab.rows.map((r) => r.code).sort()).toEqual(['ABCD2222', 'ABZZ2222'])
    const exact = await people(peopleInput.parse({ q: 'ABCD2222' }))
    expect(exact.rows).toHaveLength(1)
    const row = exact.rows[0]
    expect(row?.stories).toBe(2)
    expect(row?.chargedSec).toBe(180)
    expect(row?.pictures).toBe(1)
    expect(row?.refusals).toBe(1)
    expect(row?.spendCents).toBe(3)
    expect(row?.paidCents).toBe(499)
    expect(row?.stage).toBe('second_story')
    expect(row?.outcomes).toContain('paid')
    expect(row?.source).toEqual({ kind: 'apple_ads', campaignId: 2145180957, adGroupId: 1, keywordId: 9 })

    const android = await people(peopleInput.parse({ platform: 'android' }))
    expect(android.rows.map((r) => r.code)).toEqual(['QQQQ2222'])

    const byStories = await people(peopleInput.parse({ sort: 'stories' }))
    expect(byStories.rows[0]?.code).toBe('ABCD2222')
    const byFirst = await people(peopleInput.parse({ sort: 'first_seen' }))
    expect(byFirst.rows[0]?.code).toBe('QQQQ2222')
    expect((await people(peopleInput.parse({ q: b.code }))).rows[0]?.source.kind).toBe('organic')
  })

  test('last seen is the latest of device, event, session and call', async () => {
    const old = new Date(Date.now() - 48 * HOUR)
    const d = await makeDevice('LAST2222', 'ios', { createdAt: old })
    const recent = new Date(Date.now() - HOUR)
    await prisma.event.create({
      data: { uid: 'x1', deviceId: d.id, source: 'app', kind: 'mic', at: recent, props: { action: 'open' } },
    })
    const out = await people(peopleInput.parse({}))
    expect(out.rows[0]?.lastSeen).toBe(recent.toISOString())
  })
})

describe('device', () => {
  test('stories with call outcomes, refusals, purchases; no share titles', async () => {
    const d = await makeDevice('DEVP2222', 'ios')
    const s = await story(d.id, 52)
    await prisma.callLog.createMany({
      data: [
        { deviceId: d.id, sessionId: s.id, model: 'm', dialect: 'kit', outputTokens: 100, picture: 'place meadow day' },
        { deviceId: d.id, sessionId: s.id, model: 'm', dialect: 'kit', outputTokens: 2 },
        { deviceId: d.id, sessionId: s.id, model: 'm', dialect: 'kit', skip: true, skipWords: null },
        { deviceId: d.id, sessionId: s.id, model: 'm', dialect: 'kit', error: 'overloaded_error' },
      ],
    })
    await prisma.share.create({
      data: { id: 'share1234567', deviceId: d.id, storyId: 'st', title: 'Secret Title', childName: 'Kid', record: {}, expiresAt: new Date(Date.now() + 1e9) },
    })
    const out = await device(d.id)
    expect(out).not.toBeNull()
    if (!out) return
    expect(out.stories).toHaveLength(1)
    expect(out.stories[0]?.outcomes).toEqual({ drew: 1, pass: 1, skip: 1, error: 1 })
    expect(out.stories[0]?.hasPicture).toBe(true)
    expect(out.refusals[0]?.words).toBeNull()
    expect(out.stats.pictures).toBe(1)
    expect(out.milestones.find((m) => m.key === 'picture')?.reached).toBe(true)
    expect(JSON.stringify(out)).not.toContain('Secret Title')
    expect(JSON.stringify(out)).not.toContain('Kid')
    expect(await device('nope')).toBeNull()
  })
})

describe('deviceSource', () => {
  test('reads the attribution payload', () => {
    expect(deviceSource('ios', null).kind).toBe('unknown')
    expect(deviceSource('web', null).kind).toBe('web')
    expect(deviceSource('ios', { attribution: false }).kind).toBe('organic')
    expect(deviceSource('ios', { attribution: true, campaignId: 5 })).toEqual({
      kind: 'apple_ads',
      campaignId: 5,
      adGroupId: null,
      keywordId: null,
    })
  })
})
