import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { useTRPC } from '~/lib/trpc'
import { PageHeader } from './layout'
import { AsyncBlock, DataTable, Empty, RangePicker, Section, StatTile, useDays, type Column } from './parts'
import { SERIES_COLORS } from './charts'
import { count, dayLabel, percent, shortDate } from './format'
import { Chip } from './event-row'
import type { FunnelCohortOut, FunnelOut, FunnelStepOut } from '../../../server/admin/funnel'

const PLATFORMS = ['ios', 'web', 'all'] as const
type PlatformChoice = (typeof PLATFORMS)[number]
const PLATFORM_LABEL: Record<PlatformChoice, string> = { ios: 'iPad', web: 'web', all: 'all platforms' }
const isPlatform = (v: string | null): v is PlatformChoice => PLATFORMS.some((p) => p === v)

/** Seconds -> "40 s" / "5 min" / "3.2 h" / "2.5 d". */
export function duration(sec: number | null): string {
  if (sec === null) return '—'
  if (sec < 90) return `${Math.round(sec)} s`
  if (sec < 90 * 60) return `${Math.round(sec / 60)} min`
  if (sec < 36 * 3600) return `${(sec / 3600).toFixed(1).replace(/\.0$/, '')} h`
  return `${(sec / 86400).toFixed(1).replace(/\.0$/, '')} d`
}

/** Device codes linking to their People page, first `max` then a count of the rest. */
export function DeviceLinks({
  devices,
  total,
  max = 12,
}: {
  devices: { deviceId: string; code: string }[]
  total?: number
  max?: number
}) {
  const rest = (total ?? devices.length) - Math.min(max, devices.length)
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {devices.slice(0, max).map((d) => (
        <Link
          key={d.deviceId}
          to={`/admin/people/${d.deviceId}`}
          className="font-scrawl text-[15px] text-ink underline decoration-ink/30 underline-offset-2 hover:decoration-ink">
          {d.code}
        </Link>
      ))}
      {rest > 0 && <span className="font-hand text-sm text-ink-soft">+{count(rest)}</span>}
    </span>
  )
}

function StepBars({ steps }: { steps: FunnelStepOut[] }) {
  return (
    <div className="rounded-2xl border-[3px] border-ink bg-paper p-4 shadow-[3px_4px_0_0_rgba(59,47,47,0.22)]">
      <div className="space-y-3">
        {steps.map((s, i) => (
          <div key={s.step} className="grid grid-cols-[minmax(0,11rem)_1fr] items-center gap-3 sm:grid-cols-[13rem_1fr_9rem]">
            <div className="font-hand text-lg leading-tight text-ink">{s.label}</div>
            <div className="flex items-center gap-3">
              <div className="h-7 flex-1 rounded-lg bg-paper-deep">
                <div
                  className="h-7 rounded-lg"
                  style={{ width: `${Math.max(s.ofOpened * 100, s.devices > 0 ? 1 : 0)}%`, background: SERIES_COLORS[0] }}
                />
              </div>
              <div className="w-24 text-right font-scrawl text-xl tabular-nums text-ink">
                {count(s.devices)}
                <span className="ml-1 font-hand text-base text-ink-soft">{percent(s.ofOpened)}</span>
              </div>
            </div>
            <div className="col-span-2 font-hand text-base text-ink-soft sm:col-span-1 sm:text-right">
              {i > 0 && (
                <>
                  {percent(s.ofPrevious)} of previous · {duration(s.medianSecFromPrevious)}
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function CohortTable({ data }: { data: FunnelOut }) {
  const cell = (row: FunnelCohortOut, n: number) =>
    row.steps.opened === 0 ? (
      <span className="text-ink-soft">—</span>
    ) : (
      <>
        {count(n)}
        <span className="ml-1 text-sm text-ink-soft">{percent(n / row.steps.opened)}</span>
      </>
    )
  const cols: Column<FunnelCohortOut>[] = [
    { header: 'Installed', cell: (r) => dayLabel(r.day), className: 'whitespace-nowrap' },
    { header: 'Opened', align: 'right', cell: (r) => count(r.steps.opened) },
    ...data.steps.slice(1).map(
      (s): Column<FunnelCohortOut> => ({
        header: s.label,
        align: 'right',
        className: 'whitespace-nowrap',
        cell: (r) => cell(r, r.steps[s.step]),
      })
    ),
    { header: 'Bought minutes', align: 'right', cell: (r) => cell(r, r.paid) },
  ]
  return <DataTable columns={cols} rows={data.cohorts.filter((r) => r.steps.opened > 0)} getKey={(r) => r.day} />
}

function Stopped({ steps }: { steps: FunnelStepOut[] }) {
  const withDevices = steps.filter((s) => s.stoppedTotal > 0)
  if (withDevices.length === 0) return <Empty label="No devices in this range" />
  return (
    <div className="space-y-3">
      {withDevices.map((s) => (
        <details
          key={s.step}
          className="rounded-2xl border-[3px] border-ink bg-paper p-4 shadow-[3px_4px_0_0_rgba(59,47,47,0.22)]">
          <summary className="cursor-pointer font-hand text-lg text-ink">
            {s.label}
            <span className="ml-2 font-scrawl tabular-nums">{count(s.stoppedTotal)}</span>
          </summary>
          <ul className="mt-3 grid gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
            {s.stopped.map((d) => (
              <li key={d.deviceId} className="flex items-baseline gap-2 font-hand text-[15px]">
                <Link
                  to={`/admin/people/${d.deviceId}`}
                  className="font-scrawl text-ink underline decoration-ink/30 underline-offset-2 hover:decoration-ink">
                  {d.code}
                </Link>
                <span className="text-ink-soft">
                  {d.platform} · {shortDate(d.firstSeen)}
                </span>
              </li>
            ))}
          </ul>
          {s.stoppedTotal > s.stopped.length && (
            <p className="mt-2 font-hand text-sm text-ink-soft">+{count(s.stoppedTotal - s.stopped.length)} more</p>
          )}
        </details>
      ))}
    </div>
  )
}

export function FunnelPage() {
  const trpc = useTRPC()
  const [days, setDays] = useDays()
  const [params, setParams] = useSearchParams()
  const raw = params.get('platform')
  const platform: PlatformChoice = isPlatform(raw) ? raw : 'ios'
  const setPlatform = (p: PlatformChoice) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (p === 'ios') next.delete('platform')
        else next.set('platform', p)
        return next
      },
      { replace: true }
    )
  const query = useQuery(trpc.admin.insights.funnel.queryOptions({ days, platform }))

  return (
    <>
      <PageHeader
        title="Funnel"
        right={
          <div className="flex flex-wrap items-center justify-end gap-3">
            <div className="flex gap-1.5">
              {PLATFORMS.map((p) => (
                <Chip key={p} active={platform === p} onClick={() => setPlatform(p)}>
                  {PLATFORM_LABEL[p]}
                </Chip>
              ))}
            </div>
            <RangePicker days={days} onChange={setDays} />
          </div>
        }
      />
      <AsyncBlock query={query}>
        {(d) =>
          d.steps[0]?.devices === 0 ? (
            <Empty label="No installs in this range" />
          ) : (
            <>
              <Section title="Steps">
                <StepBars steps={d.steps} />
              </Section>
              <Section title="After the first story">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {d.outcomes.map((o) => (
                    <StatTile
                      key={o.outcome}
                      label={o.label}
                      value={
                        <>
                          {count(o.devices)}
                          <span className="ml-2 font-hand text-xl text-ink-soft">{percent(o.ofStory)}</span>
                        </>
                      }
                    />
                  ))}
                </div>
              </Section>
              <Section title="By install day">
                <CohortTable data={d} />
              </Section>
              <Section title="Stopped here">
                <Stopped steps={d.steps} />
              </Section>
            </>
          )
        }
      </AsyncBlock>
    </>
  )
}
