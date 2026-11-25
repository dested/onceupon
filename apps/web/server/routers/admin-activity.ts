import { router, adminProcedure } from '../trpc'
import { live, liveInput, timeline, timelineInput } from '../admin/activity'
import { device, deviceInput, people, peopleInput } from '../admin/people'

/**
 * Live feed, People list, device page and story replay (owner: the admin-activity agent).
 * Reads: server/admin/activity.ts, server/admin/people.ts, server/admin/stages.ts.
 * The replay itself is GET /api/admin/replay/:sessionId (server/admin-replay.ts), shown in the studio's player.
 */
export const adminActivityRouter = router({
  live: adminProcedure.input(liveInput).query(({ input }) => live(input)),
  people: adminProcedure.input(peopleInput).query(({ input }) => people(input)),
  device: adminProcedure.input(deviceInput).query(({ input }) => device(input.deviceId)),
  timeline: adminProcedure.input(timelineInput).query(({ input }) => timeline(input)),
})
