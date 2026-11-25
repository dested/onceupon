// People: one row per device, with how far it got (stages.ts), where it came from, and what it
// cost and paid. Search, filters, sort and page live in the URL.

import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useTRPC } from '~/lib/trpc'
import type { AppRouter } from '../../../server/router'
import { FIELD, StickerButton, type Tone } from '~/components/paper'
import { PageHeader } from './layout'
import { AsyncBlock, DataTable, Pill, Section, type Column } from './parts'
import { count, minutes, money, relative, shortDate } from './format'
import { Chip } from './event-row'

type PeopleOut = inferRouterOutputs<AppRouter>['admin']['activity']['people']
type PersonRow = PeopleOut['rows'][number]
type Source = PersonRow['source']
type Stage = PersonRow['stage']
type Outcome = PersonRow['outcomes'][number]

const STAGE_TONE: Record<Stage, Tone> = {
  opened: 'paper',
  consent_shown: 'paper',
  consented: 'lilac',
  story: 'yellow',
  picture: 'sage',
  second_story: 'green',
}
const OUTCOME_LABEL: Record<Outcome, { label: string; tone: Tone }> = {
  returned: { label: 'came back', tone: 'blue' },
  paywall: { label: 'ran out', tone: 'coral' },
  paid: { label: 'paid', tone: 'green' },
}

/** The furthest funnel step as a pill, then any outcomes reached. */
export function StageCell({ label, stage, outcomes }: { label: string; stage: Stage; outcomes: readonly Outcome[] }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Pill tone={STAGE_TONE[stage]}>{label}</Pill>
      {outcomes.map((o) => (
        <Pill key={o} tone={OUTCOME_LABEL[o].tone}>
          {OUTCOME_LABEL[o].label}
        </Pill>
      ))}
    </span>
  )
}

/** Apple Ads (with its ids), organic, web or unknown. */
export function SourceLabel({ source }: { source: Source }) {
  switch (source.kind) {
    case 'apple_ads':
      return (
        <span title={`campaign ${source.campaignId ?? '?'} · ad group ${source.adGroupId ?? '?'} · keyword ${source.keywordId ?? '?'}`}>
          <Pill tone="coral">Apple Ads</Pill>
          {source.keywordId !== null && <span className="ml-1 text-sm text-ink-soft">kw {source.keywordId}</span>}
        </span>
      )
    case 'organic':
      return <span>organic</span>
    case 'web':
      return <span className="text-ink-soft">web</span>
    case 'unknown':
      return <span className="text-ink-soft">unknown</span>
  }
}

const SORTS = [
  ['last_seen', 'Last seen'],
  ['first_seen', 'First seen'],
  ['stories', 'Stories'],
  ['minutes', 'Minutes'],
  ['pictures', 'Pictures'],
  ['spend', 'Spend'],
  ['paid', 'Paid'],
] as const
type Sort = (typeof SORTS)[number][0]
const PLATFORMS = ['ios', 'web', 'android'] as const
type Platform = (typeof PLATFORMS)[number]

function isSort(v: string | null): v is Sort {
  return SORTS.some(([k]) => k === v)
}
function isPlatform(v: string | null): v is Platform {
  return PLATFORMS.some((p) => p === v)
}

export function PeoplePage() {
  const trpc = useTRPC()
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const platformRaw = params.get('platform')
  const platform = isPlatform(platformRaw) ? platformRaw : undefined
  const show = params.get('show') === 'all' ? 'all' : 'active'
  const sortRaw = params.get('sort')
  const sort: Sort = isSort(sortRaw) ? sortRaw : 'last_seen'
  const page = Math.max(0, Number.parseInt(params.get('page') ?? '0', 10) || 0)

  const [draft, setDraft] = useState(q)
  useEffect(() => setDraft(q), [q])

  const update = (patch: Record<string, string | null>, keepPage = false) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === '') next.delete(k)
          else next.set(k, v)
        }
        if (!keepPage) next.delete('page')
        return next
      },
      { replace: true, preventScrollReset: true }
    )

  const query = useQuery(
    trpc.admin.activity.people.queryOptions({ q, platform, show, sort, page }, { placeholderData: keepPreviousData })
  )

  const cols: Column<PersonRow>[] = [
    {
      header: 'Device',
      className: 'whitespace-nowrap',
      cell: (r) => (
        <span className="flex items-center gap-1.5">
          <Link
            to={`/admin/people/${r.id}`}
            className="font-scrawl text-ink underline decoration-ink/30 underline-offset-2 hover:decoration-ink">
            {r.code}
          </Link>
          {r.comped && <Pill tone="lilac">comped</Pill>}
          {r.blocked && <Pill tone="red">blocked</Pill>}
        </span>
      ),
    },
    {
      header: 'Platform',
      className: 'whitespace-nowrap',
      cell: (r) => (
        <span>
          {r.platform}
          {r.appVersion && <span className="text-ink-soft"> v{r.appVersion}</span>}
          {r.storefront && <span className="text-ink-soft"> · {r.storefront}</span>}
        </span>
      ),
    },
    { header: 'Stage', cell: (r) => <StageCell label={r.stageLabel} stage={r.stage} outcomes={r.outcomes} /> },
    { header: 'Source', className: 'whitespace-nowrap', cell: (r) => <SourceLabel source={r.source} /> },
    { header: 'Stories', align: 'right', cell: (r) => count(r.stories) },
    { header: 'Minutes', align: 'right', cell: (r) => (r.chargedSec ? minutes(r.chargedSec) : '—') },
    { header: 'Pictures', align: 'right', cell: (r) => count(r.pictures) },
    {
      header: 'Refused',
      align: 'right',
      cell: (r) => (r.refusals ? <span className="text-crayon-red">{count(r.refusals)}</span> : '—'),
    },
    { header: 'Spend', align: 'right', cell: (r) => (r.spendCents ? money(r.spendCents) : '—') },
    {
      header: 'Paid',
      align: 'right',
      cell: (r) => (r.paidCents ? <span className="text-crayon-green">{money(r.paidCents)}</span> : '—'),
    },
    { header: 'First seen', align: 'right', className: 'whitespace-nowrap', cell: (r) => shortDate(r.firstSeen) },
    { header: 'Last seen', align: 'right', className: 'whitespace-nowrap', cell: (r) => relative(r.lastSeen) },
  ]

  return (
    <>
      <PageHeader title="People" />
      <Section>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            update({ q: draft.trim().toUpperCase() || null })
          }}
          className="flex flex-wrap items-center gap-2">
          <input
            className={`${FIELD} max-w-xs uppercase`}
            placeholder="Device code"
            aria-label="Device code"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <StickerButton type="submit" tone="yellow" tilt={-1}>
            Search
          </StickerButton>
          {q && (
            <StickerButton type="button" tone="paper" tilt={1} onClick={() => update({ q: null })}>
              Clear
            </StickerButton>
          )}
        </form>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Chip active={show === 'active'} onClick={() => update({ show: null })}>
            real people
          </Chip>
          <Chip active={show === 'all'} onClick={() => update({ show: 'all' })}>
            everyone
          </Chip>
          <span className="mx-1 h-6 w-[3px] rounded bg-ink/20" />
          <Chip active={platform === undefined} onClick={() => update({ platform: null })}>
            all platforms
          </Chip>
          {PLATFORMS.map((p) => (
            <Chip key={p} active={platform === p} onClick={() => update({ platform: p })}>
              {p}
            </Chip>
          ))}
          <label className="ml-auto flex items-center gap-2 font-hand text-lg text-ink-soft">
            Sort
            <select
              className="rounded-xl border-[3px] border-ink bg-paper px-2 py-1 font-hand text-lg text-ink"
              value={sort}
              onChange={(e) => update({ sort: e.target.value === 'last_seen' ? null : e.target.value })}>
              {SORTS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Section>

      <AsyncBlock query={query}>
        {(d) => {
          const pages = Math.max(1, Math.ceil(d.total / d.pageSize))
          return (
            <Section
              title={`${count(d.total)} ${d.total === 1 ? 'device' : 'devices'}`}
              right={
                pages > 1 && (
                  <div className="flex items-center gap-2 font-hand text-lg text-ink-soft">
                    <StickerButton
                      tone="paper"
                      tilt={0}
                      disabled={page === 0}
                      onClick={() => update({ page: page - 1 > 0 ? String(page - 1) : null }, true)}>
                      ←
                    </StickerButton>
                    <span className="tabular-nums">
                      {page + 1} / {pages}
                    </span>
                    <StickerButton
                      tone="paper"
                      tilt={0}
                      disabled={page + 1 >= pages}
                      onClick={() => update({ page: String(page + 1) }, true)}>
                      →
                    </StickerButton>
                  </div>
                )
              }>
              <DataTable
                columns={cols}
                rows={d.rows}
                getKey={(r) => r.id}
                empty={q ? `No device code starts with ${q}` : 'No devices match'}
              />
            </Section>
          )
        }}
      </AsyncBlock>
    </>
  )
}
