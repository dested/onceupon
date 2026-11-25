// One line of plain English per event, for the Live feed, device timelines and the insights pages.
// Exhaustive over EventKind: a new kind in packages/shared/src/events.ts fails to compile here until
// it has a line. Never prints story words (the props carry none); the one free-text field shown is a
// `draw` skip's masked words, which come from that call's CallLog row (joined by the caller).

import type {
  AppEventKind,
  AppEventProps,
  EventKind,
  ServerEventKind,
  ServerEventProps,
} from '../../../../packages/shared/src/events'
import { EVENT_GROUP } from '../../../../packages/shared/src/events'
import { APP_EVENT_PROPS, SERVER_EVENT_PROPS } from '../events'

export interface DescribeContext {
  /**
   * For a `draw` with outcome `skip`: the masked words from its CallLog row. `null` once retention
   * cleared them or the row is gone; `undefined` when the caller didn't look them up.
   */
  skipWords?: string | null
}

type AppDescriber<K extends AppEventKind> = (p: AppEventProps[K], ctx: DescribeContext) => string
type ServerDescriber<K extends ServerEventKind> = (p: ServerEventProps[K], ctx: DescribeContext) => string

export function isEventKind(kind: string): kind is EventKind {
  return Object.hasOwn(EVENT_GROUP, kind)
}

function isAppKind(kind: string): kind is AppEventKind {
  return Object.hasOwn(APP_EVENT_PROPS, kind)
}

function isServerKind(kind: string): kind is ServerEventKind {
  return Object.hasOwn(SERVER_EVENT_PROPS, kind)
}

// ---------------------------------------------------------------- small formatters

/** 640 -> "0.6 s", 52000 -> "52 s", 125000 -> "2 min 5 s". */
export function dur(msValue: number): string {
  if (msValue < 10_000) return `${(msValue / 1000).toFixed(1)} s`
  const s = Math.round(msValue / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  const rest = s % 60
  if (m < 60) return rest ? `${m} min ${rest} s` : `${m} min`
  const h = Math.floor(m / 60)
  return `${h} h ${m % 60} min`
}

function secs(seconds: number): string {
  return dur(seconds * 1000)
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

function join(...parts: Array<string | null | false | undefined>): string {
  return parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join(' · ')
}

const END_REASON: Record<string, string> = {
  'the-end': 'said The End',
  sleepy: 'ran out of minutes',
  silence: 'went quiet',
}

// ---------------------------------------------------------------- one line per kind

const APP: { [K in AppEventKind]: AppDescriber<K> } = {
  // app: session
  app_open: (p) =>
    join(
      p.firstLaunch ? 'opened the app for the first time' : p.cold ? 'opened the app' : 'came back to the app',
      p.shell ? `app ${p.shell}` : 'web',
      !p.online && 'offline'
    ),
  app_foreground: () => 'back in the app',
  app_background: (p) => `left the app after ${dur(p.foregroundMs)}`,
  screen: (p) => `screen: ${p.name}`,
  offline: (p) => (p.online ? 'back online' : 'went offline'),

  // app: onboarding
  intro_page: (p) => `intro page ${p.page}`,
  intro_end: (p) =>
    p.finished ? `finished the intro · ${plural(p.pagesSeen, 'page')}` : `left the intro after ${plural(p.pagesSeen, 'page')}`,
  consent_card: (p) =>
    p.action === 'shown' ? 'saw the grown-up card' : p.action === 'accepted' ? 'grown-up said yes' : 'grown-up said no',
  gate: (p) => {
    const verb = { shown: 'shown', passed: 'passed', failed: 'failed', closed: 'closed' }[p.action]
    return `grown-up gate ${verb} (${p.purpose})`
  },
  mic_permission: (p) => `mic permission ${p.result}`,

  // app: story
  mic: (p) => (p.action === 'open' ? 'mic on' : 'mic paused'),
  ears: (p) =>
    p.action === 'ready' ? `ears ready (${p.vendor})` : `ears failed (${p.vendor}${p.code ? `: ${p.code}` : ''})`,
  story_new: () => 'tapped new story',
  page_turn: (p) => `turned to page ${p.page}`,
  typed: (p) => (p.action === 'open' ? 'opened the typing tray' : `typed a message · ${plural(p.words, 'word')}`),
  draw_error: (p) => `drawing failed on screen: ${p.code} after ${dur(p.afterMs)}`,

  // app: money
  paywall: (p) => (p.action === 'shown' ? `saw the paywall (${p.reason})` : `closed the paywall (${p.reason})`),
  purchase: (p) => join(`purchase ${p.action}: ${p.packId}`, p.code),
  restore: (p) =>
    p.result === 'ok'
      ? `restored purchases · ${plural(p.credited, 'credit')}`
      : p.result === 'none'
        ? 'restore: nothing to restore'
        : 'restore failed',
  gift_redeem: (p) => (p.result === 'ok' ? 'redeemed a gift code' : join('gift code failed', p.code)),

  // app: sharing
  shelf: (p) => `opened the shelf · ${plural(p.stories, 'story', 'stories')}`,
  replay_open: () => 'replayed a story',
  story_delete: () => 'deleted a story',
  share: (p) => {
    const what = { card: 'opened the share card', link: 'made a share link', sheet: 'opened the share sheet', unpublish: 'unpublished a share' }[
      p.action
    ]
    return p.withVoice && p.action !== 'unpublish' ? `${what} with voice` : what
  },

  // app: errors
  js_error: (p) => join(`${p.kind === 'error' ? 'app error' : 'unhandled rejection'}: ${p.message.slice(0, 140)}`, p.source && `${p.source}${p.line !== null ? `:${p.line}` : ''}`),

}

const SERVER: { [K in ServerEventKind]: ServerDescriber<K> } = {
  device_new: (p) => join(`new ${p.platform} device`, p.appVersion && `v${p.appVersion}`, p.storefront),
  consent: (p) =>
    join(
      p.aiConsent === true ? 'drawing consent on' : p.aiConsent === false ? 'drawing consent off' : null,
      p.shareVoice === true ? 'share voice on' : p.shareVoice === false ? 'share voice off' : null
    ) || 'consent updated',
  story_start: (p) => join(`story started`, `${p.ears} ears`, `${secs(p.remainingSec)} left`),
  story_end: (p) =>
    join(
      `story ended: ${p.reason ? (END_REASON[p.reason] ?? p.reason) : 'closed'}`,
      secs(p.chargedSec),
      p.typedSec > 0 && `${secs(p.typedSec)} typed`,
      plural(p.calls, 'call')
    ),
  draw: (p, ctx) => {
    const restart = p.restart && 'restart'
    switch (p.outcome) {
      case 'drew':
        return join(
          'drew a picture',
          plural(p.lines, 'line'),
          p.firstTokenMs !== null && `${dur(p.firstTokenMs)} to first line`,
          restart
        )
      case 'pass':
        return join('waited for more words', dur(p.totalMs), restart)
      case 'skip': {
        const words = ctx.skipWords === undefined ? null : ctx.skipWords === null ? '(words expired)' : ctx.skipWords
        return words ? `the crayon refused: ${words}` : 'the crayon refused'
      }
      case 'error':
        return join(`drawing error: ${p.error ?? 'unknown'}`, dur(p.totalMs), restart)
    }
  },
  typed_charged: (p) => `typed message charged · ${secs(p.chargedSec)}`,
  exhausted: () => 'ran out of minutes mid-story',
  refused: (p) => `server said no: ${p.code} (${p.where})`,
  grant: (p) => `granted ${secs(p.seconds)} (${p.kind})`,
  purchase_credited: (p) =>
    join(`bought ${p.packId}`, dollars(p.grossCents), p.channel, p.environment === 'Sandbox' && 'sandbox, not money'),
  gift_redeemed: (p) => join(`redeemed a gift: ${p.packId}`, secs(p.seconds)),
  share_created: (p) => (p.hasVoice ? 'made a share with voice' : 'made a share'),
  share_unpublished: () => 'share link taken down',
  attribution: (p) =>
    p.status === 'attributed'
      ? join('Apple Ads install', p.campaignId !== null && `campaign ${p.campaignId}`, p.adGroupId !== null && `ad group ${p.adGroupId}`, p.keywordId !== null && `keyword ${p.keywordId}`)
      : p.status === 'organic'
        ? 'organic install'
        : 'attribution lookup failed',
}

function describeApp<K extends AppEventKind>(kind: K, props: unknown, ctx: DescribeContext): string | null {
  const parsed = APP_EVENT_PROPS[kind].safeParse(props)
  if (!parsed.success) return null
  const fn: AppDescriber<K> = APP[kind]
  return fn(parsed.data, ctx)
}

function describeServer<K extends ServerEventKind>(kind: K, props: unknown, ctx: DescribeContext): string | null {
  const parsed = SERVER_EVENT_PROPS[kind].safeParse(props)
  if (!parsed.success) return null
  const fn: ServerDescriber<K> = SERVER[kind]
  return fn(parsed.data, ctx)
}

/**
 * The one-line text for a stored event. Props are re-validated against the event schemas; an unknown
 * kind or props that don't match fall back to the bare kind, so an odd row never breaks the feed.
 */
export function describeEvent(kind: string, props: unknown, ctx: DescribeContext = {}): string {
  const text = isAppKind(kind)
    ? describeApp(kind, props, ctx)
    : isServerKind(kind)
      ? describeServer(kind, props, ctx)
      : null
  return text ?? kind.replace(/_/g, ' ')
}
