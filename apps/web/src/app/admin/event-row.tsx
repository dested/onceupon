// Event rows for the Live feed and the device timeline: one line of plain English per event
// (server/admin/describe.ts), a group pill, the device, and a click to see the props.

import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { inferRouterOutputs } from '@trpc/server'
import type { AppRouter } from '../../../server/router'
import { EVENT_GROUPS, type EventGroup } from '../../../../../packages/shared/src/events'
import type { Tone } from '~/components/paper'
import { Empty, Pill } from './parts'
import { relative } from './format'

export type EventRowData = inferRouterOutputs<AppRouter>['admin']['activity']['live']['events'][number]

export const GROUP_TONE: Record<EventGroup, Tone> = {
  session: 'paper',
  onboarding: 'lilac',
  story: 'yellow',
  money: 'green',
  sharing: 'sage',
  errors: 'red',
  acquisition: 'coral',
}

/** Swatch colours for the chips' dots (the Pill tones' fills). */
const GROUP_DOT: Record<EventGroup, string> = {
  session: 'bg-paper-deep',
  onboarding: 'bg-lilac',
  story: 'bg-crayon-yellow',
  money: 'bg-crayon-green',
  sharing: 'bg-sage',
  errors: 'bg-crayon-red',
  acquisition: 'bg-coral',
}

export function isEventGroup(v: string): v is EventGroup {
  return EVENT_GROUPS.some((g) => g === v)
}

/** "?g=story,errors" -> the groups; unknown names dropped. */
export function parseGroups(raw: string | null): EventGroup[] {
  return (raw ?? '').split(',').filter(isEventGroup)
}

const TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

function clockTime(iso: string): string {
  return TIME_FMT.format(new Date(iso))
}

function isToday(iso: string): boolean {
  const d = new Date(iso)
  const now = new Date()
  return d.toDateString() === now.toDateString()
}

// ---------------------------------------------------------------- filter chips

export function Chip({
  active,
  onClick,
  dot,
  children,
}: {
  active: boolean
  onClick: () => void
  dot?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-xl border-[3px] border-ink px-3 py-1.5 font-hand text-lg leading-none shadow-[2px_3px_0_0_rgba(59,47,47,0.3)] transition active:translate-y-[2px] ${
        active ? 'bg-crayon-yellow text-ink' : 'bg-paper text-ink-soft'
      }`}>
      {dot && <span className={`inline-block h-3 w-3 rounded-full border-2 border-ink ${dot}`} />}
      {children}
    </button>
  )
}

/** One chip per event group; none selected means every group. */
export function GroupChips({ selected, onToggle }: { selected: readonly EventGroup[]; onToggle: (g: EventGroup) => void }) {
  return (
    <>
      {EVENT_GROUPS.map((g) => (
        <Chip key={g} active={selected.includes(g)} onClick={() => onToggle(g)} dot={GROUP_DOT[g]}>
          {g}
        </Chip>
      ))}
    </>
  )
}

// ---------------------------------------------------------------- the table

export function EventTable({
  rows,
  showDevice,
  freshAfter = null,
  empty = 'No events yet',
}: {
  rows: EventRowData[]
  /** The Live feed shows which device; a device's own timeline doesn't. */
  showDevice: boolean
  /** Rows with an id above this fade in (they arrived since the last poll). */
  freshAfter?: number | null
  empty?: string
}) {
  const [open, setOpen] = useState<number | null>(null)
  if (rows.length === 0) return <Empty label={empty} />
  return (
    <div className="overflow-x-auto rounded-2xl border-[3px] border-ink bg-paper shadow-[3px_4px_0_0_rgba(59,47,47,0.22)]">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="bg-paper-deep">
            <th className="border-b-[3px] border-ink px-3 py-2 font-hand text-base text-ink">Time</th>
            <th className="border-b-[3px] border-ink px-3 py-2 font-hand text-base text-ink">Event</th>
            {showDevice && <th className="border-b-[3px] border-ink px-3 py-2 font-hand text-base text-ink">Device</th>}
            <th className="border-b-[3px] border-ink px-3 py-2 font-hand text-base text-ink">What happened</th>
            <th className="border-b-[3px] border-ink px-3 py-2 font-hand text-base text-ink">Version</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <EventRow
              key={r.id}
              row={r}
              showDevice={showDevice}
              isNew={freshAfter !== null && r.id > freshAfter}
              open={open === r.id}
              onToggle={() => setOpen(open === r.id ? null : r.id)}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function EventRow({
  row,
  showDevice,
  isNew,
  open,
  onToggle,
}: {
  row: EventRowData
  showDevice: boolean
  isNew: boolean
  open: boolean
  onToggle: () => void
}) {
  // New rows mount highlighted and transparent, then settle on the next frame (CSS transitions do the fade).
  const [settled, setSettled] = useState(!isNew)
  useEffect(() => {
    if (settled) return
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setSettled(true)))
    return () => cancelAnimationFrame(id)
  }, [settled])

  const cols = showDevice ? 5 : 4
  const late = new Date(row.receivedAt).getTime() - new Date(row.at).getTime() > 60_000
  return (
    <>
      <tr
        onClick={onToggle}
        className={`cursor-pointer border-b border-ink/15 transition-[background-color,opacity] duration-[1600ms] hover:bg-paper-deep ${
          settled ? 'opacity-100' : 'bg-crayon-yellow/40 opacity-0'
        } ${open ? 'bg-paper-deep' : ''}`}>
        <td className="whitespace-nowrap px-3 py-1.5 font-hand text-[15px] tabular-nums text-ink">
          {!isToday(row.at) && <span className="mr-1 text-ink-soft">{DAY_FMT.format(new Date(row.at))}</span>}
          {clockTime(row.at)}
          {late && (
            <span className="ml-1 text-sm text-ink-soft" title={`arrived ${row.receivedAt}`}>
              (arrived {relative(row.receivedAt)})
            </span>
          )}
        </td>
        <td className="whitespace-nowrap px-3 py-1.5">
          <Pill tone={row.group ? GROUP_TONE[row.group] : 'paper'}>{row.kind}</Pill>
        </td>
        {showDevice && (
          <td className="whitespace-nowrap px-3 py-1.5 font-hand text-[15px]">
            <Link
              to={`/admin/people/${row.device.id}`}
              onClick={(e) => e.stopPropagation()}
              className="font-scrawl text-ink underline decoration-ink/30 underline-offset-2 hover:decoration-ink">
              {row.device.code}
            </Link>
            <span className="ml-1.5 text-ink-soft">{row.device.platform}</span>
          </td>
        )}
        <td className="px-3 py-1.5 font-hand text-[15px] text-ink">{row.text}</td>
        <td className="whitespace-nowrap px-3 py-1.5 font-hand text-sm text-ink-soft">{row.appVersion ?? ''}</td>
      </tr>
      {open && (
        <tr className="border-b border-ink/15 bg-paper-deep/60">
          <td colSpan={cols} className="px-3 py-3">
            <div className="grid gap-3 lg:grid-cols-2">
              <JsonBlock value={row.props} />
              <JsonBlock
                value={{
                  id: row.id,
                  source: row.source,
                  session: row.sessionId,
                  at: row.at,
                  received: row.receivedAt,
                  device: row.device.id,
                }}
              />
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

export function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre className="max-h-72 overflow-auto rounded-xl border-2 border-ink/30 bg-paper p-3 font-mono text-[12px] leading-snug text-ink">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}
