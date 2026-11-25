/**
 * Fills a LOCAL database with plausible product data for the admin's Live, People, Funnel,
 * Acquisition and Errors pages: ~120 devices over the last 21 days with drop-off along the funnel
 * (server/admin/stages.ts), story sessions, call logs with word-free pictures, app and server events
 * of every kind (packages/shared/src/events.ts), purchases, shares, ledger grants and Apple Ads
 * attribution. No story words anywhere: pictures are kit lines with no quoted strings and no `say`.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/onceupon_admin bun apps/web/scripts/seed-admin.ts
 *     [--devices 120] [--days 21] [--seed 7722]   wipe the product tables, then fill them
 *     [--live]                                      then keep appending a live stream until Ctrl-C
 *     [--live --no-seed]                            stream onto what is already there
 *
 * Refuses any DATABASE_URL whose host isn't localhost. Wipes device, event, story_session, call_log,
 * ledger_entry, purchase, share and gift_code; keeps admin users, flags (except `adLabels`, which it
 * seeds) and the audit log.
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Prisma, PrismaClient } from '@prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import type {
  AppEventKind,
  AppEventProps,
  ServerEventKind,
  ServerEventProps,
} from '../../../packages/shared/src/events'
import type { EndReason } from '../../../packages/shared/src/api'
import { PACKS } from '../../../packages/shared/src/packs'

// ---------------------------------------------------------------- args + safety

const argv = process.argv.slice(2)
const flag = (name: string): boolean => argv.includes(name)
function numArg(name: string, fallback: number): number {
  const i = argv.indexOf(name)
  if (i < 0) return fallback
  const n = Number(argv[i + 1])
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} needs a positive number`)
  return n
}
if (flag('--help') || flag('-h')) {
  console.log(
    'usage: DATABASE_URL=postgresql://…@localhost:5432/onceupon_admin bun apps/web/scripts/seed-admin.ts [--devices 120] [--days 21] [--seed 7722] [--live] [--no-seed]'
  )
  process.exit(0)
}

const DEVICES = numArg('--devices', 120)
const DAYS = numArg('--days', 21)
const SEED = numArg('--seed', 7722)
const LIVE = flag('--live')
const NO_SEED = flag('--no-seed')

const dbUrl = process.env.DATABASE_URL
if (!dbUrl) {
  console.error('seed-admin: set DATABASE_URL to a local database (postgresql://postgres:postgres@localhost:5432/onceupon_admin)')
  process.exit(2)
}
const host = new URL(dbUrl).hostname
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
  console.error(`seed-admin: refusing DATABASE_URL on host "${host}": local databases only`)
  process.exit(2)
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: dbUrl }) })

// ---------------------------------------------------------------- randomness

class Rng {
  private s: number
  constructor(seed: number) {
    this.s = seed >>> 0
  }
  next(): number {
    // mulberry32
    this.s = (this.s + 0x6d2b79f5) >>> 0
    let t = this.s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1))
  }
  chance(p: number): boolean {
    return this.next() < p
  }
  pick<T>(arr: readonly T[]): T {
    const v = arr[Math.floor(this.next() * arr.length)]
    if (v === undefined) throw new Error('pick from an empty list')
    return v
  }
  id(prefix = 'c'): string {
    let s = prefix
    for (let i = 0; i < 24; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(this.next() * 36)]
    return s
  }
}

// Apple's Ad Services payload is arbitrary JSON and event props are typed objects: both go through
// this JSON check on the way into Prisma instead of a cast (nulls allowed below the top level).
const jsonInner: z.ZodType<Prisma.InputJsonValue | null> = z.lazy(() =>
  z.union([z.null(), z.string(), z.number(), z.boolean(), z.array(jsonInner), z.record(z.string(), jsonInner)])
)
const jsonValue: z.ZodType<Prisma.InputJsonValue> = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(jsonInner),
  z.record(z.string(), jsonInner),
])
const asJson = (v: unknown): Prisma.InputJsonValue => jsonValue.parse(v)

// ---------------------------------------------------------------- what the seed knows

const CAMPAIGN = { id: 2145180957, name: 'Squiggletale - Search - US', orgId: 8307670 }
const AD_GROUPS = [
  { id: 2145181101, keywords: [2145181201, 2145181202, 2145181203, 2145181204] },
  { id: 2145181102, keywords: [2145181211, 2145181212] },
] as const
const HAIKU = 'claude-haiku-5-5'
const SONNET = 'claude-sonnet-5-5'
const IOS_VERSIONS = ['1.0.0 (5)', '1.0.0 (5)', '1.0.0 (5)', '1.0.0 (4)'] as const
const WEB_BUILD = 'web-9320d60'
const STUDIO_BUILD = '9320d60'

/** Word-free kit pictures: one inner list per drawing call (no quoted strings, no `say` lines). */
const PICTURES: readonly (readonly (readonly string[])[])[] = [
  [
    ['place meadow', 'bunny 380', 'house 850 red'],
    ['dragon 850 330 purple yellow left fly', 'bunny 380 surprised'],
    ['carrot 560', 'move dragon 700 525 2 glide', 'rm carrot', 'fx hearts 540 300 80'],
    ['man badguy 1000 black angry left', 'move dragon 850 525 1 hop', 'fx burst 1000 400 80', 'rm badguy'],
    ['place bedroom night keep=bunny,dragon', 'bed 600', 'bunny 600 sleep sleepy in=bed', 'dragon 950 sleepy left'],
  ],
  [
    ['place sea', 'fish 600 orange happy'],
    ['whale 900 blue', 'fish 400 surprised'],
    ['move fish 750 525 1 hop', 'fx hearts 700 300 80'],
    ['place sea night keep=fish,whale'],
  ],
  [
    ['place space', 'rocket 600 red'],
    ['alien 900 green happy'],
    ['move rocket 800 300 2 glide', 'fx stars 800 250 120'],
    ['moon 1000 150'],
  ],
  [
    ['place farm', 'cow 350 brown', 'pig 850 pink happy'],
    ['horse 600 brown happy'],
    ['fx rain 600 200 80', 'pig 850 sad'],
    ['sun 1000 150', 'pig 850 happy'],
  ],
  [
    ['place castle', 'princess 600 pink happy'],
    ['dragon 950 330 green left fly', 'princess 600 surprised'],
    ['flame at=dragon', 'fx fire 600 400 120'],
    ['unicorn 300 white happy'],
    ['move unicorn 500 525 1 hop', 'fx sparkles 600 300 100'],
  ],
  [
    ['place meadow', 'cat 380 orange', 'tree 950'],
    ['puppy 700 brown happy'],
    ['hide cat tree'],
    ['move puppy 900 525 1 hop', 'fx hearts 900 300 80'],
  ],
]
const SKIP_WORDS = ['f*** him', 's*** head', 'kill the b****', 'd*** it', 'stupid a**'] as const
const JS_ERRORS = [
  { message: "TypeError: Cannot read properties of undefined (reading 'width')", source: 'app/assets/index.js', line: 1 },
  { message: 'AbortError: The operation was aborted.', source: null, line: null },
  { message: 'NotAllowedError: play() failed because the user did not interact', source: 'app/assets/index.js', line: 1 },
  { message: 'RangeError: Maximum call stack size exceeded', source: 'app/assets/stage.js', line: 1 },
] as const
const OVERLOADED = '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'
const API_ERROR = '500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}'

// ---------------------------------------------------------------- rows + sink

type DeviceRow = Prisma.DeviceCreateManyInput & { id: string }
type SessionRow = Prisma.StorySessionCreateManyInput & { id: string; startedAt: Date; endedAt: Date | null }
type CallRow = Prisma.CallLogCreateManyInput & { createdAt: Date }
type LedgerRow = Prisma.LedgerEntryCreateManyInput & { createdAt: Date }
type PurchaseRow = Prisma.PurchaseCreateManyInput & { createdAt: Date }
type ShareRow = Prisma.ShareCreateManyInput & { createdAt: Date }
type GiftRow = Prisma.GiftCodeCreateManyInput & { createdAt: Date }
type EventRow = Prisma.EventCreateManyInput & { at: Date }

interface Sink {
  event(row: EventRow): void
  session(row: SessionRow): void
  call(row: CallRow): void
  ledger(row: LedgerRow): void
  purchase(row: PurchaseRow): void
  share(row: ShareRow): void
  gift(row: GiftRow): void
}

class BatchSink implements Sink {
  events: EventRow[] = []
  sessions: SessionRow[] = []
  calls: CallRow[] = []
  ledgers: LedgerRow[] = []
  purchases: PurchaseRow[] = []
  shares: ShareRow[] = []
  gifts: GiftRow[] = []
  event(r: EventRow) {
    this.events.push(r)
  }
  session(r: SessionRow) {
    this.sessions.push(r)
  }
  call(r: CallRow) {
    this.calls.push(r)
  }
  ledger(r: LedgerRow) {
    this.ledgers.push(r)
  }
  purchase(r: PurchaseRow) {
    this.purchases.push(r)
  }
  share(r: ShareRow) {
    this.shares.push(r)
  }
  gift(r: GiftRow) {
    this.gifts.push(r)
  }
}

// ---------------------------------------------------------------- one device's life

type Attribution =
  | { kind: 'ads'; adGroupId: number; keywordId: number }
  | { kind: 'organic' }
  | { kind: 'pending' }
  | { kind: 'error' }

interface Plan {
  consentShown: boolean
  consented: boolean
  story: boolean
  picture: boolean
  secondStory: boolean
  returned: boolean
  paywall: boolean
  paid: boolean
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const usedCodes = new Set<string>()
function deviceCode(rng: Rng): string {
  for (;;) {
    let s = ''
    for (let i = 0; i < 8; i++) s += CODE_ALPHABET[Math.floor(rng.next() * CODE_ALPHABET.length)]
    if (!usedCodes.has(s)) {
      usedCodes.add(s)
      return s
    }
  }
}

const appKinds = new Set<string>()
const serverKinds = new Set<string>()

class DeviceSim {
  t: number
  seq = 0
  appSession = randomUUID()
  balance: number
  stories = 0
  picturesDrawn = 0
  /** Whether a drawing call landed (the free first story is spent on the first real drawing). */
  freeStoryUsed: boolean
  paying: boolean
  lastPack: string | null
  aiConsentAt: Date | null
  lastSeen: number

  constructor(
    readonly rng: Rng,
    readonly sink: Sink,
    readonly device: DeviceRow,
    start: number,
    /** Nothing is written at or after this time (batch: now minus a margin; live: never reached). */
    readonly cap: number,
    /** The day of the 2026 overload spike, as a day start (ms), when the batch has one. */
    readonly spikeDay: number | null,
    seq = 0
  ) {
    this.t = start
    this.seq = seq
    this.balance = device.balanceSec ?? 0
    this.freeStoryUsed = device.freeStoryUsed ?? false
    this.paying = device.paying ?? false
    this.lastPack = device.lastPack ?? null
    this.aiConsentAt = device.aiConsentAt instanceof Date ? device.aiConsentAt : null
    this.lastSeen = start
  }

  get platform(): string {
    return this.device.platform
  }
  get appVersion(): string | null {
    return this.device.appVersion ?? null
  }
  open(): boolean {
    return this.t < this.cap
  }
  wait(minMs: number, maxMs: number): void {
    this.t += this.rng.int(minMs, maxMs)
  }

  app<K extends AppEventKind>(kind: K, props: AppEventProps[K], sessionId: string | null = null): void {
    if (!this.open()) return
    appKinds.add(kind)
    this.seq += 1
    const at = new Date(this.t)
    this.sink.event({
      uid: randomUUID(),
      deviceId: this.device.id,
      source: 'app',
      kind,
      appSession: this.appSession,
      sessionId,
      seq: this.seq,
      at,
      receivedAt: new Date(this.t + this.rng.int(40, 1500)),
      appVersion: this.platform === 'web' ? WEB_BUILD : this.appVersion,
      props: asJson(props),
    })
    this.lastSeen = Math.max(this.lastSeen, this.t)
    this.t += this.rng.int(150, 1200)
  }

  server<K extends ServerEventKind>(kind: K, props: ServerEventProps[K], rowId: string, sessionId: string | null = null): void {
    if (!this.open()) return
    serverKinds.add(kind)
    const at = new Date(this.t)
    this.sink.event({
      uid: `${kind}:${rowId}`,
      deviceId: this.device.id,
      source: 'server',
      kind,
      appSession: null,
      sessionId,
      seq: null,
      at,
      receivedAt: at,
      appVersion: this.appVersion,
      props: asJson(props),
    })
    this.lastSeen = Math.max(this.lastSeen, this.t)
  }

  ledger(kind: string, seconds: number, ref: string | null): void {
    if (!this.open()) return
    this.balance += seconds
    this.sink.ledger({
      id: this.rng.id(),
      deviceId: this.device.id,
      kind,
      seconds,
      balanceAfter: this.balance,
      ref,
      createdAt: new Date(this.t),
    })
  }

  // ------------------------------------------------------------ install + onboarding

  install(attr: Attribution): void {
    this.server(
      'device_new',
      { platform: this.platform, appVersion: this.appVersion, storefront: this.device.storefront ?? null },
      this.device.id
    )
    const grantId = this.rng.id()
    this.ledger('grant_first', 300, null)
    this.server('grant', { kind: 'grant_first', seconds: 300 }, grantId)
    if (this.platform !== 'ios') return
    this.wait(800, 4000)
    if (attr.kind === 'ads') {
      this.server(
        'attribution',
        { status: 'attributed', campaignId: CAMPAIGN.id, adGroupId: attr.adGroupId, keywordId: attr.keywordId, conversionType: 'Download' },
        this.device.id
      )
    } else if (attr.kind === 'organic') {
      this.server('attribution', { status: 'organic', campaignId: null, adGroupId: null, keywordId: null, conversionType: null }, this.device.id)
    } else if (attr.kind === 'error') {
      this.server('attribution', { status: 'error', campaignId: null, adGroupId: null, keywordId: null, conversionType: null }, this.device.id)
    }
  }

  launch(firstLaunch: boolean, cold: boolean): void {
    this.appSession = randomUUID()
    this.app('app_open', {
      cold,
      firstLaunch,
      shell: this.platform === 'ios' ? this.appVersion : null,
      build: STUDIO_BUILD,
      online: true,
    })
  }

  onboarding(plan: Plan): void {
    this.launch(true, true)
    this.app('screen', { name: 'intro' })
    const pages = plan.consentShown ? 5 : this.rng.int(1, 5)
    for (let p = 0; p < pages; p++) {
      this.app('intro_page', { page: p })
      this.wait(2500, 9000)
    }
    this.app('intro_end', { finished: pages === 5, pagesSeen: pages })
    if (!plan.consentShown) {
      this.app('app_background', { foregroundMs: this.rng.int(20000, 90000) })
      return
    }
    this.app('screen', { name: 'story' })
    this.app('consent_card', { action: 'shown' })
    this.wait(3000, 20000)
    if (!plan.consented) {
      if (this.rng.chance(0.6)) this.app('consent_card', { action: 'declined' })
      this.app('app_background', { foregroundMs: this.rng.int(30000, 120000) })
      return
    }
    this.app('gate', { action: 'shown', purpose: 'parent' })
    if (this.rng.chance(0.15)) this.app('gate', { action: 'failed', purpose: 'parent' })
    this.app('gate', { action: 'passed', purpose: 'parent' })
    this.app('consent_card', { action: 'accepted' })
    if (!this.open()) return
    this.aiConsentAt = new Date(this.t)
    this.server('consent', { aiConsent: true, shareVoice: false }, this.rng.id())
  }

  /** The mic permission prompt; false when the grown-up says no (no story then). */
  micPermission(allow: boolean): boolean {
    this.app('mic_permission', { result: allow ? 'granted' : this.rng.chance(0.9) ? 'denied' : 'error' })
    if (!allow) return false
    if (this.platform === 'ios') {
      if (this.rng.chance(0.06)) this.app('ears', { vendor: 'apple', action: 'error', code: this.rng.pick(['speech_unavailable', 'not_authorized', 'asset_missing']) })
      this.app('ears', { vendor: 'apple', action: 'ready', code: null })
    } else {
      this.app('ears', { vendor: 'browser', action: 'ready', code: null })
    }
    return true
  }

  // ------------------------------------------------------------ one story

  /**
   * Tell one story. `draws` false: every call fails or passes (the device never gets a picture).
   * `exhaust`: keep going until the balance runs out. Returns whether a story was written.
   */
  story(opts: { draws: boolean; exhaust: boolean; ears: 'apple' | 'browser' }): boolean {
    if (this.t + 20 * 60_000 > this.cap) return false
    if (this.aiConsentAt === null) {
      this.server('refused', { code: 'consent_required', where: 'session' }, this.rng.id())
      return false
    }
    const unmetered = this.device.comped === true
    if (this.balance <= 0 && !unmetered) {
      this.server('refused', { code: 'exhausted', where: 'session' }, this.rng.id())
      this.app('paywall', { action: 'shown', reason: 'sleepy' })
      return false
    }
    const sessionId = this.rng.id()
    const storyId = randomUUID()
    const picture = this.rng.pick(PICTURES)
    const model = this.paying || unmetered ? SONNET : HAIKU
    this.app('story_new', {})
    this.app('screen', { name: 'story' })
    this.app('mic', { action: 'open' }, sessionId)
    const startedAt = this.t
    this.server('story_start', { ears: opts.ears, model, remainingSec: this.balance }, sessionId, sessionId)

    // How long the child talks: charged seconds are mic-open time.
    // A free device that would run out mid-story stops a little short unless this story is the one
    // that runs it dry (`exhaust`); a paying device just runs out.
    let want = this.rng.int(35, 220)
    let exhausted = false
    if (!unmetered && (opts.exhaust || want >= this.balance)) {
      const short = this.balance - this.rng.int(5, 40)
      if (opts.exhaust || this.paying || short < 20) {
        want = this.balance
        exhausted = true
      } else {
        want = short
      }
    }
    const charged = Math.max(1, want)
    const end = startedAt + charged * 1000 + this.rng.int(2000, 15000)

    let calls = 0
    let typedSec = 0
    let beat = 0
    const spike = this.spikeDay !== null && startedAt >= this.spikeDay && startedAt < this.spikeDay + 86_400_000
    while (this.t < end && beat < picture.length + 8) {
      this.wait(3000, 11000)
      if (this.t >= end) break
      const lines = picture[beat % picture.length] ?? ['pass']
      beat += 1
      calls += 1
      this.draw(sessionId, model, lines, { draws: opts.draws, spike, first: calls === 1 })
      if (this.rng.chance(0.08)) this.app('page_turn', { page: Math.min(beat, 6) }, sessionId)
      if (this.rng.chance(0.05)) {
        this.app('typed', { action: 'open', words: 0 }, sessionId)
        const words = this.rng.int(2, 12)
        this.app('typed', { action: 'send', words }, sessionId)
        const sec = Math.ceil(words / 2.5)
        typedSec += sec
        this.server('typed_charged', { chargedSec: sec }, this.rng.id(), sessionId)
      }
      if (this.rng.chance(0.02)) this.server('refused', { code: 'cap', where: 'draw' }, this.rng.id(), sessionId)
      if (this.rng.chance(0.01)) this.app('offline', { online: false })
      if (this.rng.chance(0.008)) {
        const e = this.rng.pick(JS_ERRORS)
        this.app('js_error', { kind: e.source ? 'error' : 'rejection', message: e.message, source: e.source, line: e.line })
      }
    }
    if (!this.open()) return true
    this.t = Math.max(this.t, end)

    let reason: EndReason | null
    let status: 'closed' | 'exhausted'
    if (exhausted) {
      reason = 'sleepy'
      status = 'exhausted'
      this.server('exhausted', { remainingSec: 0 }, this.rng.id(), sessionId)
      this.app('paywall', { action: 'shown', reason: 'sleepy' })
    } else {
      reason = this.rng.chance(0.08) ? null : this.rng.chance(0.7) ? 'the-end' : 'silence'
      status = 'closed'
    }
    this.app('mic', { action: 'pause' }, sessionId)
    const listenedMs = (charged - Math.min(typedSec, charged)) * 1000
    const debit = unmetered ? 0 : Math.min(charged, this.balance)
    if (debit > 0) this.ledger('debit', -debit, sessionId)
    this.server('story_end', { reason, chargedSec: charged, listenedMs, typedSec, calls }, sessionId, sessionId)
    this.sink.session({
      id: sessionId,
      deviceId: this.device.id,
      storyId,
      earsVendor: opts.ears,
      status,
      endReason: reason,
      chargedSec: charged,
      listenedMs,
      typedSec,
      startedAt: new Date(startedAt),
      lastBeatAt: new Date(this.t),
      endedAt: new Date(this.t),
    })
    this.stories += 1

    // After the story: the shelf, sometimes a replay, a share, a delete.
    this.wait(2000, 8000)
    this.app('screen', { name: 'shelf' })
    this.app('shelf', { stories: this.stories })
    if (this.rng.chance(0.3)) {
      this.app('replay_open', {})
      this.app('screen', { name: 'replay' })
    }
    if (status === 'closed' && this.rng.chance(0.12)) this.shareStory(storyId, picture)
    if (this.rng.chance(0.04)) this.app('story_delete', {})
    return true
  }

  draw(sessionId: string, model: string, lines: readonly string[], o: { draws: boolean; spike: boolean; first: boolean }): void {
    if (!this.open()) return
    const callId = this.rng.id()
    const r = this.rng.next()
    const pErr = o.spike ? 0.18 : 0.06
    let outcome: 'drew' | 'pass' | 'skip' | 'error'
    let error: string | null = null
    if (!o.draws) {
      outcome = this.rng.chance(0.6) ? 'error' : 'pass'
      if (outcome === 'error') error = this.rng.pick([OVERLOADED, 'slow', 'aborted'])
    } else if (r < pErr) {
      outcome = 'error'
      const e = this.rng.next()
      error = o.spike || e < 0.4 ? OVERLOADED : e < 0.7 ? 'aborted' : e < 0.88 ? 'slow' : e < 0.94 ? 'refusal' : API_ERROR
    } else if (r < pErr + 0.02) {
      outcome = 'skip'
    } else if (r < pErr + 0.1 && !o.first) {
      outcome = 'pass'
    } else {
      outcome = 'drew'
    }
    const sonnet = model === SONNET
    const input = this.rng.int(2200, 4200)
    const cached = outcome === 'error' && error === OVERLOADED ? 0 : Math.floor(input * (o.first ? 0 : 0.85))
    const firstTokenMs =
      error === OVERLOADED || error === 'slow' || error === API_ERROR ? null : this.rng.int(sonnet ? 600 : 350, sonnet ? 1900 : 1300) + (this.rng.chance(0.05) ? this.rng.int(800, 2500) : 0)
    const totalMs =
      error === 'slow' ? this.rng.int(6000, 6400) : error === OVERLOADED ? this.rng.int(200, 900) : (firstTokenMs ?? 0) + this.rng.int(300, 2600)
    const drawnLines = outcome === 'drew' ? lines : outcome === 'pass' ? ['pass'] : outcome === 'skip' ? ['skip'] : []
    const outputTokens = outcome === 'drew' ? 9 + lines.join(' ').length / 3 : outcome === 'error' ? (error === 'aborted' ? this.rng.int(0, 20) : 0) : 3
    const costMicros =
      error === OVERLOADED || error === API_ERROR ? 0 : Math.round((sonnet ? 3.2 : 1.1) * (input - cached + cached * 0.1 + Math.ceil(outputTokens) * 5))
    const skipWords = outcome === 'skip' ? this.rng.pick(SKIP_WORDS) : null
    const restart = o.first && this.rng.chance(0.05)
    this.sink.call({
      id: callId,
      deviceId: this.device.id,
      sessionId,
      model,
      dialect: 'kit',
      inputTokens: input,
      cachedTokens: cached,
      cacheWrite: o.first ? input : 0,
      outputTokens: Math.ceil(outputTokens),
      costMicros,
      firstTokenMs,
      totalMs,
      lines: drawnLines.length,
      restart,
      skip: outcome === 'skip',
      skipWords,
      picture: outcome === 'drew' ? lines.join('\n') : null,
      error,
      createdAt: new Date(this.t),
    })
    this.server(
      'draw',
      {
        callId,
        outcome,
        lines: drawnLines.length,
        error: error === null ? null : error.startsWith('529') ? 'overloaded_error' : error.startsWith('500') ? 'api_error' : error,
        firstTokenMs,
        totalMs,
        costMicros,
        model,
        restart,
      },
      callId,
      sessionId
    )
    if (outcome === 'drew') {
      this.picturesDrawn += 1
      this.freeStoryUsed = true
    }
    if (outcome === 'error' && error !== 'aborted') {
      this.app('draw_error', { code: error === 'slow' ? 'slow' : 'upstream', afterMs: totalMs }, sessionId)
    }
    this.t += totalMs
  }

  shareStory(storyId: string, picture: readonly (readonly string[])[]): void {
    if (!this.open()) return
    const shareId = this.rng.id('').slice(0, 12)
    const withVoice = this.rng.chance(0.3)
    this.app('screen', { name: 'share' })
    this.app('share', { action: this.rng.pick(['card', 'link', 'sheet'] as const), withVoice })
    const now = this.t
    let t = 0
    const events: Array<{ k: 'cmd'; t: number; line: string } | { k: 'end'; t: number }> = []
    for (const beat of picture) {
      t += 4000
      for (const line of beat) events.push({ k: 'cmd', t, line })
    }
    events.push({ k: 'end', t: t + 1000 })
    this.sink.share({
      id: shareId,
      deviceId: this.device.id,
      storyId,
      title: 'Story',
      childName: null,
      record: asJson({ id: storyId, title: 'Story', createdAt: now, updatedAt: now, seed: 1, cover: null, dialect: 'kit', events }),
      views: this.rng.int(0, 14),
      createdAt: new Date(now),
      expiresAt: new Date(now + 90 * 86_400_000),
    })
    this.server('share_created', { shareId, hasVoice: false }, shareId)
    if (this.rng.chance(0.15)) {
      this.wait(60_000, 3_600_000)
      this.app('share', { action: 'unpublish', withVoice: false })
      this.server('share_unpublished', { shareId }, `${shareId}:u`)
    }
  }

  // ------------------------------------------------------------ money

  buy(environment: 'Production' | 'Sandbox'): void {
    const pack = this.rng.pick(PACKS)
    this.app('gate', { action: 'shown', purpose: 'purchase' })
    this.app('gate', { action: 'passed', purpose: 'purchase' })
    this.app('purchase', { action: 'start', packId: pack.id, code: null })
    this.wait(4000, 25000)
    if (this.rng.chance(0.25)) {
      this.app('purchase', { action: 'cancel', packId: pack.id, code: null })
      this.app('purchase', { action: 'start', packId: pack.id, code: null })
      this.wait(4000, 15000)
    }
    if (!this.open()) return
    const purchaseId = this.rng.id()
    const iap = this.platform === 'ios'
    const fee = iap ? Math.round(pack.priceCents * 0.15) : Math.round(pack.priceCents * 0.029 + 30)
    this.sink.purchase({
      id: purchaseId,
      deviceId: this.device.id,
      channel: iap ? 'iap' : 'stripe',
      packId: pack.id,
      seconds: pack.seconds,
      grossCents: pack.priceCents,
      feeCents: fee,
      netCents: pack.priceCents - fee,
      externalId: iap ? `2000001${this.rng.int(10_000_000, 99_999_999)}` : `cs_test_${this.rng.id('')}`,
      originalTransactionId: iap ? `2000001${this.rng.int(10_000_000, 99_999_999)}` : null,
      environment: iap ? environment : null,
      createdAt: new Date(this.t),
    })
    this.ledger('purchase', pack.seconds, purchaseId)
    this.server(
      'purchase_credited',
      { channel: iap ? 'iap' : 'stripe', packId: pack.id, grossCents: pack.priceCents, environment: iap ? environment : null },
      purchaseId
    )
    this.app('purchase', { action: 'success', packId: pack.id, code: null })
    this.app('paywall', { action: 'closed', reason: 'sleepy' })
    this.paying = true
    this.lastPack = pack.id
  }

  redeemGift(ok: boolean): void {
    this.app('screen', { name: 'parent' })
    if (!ok) {
      this.app('gift_redeem', { result: 'fail', code: 'invalid_code' })
      return
    }
    if (!this.open()) return
    const pack = this.rng.pick(PACKS)
    const giftId = this.rng.id()
    const code = Array.from({ length: 3 }, () => deviceCode(this.rng).slice(0, 4)).join('-')
    this.sink.gift({
      id: giftId,
      code,
      packId: pack.id,
      seconds: pack.seconds,
      grossCents: pack.priceCents,
      feeCents: Math.round(pack.priceCents * 0.029 + 30),
      redeemedAt: new Date(this.t),
      redeemedByDeviceId: this.device.id,
      createdAt: new Date(this.t - 3 * 86_400_000),
    })
    const purchaseId = this.rng.id()
    this.sink.purchase({
      id: purchaseId,
      deviceId: this.device.id,
      channel: 'gift',
      packId: pack.id,
      seconds: pack.seconds,
      grossCents: 0,
      feeCents: 0,
      netCents: 0,
      externalId: `gift:${giftId}`,
      giftCodeId: giftId,
      createdAt: new Date(this.t),
    })
    this.ledger('redeem', pack.seconds, giftId)
    this.app('gift_redeem', { result: 'ok', code: null })
    this.server('gift_redeemed', { packId: pack.id, seconds: pack.seconds }, giftId)
    this.paying = true
    this.lastPack = pack.id
  }

  background(): void {
    this.app('app_background', { foregroundMs: this.rng.int(60_000, 900_000) })
  }

  /** Come back after a gap (≥ 6 h when it counts as "returned"). */
  comeBack(gapMs: number): void {
    this.t += gapMs
    if (!this.open()) return
    const cold = this.rng.chance(0.6)
    if (cold) this.launch(false, true)
    else {
      this.appSession = randomUUID()
      this.app('app_foreground', {})
      this.app('app_open', { cold: false, firstLaunch: false, shell: this.platform === 'ios' ? this.appVersion : null, build: STUDIO_BUILD, online: true })
    }
    if (this.rng.chance(0.1)) this.app('offline', { online: true })
    // The weekly top-up (free devices only).
    if (!this.paying && this.balance < 180 && gapMs > 2 * 86_400_000) {
      const add = 180 - this.balance
      const id = this.rng.id()
      this.ledger('grant_weekly', add, null)
      this.server('grant', { kind: 'grant_weekly', seconds: add }, id)
    }
  }

  deviceRow(): DeviceRow {
    return {
      ...this.device,
      balanceSec: this.balance,
      freeStoryUsed: this.freeStoryUsed,
      paying: this.paying,
      lastPack: this.lastPack,
      aiConsentAt: this.aiConsentAt,
      lastSeenAt: new Date(Math.min(this.lastSeen, this.cap)),
    }
  }
}

// ---------------------------------------------------------------- the batch

function attributionJson(a: Attribution, clickAt: number): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (a.kind === 'ads') {
    return asJson({
      attribution: true,
      orgId: CAMPAIGN.orgId,
      campaignId: CAMPAIGN.id,
      conversionType: 'Download',
      clickDate: new Date(clickAt).toISOString().slice(0, 16) + 'Z',
      adGroupId: a.adGroupId,
      countryOrRegion: 'US',
      keywordId: a.keywordId,
      adId: 542370539,
    })
  }
  if (a.kind === 'organic') return { attribution: false }
  return Prisma.DbNull
}

function planFor(rng: Rng, ads: boolean): Plan {
  const consentShown = rng.chance(0.86)
  const consented = consentShown && rng.chance(ads ? 0.66 : 0.74)
  const story = consented && rng.chance(0.86)
  const picture = story && rng.chance(0.93)
  const secondStory = picture && rng.chance(0.55)
  const returned = story && rng.chance(0.42)
  const paywall = secondStory && rng.chance(0.6)
  const paid = paywall && rng.chance(0.7)
  return { consentShown, consented, story, picture, secondStory, returned, paywall, paid }
}

function newDevice(rng: Rng, platform: 'ios' | 'web', createdAt: number, attribution: Prisma.InputJsonValue | typeof Prisma.DbNull): DeviceRow {
  const id = rng.id()
  return {
    id,
    code: deviceCode(rng),
    installId: randomUUID(),
    tokenHash: `seed-${id}-${rng.id('')}`,
    platform,
    appVersion: platform === 'ios' ? rng.pick(IOS_VERSIONS) : null,
    storefront: platform === 'ios' ? 'USA' : null,
    balanceSec: 0,
    attribution,
    createdAt: new Date(createdAt),
    lastSeenAt: new Date(createdAt),
  }
}

/** Simulate one iOS (or web-with-stories) device from install to its last visit. */
function liveOut(sim: DeviceSim, plan: Plan, attr: Attribution, environment: 'Production' | 'Sandbox'): void {
  const ears = sim.platform === 'ios' ? 'apple' : 'browser'
  sim.install(attr)
  sim.wait(1000, 5000)
  sim.onboarding(plan)
  if (!plan.consented) return
  if (!sim.micPermission(plan.story)) {
    sim.background()
    return
  }
  if (!plan.story) return
  sim.story({ draws: plan.picture, exhaust: plan.paywall && !plan.secondStory, ears })
  if (plan.secondStory) {
    sim.wait(20_000, 300_000)
    sim.story({ draws: true, exhaust: plan.paywall && !plan.returned, ears })
  }
  if (plan.paywall && !plan.returned && plan.paid) sim.buy(environment)
  if (sim.rng.chance(0.05)) sim.app('restore', { result: sim.rng.pick(['none', 'fail'] as const), credited: 0 })
  sim.background()
  if (!plan.returned) return
  sim.comeBack(sim.rng.int(6 * 3_600_000 + 60_000, 5 * 86_400_000))
  const more = sim.rng.int(1, 4)
  for (let i = 0; i < more; i++) {
    const last = i === more - 1
    const told = sim.story({ draws: true, exhaust: plan.paywall && last, ears })
    if (!told) break
    sim.wait(30_000, 600_000)
  }
  if (plan.paid && plan.paywall) sim.buy(environment)
  if (sim.paying) {
    sim.wait(60_000, 3_600_000)
    sim.story({ draws: true, exhaust: false, ears })
  }
  sim.background()
}

async function seed(): Promise<void> {
  const rng = new Rng(SEED)
  const now = Date.now()
  const cap = now - 10 * 60_000
  const dayMs = 86_400_000
  const today = Math.floor(now / dayMs) * dayMs
  const firstDay = today - (DAYS - 1) * dayMs
  const spikeDay = today - 4 * dayMs
  const adsFrom = today - Math.min(12, DAYS - 1) * dayMs
  const sink = new BatchSink()
  const devices: DeviceRow[] = []

  const webBots = Math.round(DEVICES * 0.1)
  const webStory = Math.round(DEVICES * 0.07)
  const ios = DEVICES - webBots - webStory

  // Web bots: a crawler that loads /app/ at 04:54 UTC, registers, and does nothing else.
  for (let i = 0; i < webBots; i++) {
    const day = today - rng.int(0, DAYS - 1) * dayMs
    const at = Math.min(day + (4 * 60 + 54) * 60_000 + rng.int(0, 50_000), cap - 60_000)
    const d = newDevice(rng, 'web', at, Prisma.DbNull)
    const sim = new DeviceSim(rng, sink, d, at, cap, null)
    sim.install({ kind: 'pending' })
    devices.push(sim.deviceRow())
  }

  // Web devices that told stories (the site's "try it" and the dev studio).
  for (let i = 0; i < webStory; i++) {
    const at = Math.min(firstDay + rng.int(0, DAYS * dayMs), cap - 3 * 3_600_000)
    const d = newDevice(rng, 'web', at, Prisma.DbNull)
    const sim = new DeviceSim(rng, sink, d, at, cap, spikeDay)
    const plan: Plan = { consentShown: true, consented: true, story: true, picture: true, secondStory: rng.chance(0.4), returned: rng.chance(0.3), paywall: false, paid: false }
    liveOut(sim, plan, { kind: 'pending' }, 'Production')
    if (i === 0) sim.redeemGift(true)
    if (i === 1) {
      sim.redeemGift(false)
      sim.app('paywall', { action: 'shown', reason: 'rebuy' })
      sim.buy('Production')
    }
    devices.push(sim.deviceRow())
  }

  // iOS installs: more recent days get more, and Apple Ads adds its own from the campaign start.
  for (let i = 0; i < ios; i++) {
    const recent = rng.next() < 0.55
    const span = recent ? Math.min(12, DAYS) : DAYS
    let dayOffset = Math.floor(Math.pow(rng.next(), recent ? 1 : 1.4) * span)
    // Today is only part of a day.
    if (dayOffset === 0 && rng.chance(0.6)) dayOffset = 1
    const day = today - dayOffset * dayMs
    // US afternoon and evening (UTC 14:00–04:00).
    const latest = cap - 2 * 3_600_000
    let at = day + (14 * 60 + rng.int(0, 14 * 60)) * 60_000
    if (at > latest) at = day + rng.int(0, Math.max(0, latest - day))
    let attr: Attribution
    const roll = rng.next()
    if (at >= adsFrom && roll < 0.5) {
      const g = rng.pick(AD_GROUPS)
      attr = { kind: 'ads', adGroupId: g.id, keywordId: rng.pick(g.keywords) }
    } else if (roll < 0.82) attr = { kind: 'organic' }
    else if (roll < 0.94) attr = { kind: 'pending' }
    else attr = { kind: 'error' }
    const d = newDevice(rng, 'ios', at, attributionJson(attr, at - rng.int(60_000, 600_000)))
    if (i === 3) {
      d.comped = true
      d.compedReason = 'friend of the house'
    }
    if (i === 7) {
      d.blocked = true
      d.blockedReason = 'test device'
    }
    const sim = new DeviceSim(rng, sink, d, at, cap, spikeDay)
    const plan = planFor(rng, attr.kind === 'ads')
    if (i === 3) Object.assign(plan, { consentShown: true, consented: true, story: true, picture: true, secondStory: true, returned: true })
    liveOut(sim, plan, attr, rng.chance(0.2) ? 'Sandbox' : 'Production')
    if (i === 7) sim.server('refused', { code: 'blocked', where: 'draw' }, rng.id())
    if (i === 11) sim.server('refused', { code: 'paused', where: 'ears' }, rng.id())
    if (i === 13) sim.server('refused', { code: 'exhausted', where: 'typed' }, rng.id())
    devices.push(sim.deviceRow())
  }

  // Every kind, or the seed is lying to the pages that read it.
  const ALL_APP: readonly AppEventKind[] = [
    'app_open', 'app_foreground', 'app_background', 'screen', 'intro_page', 'intro_end', 'consent_card', 'gate',
    'mic_permission', 'mic', 'ears', 'story_new', 'page_turn', 'typed', 'draw_error', 'paywall', 'purchase',
    'restore', 'gift_redeem', 'shelf', 'replay_open', 'story_delete', 'share', 'offline', 'js_error',
  ]
  const ALL_SERVER: readonly ServerEventKind[] = [
    'device_new', 'consent', 'story_start', 'story_end', 'draw', 'typed_charged', 'exhausted', 'refused', 'grant',
    'purchase_credited', 'gift_redeemed', 'share_created', 'share_unpublished', 'attribution',
  ]
  const missing = [...ALL_APP.filter((k) => !appKinds.has(k)), ...ALL_SERVER.filter((k) => !serverKinds.has(k))]
  if (missing.length) throw new Error(`seed-admin: no events of kind ${missing.join(', ')} (try another --seed)`)

  console.log(`seed-admin: wiping product tables on ${host}…`)
  await prisma.$executeRawUnsafe(
    'TRUNCATE event, call_log, story_session, ledger_entry, share, purchase, gift_code, device RESTART IDENTITY CASCADE'
  )

  const chunks = async <T>(rows: T[], size: number, write: (part: T[]) => Promise<unknown>): Promise<void> => {
    for (let i = 0; i < rows.length; i += size) await write(rows.slice(i, i + size))
  }
  await chunks(devices, 500, (data) => prisma.device.createMany({ data }))
  await chunks(sink.gifts, 500, (data) => prisma.giftCode.createMany({ data }))
  await chunks(sink.sessions, 1000, (data) => prisma.storySession.createMany({ data }))
  await chunks(sink.calls, 1000, (data) => prisma.callLog.createMany({ data }))
  await chunks(sink.ledgers, 1000, (data) => prisma.ledgerEntry.createMany({ data }))
  await chunks(sink.purchases, 500, (data) => prisma.purchase.createMany({ data }))
  await chunks(sink.shares, 500, (data) => prisma.share.createMany({ data }))
  const events = [...sink.events].sort((a, b) => a.at.getTime() - b.at.getTime())
  await chunks(events, 2000, (data) => prisma.event.createMany({ data }))

  // Names and typed spend for the Acquisition table (the admin edits these; server/admin/acquisition.ts).
  const adLabels: Record<string, { name: string | null; spendUsd: number | null }> = {
    [`campaign:${CAMPAIGN.id}`]: { name: CAMPAIGN.name, spendUsd: 61.4 },
    [`adgroup:${AD_GROUPS[0].id}`]: { name: 'Parents and brand, exact', spendUsd: null },
  }
  await prisma.flag.upsert({
    where: { key: 'adLabels' },
    create: { key: 'adLabels', value: adLabels, updatedBy: 'seed' },
    update: { value: adLabels, updatedBy: 'seed', updatedAt: new Date() },
  })

  console.log(
    `seed-admin: ${devices.length} devices (${ios} ios, ${webStory} web with stories, ${webBots} web bots), ` +
      `${sink.sessions.length} stories, ${sink.calls.length} calls, ${events.length} events, ` +
      `${sink.purchases.length} purchases, ${sink.shares.length} shares, ${sink.ledgers.length} ledger rows`
  )
}

// ---------------------------------------------------------------- live

/** One timed write. */
type Op = { at: number; run: () => Promise<unknown> }

/** Sessions the stream opened and hasn't closed yet: closed on Ctrl-C so none is left "open" forever. */
const liveOpen = new Set<string>()

/** Turns a device's simulated rows into writes due at their own times (sessions open, beat, close). */
class LiveSink implements Sink {
  ops: Op[] = []
  constructor(readonly rng: Rng) {}
  private add(at: Date | number, run: () => Promise<unknown>): void {
    this.ops.push({ at: typeof at === 'number' ? at : at.getTime(), run })
  }
  event(r: EventRow) {
    this.add(r.at, () => prisma.event.createMany({ data: [r], skipDuplicates: true }))
  }
  session(r: SessionRow) {
    const start = r.startedAt.getTime()
    const end = r.endedAt?.getTime() ?? start
    this.add(start, () => {
      liveOpen.add(r.id)
      return prisma.storySession.create({
        data: { ...r, status: 'open', endReason: null, chargedSec: 0, listenedMs: 0, typedSec: 0, lastBeatAt: r.startedAt, endedAt: null },
      })
    })
    for (let t = start + 15_000; t < end; t += 15_000) {
      const charged = Math.round((t - start) / 1000)
      this.add(t, () =>
        prisma.storySession.update({
          where: { id: r.id },
          data: { lastBeatAt: new Date(t), chargedSec: Math.min(charged, r.chargedSec ?? charged), listenedMs: Math.min(charged * 1000, r.listenedMs ?? 0) },
        })
      )
    }
    this.add(end, () => {
      liveOpen.delete(r.id)
      return prisma.storySession.update({ where: { id: r.id }, data: { ...r, id: undefined } })
    })
  }
  call(r: CallRow) {
    // The call row lands before its session's first beat in real life; keep the session first.
    this.add(r.createdAt.getTime() + 1, () => prisma.callLog.create({ data: r }))
  }
  ledger(r: LedgerRow) {
    this.add(r.createdAt, () => prisma.ledgerEntry.create({ data: r }))
  }
  purchase(r: PurchaseRow) {
    this.add(r.createdAt, () => prisma.purchase.create({ data: r }))
  }
  share(r: ShareRow) {
    this.add(r.createdAt, () => prisma.share.create({ data: r }))
  }
  gift(r: GiftRow) {
    this.add(r.createdAt, () => prisma.giftCode.create({ data: r }))
  }
}

const liveDevice = z.object({
  id: z.string(),
  code: z.string(),
  installId: z.string(),
  tokenHash: z.string(),
  platform: z.string(),
  appVersion: z.string().nullable(),
  storefront: z.string().nullable(),
  balanceSec: z.number(),
  freeStoryUsed: z.boolean(),
  paying: z.boolean(),
  comped: z.boolean(),
  lastPack: z.string().nullable(),
  aiConsentAt: z.date().nullable(),
  createdAt: z.date(),
  lastSeenAt: z.date(),
})

async function live(): Promise<void> {
  const rng = new Rng(Date.now() & 0xffffffff)
  const queue: Op[] = []
  const busy = new Set<string>()
  let stop = false
  process.on('SIGINT', () => {
    stop = true
  })
  process.on('SIGTERM', () => {
    stop = true
  })

  async function startOne(): Promise<void> {
    const sink = new LiveSink(rng)
    const now = Date.now()
    const fresh = rng.chance(0.25)
    let deviceId: string
    let finalRow: () => DeviceRow
    if (fresh) {
      const ads = rng.chance(0.5)
      const g = rng.pick(AD_GROUPS)
      const attr: Attribution = ads ? { kind: 'ads', adGroupId: g.id, keywordId: rng.pick(g.keywords) } : { kind: 'organic' }
      const d = newDevice(rng, 'ios', now, attributionJson(attr, now - 120_000))
      await prisma.device.create({ data: d })
      const sim = new DeviceSim(rng, sink, d, now, Number.POSITIVE_INFINITY, null)
      const plan: Plan = { consentShown: true, consented: rng.chance(0.8), story: true, picture: true, secondStory: false, returned: false, paywall: false, paid: false }
      sim.install(attr)
      sim.onboarding(plan)
      if (plan.consented && sim.micPermission(true)) sim.story({ draws: true, exhaust: false, ears: 'apple' })
      sim.background()
      deviceId = d.id
      finalRow = () => sim.deviceRow()
    } else {
      const candidates = await prisma.device.findMany({
        where: { platform: 'ios', aiConsentAt: { not: null }, blocked: false, id: { notIn: [...busy] } },
        take: 40,
        orderBy: { lastSeenAt: 'desc' },
      })
      if (candidates.length === 0) return
      const d = liveDevice.parse(rng.pick(candidates))
      const seqRow = await prisma.event.aggregate({ where: { deviceId: d.id }, _max: { seq: true } })
      const row: DeviceRow = { ...d }
      const sim = new DeviceSim(rng, sink, row, now, Number.POSITIVE_INFINITY, null, seqRow._max.seq ?? 0)
      if (sim.balance < 60 && !sim.paying && !row.comped) {
        sim.ledger('admin', 600, null)
      }
      sim.comeBack(0)
      sim.story({ draws: true, exhaust: false, ears: 'apple' })
      sim.background()
      deviceId = d.id
      finalRow = () => sim.deviceRow()
    }
    busy.add(deviceId)
    const last = Math.max(now, ...sink.ops.map((o) => o.at))
    sink.ops.push({
      at: last + 1,
      run: async () => {
        const r = finalRow()
        await prisma.device.update({
          where: { id: r.id },
          data: { balanceSec: r.balanceSec, freeStoryUsed: r.freeStoryUsed, paying: r.paying, lastPack: r.lastPack, aiConsentAt: r.aiConsentAt, lastSeenAt: new Date() },
        })
        busy.delete(deviceId)
      },
    })
    queue.push(...sink.ops)
    queue.sort((a, b) => a.at - b.at)
    console.log(`seed-admin --live: ${fresh ? 'new install' : 'story'} on ${deviceId} (${sink.ops.length} writes over ${Math.round((last - now) / 1000)} s)`)
  }

  console.log('seed-admin --live: streaming (Ctrl-C to stop)')
  while (!stop) {
    if (busy.size < 2 || (busy.size < 3 && rng.chance(0.02))) await startOne()
    const now = Date.now()
    let wrote = 0
    while (queue.length && (queue[0]?.at ?? Infinity) <= now) {
      const op = queue.shift()
      if (!op) break
      try {
        await op.run()
        wrote += 1
      } catch (e) {
        console.error(`seed-admin --live: write failed: ${e instanceof Error ? e.message.split('\n').slice(-1)[0] : String(e)}`)
      }
    }
    if (wrote) process.stdout.write('.')
    await Bun.sleep(1000 + Math.floor(Math.random() * 2000))
  }
  const now = new Date()
  await prisma.storySession.updateMany({
    where: { id: { in: [...liveOpen] }, status: 'open' },
    data: { status: 'closed', endedAt: now, lastBeatAt: now },
  })
  console.log(`\nseed-admin --live: stopped (closed ${liveOpen.size} open stories)`)
}

// ---------------------------------------------------------------- main

try {
  if (!NO_SEED) await seed()
  if (LIVE) await live()
} finally {
  await prisma.$disconnect()
}

