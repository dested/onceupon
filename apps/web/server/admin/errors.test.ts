import '../test/setup'
import { beforeEach, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '../prisma'
import { resetDb } from '../test/harness'
import { crashFingerprint, errors, normaliseCallError } from './errors'

const now = new Date()
const ago = (ms: number) => new Date(now.getTime() - ms)

describe('normaliseCallError', () => {
  test('maps what the relay stores to five codes', () => {
    expect(normaliseCallError('529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}')).toBe('overloaded')
    expect(normaliseCallError('overloaded_error')).toBe('overloaded')
    expect(normaliseCallError('aborted')).toBe('aborted')
    expect(normaliseCallError('AbortError: This operation was aborted')).toBe('aborted')
    expect(normaliseCallError('slow')).toBe('slow')
    expect(normaliseCallError('refusal')).toBe('refusal')
    expect(normaliseCallError('500 {"type":"error","error":{"type":"api_error"}}')).toBe('other')
    expect(normaliseCallError('Connection error.')).toBe('other')
  })
})

describe('errors', () => {
  beforeEach(async () => {
    await resetDb()
  })

  let n = 0
  const device = async () => {
    n += 1
    return prisma.device.create({ data: { code: `ERR${n}`, installId: `err-${n}`, tokenHash: `err-${n}`, platform: 'ios' } })
  }
  const call = (deviceId: string, error: string | null, at = ago(3600_000)) =>
    prisma.callLog.create({ data: { deviceId, model: 'claude-haiku-5-5', dialect: 'kit', error, outputTokens: 20, createdAt: at } })
  const event = (deviceId: string, kind: string, props: Prisma.InputJsonObject, appVersion: string | null = null) =>
    prisma.event.create({
      data: { uid: randomUUID(), deviceId, source: kind === 'refused' ? 'server' : 'app', kind, at: ago(600_000), appVersion, props },
    })

  test('groups call errors, refusals, crashes, draw and ears errors with the devices they hit', async () => {
    const a = await device()
    const b = await device()
    await call(a.id, null)
    await call(a.id, null)
    await call(a.id, '529 {"type":"error","error":{"type":"overloaded_error"}}')
    await call(b.id, 'overloaded_error')
    await call(b.id, 'slow')
    await call(b.id, 'slow', ago(40 * 86_400_000)) // outside the range

    await event(a.id, 'refused', { code: 'cap', where: 'draw' })
    await event(b.id, 'refused', { code: 'cap', where: 'draw' })
    await event(b.id, 'refused', { code: 'exhausted', where: 'session' })
    const crash = { kind: 'error', message: "TypeError: x is undefined", source: 'app/assets/index.js', line: 1 }
    await event(a.id, 'js_error', crash, '1.0.0 (4)')
    await event(b.id, 'js_error', crash, '1.0.0 (5)')
    await event(b.id, 'js_error', crash, '1.0.0 (5)')
    await event(b.id, 'js_error', { ...crash, source: 'app/assets/other.js' }, '1.0.0 (5)')
    await event(a.id, 'draw_error', { code: 'slow', afterMs: 6000 })
    await event(b.id, 'draw_error', { code: 'slow', afterMs: 8000 })
    await event(a.id, 'ears', { vendor: 'apple', action: 'error', code: 'not_authorized' })
    await event(a.id, 'ears', { vendor: 'apple', action: 'ready', code: null })

    const out = await errors({ days: 30 }, now)
    expect(out.calls.total).toBe(5)
    expect(out.calls.failed).toBe(3)
    expect(out.calls.failedShare).toBeCloseTo(0.6)
    const overloaded = out.calls.byCode.find((g) => g.code === 'overloaded')
    expect(overloaded?.count).toBe(2)
    expect(overloaded?.devices).toBe(2)
    expect(overloaded?.deviceLinks.map((d) => d.code).sort()).toEqual([a.code, b.code])
    expect(out.calls.byCode.find((g) => g.code === 'slow')?.count).toBe(1)
    const today = out.calls.perDay.reduce((s, d) => s + d.failed, 0)
    expect(today).toBe(3)

    expect(out.refusals.map((r) => [r.code, r.where, r.count, r.devices])).toEqual([
      ['cap', 'draw', 2, 2],
      ['exhausted', 'session', 1, 1],
    ])

    expect(out.crashes).toHaveLength(2)
    const top = out.crashes[0]
    expect(top?.fingerprint).toBe(crashFingerprint(crash.message, crash.source))
    expect(top?.count).toBe(3)
    expect(top?.devices).toBe(2)
    expect(top?.deviceLinks[0]?.code).toBe(b.code) // most hits first
    expect(top?.appVersions).toEqual(['1.0.0 (4)', '1.0.0 (5)'])

    expect(out.drawErrors).toEqual([expect.objectContaining({ code: 'slow', count: 2, medianAfterMs: 7000 })])
    expect(out.earsErrors.map((e) => [e.vendor, e.code, e.count])).toEqual([['apple', 'not_authorized', 1]])
  })
})
