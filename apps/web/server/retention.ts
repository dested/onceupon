import { prisma } from './prisma'

const DAY_MS = 24 * 60 * 60 * 1000

/** What the privacy policy promises (V-22). */
export const RETENTION = {
  /** Masked words the crayon refused to draw. */
  skipWordsDays: 30,
  /** Model call logs (with their word-free `picture`) and story sessions (no words). */
  callLogDays: 180,
  /** Analytics events (no words: server/events.ts). */
  eventDays: 180,
  sessionDays: 180,
  /** App Store notification payloads. */
  appleNotificationDays: 180,
  /** A device with no minutes left, not comped, unseen this long, is deleted (its purchase rows stay, deviceId null). */
  idleDeviceDays: 548,
} as const

export interface RetentionResult {
  skipWordsCleared: number
  callLogsDeleted: number
  sessionsDeleted: number
  appleNotificationsDeleted: number
  devicesDeleted: number
  eventsDeleted: number
}

/** Old events go in batches of this many rows, so a large backlog never becomes one giant delete. */
const EVENT_DELETE_BATCH = 5000

/** Delete events older than `before`, a batch at a time. */
async function deleteOldEvents(before: Date): Promise<number> {
  let total = 0
  for (;;) {
    const batch = await prisma.event.findMany({
      where: { at: { lt: before } },
      select: { id: true },
      take: EVENT_DELETE_BATCH,
    })
    if (batch.length === 0) return total
    const res = await prisma.event.deleteMany({ where: { id: { in: batch.map((e) => e.id) } } })
    total += res.count
    if (batch.length < EVENT_DELETE_BATCH) return total
  }
}

/** One pass of the daily retention job. `now` is injectable for the tests. */
export async function runRetention(now = new Date()): Promise<RetentionResult> {
  const ago = (days: number): Date => new Date(now.getTime() - days * DAY_MS)

  const skip = await prisma.callLog.updateMany({
    where: { skipWords: { not: null }, createdAt: { lt: ago(RETENTION.skipWordsDays) } },
    data: { skipWords: null },
  })
  const calls = await prisma.callLog.deleteMany({ where: { createdAt: { lt: ago(RETENTION.callLogDays) } } })
  const sessions = await prisma.storySession.deleteMany({
    where: { startedAt: { lt: ago(RETENTION.sessionDays) }, status: { not: 'open' } },
  })
  const apple = await prisma.appleNotification.deleteMany({
    where: { createdAt: { lt: ago(RETENTION.appleNotificationDays) } },
  })
  const devices = await prisma.device.deleteMany({
    where: { balanceSec: { lte: 0 }, comped: false, lastSeenAt: { lt: ago(RETENTION.idleDeviceDays) } },
  })

  const events = await deleteOldEvents(ago(RETENTION.eventDays))

  return {
    eventsDeleted: events,
    skipWordsCleared: skip.count,
    callLogsDeleted: calls.count,
    sessionsDeleted: sessions.count,
    appleNotificationsDeleted: apple.count,
    devicesDeleted: devices.count,
  }
}
