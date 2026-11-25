import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTRPC } from '~/lib/trpc'
import { FIELD, StickerButton } from '~/components/paper'
import { PageHeader } from './layout'
import { AsyncBlock, DataTable, Empty, RangePicker, Section, StatTile, useDays, type Column } from './parts'
import { LineChart, SERIES_COLORS } from './charts'
import { count, dayLabel, money, percent } from './format'
import type { AdLevel, AdRowOut, SourceOut } from '../../../server/admin/acquisition'

const SOURCE_COLOR: Record<SourceOut['source'], string> = {
  apple_ads: SERIES_COLORS[0],
  organic: SERIES_COLORS[2],
  unknown: SERIES_COLORS[3],
  web: SERIES_COLORS[1],
}
const LEVEL_LABEL: Record<AdLevel, string> = { campaign: 'Campaign', adgroup: 'Ad group', keyword: 'Keyword' }
const INDENT: Record<AdLevel, string> = { campaign: '', adgroup: 'pl-5', keyword: 'pl-10' }

const ofInstalls = (n: number, installs: number) =>
  installs > 0 ? (
    <>
      {count(n)}
      <span className="ml-1 text-sm text-ink-soft">{percent(n / installs)}</span>
    </>
  ) : (
    <span className="text-ink-soft">—</span>
  )

function SourceTable({ sources }: { sources: SourceOut[] }) {
  const cols: Column<SourceOut>[] = [
    {
      header: 'Source',
      cell: (s) => (
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span className="inline-block h-3 w-3 rounded-full" style={{ background: SOURCE_COLOR[s.source] }} />
          {s.label}
        </span>
      ),
    },
    { header: 'Installs', align: 'right', cell: (s) => count(s.devices) },
    { header: 'Grown-up said yes', align: 'right', cell: (s) => ofInstalls(s.steps.consented, s.devices) },
    { header: 'Started a story', align: 'right', cell: (s) => ofInstalls(s.steps.story, s.devices) },
    { header: 'Got a picture', align: 'right', cell: (s) => ofInstalls(s.steps.picture, s.devices) },
    { header: 'Second story', align: 'right', cell: (s) => ofInstalls(s.steps.second_story, s.devices) },
    { header: 'Paid', align: 'right', cell: (s) => ofInstalls(s.paidDevices, s.devices) },
    { header: 'Revenue', align: 'right', cell: (s) => money(s.paidCents) },
  ]
  return <DataTable columns={cols} rows={sources} getKey={(s) => s.source} />
}

/** Inline name + spend editing for one ad row (saved to the adLabels flag, audited). */
function AdLabelCell({ row, days }: { row: AdRowOut; days: number }) {
  const trpc = useTRPC()
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(row.name ?? '')
  const [spend, setSpend] = useState(row.spendUsd === null ? '' : String(row.spendUsd))
  const save = useMutation(
    trpc.admin.insights.setAdLabel.mutationOptions({
      onSuccess: async () => {
        await qc.invalidateQueries({ queryKey: trpc.admin.insights.acquisition.queryKey({ days }) })
        setEditing(false)
      },
    })
  )
  const spendNum = spend.trim() === '' ? null : Number(spend)
  const spendOk = spendNum === null || (Number.isFinite(spendNum) && spendNum >= 0)

  if (!editing) {
    return (
      <span className={`flex items-center gap-2 ${INDENT[row.level]}`}>
        <span className={`whitespace-nowrap font-hand text-[15px] text-ink ${row.level === 'campaign' ? 'font-scrawl' : ''}`}>
          {row.name ?? LEVEL_LABEL[row.level]}
          <span className="ml-1.5 text-sm text-ink-soft">{row.id}</span>
        </span>
        <button
          type="button"
          onClick={() => {
            setName(row.name ?? '')
            setSpend(row.spendUsd === null ? '' : String(row.spendUsd))
            setEditing(true)
          }}
          className="ml-auto rounded-lg border-2 border-ink/40 px-2 py-0.5 font-hand text-sm text-ink-soft hover:border-ink hover:text-ink">
          edit
        </button>
      </span>
    )
  }
  return (
    <form
      className={`flex flex-wrap items-center gap-2 ${INDENT[row.level]}`}
      onSubmit={(e) => {
        e.preventDefault()
        if (!spendOk) return
        save.mutate({ level: row.level, id: row.id, name: name.trim() === '' ? null : name.trim(), spendUsd: spendNum })
      }}>
      <input
        aria-label="Name"
        className={`${FIELD} w-56 py-1 text-base`}
        value={name}
        placeholder={String(row.id)}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        aria-label="Spend in dollars"
        className={`${FIELD} w-28 py-1 text-base ${spendOk ? '' : 'border-crayon-red'}`}
        inputMode="decimal"
        value={spend}
        placeholder="spend $"
        onChange={(e) => setSpend(e.target.value)}
      />
      <StickerButton tone="green" tilt={-1} type="submit" disabled={save.isPending || !spendOk}>
        Save
      </StickerButton>
      <button type="button" className="font-hand text-base text-ink-soft underline" onClick={() => setEditing(false)}>
        cancel
      </button>
      {save.isError && <span className="font-hand text-sm text-crayon-red">{save.error.message}</span>}
    </form>
  )
}

function AdsTable({ rows, days }: { rows: AdRowOut[]; days: number }) {
  const cols: Column<AdRowOut>[] = [
    { header: 'Campaign / ad group / keyword', className: 'min-w-[18rem]', cell: (r) => <AdLabelCell row={r} days={days} /> },
    { header: 'Installs', align: 'right', cell: (r) => count(r.installs) },
    { header: 'Said yes', align: 'right', cell: (r) => ofInstalls(r.steps.consented, r.installs) },
    { header: 'Story', align: 'right', cell: (r) => ofInstalls(r.steps.story, r.installs) },
    { header: 'Picture', align: 'right', cell: (r) => ofInstalls(r.steps.picture, r.installs) },
    { header: 'Second story', align: 'right', cell: (r) => ofInstalls(r.steps.second_story, r.installs) },
    { header: 'Paid', align: 'right', cell: (r) => ofInstalls(r.paidDevices, r.installs) },
    { header: 'Revenue', align: 'right', cell: (r) => money(r.paidCents) },
    {
      header: 'Spend',
      align: 'right',
      cell: (r) => (r.spendUsd === null ? <span className="text-ink-soft">—</span> : money(Math.round(r.spendUsd * 100))),
    },
    { header: 'CPI', align: 'right', cell: (r) => (r.cpiCents === null ? <span className="text-ink-soft">—</span> : money(r.cpiCents)) },
  ]
  return <DataTable columns={cols} rows={rows} getKey={(r) => r.key} empty="No Apple Ads installs yet" />
}

export function AcquisitionPage() {
  const trpc = useTRPC()
  const [days, setDays] = useDays()
  const query = useQuery(trpc.admin.insights.acquisition.queryOptions({ days }))

  return (
    <>
      <PageHeader title="Acquisition" right={<RangePicker days={days} onChange={setDays} />} />
      <AsyncBlock query={query}>
        {(d) => {
          const total = d.sources.reduce((n, s) => n + s.devices, 0)
          return (
            <>
              <Section title="Where installs came from">
                {total === 0 ? (
                  <Empty label="No installs in this range" />
                ) : (
                  <>
                    <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                      {d.sources.map((s) => (
                        <StatTile
                          key={s.source}
                          label={s.label}
                          value={
                            <>
                              {count(s.devices)}
                              <span className="ml-2 font-hand text-xl text-ink-soft">{percent(s.devices / total)}</span>
                            </>
                          }
                        />
                      ))}
                    </div>
                    <SourceTable sources={d.sources} />
                  </>
                )}
              </Section>

              <Section title="Installs per day">
                <div className="rounded-2xl border-[3px] border-ink bg-paper p-4 shadow-[3px_4px_0_0_rgba(59,47,47,0.22)]">
                  <LineChart
                    ariaLabel="Installs per day by source"
                    height={220}
                    points={d.installsPerDay.map((p) => ({
                      label: dayLabel(p.day),
                      values: { apple_ads: p.apple_ads, organic: p.organic, unknown: p.unknown, web: p.web },
                    }))}
                    series={d.sources.map((s) => ({ key: s.source, label: s.label, color: SOURCE_COLOR[s.source] }))}
                  />
                </div>
              </Section>

              <Section title="Apple Ads, all time">
                <AdsTable rows={d.ads} days={days} />
              </Section>
            </>
          )
        }}
      </AsyncBlock>
    </>
  )
}
