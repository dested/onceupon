import { createHash } from 'node:crypto'
import express, { type Request, type Response } from 'express'
import { fromNodeHeaders } from 'better-auth/node'
import { auth } from './auth'
import { adminEmails } from './env'
import { prisma } from './prisma'
import { log } from './logger'
import { RETENTION } from './retention'
import type { PublicShare, SharedRecord } from '../../../packages/shared/src/api'

/**
 * `GET /api/admin/replay/:sessionId`: one story's picture for the admin, as a PublicShare the studio's
 * player plays (`/app/?player=admin:<sessionId>&embed=1`). No words: only `CallLog.picture` (every word
 * stripped, server/picture.ts), title "Story", no name, no voice, no cover.
 *
 * Restarts and aborted calls: every call's picture is played, in call order, aborted and restarted
 * ones included. That is what the child saw: the Director (src/llm/director.ts) executes each line the
 * moment it lands and a restart never takes drawn lines off the page; the next call is told what is
 * already there. What a call drew is decided when its picture is stored (relay.ts + `seenLines`): its
 * complete lines up to the client hanging up, its cut-off last line only when it finished cleanly,
 * nothing from a skip on. A call with no picture (failed before drawing, all words) adds nothing.
 *
 * Timing: `t` is ms since the session started; a call's lines are spread from its first token to its
 * end (the player caps the gaps anyway, src/story/replay.ts).
 */

/** The rule `adminProcedure` (server/trpc.ts) applies: a better-auth session on the admin allow-list. */
export async function isAdminRequest(req: Request): Promise<boolean> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
  return session !== null && adminEmails.includes(session.user.email.toLowerCase())
}

const DAY_MS = 24 * 60 * 60 * 1000

/** A stable 31-bit seed from the session id (the player's finale flourish is seeded). */
function seedOf(sessionId: string): number {
  return Number.parseInt(createHash('sha256').update(sessionId).digest('hex').slice(0, 8), 16) & 0x7fffffff
}

/** The replay of one session, or null when the session is unknown or has no picture lines. */
export async function buildAdminReplay(sessionId: string): Promise<PublicShare | null> {
  const session = await prisma.storySession.findUnique({
    where: { id: sessionId },
    select: { id: true, startedAt: true, endedAt: true },
  })
  if (!session) return null
  const calls = await prisma.callLog.findMany({
    where: { sessionId, picture: { not: null } },
    orderBy: { createdAt: 'asc' },
    select: { picture: true, dialect: true, createdAt: true, totalMs: true, firstTokenMs: true },
  })
  const t0 = session.startedAt.getTime()
  const events: SharedRecord['events'] = []
  let t = 0
  let dialect: string | undefined
  for (const call of calls) {
    const lines = (call.picture ?? '').split('\n').filter((l) => l.trim().length > 0)
    if (lines.length === 0) continue
    dialect ??= call.dialect
    const end = call.createdAt.getTime() - t0
    const first = Math.min(call.firstTokenMs ?? 0, call.totalMs)
    const from = end - call.totalMs + first
    const span = call.totalMs - first
    lines.forEach((line, i) => {
      t = Math.max(t, Math.round(from + (span * (i + 1)) / lines.length))
      events.push({ k: 'cmd', t, line })
    })
  }
  if (events.length === 0) return null
  const endT = Math.max(t, session.endedAt ? session.endedAt.getTime() - t0 : 0)
  events.push({ k: 'end', t: endT })
  const record: SharedRecord = {
    id: session.id,
    title: 'Story',
    createdAt: t0,
    updatedAt: t0 + endT,
    seed: seedOf(session.id),
    cover: null,
    ...(dialect ? { dialect } : {}),
    events,
  }
  return {
    id: session.id,
    title: 'Story',
    childName: null,
    record,
    hasVoice: false,
    voiceUrl: null,
    voiceMime: null,
    coverUrl: null,
    createdAt: session.startedAt.toISOString(),
    // The pictures go with their call logs (RETENTION.callLogDays after the story).
    expiresAt: new Date(t0 + RETENTION.callLogDays * DAY_MS).toISOString(),
  }
}

/** The router server.ts mounts at `/api/admin`; `isAdmin` is injectable for the tests. */
export function adminReplayRouter(isAdmin: (req: Request) => Promise<boolean> = isAdminRequest): express.Router {
  const router = express.Router()
  router.get('/replay/:sessionId', (req: Request, res: Response) => {
    const run = async (): Promise<void> => {
      res.set('Cache-Control', 'no-store')
      if (!(await isAdmin(req))) {
        res.status(401).json({ error: { code: 'unauthorized', message: 'admin sign-in required' } })
        return
      }
      const sessionId = String(req.params['sessionId'] ?? '').slice(0, 64)
      const replay = sessionId ? await buildAdminReplay(sessionId) : null
      if (!replay) {
        res.status(404).json({ error: { code: 'not_found', message: 'no picture for that story' } })
        return
      }
      res.json(replay)
    }
    run().catch((e: unknown) => {
      log.error(`[admin-replay] ${e instanceof Error ? e.message : String(e)}`)
      if (!res.headersSent) res.status(500).json({ error: { code: 'internal', message: 'something went wrong' } })
    })
  })
  return router
}
