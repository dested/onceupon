import { z } from 'zod'
import { Prisma } from '@prisma/client'
import type { Device } from '@prisma/client'
import { prisma } from './prisma'
import { getFlags } from './flags'
import { log } from './logger'
import { recordServerEvent } from './events'

// Apple's Ad Services attribution response is an arbitrary JSON object; validate it as JSON and store
// it verbatim. The annotation makes the parsed value assignable to Prisma's Json input.
const jsonValue: z.ZodType<Prisma.InputJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ])
)

/** The ids the admin groups installs by, read off Apple's payload (absent or non-numeric: null). */
const idsOf = z.object({
  attribution: z.boolean().optional(),
  campaignId: z.number().int().optional(),
  adGroupId: z.number().int().optional(),
  keywordId: z.number().int().optional(),
  conversionType: z.string().optional(),
})

/**
 * Apple answers 404 for a token whose attribution record isn't ready yet, for up to about an hour
 * after install, and 404 for an organic install forever. A 404 inside this window after the device
 * registered is "pending": nothing is stored, so the studio's next send (its next launch) asks again.
 */
export const ATTRIBUTION_PENDING_MS = 60 * 60 * 1000

const APPLE_URL = 'https://api-adservices.apple.com/api/v1/'

const askApple = (token: string): Promise<Response> =>
  fetch(APPLE_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: token })
let fetchApple = askApple
/** Tests stand in for Apple; null restores it. */
export function setAppleAttributionFetchForTests(fn: ((token: string) => Promise<Response>) | null): void {
  fetchApple = fn ?? askApple
}

/**
 * Resolve an Apple Search Ads attribution token and store the result on the device.
 * - already stored (attributed or organic): nothing to do (no Apple call, no event).
 * - 200: store the JSON payload; `attribution` event, attributed (with its numeric ids).
 * - 404 within ATTRIBUTION_PENDING_MS of registering: pending, store nothing, no event.
 * - 404 after that: store `{ attribution: false }`; `attribution` event, organic.
 * - anything else (other status, network, bad JSON): store nothing (the next send retries);
 *   `attribution` event, error.
 * Never fails the caller.
 */
export async function resolveAttribution(device: Device, token: string): Promise<{ ok: true }> {
  const flags = await getFlags()
  if (!flags.attributionOn) return { ok: true }
  const current = await prisma.device.findUnique({ where: { id: device.id }, select: { attribution: true } })
  if (current && current.attribution !== null) return { ok: true }
  const none = { campaignId: null, adGroupId: null, keywordId: null, conversionType: null }
  try {
    const res = await fetchApple(token)
    if (res.status === 200) {
      const payload = jsonValue.parse(await res.json())
      await prisma.device.update({ where: { id: device.id }, data: { attribution: payload } })
      const ids = idsOf.safeParse(payload)
      const p = ids.success ? ids.data : {}
      await recordServerEvent(device.id, 'attribution', {
        status: p.attribution === false ? 'organic' : 'attributed',
        campaignId: p.campaignId ?? null,
        adGroupId: p.adGroupId ?? null,
        keywordId: p.keywordId ?? null,
        conversionType: p.conversionType ?? null,
      })
    } else if (res.status === 404) {
      if (Date.now() - device.createdAt.getTime() < ATTRIBUTION_PENDING_MS) return { ok: true }
      await prisma.device.update({
        where: { id: device.id },
        data: { attribution: { attribution: false } },
      })
      await recordServerEvent(device.id, 'attribution', { status: 'organic', ...none })
    } else {
      log.warn(`attribution ${res.status} for device ${device.code}`)
      await recordServerEvent(device.id, 'attribution', { status: 'error', ...none })
    }
  } catch (e) {
    log.warn(`attribution failed: ${e instanceof Error ? e.message : String(e)}`)
    await recordServerEvent(device.id, 'attribution', { status: 'error', ...none })
  }
  return { ok: true }
}
