// Live: every event as it lands. Polls every 2 s with an id cursor and appends what arrived (never
// re-fetches the list), stops while the tab is hidden or paused. Filters live in the URL:
// ?g=story,errors&device=ABCD&platform=ios.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useTRPC } from '~/lib/trpc'
import type { AppRouter } from '../../../server/router'
import type { EventGroup } from '../../../../../packages/shared/src/events'
import { FIELD, StickerButton } from '~/components/paper'
import { PageHeader } from './layout'
import { ErrorBlock, Loading, Section, StatTile } from './parts'
import { BarChart, SERIES_COLORS } from './charts'
import { count, relative } from './format'
import { Chip, EventTable, GroupChips, parseGroups, type EventRowData } from './event-row'

type LiveOut = inferRouterOutputs<AppRouter>['admin']['activity']['live']
type Strip = LiveOut['strip']

const POLL_MS = 2000
const ERROR_RETRY_MS = 5000
/** The page keeps at most this many rows (newest). */
const KEEP = 500
const PLATFORMS = ['ios', 'web', 'android'] as const
type Platform = (typeof PLATFORMS)[number]

function isPlatform(v: string | null): v is Platform {
  return PLATFORMS.some((p) => p === v)
}

const MINUTE_FMT = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })

/** True while the document is visible (SSR: true). */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible')
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return visible
}

/** A ticking clock so "3s ago" stays honest between polls. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(id)
  }, [everyMs])
  return now
}

export function LivePage() {
  const trpc = useTRPC()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const groups = parseGroups(params.get('g'))
  const deviceParam = params.get('device')?.trim().toUpperCase() ?? ''
  const platformParam = params.get('platform')
  const platform = isPlatform(platformParam) ? platformParam : undefined
  const filterKey = `${groups.join(',')}|${deviceParam}|${platform ?? ''}`

  const [paused, setPaused] = useState(false)
  const visible = usePageVisible()
  const [rows, setRows] = useState<EventRowData[]>([])
  const [strip, setStrip] = useState<Strip | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [freshAfter, setFreshAfter] = useState<number | null>(null)
  const cursor = useRef<number | null>(null)
  const now = useNow(1000)

  const [deviceDraft, setDeviceDraft] = useState(deviceParam)
  useEffect(() => setDeviceDraft(deviceParam), [deviceParam])

  const update = useCallback(
    (patch: Record<string, string | null>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          for (const [k, v] of Object.entries(patch)) {
            if (v === null || v === '') next.delete(k)
            else next.set(k, v)
          }
          return next
        },
        { replace: true, preventScrollReset: true }
      ),
    [setParams]
  )

  // A new filter starts a new feed.
  useEffect(() => {
    cursor.current = null
    setRows([])
    setLoaded(false)
    setFreshAfter(null)
  }, [filterKey])

  // The poll loop: runs while visible and not paused; one request in flight at a time.
  useEffect(() => {
    if (paused || !visible) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined

    async function tick() {
      const after = cursor.current
      try {
        const out = await qc.fetchQuery({
          ...trpc.admin.activity.live.queryOptions({
            after: after ?? undefined,
            limit: 200,
            groups: groups.length ? groups : undefined,
            deviceCode: deviceParam || undefined,
            platform,
          }),
          staleTime: 0,
          gcTime: 0,
        })
        if (stopped) return
        setError(null)
        setStrip(out.strip)
        if (after === null || out.gap) {
          setFreshAfter(after)
          setRows(out.events)
        } else if (out.events.length) {
          setFreshAfter(after)
          setRows((prev) => [...out.events, ...prev].slice(0, KEEP))
        }
        cursor.current = out.cursor
        setLoaded(true)
        timer = setTimeout(tick, POLL_MS)
      } catch (e) {
        if (stopped) return
        setError(e)
        timer = setTimeout(tick, ERROR_RETRY_MS)
      }
    }
    void tick()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
    // groups/deviceParam/platform are captured through filterKey.
  }, [filterKey, paused, visible, qc, trpc])

  function toggleGroup(g: EventGroup) {
    const next = groups.includes(g) ? groups.filter((x) => x !== g) : [...groups, g]
    update({ g: next.length ? next.join(',') : null })
  }

  const status = paused ? 'Paused' : visible ? 'Live' : 'Waiting for the tab'

  return (
    <>
      <PageHeader
        title="Live"
        right={
          <div className="flex items-center gap-3">
            <span className={`font-hand text-lg ${paused ? 'text-ink-soft' : 'text-crayon-green'}`}>
              <span
                className={`mr-1.5 inline-block h-3 w-3 rounded-full border-2 border-ink ${
                  paused ? 'bg-paper-deep' : 'animate-pulse bg-crayon-green'
                }`}
              />
              {status}
            </span>
            <StickerButton tone={paused ? 'green' : 'paper'} tilt={-1} onClick={() => setPaused(!paused)}>
              {paused ? 'Resume' : 'Pause'}
            </StickerButton>
          </div>
        }
      />

      {strip ? <StripTiles strip={strip} now={now} /> : !error && <Loading rows={1} />}

      {strip && (
        <Section title="Events per minute">
          <div className="rounded-2xl border-[3px] border-ink bg-paper p-4 shadow-[3px_4px_0_0_rgba(59,47,47,0.22)]">
            <BarChart
              height={130}
              color={SERIES_COLORS[0]}
              data={strip.perMinute.map((m) => ({ label: MINUTE_FMT.format(new Date(m.minute)), value: m.n }))}
              ariaLabel="Events per minute, last hour"
            />
          </div>
        </Section>
      )}

      <Section title="Events">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <GroupChips selected={groups} onToggle={toggleGroup} />
        </div>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Chip active={platform === undefined} onClick={() => update({ platform: null })}>
            all platforms
          </Chip>
          {PLATFORMS.map((p) => (
            <Chip key={p} active={platform === p} onClick={() => update({ platform: p })}>
              {p}
            </Chip>
          ))}
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              update({ device: deviceDraft.trim().toUpperCase() || null })
            }}>
            <input
              className={`${FIELD} w-44 py-1.5 uppercase`}
              placeholder="Device code"
              aria-label="Device code"
              value={deviceDraft}
              onChange={(e) => setDeviceDraft(e.target.value)}
            />
            {deviceParam && (
              <Chip active onClick={() => update({ device: null })}>
                {deviceParam} ×
              </Chip>
            )}
          </form>
        </div>

        {error !== null && (
          <div className="mb-4">
            <ErrorBlock error={error} onRetry={() => setPaused(false)} />
          </div>
        )}
        {!loaded && !error ? (
          <Loading />
        ) : (
          <EventTable
            rows={rows}
            showDevice
            freshAfter={freshAfter}
            empty={deviceParam || groups.length || platform ? 'No events match these filters in the last 7 days' : 'No events in the last 7 days'}
          />
        )}
      </Section>
    </>
  )
}

function StripTiles({ strip, now }: { strip: Strip; now: number }) {
  const lastIn = strip.newestReceivedAt
  return (
    <Section>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label="Active now" value={count(strip.activeNow)} tone={strip.activeNow > 0 ? 'good' : 'plain'} />
        <StatTile label="Events, last 5 min" value={count(strip.eventsLast5Min)} />
        <StatTile label="Events, last hour" value={count(strip.eventsLastHour)} />
        <StatTile label="Last received" value={lastIn ? agoShort(lastIn, now) : '—'} />
      </div>
      {strip.active.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {strip.active.map((d) => (
            <Link
              key={d.id}
              to={`/admin/people/${d.id}`}
              className="rounded-full border-2 border-ink bg-crayon-green/20 px-2.5 py-0.5 font-scrawl text-sm text-ink hover:bg-crayon-green/40">
              {d.code}
              <span className="ml-1 font-hand text-ink-soft">{d.platform}</span>
            </Link>
          ))}
          {strip.activeNow > strip.active.length && (
            <span className="font-hand text-ink-soft">+{count(strip.activeNow - strip.active.length)}</span>
          )}
        </div>
      )}
    </Section>
  )
}

/** "4s ago" under a minute (relative() says "just now" there), else relative(). */
function agoShort(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  return s < 60 ? `${s}s ago` : relative(iso)
}
