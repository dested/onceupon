import { prisma } from './prisma'
import { log } from './logger'

/**
 * Turn the history already in the tables into events, once: the admin's timelines and funnels then
 * start at each device's first day, not at the deploy that added the event table.
 *
 * One `INSERT … SELECT … ON CONFLICT (uid) DO NOTHING` per kind, in SQL (no row-by-row JS). Every uid
 * is `<kind>:<row id>`, the same uid the live writers use (relay `draw:<callLogId>`, sessions
 * `story_start:<sessionId>`, …), so history and live events never double up, and a second run inserts
 * nothing. A hidden Flag row (`eventsBackfilled`, not a FLAG_DEFAULTS key, so the admin flags page never
 * shows it; the same trick as prompt-allowlist.ts's `knownPromptHashes`) records that it ran.
 *
 * What history can't tell, it leaves honest: a backfilled `draw` is `drew` unless it errored or
 * skipped (a lone `pass` isn't recoverable), `story_start.remainingSec` is the balance after the last
 * ledger row before the start (0 when none), `story_start.model` the first call's model ('' when none).
 *
 * Timestamps: columns are timestamp-without-time-zone holding UTC, and a session's TimeZone may not be
 * UTC, so `received_at` is bound from JS (never `now()`), and `at` copies the source row's column.
 */
export const EVENTS_BACKFILLED_KEY = 'eventsBackfilled'

export interface BackfillResult {
  deviceNew: number
  storyStart: number
  storyEnd: number
  draw: number
  purchaseCredited: number
  shareCreated: number
  consent: number
}

/** Insert every historical event (idempotent). Returns the rows inserted per kind. */
export async function backfillEvents(now = new Date()): Promise<BackfillResult> {
  const deviceNew = await prisma.$executeRaw`
    INSERT INTO event (uid, device_id, source, kind, at, received_at, props)
    SELECT 'device_new:' || d.id, d.id, 'server', 'device_new', d.created_at, ${now}::timestamp,
      jsonb_build_object('platform', d.platform, 'appVersion', d.app_version, 'storefront', d.storefront)
    FROM device d
    ON CONFLICT (uid) DO NOTHING`

  const consent = await prisma.$executeRaw`
    INSERT INTO event (uid, device_id, source, kind, at, received_at, props)
    SELECT 'consent:' || d.id, d.id, 'server', 'consent', d.ai_consent_at, ${now}::timestamp,
      jsonb_build_object('aiConsent', true, 'shareVoice', NULL)
    FROM device d
    WHERE d.ai_consent_at IS NOT NULL
    ON CONFLICT (uid) DO NOTHING`

  const storyStart = await prisma.$executeRaw`
    INSERT INTO event (uid, device_id, source, kind, session_id, at, received_at, props)
    SELECT 'story_start:' || s.id, s.device_id, 'server', 'story_start', s.id, s.started_at, ${now}::timestamp,
      jsonb_build_object(
        'ears', s.ears_vendor,
        'model', COALESCE((SELECT c.model FROM call_log c WHERE c.session_id = s.id ORDER BY c.created_at LIMIT 1), ''),
        'remainingSec', GREATEST(0, COALESCE((
          SELECT l.balance_after FROM ledger_entry l
          WHERE l.device_id = s.device_id AND l.created_at <= s.started_at
          ORDER BY l.created_at DESC LIMIT 1), 0)))
    FROM story_session s
    WHERE s.ears_vendor IN ('deepgram', 'openai', 'apple', 'browser')
    ON CONFLICT (uid) DO NOTHING`

  const storyEnd = await prisma.$executeRaw`
    INSERT INTO event (uid, device_id, source, kind, session_id, at, received_at, props)
    SELECT 'story_end:' || s.id, s.device_id, 'server', 'story_end', s.id, COALESCE(s.ended_at, s.last_beat_at), ${now}::timestamp,
      jsonb_build_object(
        'reason', CASE WHEN s.end_reason IN ('the-end', 'sleepy', 'silence') THEN s.end_reason END,
        'chargedSec', GREATEST(0, s.charged_sec),
        'listenedMs', GREATEST(0, s.listened_ms),
        'typedSec', GREATEST(0, s.typed_sec),
        'calls', (SELECT count(*) FROM call_log c WHERE c.session_id = s.id))
    FROM story_session s
    WHERE s.status <> 'open'
    ON CONFLICT (uid) DO NOTHING`

  const draw = await prisma.$executeRaw`
    INSERT INTO event (uid, device_id, source, kind, session_id, at, received_at, props)
    SELECT 'draw:' || c.id, c.device_id, 'server', 'draw', c.session_id, c.created_at, ${now}::timestamp,
      jsonb_build_object(
        'callId', c.id,
        -- a lone pass reply is about 4 output tokens: same cut as stages.ts DREW_SQL (over 8 = a drawing)
        'outcome', CASE WHEN c.error IS NOT NULL THEN 'error' WHEN c.skip THEN 'skip' WHEN c.output_tokens <= 8 THEN 'pass' ELSE 'drew' END,
        'lines', c.lines,
        'error', left(c.error, 40),
        'firstTokenMs', c.first_token_ms,
        'totalMs', c.total_ms,
        'costMicros', c.cost_micros,
        'model', c.model,
        'restart', c.restart)
    FROM call_log c
    ON CONFLICT (uid) DO NOTHING`

  const purchaseCredited = await prisma.$executeRaw`
    INSERT INTO event (uid, device_id, source, kind, at, received_at, props)
    SELECT 'purchase_credited:' || p.id, p.device_id, 'server', 'purchase_credited', p.created_at, ${now}::timestamp,
      jsonb_build_object('channel', p.channel, 'packId', p.pack_id, 'grossCents', p.gross_cents, 'environment', p.environment)
    FROM purchase p
    WHERE p.device_id IS NOT NULL AND p.channel IN ('iap', 'stripe')
    ON CONFLICT (uid) DO NOTHING`

  const shareCreated = await prisma.$executeRaw`
    INSERT INTO event (uid, device_id, source, kind, at, received_at, props)
    SELECT 'share_created:' || sh.id, sh.device_id, 'server', 'share_created', sh.created_at, ${now}::timestamp,
      jsonb_build_object('shareId', sh.id, 'hasVoice', sh.voice_mime IS NOT NULL)
    FROM share sh
    ON CONFLICT (uid) DO NOTHING`

  return { deviceNew, storyStart, storyEnd, draw, purchaseCredited, shareCreated, consent }
}

/**
 * Boot: run the backfill unless the hidden flag row says it already ran, then write that row. Never
 * throws (logged): a failed backfill tries again on the next boot.
 */
export async function backfillEventsOnce(): Promise<BackfillResult | null> {
  try {
    const done = await prisma.flag.findUnique({ where: { key: EVENTS_BACKFILLED_KEY }, select: { key: true } })
    if (done) return null
    const now = new Date()
    const result = await backfillEvents(now)
    await prisma.flag.upsert({
      where: { key: EVENTS_BACKFILLED_KEY },
      create: { key: EVENTS_BACKFILLED_KEY, value: { at: now.toISOString(), ...result }, updatedBy: 'boot', updatedAt: now },
      update: { value: { at: now.toISOString(), ...result }, updatedBy: 'boot', updatedAt: now },
    })
    log.info(`[events] backfill ${JSON.stringify(result)}`)
    return result
  } catch (e) {
    log.error(`[events] backfill failed: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}
