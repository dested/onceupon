import { useQuery } from '@tanstack/react-query'
import { useTRPC } from '~/lib/trpc'
import { PageHeader } from './layout'
import { AsyncBlock, DataTable, RangePicker, Section, StatTile, useDays, type Column } from './parts'
import { LineChart, SERIES_COLORS } from './charts'
import { count, dayLabel, ms, percent, relative } from './format'
import { DeviceLinks } from './funnel'
import type { ErrorsOut } from '../../../server/admin/errors'

type CallGroup = ErrorsOut['calls']['byCode'][number]
type Refusal = ErrorsOut['refusals'][number]
type Crash = ErrorsOut['crashes'][number]
type DrawError = ErrorsOut['drawErrors'][number]
type EarsError = ErrorsOut['earsErrors'][number]

interface Hits {
  count: number
  devices: number
  deviceLinks: { deviceId: string; code: string }[]
  lastSeen: string
}

/** The columns every group shares: hits, devices, last seen, the device links. */
function hitColumns<T extends Hits>(): Column<T>[] {
  return [
    { header: 'Times', align: 'right', cell: (r) => count(r.count) },
    { header: 'Devices', align: 'right', cell: (r) => count(r.devices) },
    { header: 'Last seen', className: 'whitespace-nowrap', cell: (r) => relative(r.lastSeen) },
    { header: 'Which devices', className: 'min-w-[14rem]', cell: (r) => <DeviceLinks devices={r.deviceLinks} total={r.devices} /> },
  ]
}

const WHERE_LABEL: Record<string, string> = { draw: 'drawing', session: 'starting a story', typed: 'typing', ears: 'ears' }

const callCols: Column<CallGroup>[] = [{ header: 'Error', cell: (r) => r.label }, ...hitColumns<CallGroup>()]
const refusalCols: Column<Refusal>[] = [
  { header: 'Code', cell: (r) => <span className="font-mono text-sm">{r.code}</span> },
  { header: 'While', cell: (r) => WHERE_LABEL[r.where] ?? r.where },
  ...hitColumns<Refusal>(),
]
const crashCols: Column<Crash>[] = [
  {
    header: 'Crash',
    className: 'min-w-[18rem]',
    cell: (r) => (
      <span className="block">
        <span className="block font-mono text-[13px] break-words">{r.message}</span>
        <span className="block font-mono text-xs text-ink-soft">
          {r.kind === 'rejection' ? 'unhandled rejection' : r.source ? `${r.source}${r.line !== null ? `:${r.line}` : ''}` : 'no source'}
        </span>
      </span>
    ),
  },
  { header: 'App versions', className: 'whitespace-nowrap', cell: (r) => r.appVersions.join(', ') || '—' },
  ...hitColumns<Crash>(),
]
const drawCols: Column<DrawError>[] = [
  { header: 'Code', cell: (r) => <span className="font-mono text-sm">{r.code}</span> },
  { header: 'Gave up after', align: 'right', cell: (r) => ms(r.medianAfterMs) },
  ...hitColumns<DrawError>(),
]
const earsCols: Column<EarsError>[] = [
  { header: 'Ears', cell: (r) => r.vendor },
  { header: 'Code', cell: (r) => <span className="font-mono text-sm">{r.code}</span> },
  ...hitColumns<EarsError>(),
]

export function ErrorsPage() {
  const trpc = useTRPC()
  const [days, setDays] = useDays()
  const query = useQuery(trpc.admin.insights.errors.queryOptions({ days }))

  return (
    <>
      <PageHeader title="Errors" right={<RangePicker days={days} onChange={setDays} />} />
      <AsyncBlock query={query}>
        {(d) => {
          const crashes = d.crashes.reduce((n, c) => n + c.count, 0)
          const refusals = d.refusals.reduce((n, c) => n + c.count, 0)
          return (
            <>
              <Section>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <StatTile label="Drawing calls" value={count(d.calls.total)} />
                  <StatTile
                    label="Failed"
                    value={
                      <>
                        {count(d.calls.failed)}
                        <span className="ml-2 font-hand text-xl text-ink-soft">{percent(d.calls.failedShare)}</span>
                      </>
                    }
                    tone={d.calls.failedShare > 0.1 ? 'warn' : 'plain'}
                  />
                  <StatTile label="App crashes" value={count(crashes)} tone={crashes > 0 ? 'warn' : 'plain'} />
                  <StatTile label="Refused by the server" value={count(refusals)} />
                </div>
              </Section>

              <Section title="Drawing errors per day">
                <div className="rounded-2xl border-[3px] border-ink bg-paper p-4 shadow-[3px_4px_0_0_rgba(59,47,47,0.22)]">
                  <LineChart
                    ariaLabel="Failed drawing calls per day by error"
                    height={220}
                    points={d.calls.perDay.map((p) => ({
                      label: dayLabel(p.day),
                      values: { overloaded: p.overloaded, slow: p.slow, aborted: p.aborted, other: p.refusal + p.other },
                    }))}
                    series={[
                      { key: 'overloaded', label: 'Overloaded', color: SERIES_COLORS[1] },
                      { key: 'slow', label: 'Too slow', color: SERIES_COLORS[3] },
                      { key: 'aborted', label: 'Aborted', color: SERIES_COLORS[0] },
                      { key: 'other', label: 'Refused, other', color: SERIES_COLORS[2] },
                    ]}
                  />
                </div>
              </Section>

              <Section title="Drawing errors">
                <DataTable columns={callCols} rows={d.calls.byCode} getKey={(r) => r.code} empty="No failed drawing calls" />
              </Section>

              <Section title="App crashes">
                <DataTable columns={crashCols} rows={d.crashes} getKey={(r) => r.fingerprint} empty="No crashes" />
              </Section>

              <Section title="Refused by the server">
                <DataTable columns={refusalCols} rows={d.refusals} getKey={(r) => `${r.code}|${r.where}`} empty="No refusals" />
              </Section>

              <Section title="Drawings the app gave up on">
                <DataTable columns={drawCols} rows={d.drawErrors} getKey={(r) => r.code} empty="None" />
              </Section>
              <Section title="Ears failures">
                <DataTable columns={earsCols} rows={d.earsErrors} getKey={(r) => `${r.vendor}|${r.code}`} empty="None" />
              </Section>
            </>
          )
        }}
      </AsyncBlock>
    </>
  )
}
