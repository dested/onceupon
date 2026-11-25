import { expect, test } from 'bun:test'
import { EVENT_BATCH_MAX, EVENT_QUEUE_MAX } from '../../packages/shared/src/events'
import type { AppEventEnvelope } from '../../packages/shared/src/events'
import {
  AWAY_NEW_SESSION_MS,
  BACKOFF_MAX_MS,
  BACKOFF_MIN_MS,
  EventTracker,
  FLUSH_AT,
  FLUSH_EVERY_MS,
  KEEPALIVE_MAX_BYTES,
  PERSIST_DEBOUNCE_MS,
  RATE_LIMITED_MIN_MS,
  eventCode,
  safeErrorMessage,
  type SendOutcome,
} from './track'
import { ApiError } from './api'
import { z } from 'zod'

const savedSchema = z.object({
  seq: z.number(),
  queue: z.array(z.object({ kind: z.string(), props: z.record(z.string(), z.unknown()) })),
})
function saved(json: string | null): z.infer<typeof savedSchema> {
  return savedSchema.parse(JSON.parse(json ?? 'null'))
}

/** A fake world: a clock whose timers fire in order, an in-memory kv, and a scripted transport. */
function world(opts?: { stored?: string | null; canSend?: boolean; random?: number }) {
  let now = 1_000_000
  let timerId = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const kv: { value: string | null } = { value: opts?.stored ?? null }
  const sent: Array<{ events: AppEventEnvelope[]; keepalive: boolean; at: number }> = []
  const replies: SendOutcome[] = []
  const state = { canSend: opts?.canSend ?? true }
  let uid = 0
  const tracker = new EventTracker({
    send: (events, keepalive) => {
      sent.push({ events, keepalive, at: now })
      return Promise.resolve(replies.shift() ?? { ok: true })
    },
    canSend: () => state.canSend,
    load: () => Promise.resolve(kv.value),
    save: (json) => {
      kv.value = json
      return Promise.resolve()
    },
    now: () => now,
    later: (fn, ms) => {
      const id = ++timerId
      timers.set(id, { at: now + ms, fn })
      return () => timers.delete(id)
    },
    random: () => opts?.random ?? 0.5,
    uuid: () => `u${++uid}`,
  })
  /** Advance the clock, firing due timers in order and letting their promises settle. */
  const advance = async (ms: number): Promise<void> => {
    const end = now + ms
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null
      for (const entry of timers)
        if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry
      if (!next) break
      timers.delete(next[0])
      now = Math.max(now, next[1].at)
      next[1].fn()
      await settle()
    }
    now = end
    await settle()
  }
  return { tracker, kv, sent, replies, state, advance, now: () => now }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

test('events tracked before load are numbered after the persisted seq and keep their order', async () => {
  const stored: AppEventEnvelope = {
    uid: 'old',
    seq: 41,
    at: 1,
    appSession: 's0',
    sessionId: null,
    kind: 'story_new',
    props: {},
  }
  const w = world({ stored: JSON.stringify({ seq: 41, queue: [stored, { junk: true }] }) })
  w.tracker.track('screen', { name: 'shelf' })
  w.tracker.track('shelf', { stories: 3 })
  await w.tracker.load()
  expect(w.tracker.pending().map((e) => [e.uid, e.seq, e.kind])).toEqual([
    ['old', 41, 'story_new'],
    ['u2', 42, 'screen'],
    ['u3', 43, 'shelf'],
  ])
})

test('a corrupt kv value starts a fresh queue', async () => {
  const w = world({ stored: '{not json' })
  await w.tracker.load()
  w.tracker.track('story_new', {})
  expect(w.tracker.pending()[0]?.seq).toBe(1)
})

test('the queue is persisted, debounced', async () => {
  const w = world()
  await w.tracker.load()
  await w.advance(PERSIST_DEBOUNCE_MS)
  w.tracker.track('story_new', {})
  w.tracker.track('page_turn', { page: 2 })
  const before = w.kv.value
  await w.advance(PERSIST_DEBOUNCE_MS - 1)
  expect(w.kv.value).toBe(before)
  await w.advance(1)
  expect(saved(w.kv.value)).toEqual({
    seq: 2,
    queue: [
      { kind: 'story_new', props: {} },
      { kind: 'page_turn', props: { page: 2 } },
    ],
  })
})

test('the queue is capped at EVENT_QUEUE_MAX, oldest dropped', async () => {
  const w = world({ canSend: false })
  await w.tracker.load()
  for (let i = 0; i < EVENT_QUEUE_MAX + 5; i++) w.tracker.track('page_turn', { page: i })
  expect(w.tracker.size).toBe(EVENT_QUEUE_MAX)
  expect(w.tracker.pending()[0]?.props).toEqual({ page: 5 })
})

test('envelopes carry the launch session and the story session (current, explicit or none)', async () => {
  const w = world()
  await w.tracker.load()
  w.tracker.setStorySession('story-1')
  w.tracker.track('mic', { action: 'open' })
  w.tracker.track('shelf', { stories: 1 }, { sessionId: null })
  w.tracker.track('page_turn', { page: 1 }, { sessionId: 'story-0' })
  w.tracker.clearStorySession('other')
  w.tracker.track('mic', { action: 'pause' })
  w.tracker.clearStorySession('story-1')
  w.tracker.track('story_new', {})
  expect(w.tracker.pending().map((e) => e.sessionId)).toEqual([
    'story-1',
    null,
    'story-0',
    'story-1',
    null,
  ])
  expect(new Set(w.tracker.pending().map((e) => e.appSession))).toEqual(
    new Set([w.tracker.appSession])
  )
})

test('flushes every 10 s, then removes what was sent', async () => {
  const w = world()
  await w.tracker.load()
  w.tracker.track('story_new', {})
  await w.advance(FLUSH_EVERY_MS - 1)
  expect(w.sent.length).toBe(0)
  await w.advance(1)
  expect(w.sent.length).toBe(1)
  expect(w.sent[0]?.keepalive).toBe(false)
  expect(w.tracker.size).toBe(0)
})

test('flushes at once when FLUSH_AT events are queued', async () => {
  const w = world()
  await w.tracker.load()
  for (let i = 0; i < FLUSH_AT; i++) w.tracker.track('page_turn', { page: i })
  await w.advance(0)
  expect(w.sent.length).toBe(1)
  expect(w.sent[0]?.events.length).toBe(FLUSH_AT)
})

test('sends in batches of at most EVENT_BATCH_MAX', async () => {
  const w = world({ canSend: false })
  await w.tracker.load()
  for (let i = 0; i < EVENT_BATCH_MAX * 2 + 10; i++) w.tracker.track('page_turn', { page: i })
  w.state.canSend = true
  await w.tracker.flush()
  expect(w.sent.map((s) => s.events.length)).toEqual([EVENT_BATCH_MAX, EVENT_BATCH_MAX, 10])
  expect(w.tracker.size).toBe(0)
})

test('waits for the device token, then sends what queued meanwhile', async () => {
  const w = world({ canSend: false })
  await w.tracker.load()
  w.tracker.track('app_open', {
    cold: true,
    firstLaunch: true,
    shell: null,
    build: 'dev',
    online: true,
  })
  await w.advance(FLUSH_EVERY_MS * 3)
  expect(w.sent.length).toBe(0)
  w.state.canSend = true
  await w.tracker.flush({ now: true })
  expect(w.sent.length).toBe(1)
})

test('a failure backs off 2 s doubling to 5 min, and success resets it', async () => {
  const w = world({ random: 0.5 })
  await w.tracker.load()
  w.tracker.track('story_new', {})
  for (let i = 0; i < 12; i++) w.replies.push({ ok: false, status: 0 })
  await w.advance(FLUSH_EVERY_MS)
  const t0 = w.now()
  // random 0.5 = no jitter: 2, 4, 8, ... capped at 300 s.
  const waits: number[] = []
  let last = t0
  for (let i = 0; i < 11; i++) {
    const n = w.sent.length
    while (w.sent.length === n) await w.advance(500)
    const at = w.sent[w.sent.length - 1]?.at ?? 0
    waits.push(Math.round((at - last) / 1000))
    last = at
  }
  expect(waits).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300])
  expect(w.tracker.size).toBe(1)
  // The 12th try succeeds; the next event goes on the normal 10 s clock.
  while (w.tracker.size > 0) await w.advance(1000)
  w.tracker.track('story_new', {})
  const n = w.sent.length
  await w.advance(FLUSH_EVERY_MS)
  expect(w.sent.length).toBe(n + 1)
})

test('backoff jitter stays within ±25%', () => {
  expect(EventTracker.backoffMs(1, 0)).toBe(BACKOFF_MIN_MS * 0.75)
  expect(EventTracker.backoffMs(1, 1)).toBe(BACKOFF_MIN_MS * 1.25)
  expect(EventTracker.backoffMs(30, 0.5)).toBe(BACKOFF_MAX_MS)
})

test('a 429 waits at least 30 s', async () => {
  const w = world()
  await w.tracker.load()
  w.tracker.track('story_new', {})
  w.replies.push({ ok: false, status: 429 })
  await w.advance(FLUSH_EVERY_MS)
  expect(w.sent.length).toBe(1)
  await w.advance(RATE_LIMITED_MIN_MS - 1)
  expect(w.sent.length).toBe(1)
  // An early size-triggered flush still respects the wait.
  for (let i = 0; i < FLUSH_AT; i++) w.tracker.track('page_turn', { page: i })
  await w.advance(0)
  expect(w.sent.length).toBe(1)
  await w.advance(1)
  expect(w.sent.length).toBe(2)
})

test('a 400 drops the batch and moves on', async () => {
  const w = world()
  await w.tracker.load()
  w.tracker.track('story_new', {})
  w.replies.push({ ok: false, status: 400 })
  await w.advance(FLUSH_EVERY_MS)
  expect(w.sent.length).toBe(1)
  expect(w.tracker.size).toBe(0)
})

test('a throwing transport counts as a network failure, never escapes', async () => {
  const t = new EventTracker({
    send: () => Promise.reject(new Error('boom')),
    canSend: () => true,
    load: () => Promise.resolve(null),
    save: () => Promise.reject(new Error('disk full')),
    now: () => 0,
    later: () => () => undefined,
    random: () => 0.5,
    uuid: () => 'x',
  })
  await t.load()
  t.track('story_new', {})
  await t.flush()
  expect(t.size).toBe(1)
  await t.saveNow()
})

test('on exit: persists now and sends one keepalive batch under the byte budget', async () => {
  const w = world()
  await w.tracker.load()
  for (let i = 0; i < 400; i++)
    w.tracker.track('js_error', { kind: 'error', message: 'x'.repeat(150), source: null, line: i })
  // 400 queued triggered a size flush; hold it by failing.
  w.replies.push({ ok: false, status: 0 })
  await w.advance(0)
  const sentBefore = w.sent.length
  w.tracker.flushOnExit()
  await settle()
  const exit = w.sent[sentBefore]
  expect(exit?.keepalive).toBe(true)
  expect(JSON.stringify(exit?.events).length <= KEEPALIVE_MAX_BYTES).toBe(true)
  expect((exit?.events.length ?? 0) > 0).toBe(true)
  expect(w.tracker.size).toBe(400 - (exit?.events.length ?? 0))
  expect(saved(w.kv.value).seq).toBe(400)
})

test('on exit without a device token nothing is sent but the queue is saved', async () => {
  const w = world({ canSend: false })
  await w.tracker.load()
  w.tracker.track('story_new', {})
  w.tracker.flushOnExit()
  await settle()
  expect(w.sent.length).toBe(0)
  expect(saved(w.kv.value).queue.map((e) => e.kind)).toEqual(['story_new'])
})

test('background/resume: idempotent, foreground time, a new launch session after 30 min away', async () => {
  const w = world()
  await w.tracker.load()
  const first = w.tracker.appSession
  await w.advance(5000)
  expect(w.tracker.background()).toBe(5000)
  expect(w.tracker.background()).toBe(null)
  await w.advance(60_000)
  expect(w.tracker.resume()).toEqual({ warm: false })
  expect(w.tracker.resume()).toBe(null)
  expect(w.tracker.appSession).toBe(first)
  w.tracker.background()
  await w.advance(AWAY_NEW_SESSION_MS)
  expect(w.tracker.resume()).toEqual({ warm: true })
  expect(w.tracker.appSession).not.toBe(first)
})

test('error messages never carry quoted text or our own interpolated messages', () => {
  expect(
    safeErrorMessage(new TypeError(`Cannot read properties of undefined (reading 'dragon')`))
  ).toBe('TypeError: Cannot read properties of undefined (reading …)')
  expect(safeErrorMessage(new ReferenceError("Can't find variable: foo"))).toBe(
    'ReferenceError: Canʼt find variable: foo'
  )
  expect(safeErrorMessage(new TypeError('bad "unclosed purple dragon'))).toBe('TypeError: bad …')
  expect(safeErrorMessage(new Error('ent: unknown option sparkly'))).toBe('Error')
  expect(
    safeErrorMessage(new SyntaxError('JSON Parse error: Unexpected identifier "dragon"'))
  ).toBe('SyntaxError')
  expect(safeErrorMessage(new ApiError(503, 'upstream', 'whatever the server said'))).toBe(
    'ApiError 503 upstream'
  )
  expect(safeErrorMessage('a story about a cat')).toBe('string')
  expect(safeErrorMessage(new RangeError('x'.repeat(500))).length).toBe(200)
})

test('code props always fit the server bound (<= 40 chars, safe alphabet)', async () => {
  expect(eventCode('not-allowed')).toBe('not-allowed')
  expect(
    eventCode('The operation couldn’t be completed. (SKErrorDomain error 2.)').length <= 40
  ).toBe(true)
  expect(/^[A-Za-z0-9_.:-]*$/.test(eventCode('a b/c“d”'))).toBe(true)
  expect(eventCode('')).toBe('unknown')
  const t = new EventTracker({
    send: () => Promise.resolve({ ok: true }),
    canSend: () => false,
    load: () => Promise.resolve(null),
    save: () => Promise.resolve(),
    now: () => 0,
    later: () => () => undefined,
    random: () => 0.5,
    uuid: () => 'uid-12345678',
  })
  await t.load()
  t.track('purchase', { action: 'fail', packId: 'pack_120', code: 'x'.repeat(80) + ' sentence' })
  t.track('gift_redeem', { result: 'ok', code: null })
  expect(t.pending().map((e) => e.props)).toEqual([
    { action: 'fail', packId: 'pack_120', code: 'x'.repeat(40) },
    { result: 'ok', code: null },
  ])
})
