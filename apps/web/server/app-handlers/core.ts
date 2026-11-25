import { z } from 'zod'
import { ApiError, deviceHandler, publicHandler, type Handlers } from '../app-api-types'
import { deviceState, registerDevice, touchLastSeen } from '../device'
import * as ledger from '../ledger'
import * as sessions from '../sessions'
import { getFlags } from '../flags'
import { getMaskWords } from '../mask'
import { pickEarsVendor } from '../ears'
import { resolveAttribution } from '../attribution'
import { prisma } from '../prisma'
import { recordServerEvent } from '../events'
import { env } from '../env'
import type { AppApi, ClientConfig } from '../../../../packages/shared/src/api'
import { TYPED_MAX_CHARS } from '../../../../packages/shared/src/typed'

// No-input handlers: an empty object. `{}` is assignable to Record<string, never>.
const noInput: z.ZodType<Record<string, never>> = z.object({})

const platform: z.ZodType<AppApi['device.register']['input']['platform']> = z.enum([
  'ios',
  'android',
  'web',
])
const earsVendor: z.ZodType<AppApi['session.start']['input']['ears']> = z.enum([
  'deepgram',
  'openai',
  'apple',
  'browser',
])
const endReason: z.ZodType<AppApi['session.stop']['input']['ended']> = z
  .enum(['the-end', 'sleepy', 'silence'])
  .nullable()

const registerInput: z.ZodType<AppApi['device.register']['input']> = z.object({
  installId: z.string().min(1).max(200),
  platform,
  appVersion: z.string().max(64).nullable(),
  storefront: z.string().max(16).nullable(),
})

const consentInput: z.ZodType<AppApi['device.consent']['input']> = z.object({
  shareVoice: z.boolean().optional(),
  aiConsent: z.boolean().optional(),
})

const attributionInput: z.ZodType<AppApi['device.attribution']['input']> = z.object({
  token: z.string().min(1).max(4000),
})

const sessionStartInput: z.ZodType<AppApi['session.start']['input']> = z.object({
  storyId: z.string().min(1).max(200),
  ears: earsVendor,
})

const sessionBeatInput: z.ZodType<AppApi['session.beat']['input']> = z.object({
  sessionId: z.string().min(1),
  listeningMs: z.number().min(0),
})

const sessionTypedInput: z.ZodType<AppApi['session.typed']['input']> = z.object({
  sessionId: z.string().min(1),
  text: z.string().trim().min(1).max(TYPED_MAX_CHARS),
})

const sessionStopInput: z.ZodType<AppApi['session.stop']['input']> = z.object({
  sessionId: z.string().min(1),
  listeningMs: z.number().min(0),
  ended: endReason,
})

const earsTokenInput: z.ZodType<AppApi['ears.token']['input']> = z.object({
  sessionId: z.string().min(1),
})

export const coreHandlers: Handlers = {
  'device.register': publicHandler<'device.register'>(registerInput, async (input) => {
    const flags = await getFlags()
    const known = await prisma.device.findUnique({ where: { installId: input.installId }, select: { id: true } })
    const out = await registerDevice(input, flags)
    // A new install only (a reinstall that restores a known installId is not new). The uid makes a
    // racing double registration, or the backfill, a no-op.
    if (!known) {
      await recordServerEvent(
        out.deviceId,
        'device_new',
        { platform: input.platform, appVersion: input.appVersion, storefront: input.storefront },
        { uid: `device_new:${out.deviceId}` }
      )
    }
    return out
  }),

  'device.state': deviceHandler<'device.state'>(noInput, async (_input, ctx) => {
    const flags = await getFlags()
    const fresh = await ledger.applyWeeklyGrant(ctx.device, flags)
    touchLastSeen(fresh)
    return deviceState(fresh, flags)
  }),

  'device.consent': deviceHandler<'device.consent'>(consentInput, async (input, ctx) => {
    const flags = await getFlags()
    // Share with voice: turning it on requires a paying (or comped) device; turning it off is always allowed.
    if (input.shareVoice === true && !ctx.device.paying && !ctx.device.comped) {
      throw new ApiError(403, 'consent_required', 'buy a pack to share with voice')
    }
    // Drawing with AI: each yes stamps the time it was given; a no withdraws (drawing stops).
    const aiConsentAt =
      input.aiConsent === undefined ? undefined : input.aiConsent ? new Date() : null
    const updated = await prisma.device.update({
      where: { id: ctx.device.id },
      data: {
        ...(input.shareVoice === undefined ? {} : { shareVoice: input.shareVoice }),
        ...(aiConsentAt === undefined ? {} : { aiConsentAt }),
      },
    })
    // Only what changed (a repeated yes re-stamps the time but changes nothing); null = unchanged.
    const aiChanged = (ctx.device.aiConsentAt !== null) !== (updated.aiConsentAt !== null)
    const voiceChanged = ctx.device.shareVoice !== updated.shareVoice
    if (aiChanged || voiceChanged) {
      await recordServerEvent(ctx.device.id, 'consent', {
        aiConsent: aiChanged ? updated.aiConsentAt !== null : null,
        shareVoice: voiceChanged ? updated.shareVoice : null,
      })
    }
    return deviceState(updated, flags)
  }),

  'device.attribution': deviceHandler<'device.attribution'>(attributionInput, async (input, ctx) =>
    resolveAttribution(ctx.device, input.token)
  ),

  config: deviceHandler<'config'>(noInput, async (_input, ctx) => {
    touchLastSeen(ctx.device)
    const flags = await getFlags()
    const origin = env.PUBLIC_ORIGIN
    const config: ClientConfig = {
      earsVendor: pickEarsVendor(flags) ?? flags.earsVendor,
      onDeviceEars: flags.onDeviceEars,
      model: flags.model,
      dialect: flags.dialect,
      freeFirstStorySec: flags.freeFirstStorySec,
      weeklyFreeSec: flags.weeklyFreeSec,
      purchasesPaused: flags.purchasesPaused,
      relayPaused: flags.relayPaused,
      readOnly: flags.readOnly,
      shopUrl: `${origin}/shop`,
      redeemUrl: `${origin}/redeem`,
      // `?app=1`: the in-app browser shows these with no site nav or footer (V-27).
      privacyUrl: `${origin}/privacy?app=1`,
      termsUrl: `${origin}/terms?app=1`,
      supportUrl: `${origin}/support?app=1`,
      deleteDataUrl: `${origin}/delete-my-data?app=1`,
      silenceNudgeMs: flags.silenceNudgeMs,
      silenceEndMs: flags.silenceEndMs,
    }
    return config
  }),

  'mask.list': deviceHandler<'mask.list'>(noInput, async () => ({ words: await getMaskWords() })),

  'session.start': deviceHandler<'session.start'>(sessionStartInput, async (input, ctx) =>
    sessions.startSession(ctx.device, input)
  ),

  'session.beat': deviceHandler<'session.beat'>(sessionBeatInput, async (input, ctx) =>
    sessions.beat(ctx.device, input.sessionId, input.listeningMs)
  ),

  'session.typed': deviceHandler<'session.typed'>(sessionTypedInput, async (input, ctx) =>
    sessions.typed(ctx.device, input.sessionId, input.text)
  ),

  'session.stop': deviceHandler<'session.stop'>(sessionStopInput, async (input, ctx) =>
    sessions.stopSession(ctx.device, input.sessionId, input.listeningMs, input.ended)
  ),

  'ears.token': deviceHandler<'ears.token'>(earsTokenInput, async (input, ctx) =>
    sessions.earsTokenFor(ctx.device, input.sessionId)
  ),
}
