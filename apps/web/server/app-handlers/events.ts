import type { DeviceCtx } from '../app-api-types'
import { ingestAppEvents, trackInput, type TrackInput } from '../events'
import type { AppApi } from '../../../../packages/shared/src/api'

/**
 * `events.track`: a batch of the studio's analytics events. Not a `Handlers` entry, on purpose:
 * - its wire input is read with `unknown` events (each validated on its own, a bad one dropped), which
 *   the Handlers map can't express (it types the parsed input as the contract's AppEventEnvelope[]);
 * - a blocked device's events are still taken (we want to see what it does);
 * - it has its own rate bucket, keyed per device (`events` in rate-limit.ts).
 * app-api.ts mounts it at `POST /api/app/events.track` with the same auth and error shape as the rest.
 */
export const eventsTrack: {
  input: typeof trackInput
  run: (input: TrackInput, ctx: DeviceCtx) => Promise<AppApi['events.track']['output']>
} = {
  input: trackInput,
  run: (input, ctx) => ingestAppEvents(ctx.device, input),
}
