import './test/setup'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { newDevice, resetDb, startApp, stopApp } from './test/harness'
import { prisma } from './prisma'
import { backfillEvents, backfillEventsOnce, EVENTS_BACKFILLED_KEY } from './events-backfill'
import { EVENT_PROPS } from './events'
import type { EventKind } from '../../../packages/shared/src/events'

beforeAll(async () => {
  await startApp()
})
afterAll(async () => {
  await stopApp()
})
beforeEach(async () => {
  await resetDb()
})

const isKind = (k: string): k is EventKind => Object.prototype.hasOwnProperty.call(EVENT_PROPS, k)

describe('events backfill', () => {
  test('turns history into events once; a second run inserts nothing', async () => {
    const d = await newDevice({ consent: true })
    // History from before the event table: only rows, no events.
    await prisma.event.deleteMany({})
    const startedAt = new Date('2026-11-01T10:00:00Z')
    const s = await prisma.storySession.create({
      data: {
        deviceId: d.id,
        storyId: 'st',
        earsVendor: 'apple',
        status: 'closed',
        endReason: 'the-end',
        chargedSec: 40,
        listenedMs: 39_000,
        startedAt,
        endedAt: new Date('2026-11-01T10:01:00Z'),
      },
    })
    const c = await prisma.callLog.create({
      data: { deviceId: d.id, sessionId: s.id, model: 'claude-haiku-5-5', dialect: 'kit', lines: 3, outputTokens: 120, totalMs: 900, createdAt: new Date('2026-11-01T10:00:20Z') },
    })
    await prisma.callLog.create({
      data: { deviceId: d.id, sessionId: s.id, model: 'claude-haiku-5-5', dialect: 'kit', error: 'aborted' },
    })
    await prisma.purchase.create({
      data: { deviceId: d.id, channel: 'iap', packId: 'pack_40', seconds: 2400, grossCents: 999, feeCents: 150, netCents: 849, externalId: 'apple:1', environment: 'Sandbox' },
    })
    await prisma.purchase.create({
      data: { deviceId: d.id, channel: 'gift', packId: 'pack_40', seconds: 2400, grossCents: 0, feeCents: 0, netCents: 0, externalId: 'gift:1' },
    })

    const first = await backfillEventsOnce()
    expect(first).toEqual({ deviceNew: 1, storyStart: 1, storyEnd: 1, draw: 2, purchaseCredited: 1, shareCreated: 0, consent: 1 })
    expect(await prisma.flag.findUnique({ where: { key: EVENTS_BACKFILLED_KEY } })).not.toBeNull()
    // guarded by the flag row
    expect(await backfillEventsOnce()).toBeNull()
    // and idempotent on its own
    expect(Object.values(await backfillEvents()).every((n) => n === 0)).toBe(true)

    const rows = await prisma.event.findMany({ where: { deviceId: d.id } })
    // every backfilled row's props satisfy the live schema for its kind
    for (const r of rows) {
      expect(isKind(r.kind)).toBe(true)
      if (isKind(r.kind)) expect([r.kind, EVENT_PROPS[r.kind].safeParse(r.props).success]).toEqual([r.kind, true])
    }
    const start = rows.find((r) => r.kind === 'story_start')
    expect(start?.at.toISOString()).toBe(startedAt.toISOString())
    // no ledger row before that start (the device registered later in this test): 0
    expect(start?.props).toEqual({ ears: 'apple', model: 'claude-haiku-5-5', remainingSec: 0 })
    const end = rows.find((r) => r.kind === 'story_end')
    expect(end?.props).toEqual({ reason: 'the-end', chargedSec: 40, listenedMs: 39_000, typedSec: 0, calls: 2 })
    const drew = rows.find((r) => r.uid === `draw:${c.id}`)
    expect(drew?.props).toMatchObject({ outcome: 'drew', lines: 3, callId: c.id })
    expect(rows.filter((r) => r.kind === 'draw').map((r) => (r.props && typeof r.props === 'object' && 'outcome' in r.props ? r.props.outcome : null)).sort()).toEqual(['drew', 'error'])
    // received_at is the run's time (UTC from JS), not the session time zone's now()
    expect(Math.abs((rows[0]?.receivedAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000)
  })
})
