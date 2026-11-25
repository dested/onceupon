// One device: who it is, how far it got, every story (with a picture replay), refusals, money,
// shares, and its full event timeline (200 at a time, older on demand).

import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useTRPC } from '~/lib/trpc'
import type { AppRouter } from '../../../server/router'
import type { EventGroup } from '../../../../../packages/shared/src/events'
import { StickerButton, StickerLink } from '~/components/paper'
import { PageHeader } from './layout'
import { AsyncBlock, DataTable, Empty, Loading, ErrorBlock, Pill, Section, StatTile, type Column } from './parts'
import { clock, count, dateTime, minutes, money, relative } from './format'
import { EventTable, GroupChips, JsonBlock } from './event-row'
import { SourceLabel, StageCell } from './people'
import { ReplayButton } from './story-replay'

type DeviceOut = NonNullable<inferRouterOutputs<AppRouter>['admin']['activity']['device']>
type Story = DeviceOut['stories'][number]
type Refusal = DeviceOut['refusals'][number]
type Purchase = DeviceOut['purchases'][number]
type Share = DeviceOut['shares'][number]

const END_REASON: Record<string, string> = { 'the-end': 'said The End', sleepy: 'ran out', silence: 'went quiet' }

export function DevicePage() {
  const { deviceId = '' } = useParams()
  const trpc = useTRPC()
  const query = useQuery(trpc.admin.activity.device.queryOptions({ deviceId }, { enabled: deviceId.length > 0 }))

  return (
    <AsyncBlock query={query}>
      {(d) =>
        d === null ? (
          <>
            <PageHeader title="Device" />
            <Empty label="No device with that id" />
          </>
        ) : (
          <DeviceView d={d} />
        )
      }
    </AsyncBlock>
  )
}

function DeviceView({ d }: { d: DeviceOut }) {
  const dev = d.device
  return (
    <>
      <PageHeader
        title={dev.code}
        right={
          <div className="flex flex-wrap items-center gap-3">
            <StickerLink to={`/admin/live?device=${encodeURIComponent(dev.code)}`} tone="green" tilt={-1}>
              Watch live
            </StickerLink>
            <StickerLink to={`/admin/ledger?device=${encodeURIComponent(dev.id)}`} tone="paper" tilt={1}>
              Ledger
            </StickerLink>
          </div>
        }
      />

      <div className="-mt-3 mb-6 flex flex-wrap items-center gap-2 font-hand text-lg text-ink">
        <Pill>{dev.platform}</Pill>
        {dev.appVersion && <span className="text-ink-soft">v{dev.appVersion}</span>}
        {dev.storefront && <span className="text-ink-soft">{dev.storefront}</span>}
        <StageCell label={dev.stageLabel} stage={dev.stage} outcomes={outcomesOf(d)} />
        <SourceLabel source={dev.source} />
        {dev.paying && <Pill tone="green">paying</Pill>}
        {dev.comped && <Pill tone="lilac">comped{dev.compedReason ? `: ${dev.compedReason}` : ''}</Pill>}
        {dev.blocked && <Pill tone="red">blocked{dev.blockedReason ? `: ${dev.blockedReason}` : ''}</Pill>}
        {dev.aiConsentAt === null && <Pill tone="coral">no drawing consent</Pill>}
        <span className="text-ink-soft">
          first seen {dateTime(dev.firstSeen)} · last seen {relative(dev.lastSeen)}
        </span>
      </div>

      <Section>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <StatTile label="Stories" value={count(d.stats.stories)} />
          <StatTile label="Minutes charged" value={minutes(d.stats.chargedSec)} />
          <StatTile label="Mic time" value={clock(Math.round(d.stats.listenedMs / 1000))} />
          <StatTile label="Pictures" value={count(d.stats.pictures)} />
          <StatTile label="Refused" value={count(d.stats.refusals)} tone={d.stats.refusals > 0 ? 'warn' : 'plain'} />
          <StatTile label="Spend" value={money(d.stats.spendCents)} />
          <StatTile label="Paid" value={money(d.stats.paidCents)} tone={d.stats.paidCents > 0 ? 'good' : 'plain'} />
          <StatTile label="Balance" value={dev.comped ? '∞' : clock(dev.balanceSec)} />
          <StatTile label="Shares" value={count(d.stats.shares)} />
          <StatTile label="Events" value={count(d.stats.events)} />
        </div>
      </Section>

      <Section title="Milestones">
        <ol className="grid gap-2 md:grid-cols-3">
          {d.milestones.map((m) => (
            <li
              key={m.key}
              className={`flex items-center justify-between gap-2 rounded-xl border-[3px] px-3 py-2 font-hand text-lg ${
                m.reached ? 'border-ink bg-paper text-ink' : 'border-dashed border-ink/30 bg-paper text-ink-soft'
              }`}>
              <span>
                <span className="mr-1.5">{m.reached ? '✓' : '·'}</span>
                {m.label}
              </span>
              <span className="text-base text-ink-soft">{m.at ? dateTime(m.at) : m.reached ? 'implied' : ''}</span>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="Stories">
        <DataTable columns={storyCols} rows={d.stories} getKey={(s) => s.id} empty="No stories yet" />
      </Section>

      {d.refusals.length > 0 && (
        <Section title="Refusals">
          <DataTable columns={refusalCols} rows={d.refusals} getKey={(r) => r.callId} />
        </Section>
      )}

      {d.purchases.length > 0 && (
        <Section title="Purchases">
          <DataTable columns={purchaseCols} rows={d.purchases} getKey={(p) => p.id} />
        </Section>
      )}

      {d.shares.length > 0 && (
        <Section title="Shares">
          <DataTable columns={shareCols} rows={d.shares} getKey={(s) => s.id} />
        </Section>
      )}

      {d.attribution !== null && (
        <Section title="Attribution">
          <JsonBlock value={d.attribution} />
        </Section>
      )}

      <Timeline deviceId={dev.id} />
    </>
  )
}

function outcomesOf(d: DeviceOut) {
  return d.milestones.flatMap((m) =>
    m.reached && (m.key === 'returned' || m.key === 'paywall' || m.key === 'paid') ? [m.key] : []
  )
}

const storyCols: Column<Story>[] = [
  { header: 'Started', className: 'whitespace-nowrap', cell: (s) => dateTime(s.startedAt) },
  { header: 'Length', align: 'right', cell: (s) => clock(Math.round(s.lengthMs / 1000)) },
  { header: 'Charged', align: 'right', cell: (s) => clock(s.chargedSec) },
  { header: 'Mic', align: 'right', cell: (s) => clock(Math.round(s.listenedMs / 1000)) },
  { header: 'Typed', align: 'right', cell: (s) => (s.typedSec ? clock(s.typedSec) : '—') },
  {
    header: 'Calls',
    className: 'whitespace-nowrap',
    cell: (s) => (
      <span className="flex flex-wrap gap-1">
        <span className="tabular-nums">{count(s.calls)}</span>
        {s.outcomes.drew > 0 && <Pill tone="sage">{s.outcomes.drew} drew</Pill>}
        {s.outcomes.pass > 0 && <Pill>{s.outcomes.pass} pass</Pill>}
        {s.outcomes.skip > 0 && <Pill tone="coral">{s.outcomes.skip} refused</Pill>}
        {s.outcomes.error > 0 && <Pill tone="red">{s.outcomes.error} error</Pill>}
      </span>
    ),
  },
  {
    header: 'Ended',
    className: 'whitespace-nowrap',
    cell: (s) =>
      s.status === 'open' ? (
        <Pill tone="green">telling now</Pill>
      ) : (
        <span>{s.endReason ? (END_REASON[s.endReason] ?? s.endReason) : s.status}</span>
      ),
  },
  { header: 'Ears', cell: (s) => <span className="text-ink-soft">{s.ears}</span> },
  { header: 'Spend', align: 'right', cell: (s) => money(s.spendCents) },
  {
    header: '',
    align: 'right',
    cell: (s) => (s.hasPicture ? <ReplayButton sessionId={s.id} /> : <span className="text-ink-soft">no picture</span>),
  },
]

const refusalCols: Column<Refusal>[] = [
  { header: 'When', className: 'whitespace-nowrap', cell: (r) => dateTime(r.at) },
  {
    header: 'Masked words',
    cell: (r) => (r.words === null ? <span className="text-ink-soft">(words expired)</span> : r.words),
  },
]

const purchaseCols: Column<Purchase>[] = [
  { header: 'When', className: 'whitespace-nowrap', cell: (p) => dateTime(p.createdAt) },
  { header: 'Pack', cell: (p) => p.packId },
  { header: 'Channel', cell: (p) => p.channel },
  { header: 'Minutes', align: 'right', cell: (p) => minutes(p.seconds) },
  { header: 'Gross', align: 'right', cell: (p) => money(p.grossCents) },
  {
    header: '',
    cell: (p) =>
      p.refundedAt ? (
        <Pill tone="red">refunded</Pill>
      ) : p.realMoney ? (
        <Pill tone="green">real money</Pill>
      ) : (
        <Pill>{p.environment ?? 'not money'}</Pill>
      ),
  },
]

const shareCols: Column<Share>[] = [
  { header: 'Made', className: 'whitespace-nowrap', cell: (s) => dateTime(s.createdAt) },
  { header: 'Views', align: 'right', cell: (s) => count(s.views) },
  { header: 'Voice', cell: (s) => (s.hasVoice ? 'yes' : 'no') },
  {
    header: 'State',
    cell: (s) =>
      s.unpublishedAt ? (
        <Pill tone="red">unpublished</Pill>
      ) : new Date(s.expiresAt).getTime() < Date.now() ? (
        <Pill>expired</Pill>
      ) : (
        <Pill tone="green">live</Pill>
      ),
  },
  {
    header: '',
    align: 'right',
    cell: (s) => (
      <a href={`/s/${s.id}`} target="_blank" rel="noreferrer" className="font-hand text-ink underline underline-offset-2">
        Open
      </a>
    ),
  },
]

function Timeline({ deviceId }: { deviceId: string }) {
  const trpc = useTRPC()
  const [groups, setGroups] = useState<EventGroup[]>([])
  const q = useInfiniteQuery(
    trpc.admin.activity.timeline.infiniteQueryOptions(
      { deviceId, groups: groups.length ? groups : undefined },
      { getNextPageParam: (last) => last.next }
    )
  )
  const rows = q.data?.pages.flatMap((p) => p.events) ?? []

  return (
    <Section title="Timeline">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <GroupChips
          selected={groups}
          onToggle={(g) => setGroups((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]))}
        />
      </div>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <EventTable rows={rows} showDevice={false} empty="No events for this device" />
          {q.hasNextPage && (
            <div className="mt-4 flex justify-center">
              <StickerButton tone="yellow" tilt={-1} disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                {q.isFetchingNextPage ? 'Loading…' : 'Older events'}
              </StickerButton>
            </div>
          )}
        </>
      )}
    </Section>
  )
}
