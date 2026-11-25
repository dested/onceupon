import '../test/setup'
import { beforeEach, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { prisma } from '../prisma'
import { resetDb } from '../test/harness'
import { funnel, median } from './funnel'

const MIN = 60_000
const DAY = 86_400_000
const now = new Date()
const ago = (ms: number) => new Date(now.getTime() - ms)

async function device(code: string, createdAt: Date, extra: { platform?: string; aiConsentAt?: Date } = {}) {
  return prisma.device.create({
    data: {
      code,
      installId: `install-${code}`,
      tokenHash: `hash-${code}`,
      platform: extra.platform ?? 'ios',
      aiConsentAt: extra.aiConsentAt ?? null,
      createdAt,
      lastSeenAt: createdAt,
    },
  })
}

async function shown(deviceId: string, at: Date) {
  await prisma.event.create({
    data: { uid: randomUUID(), deviceId, source: 'app', kind: 'consent_card', at, props: { action: 'shown' } },
  })
}

async function story(deviceId: string, at: Date, drew: boolean) {
  const s = await prisma.storySession.create({
    data: { deviceId, storyId: randomUUID(), earsVendor: 'apple', status: 'closed', chargedSec: 60, startedAt: at, lastBeatAt: at },
  })
  await prisma.callLog.create({
    data: {
      deviceId,
      sessionId: s.id,
      model: 'claude-haiku-5-5',
      dialect: 'kit',
      outputTokens: drew ? 40 : 0,
      error: drew ? null : 'slow',
      createdAt: new Date(at.getTime() + 5000),
    },
  })
}

beforeEach(async () => {
  await resetDb()
})

describe('funnel', () => {
  test('counts each step from stages.ts, lists who stopped where, and filters by platform and range', async () => {
    const t = ago(3 * DAY)
    const a = await device('AAAA', t)
    const b = await device('BBBB', t)
    await shown(b.id, new Date(t.getTime() + MIN))
    // Consented with no consent_card event: "saw the card" is implied.
    const c = await device('CCCC', t, { aiConsentAt: new Date(t.getTime() + 2 * MIN) })
    const d = await device('DDDD', t, { aiConsentAt: new Date(t.getTime() + 2 * MIN) })
    await story(d.id, new Date(t.getTime() + 3 * MIN), false)
    const e = await device('EEEE', t, { aiConsentAt: new Date(t.getTime() + 2 * MIN) })
    await story(e.id, new Date(t.getTime() + 3 * MIN), true)
    const f = await device('FFFF', t, { aiConsentAt: new Date(t.getTime() + 70_000) })
    await shown(f.id, new Date(t.getTime() + 10_000))
    await story(f.id, new Date(t.getTime() + 3 * MIN), true)
    await story(f.id, new Date(t.getTime() + 20 * MIN), true)
    await prisma.purchase.create({
      data: { deviceId: f.id, channel: 'iap', packId: 'pack_40', seconds: 2400, grossCents: 999, feeCents: 150, netCents: 849, externalId: 'tx-1', environment: 'Production', createdAt: new Date(t.getTime() + 30 * MIN) },
    })
    // Out of range, and another platform.
    await device('OLDD', ago(40 * DAY))
    const w = await device('WEBB', t, { platform: 'web', aiConsentAt: t })
    await story(w.id, new Date(t.getTime() + MIN), true)

    const out = await funnel({ days: 30, platform: 'ios' }, now)
    const n = Object.fromEntries(out.steps.map((s) => [s.step, s.devices]))
    expect(n).toEqual({ opened: 6, consent_shown: 5, consented: 4, story: 3, picture: 2, second_story: 1 })
    const stopped = Object.fromEntries(out.steps.map((s) => [s.step, s.stopped.map((x) => x.code)]))
    expect(stopped).toEqual({
      opened: [a.code],
      consent_shown: [b.code],
      consented: [c.code],
      story: [d.code],
      picture: [e.code],
      second_story: [f.code],
    })
    expect(out.steps[1]?.ofPrevious).toBeCloseTo(5 / 6)
    expect(out.steps[3]?.ofOpened).toBeCloseTo(3 / 6)
    // Only F has both a recorded "shown" and "consented": 60 s apart.
    expect(out.steps[2]?.medianSecFromPrevious).toBe(60)
    const paid = out.outcomes.find((o) => o.outcome === 'paid')
    expect(paid?.devices).toBe(1)
    expect(paid?.ofStory).toBeCloseTo(1 / 3)
    expect(out.cohorts).toHaveLength(30)
    const cohort = out.cohorts.find((c) => c.day === t.toISOString().slice(0, 10))
    expect(cohort?.steps.opened).toBe(6)
    expect(cohort?.paid).toBe(1)

    const all = await funnel({ days: 30, platform: 'all' }, now)
    expect(all.steps[0]?.devices).toBe(7)
    const week = await funnel({ days: 2, platform: 'ios' }, now)
    expect(week.steps[0]?.devices).toBe(0)
  })

  test('median', () => {
    expect(median([])).toBeNull()
    expect(median([5])).toBe(5)
    expect(median([9, 1, 5])).toBe(5)
    expect(median([1, 2, 3, 10])).toBe(2.5)
  })
})
