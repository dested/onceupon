import './test/setup'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import express from 'express'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { newDevice, resetDb, startApp, stopApp } from './test/harness'
import { prisma } from './prisma'
import { adminReplayRouter, buildAdminReplay } from './admin-replay'

let server: Server | null = null
let base = ''
let admin = false

beforeAll(async () => {
  await startApp()
  const app = express()
  app.use('/api/admin', adminReplayRouter(async () => admin))
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const addr: AddressInfo | string | null = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no address')
  base = `http://127.0.0.1:${addr.port}`
})
afterAll(async () => {
  const s = server
  if (s) await new Promise<void>((resolve) => s.close(() => resolve()))
  await stopApp()
})
beforeEach(async () => {
  await resetDb()
  admin = false
})

async function story(): Promise<string> {
  const d = await newDevice()
  const t0 = new Date('2026-11-24T10:00:00Z')
  const s = await prisma.storySession.create({
    data: { deviceId: d.id, storyId: 'st', earsVendor: 'apple', status: 'closed', startedAt: t0, endedAt: new Date(t0.getTime() + 60_000) },
  })
  const at = (ms: number): Date => new Date(t0.getTime() + ms)
  await prisma.callLog.createMany({
    data: [
      // a restart thrown away after one line: that line stayed on the page
      { deviceId: d.id, sessionId: s.id, model: 'm', dialect: 'kit', picture: 'place meadow', error: 'aborted', firstTokenMs: 500, totalMs: 1000, createdAt: at(5000) },
      // failed before drawing: nothing
      { deviceId: d.id, sessionId: s.id, model: 'm', dialect: 'kit', picture: null, error: 'slow', totalMs: 8000, createdAt: at(15_000) },
      { deviceId: d.id, sessionId: s.id, model: 'm', dialect: 'kit', picture: 'bunny 380\nhouse 850 red', firstTokenMs: 1000, totalMs: 3000, createdAt: at(10_000) },
    ],
  })
  return s.id
}

describe('admin replay', () => {
  test('every call picture in call order, aborted ones included, then the end', async () => {
    const id = await story()
    const replay = await buildAdminReplay(id)
    expect(replay?.title).toBe('Story')
    expect(replay?.childName).toBeNull()
    expect(replay?.hasVoice).toBe(false)
    expect(replay?.record.dialect).toBe('kit')
    expect(replay?.record.events).toEqual([
      { k: 'cmd', t: 5000, line: 'place meadow' },
      { k: 'cmd', t: 9000, line: 'bunny 380' },
      { k: 'cmd', t: 10_000, line: 'house 850 red' },
      { k: 'end', t: 60_000 },
    ])
    expect(replay?.record.seed).toBe((await buildAdminReplay(id))?.record.seed ?? -1)
  })

  test('401 without an admin, 404 for an unknown story or one with no picture, 200 with', async () => {
    const id = await story()
    expect((await fetch(`${base}/api/admin/replay/${id}`)).status).toBe(401)
    admin = true
    expect((await fetch(`${base}/api/admin/replay/nope`)).status).toBe(404)
    const d = await newDevice()
    const empty = await prisma.storySession.create({ data: { deviceId: d.id, storyId: 'e', earsVendor: 'apple' } })
    expect((await fetch(`${base}/api/admin/replay/${empty.id}`)).status).toBe(404)
    const r = await fetch(`${base}/api/admin/replay/${id}`)
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
    const body: unknown = await r.json()
    expect(body).toMatchObject({ id, title: 'Story', coverUrl: null, voiceUrl: null })
  })
})
