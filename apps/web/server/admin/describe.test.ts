import '../test/setup'
import { describe, expect, test } from 'bun:test'
import type { AnyEventProps, EventKind } from '../../../../packages/shared/src/events'
import { EVENT_GROUP } from '../../../../packages/shared/src/events'
import { describeEvent } from './describe'

// One sample per kind. Typed over EventKind, so a new kind fails to compile here too.
const SAMPLE: { [K in EventKind]: AnyEventProps[K] } = {
  app_open: { cold: true, firstLaunch: false, shell: '1.0.0 (5)', build: 'abc123', online: true },
  app_foreground: {},
  app_background: { foregroundMs: 95_000 },
  screen: { name: 'shelf' },
  intro_page: { page: 2 },
  intro_end: { finished: true, pagesSeen: 5 },
  consent_card: { action: 'accepted' },
  gate: { action: 'failed', purpose: 'mic' },
  mic_permission: { result: 'granted' },
  mic: { action: 'open' },
  ears: { vendor: 'apple', action: 'error', code: 'no_model' },
  story_new: {},
  page_turn: { page: 3 },
  typed: { action: 'send', words: 4 },
  draw_error: { code: 'slow', afterMs: 12_000 },
  paywall: { action: 'shown', reason: 'sleepy' },
  purchase: { action: 'success', packId: 'pack_40', code: null },
  restore: { result: 'ok', credited: 1 },
  gift_redeem: { result: 'fail', code: 'used' },
  shelf: { stories: 7 },
  replay_open: {},
  story_delete: {},
  share: { action: 'link', withVoice: true },
  offline: { online: false },
  js_error: { kind: 'error', message: 'TypeError: x is undefined', source: 'index.js', line: 12 },
  device_new: { platform: 'ios', appVersion: '1.0.0', storefront: 'USA' },
  consent: { aiConsent: true, shareVoice: null },
  story_start: { ears: 'apple', model: 'claude-sonnet-5', remainingSec: 600 },
  story_end: { reason: 'the-end', chargedSec: 52, listenedMs: 50_000, typedSec: 0, calls: 6 },
  draw: {
    callId: 'c1',
    outcome: 'drew',
    lines: 6,
    error: null,
    firstTokenMs: 640,
    totalMs: 2100,
    costMicros: 1200,
    model: 'claude-sonnet-5',
    restart: false,
  },
  typed_charged: { chargedSec: 5 },
  exhausted: { remainingSec: 0 },
  refused: { code: 'cap', where: 'draw' },
  grant: { kind: 'weekly', seconds: 300 },
  purchase_credited: { channel: 'iap', packId: 'pack_40', grossCents: 499, environment: 'Production' },
  gift_redeemed: { packId: 'pack_120', seconds: 7200 },
  share_created: { shareId: 'abc', hasVoice: false },
  share_unpublished: { shareId: 'abc' },
  attribution: { status: 'attributed', campaignId: 2145180957, adGroupId: 11, keywordId: 22, conversionType: 'Download' },
}

function kinds(): EventKind[] {
  return Object.keys(EVENT_GROUP).filter((k): k is EventKind => Object.hasOwn(SAMPLE, k))
}

describe('describeEvent', () => {
  test('every kind has its own line (not the bare-kind fallback)', () => {
    expect(kinds().length).toBe(Object.keys(EVENT_GROUP).length)
    for (const kind of kinds()) {
      const text = describeEvent(kind, SAMPLE[kind])
      expect(text.length).toBeGreaterThan(0)
      expect(text).not.toBe(kind.replace(/_/g, ' '))
    }
  })

  test('the lines the admin reads', () => {
    expect(describeEvent('draw', SAMPLE.draw)).toBe('drew a picture · 6 lines · 0.6 s to first line')
    expect(describeEvent('gate', SAMPLE.gate)).toBe('grown-up gate failed (mic)')
    expect(describeEvent('story_end', SAMPLE.story_end)).toBe('story ended: said The End · 52 s · 6 calls')
    expect(describeEvent('attribution', SAMPLE.attribution)).toBe(
      'Apple Ads install · campaign 2145180957 · ad group 11 · keyword 22'
    )
  })

  test('a skip shows the masked words, or says they expired', () => {
    const skip = { ...SAMPLE.draw, outcome: 'skip' as const }
    expect(describeEvent('draw', skip, { skipWords: 'f*** him' })).toBe('the crayon refused: f*** him')
    expect(describeEvent('draw', skip, { skipWords: null })).toBe('the crayon refused: (words expired)')
    expect(describeEvent('draw', skip)).toBe('the crayon refused')
  })

  test('unknown kinds and props that do not fit fall back to the kind', () => {
    expect(describeEvent('mystery', {})).toBe('mystery')
    expect(describeEvent('page_turn', { page: 'two' })).toBe('page turn')
    expect(describeEvent('draw', null)).toBe('draw')
  })
})
