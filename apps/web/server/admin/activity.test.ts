import '../test/setup'
import { beforeEach, describe, expect, test } from 'bun:test'
import { prisma } from '../prisma'
import { resetDb } from '../test/harness'
import { live, liveInput, timeline, timelineInput, TIMELINE_PAGE } from './activity'

let seq = 0

async function makeDevice(code: string, platform = 'ios') {
  seq++
  return prisma.device.create({
    data: { code, platform, installId: `inst-${seq}-${code}`, tokenHash: `hash-${seq}-${code}` },
  })
}

async function addEvent(deviceId: string, kind: string, props: object, at = new Date()) {
  seq++
  return prisma.event.create({
    data: { uid: `t-${seq}`, deviceId, source: 'server', kind, at, receivedAt: at, props },
  })
}

const drew = (callId: string) => ({
  callId,
  outcome: 'drew',
  lines: 3,
  error: null,
  firstTokenMs: 500,
  totalMs: 1500,
  costMicros: 10,
  model: 'm',
  restart: false,
})

beforeEach(async () => {
  await resetDb()
})

describe('live', () => {
  test('first call: newest first; then only what arrived after the cursor', async () => {
    const d = await makeDevice('AAAA2222')
    for (let i = 0; i < 3; i++) await addEvent(d.id, 'page_turn', { page: i })
    const first = await live(liveInput.parse({}))
    expect(first.events.map((e) => e.props)).toEqual([{ page: 2 }, { page: 1 }, { page: 0 }])
    expect(first.gap).toBe(false)
    expect(first.events[0]?.text).toBe('turned to page 2')
    expect(first.events[0]?.group).toBe('story')
    expect(first.events[0]?.device.code).toBe('AAAA2222')
    expect(typeof first.events[0]?.id).toBe('number')

    const none = await live(liveInput.parse({ after: first.cursor }))
    expect(none.events).toEqual([])
    expect(none.cursor).toBe(first.cursor)

    await addEvent(d.id, 'mic', { action: 'open' })
    const next = await live(liveInput.parse({ after: first.cursor }))
    expect(next.events.map((e) => e.kind)).toEqual(['mic'])
    expect(next.cursor).toBeGreaterThan(first.cursor ?? 0)
    expect(next.strip.activeNow).toBe(1)
    expect(next.strip.eventsLast5Min).toBe(4)
    expect(next.strip.perMinute).toHaveLength(60)
    expect(next.strip.perMinute.reduce((a, m) => a + m.n, 0)).toBe(4)
  })

  test('more than the limit since the cursor reports a gap', async () => {
    const d = await makeDevice('BBBB2222')
    await addEvent(d.id, 'mic', { action: 'open' })
    const first = await live(liveInput.parse({}))
    for (let i = 0; i < 4; i++) await addEvent(d.id, 'page_turn', { page: i })
    const next = await live(liveInput.parse({ after: first.cursor, limit: 3 }))
    expect(next.gap).toBe(true)
    expect(next.events.map((e) => e.props)).toEqual([{ page: 3 }, { page: 2 }, { page: 1 }])
  })

  test('filters: groups, device code prefix, platform', async () => {
    const a = await makeDevice('CCCC2222', 'ios')
    const b = await makeDevice('DDDD2222', 'web')
    await addEvent(a.id, 'mic', { action: 'open' })
    await addEvent(a.id, 'refused', { code: 'cap', where: 'draw' })
    await addEvent(b.id, 'mic', { action: 'pause' })

    const errors = await live(liveInput.parse({ groups: ['errors'] }))
    expect(errors.events.map((e) => e.kind)).toEqual(['refused'])
    const byCode = await live(liveInput.parse({ deviceCode: 'dddd' }))
    expect(byCode.events.map((e) => e.device.code)).toEqual(['DDDD2222'])
    const ios = await live(liveInput.parse({ platform: 'ios' }))
    expect(ios.events.every((e) => e.device.platform === 'ios')).toBe(true)
    expect(ios.events).toHaveLength(2)
  })

  test('a draw skip shows its call log masked words, or expired', async () => {
    const d = await makeDevice('EEEE2222')
    const call = await prisma.callLog.create({
      data: { deviceId: d.id, model: 'm', dialect: 'kit', skip: true, skipWords: 'b*** words' },
    })
    await addEvent(d.id, 'draw', { ...drew(call.id), outcome: 'skip' })
    await addEvent(d.id, 'draw', { ...drew('gone'), outcome: 'skip' })
    const out = await live(liveInput.parse({}))
    expect(out.events.map((e) => e.text)).toEqual([
      'the crayon refused: (words expired)',
      'the crayon refused: b*** words',
    ])
  })
})

describe('timeline', () => {
  test('pages backwards through one device, 200 at a time', async () => {
    const d = await makeDevice('FFFF2222')
    const other = await makeDevice('GGGG2222')
    await addEvent(other.id, 'mic', { action: 'open' })
    const t0 = Date.now() - 3_600_000
    await prisma.event.createMany({
      data: Array.from({ length: TIMELINE_PAGE + 5 }, (_, i) => ({
        uid: `bulk-${i}`,
        deviceId: d.id,
        source: 'app',
        kind: 'page_turn',
        at: new Date(t0 + i * 1000),
        props: { page: i },
      })),
    })
    const p1 = await timeline(timelineInput.parse({ deviceId: d.id }))
    expect(p1.events).toHaveLength(TIMELINE_PAGE)
    expect(p1.next).not.toBeNull()
    expect(p1.events.every((e) => e.device.id === d.id)).toBe(true)
    const p2 = await timeline(timelineInput.parse({ deviceId: d.id, cursor: p1.next }))
    expect(p2.events).toHaveLength(5)
    expect(p2.next).toBeNull()
    const ids = [...p1.events, ...p2.events].map((e) => e.id)
    expect(new Set(ids).size).toBe(TIMELINE_PAGE + 5)
    const ats = [...p1.events, ...p2.events].map((e) => e.at)
    expect([...ats].sort().reverse()).toEqual(ats)

    // A late arrival (backfill, offline queue) sits where it happened, not on top.
    await prisma.event.create({
      data: { uid: 'late', deviceId: d.id, source: 'server', kind: 'mic', at: new Date(t0 - 1000), props: { action: 'open' } },
    })
    const again = await timeline(timelineInput.parse({ deviceId: d.id }))
    expect(again.events[0]?.kind).toBe('page_turn')

    const story = await timeline(timelineInput.parse({ deviceId: d.id, groups: ['money'] }))
    expect(story.events).toEqual([])
  })
})
