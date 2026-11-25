import './test/setup'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { fake, startFakeAnthropic, stopFakeAnthropic } from './test/fake-anthropic'
import { call, draw, field, newDevice, resetDb, sleep, startApp, startStory, stopApp } from './test/harness'
import { prisma } from './prisma'
import { resetSpendCacheForTests } from './relay'
import { drawsInFlight, setTypedSettleMsForTests } from './sessions'
import { closeStaleSessions } from './jobs'
import { clampAt, EVENT_PROPS, MAX_AHEAD_MS, parseAppProps, recordServerEvent } from './events'
import { ATTRIBUTION_PENDING_MS, setAppleAttributionFetchForTests } from './attribution'
import { credit } from './ledger'
import { EVENT_BATCH_MAX } from '../../../packages/shared/src/events'

beforeAll(async () => {
  startFakeAnthropic()
  await startApp()
  setTypedSettleMsForTests(50)
})

afterAll(async () => {
  setAppleAttributionFetchForTests(null)
  await stopApp()
  stopFakeAnthropic()
})

beforeEach(async () => {
  for (let i = 0; i < 100 && drawsInFlight() > 0; i++) await sleep(50)
  await resetDb()
  resetSpendCacheForTests()
  fake.mode = 'ok'
})

const kindsOf = async (deviceId: string): Promise<string[]> =>
  (await prisma.event.findMany({ where: { deviceId }, orderBy: { id: 'asc' } })).map((e) => e.kind)

const propsOf = async (deviceId: string, kind: string): Promise<unknown[]> =>
  (await prisma.event.findMany({ where: { deviceId, kind }, orderBy: { id: 'asc' } })).map((e) => e.props)

function envelope(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    uid: randomUUID(),
    seq: 1,
    at: Date.now(),
    appSession: 'launch-1',
    sessionId: null,
    kind: 'screen',
    props: { name: 'story' },
    ...over,
  }
}

async function track(token: string, events: unknown[]): Promise<{ status: number; body: unknown }> {
  const r = await fetch(`${await startApp()}/api/app/events.track`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-token': token },
    body: JSON.stringify({ appVersion: '1.0.0 (5)', events }),
  })
  return { status: r.status, body: await r.json() }
}

describe('events.track', () => {
  test('stores valid events, drops bad ones on their own, dedupes retries, bumps lastSeenAt', async () => {
    const d = await newDevice()
    await prisma.device.update({ where: { id: d.id }, data: { lastSeenAt: new Date(Date.now() - 3_600_000) } })
    const good = envelope()
    const batch = [
      good,
      envelope({ kind: 'js_error', props: { kind: 'error', message: 'x'.repeat(500), source: null, line: 3 } }),
      envelope({ kind: 'no_such_kind', props: {} }),
      envelope({ kind: 'screen', props: { name: 'not-a-screen' } }),
      envelope({ uid: 'draw:abc' }),
      'junk',
    ]
    const r = await track(d.token, batch)
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ ok: true, accepted: 2 })
    // the retry of the same batch adds nothing
    expect((await track(d.token, batch)).body).toEqual({ ok: true, accepted: 2 })
    const rows = await prisma.event.findMany({ where: { deviceId: d.id, source: 'app' }, orderBy: { id: 'asc' } })
    expect(rows.map((e) => e.kind)).toEqual(['screen', 'js_error'])
    expect(rows[0]?.uid).toBe(String(good.uid))
    expect(rows[0]?.appVersion).toBe('1.0.0 (5)')
    expect(String(field(rows[1]?.props, 'message')).length).toBe(200)
    const dev = await prisma.device.findUniqueOrThrow({ where: { id: d.id } })
    expect(Date.now() - dev.lastSeenAt.getTime()).toBeLessThan(10_000)
  })

  test('unknown props keys are stripped, never stored', async () => {
    const d = await newDevice()
    await track(d.token, [envelope({ props: { name: 'shelf', words: 'once upon a time' } })])
    expect(await propsOf(d.id, 'screen')).toEqual([{ name: 'shelf' }])
  })

  test('over EVENT_BATCH_MAX is a bad_request; no token is a 401; a blocked device still reports', async () => {
    const d = await newDevice()
    const big = await track(d.token, Array.from({ length: EVENT_BATCH_MAX + 1 }, () => envelope()))
    expect(big.status).toBe(400)
    expect(field(big.body, 'error', 'code')).toBe('bad_request')
    expect((await track('nope', [envelope()])).status).toBe(401)
    await prisma.device.update({ where: { id: d.id }, data: { blocked: true } })
    expect((await track(d.token, [envelope()])).body).toEqual({ ok: true, accepted: 1 })
  })

  test('rate limited per device: a 429 cap', async () => {
    const d = await newDevice()
    let last = 0
    for (let i = 0; i < 61; i++) last = (await track(d.token, [])).status
    expect(last).toBe(429)
    const other = await newDevice()
    expect((await track(other.token, [])).status).toBe(200)
  })

  test('app clocks are clamped', () => {
    const now = new Date('2026-11-24T12:00:00Z')
    expect(clampAt(now.getTime() - 5000, now).getTime()).toBe(now.getTime() - 5000)
    expect(clampAt(now.getTime() + MAX_AHEAD_MS + 1, now)).toBe(now)
    expect(clampAt(now.getTime() - 61 * 24 * 3_600_000, now)).toBe(now)
  })

  test('the per-kind schemas', () => {
    expect(parseAppProps('app_foreground', {})).toEqual({})
    expect(parseAppProps('app_background', { foregroundMs: 12.6 })).toEqual({ foregroundMs: 13 })
    expect(parseAppProps('draw_error', { code: 'has spaces!', afterMs: 1 })).toBeNull()
    expect(parseAppProps('toString', {})).toBeNull()
    expect(EVENT_PROPS.story_end.safeParse({ reason: null, chargedSec: 1, listenedMs: 2, typedSec: 0, calls: 1 }).success).toBe(true)
  })
})

describe('server events', () => {
  test('a story: device_new, grant, consent, story_start, draw (with a word-free picture), typed_charged, story_end', async () => {
    const d = await newDevice({ consent: true })
    const sessionId = await startStory(d.token)
    const r = await draw(d.token, sessionId)
    expect(r.status).toBe(200)
    await call('session.typed', { sessionId, text: 'the cat named Lily jumped' }, d.token)
    await call('session.stop', { sessionId, listeningMs: 4000, ended: 'the-end' }, d.token)
    // stop twice: still one story_end
    await call('session.stop', { sessionId, listeningMs: 0, ended: 'the-end' }, d.token)

    expect(await kindsOf(d.id)).toEqual(['grant', 'device_new', 'consent', 'story_start', 'draw', 'typed_charged', 'story_end'])
    expect(await propsOf(d.id, 'grant')).toEqual([{ kind: 'grant_first', seconds: 300 }])
    expect(await propsOf(d.id, 'consent')).toEqual([{ aiConsent: true, shareVoice: null }])
    expect(field((await propsOf(d.id, 'story_start'))[0], 'ears')).toBe('browser')
    const [drawProps] = await propsOf(d.id, 'draw')
    expect(field(drawProps, 'outcome')).toBe('drew')
    expect(field(drawProps, 'lines')).toBe(2)
    const callRow = await prisma.callLog.findFirstOrThrow({ where: { sessionId } })
    expect(field(drawProps, 'callId')).toBe(callRow.id)
    expect(callRow.picture).toBe('place beach\ncat c1 left')
    const drawEvent = await prisma.event.findFirstOrThrow({ where: { kind: 'draw' } })
    expect(drawEvent.uid).toBe(`draw:${callRow.id}`)
    expect(drawEvent.sessionId).toBe(sessionId)
    const [end] = await propsOf(d.id, 'story_end')
    expect(end).toMatchObject({ reason: 'the-end', calls: 1 })

    // a second consent yes changes nothing: no event
    await call('device.consent', { aiConsent: true }, d.token)
    expect((await propsOf(d.id, 'consent')).length).toBe(1)
    // a re-registration of the same install is not a new device
    const events = await prisma.event.count({ where: { deviceId: d.id, kind: 'device_new' } })
    expect(events).toBe(1)
    // let the typed charge's settle timer (50 ms here) finish before the next case truncates
    await sleep(300)
  })

  test('refusals: session.start without consent, a draw on a paused relay', async () => {
    const d = await newDevice()
    expect((await call('session.start', { storyId: 's', ears: 'browser' }, d.token)).status).toBe(403)
    expect(await propsOf(d.id, 'refused')).toEqual([{ code: 'consent_required', where: 'session' }])

    await call('device.consent', { aiConsent: true }, d.token)
    const sessionId = await startStory(d.token)
    await prisma.flag.create({ data: { key: 'relayPaused', value: true } })
    const { invalidateFlags } = await import('./flags')
    invalidateFlags()
    expect((await draw(d.token, sessionId)).status).toBe(503)
    const refused = await prisma.event.findMany({ where: { deviceId: d.id, kind: 'refused' }, orderBy: { id: 'asc' } })
    expect(refused.map((e) => e.props)).toEqual([
      { code: 'consent_required', where: 'session' },
      { code: 'paused', where: 'draw' },
    ])
    expect(refused[1]?.sessionId).toBe(sessionId)
  })

  test('an upstream error is a draw with outcome error and no picture', async () => {
    const d = await newDevice({ consent: true })
    const sessionId = await startStory(d.token)
    fake.mode = 'error'
    await draw(d.token, sessionId)
    const [p] = await propsOf(d.id, 'draw')
    expect(field(p, 'outcome')).toBe('error')
    expect((await prisma.callLog.findFirstOrThrow({ where: { sessionId } })).picture).toBeNull()
  })

  test('running out of minutes: exhausted and story_end once', async () => {
    const d = await newDevice({ consent: true })
    const sessionId = await startStory(d.token)
    await prisma.device.update({ where: { id: d.id }, data: { balanceSec: 5 } })
    const beat = await call('session.beat', { sessionId, listeningMs: 10_000 }, d.token)
    expect(field(beat.body, 'exhausted')).toBe(true)
    await call('session.stop', { sessionId, listeningMs: 0, ended: 'sleepy' }, d.token)
    expect(await propsOf(d.id, 'exhausted')).toEqual([{ remainingSec: 0 }])
    expect((await propsOf(d.id, 'story_end')).length).toBe(1)
  })

  test('the stale-session job closes with a story_end', async () => {
    const d = await newDevice({ consent: true })
    const sessionId = await startStory(d.token)
    await prisma.storySession.update({ where: { id: sessionId }, data: { lastBeatAt: new Date(Date.now() - 10 * 60_000) } })
    expect(await closeStaleSessions()).toBe(1)
    expect(await propsOf(d.id, 'story_end')).toEqual([{ reason: null, chargedSec: 0, listenedMs: 0, typedSec: 0, calls: 0 }])
  })

  test('admin credits are grants; purchases are not', async () => {
    const d = await newDevice()
    await credit(d.id, 'admin', 60, null, 'test', 'admin@test.local')
    await credit(d.id, 'purchase', 60, null, 'test')
    expect(await propsOf(d.id, 'grant')).toEqual([
      { kind: 'grant_first', seconds: 300 },
      { kind: 'admin', seconds: 60 },
    ])
  })

  test('recordServerEvent never throws, and drops props that do not validate', async () => {
    await recordServerEvent('no-such-device', 'typed_charged', { chargedSec: 3 })
    const d = await newDevice()
    await recordServerEvent(d.id, 'refused', { code: 'not a code!', where: 'draw' })
    expect(await prisma.event.count({ where: { kind: { in: ['typed_charged', 'refused'] } } })).toBe(0)
  })
})

describe('attribution', () => {
  const answer = (status: number, body: unknown): ((token: string) => Promise<Response>) => {
    return async () => new Response(JSON.stringify(body), { status })
  }

  test('200 stores the payload and an attributed event; later sends are no-ops', async () => {
    const d = await newDevice()
    let asked = 0
    setAppleAttributionFetchForTests(async (t) => {
      asked++
      return answer(200, { attribution: true, campaignId: 2145180957, adGroupId: 7, keywordId: 9, conversionType: 'Download', orgId: 1 })(t)
    })
    await call('device.attribution', { token: 'tok' }, d.token)
    await call('device.attribution', { token: 'tok' }, d.token)
    expect(asked).toBe(1)
    expect(await propsOf(d.id, 'attribution')).toEqual([
      { status: 'attributed', campaignId: 2145180957, adGroupId: 7, keywordId: 9, conversionType: 'Download' },
    ])
  })

  test('404 in the first hour is pending (nothing stored); after it, organic', async () => {
    const d = await newDevice()
    setAppleAttributionFetchForTests(answer(404, {}))
    await call('device.attribution', { token: 'tok' }, d.token)
    expect((await prisma.device.findUniqueOrThrow({ where: { id: d.id } })).attribution).toBeNull()
    expect(await propsOf(d.id, 'attribution')).toEqual([])

    await prisma.device.update({ where: { id: d.id }, data: { createdAt: new Date(Date.now() - ATTRIBUTION_PENDING_MS - 1000) } })
    await call('device.attribution', { token: 'tok' }, d.token)
    expect((await prisma.device.findUniqueOrThrow({ where: { id: d.id } })).attribution).toEqual({ attribution: false })
    expect(field((await propsOf(d.id, 'attribution'))[0], 'status')).toBe('organic')
  })

  test('a 500 stores nothing and records an error', async () => {
    const d = await newDevice()
    setAppleAttributionFetchForTests(answer(500, {}))
    await call('device.attribution', { token: 'tok' }, d.token)
    expect((await prisma.device.findUniqueOrThrow({ where: { id: d.id } })).attribution).toBeNull()
    expect(field((await propsOf(d.id, 'attribution'))[0], 'status')).toBe('error')
  })
})
