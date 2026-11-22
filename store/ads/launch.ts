#!/usr/bin/env bun
/**
 * Launch (or finish launching) the Apple Ads seed campaign in store/ads/campaign.ts. Safe to re-run: it finds the
 * campaign, ad groups, keywords, negatives and ads by name/text and only creates what is missing.
 *
 *   bun store/ads/launch.ts --dry-run    print every request, send nothing (needs no credentials)
 *   bun store/ads/launch.ts --paused     create everything with the campaign PAUSED
 *   bun store/ads/launch.ts              create everything ENABLED (spends money: $20/day)
 *
 * Each ad group gets a default-product-page ad; once Apple approves the custom product page (the preview video),
 * a re-run adds a second ad on it. Exit 0 done, 1 API error, 2 usage/setup.
 */
import { ADAM_ID, accountId, ads } from './ads'
import { CAMPAIGN } from './campaign'

const args = process.argv.slice(2)
const DRY = args.includes('--dry-run')
const PAUSED = args.includes('--paused')
if (args.some((a) => !['--dry-run', '--paused'].includes(a))) {
  console.error('usage: bun store/ads/launch.ts [--dry-run] [--paused]')
  process.exit(2)
}

type Row = Record<string, unknown>
const money = (amount: string) => ({ amount, currency: CAMPAIGN.currency })
let fakeId = 900000

class ApiError extends Error {}

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  if (DRY) {
    console.log(`${method} ${path}${body === undefined ? '' : ' ' + JSON.stringify(body)}`)
    return path.endsWith('/query') ? { result: [] } : { result: { id: ++fakeId } }
  }
  const r = await ads(method, path, body)
  if (r.status >= 300) throw new ApiError(`${method} ${path}: HTTP ${r.status} ${JSON.stringify(r.json)}`)
  return r.json
}

function rows(json: unknown): Row[] {
  if (typeof json !== 'object' || json === null || !('result' in json)) return []
  const r = json.result
  if (Array.isArray(r)) return r.filter((x): x is Row => typeof x === 'object' && x !== null)
  return typeof r === 'object' && r !== null ? [r as Row] : []
}

function idOf(json: unknown): number {
  const id = rows(json)[0]?.['id']
  if (typeof id !== 'number' && typeof id !== 'string') throw new ApiError(`no id in ${JSON.stringify(json)}`)
  return Number(id)
}

const query = (path: string, field: string, value: unknown) =>
  call('POST', path, { filters: [{ field, operator: 'EQUALS', value }], pagination: { offset: 0, pageSize: 1000 } }).then(rows)

/** Apple wants local time without a zone, e.g. 2026-11-22T00:00:00.000. */
function stamp(d: Date): string {
  return d.toISOString().slice(0, 23)
}

async function main(): Promise<void> {
  if (!DRY) {
    const elig = await call('POST', '/v1/eligibilities/apps/query', { filters: [{ field: 'adamId', operator: 'EQUALS', value: Number(ADAM_ID) }] })
    console.log('eligibility', JSON.stringify(elig))
  }

  const status = PAUSED ? 'PAUSED' : 'ENABLED'
  let campaignId = Number((await query('/v1/campaigns/query', 'name', CAMPAIGN.name))[0]?.['id'] ?? NaN)
  if (Number.isNaN(campaignId)) {
    campaignId = idOf(
      await call('POST', '/v1/campaigns', {
        name: CAMPAIGN.name,
        adAccountId: DRY ? 0 : Number(await accountId()),
        billingEvent: 'TAPS',
        promotedObjectType: 'APPSTORE_APP',
        promotedObjectId: ADAM_ID,
        dailyBudget: { value: money(CAMPAIGN.dailyBudget) },
        targeting: {
          supplySource: { include: ['APPSTORE'] },
          supplyPlacement: { include: ['APPSTORE_SEARCH_RESULTS'] },
          countryOrRegion: { include: [CAMPAIGN.country] },
        },
        bidStrategy: { bidStrategyType: 'MANUAL_CPT', bidStrategyGoal: 'TAP' },
        status,
      }),
    )
    console.log('campaign created', campaignId, status)
  } else console.log('campaign exists', campaignId)

  const haveNeg = new Set((await query('/v1/negative-keywords/query', 'campaignId', campaignId)).map((n) => String(n['text'])))
  for (const text of CAMPAIGN.negatives.filter((t) => !haveNeg.has(t)))
    await call('POST', '/v1/negative-keywords', { campaignId, text, matchType: 'EXACT', status: 'ENABLED' })

  const pages = DRY ? [] : await query('/v1/product-pages/query', 'adamId', Number(ADAM_ID)).catch(() => [])
  const cppLive = pages.some((p) => String(p['id']) === CAMPAIGN.productPageId)
  const creatives: { name: string; type: 'DEFAULT_PRODUCT_PAGE' | 'CUSTOM_PRODUCT_PAGE'; params: Row }[] = [
    { name: 'Squiggletale - Default page', type: 'DEFAULT_PRODUCT_PAGE', params: { adamId: ADAM_ID } },
  ]
  if (cppLive) creatives.push({ name: 'Squiggletale - Video first page', type: 'CUSTOM_PRODUCT_PAGE', params: { adamId: ADAM_ID, productPageId: CAMPAIGN.productPageId } })
  else console.log('custom product page not available to ads yet (in review?): default page only; re-run after approval')

  const creativeIds = new Map<string, number>()
  for (const c of creatives) {
    const found = (await query('/v1/creatives/query', 'name', c.name))[0]?.['id']
    creativeIds.set(
      c.name,
      found !== undefined
        ? Number(found)
        : idOf(
            await call('POST', '/v1/creatives', {
              name: c.name,
              creativeType: c.type,
              creativeSpec: {},
              destination: { destinationType: 'APP_STORE_PRODUCT_PAGE', parameters: c.params },
            }),
          ),
    )
  }

  const start = new Date()
  const end = new Date(start.getTime() + CAMPAIGN.days * 86400000)
  const groups = await query('/v1/adgroups/query', 'campaignId', campaignId)
  for (const g of CAMPAIGN.adGroups) {
    let adGroupId = Number(groups.find((x) => x['name'] === g.name)?.['id'] ?? NaN)
    if (Number.isNaN(adGroupId)) {
      adGroupId = idOf(
        await call('POST', '/v1/adgroups', {
          campaignId,
          name: g.name,
          pricingModel: 'CPT',
          bidStrategy: { bidStrategyType: 'MANUAL_CPT', bidStrategyGoal: 'TAP', bid: money(g.bid) },
          status: 'ENABLED',
          startTime: stamp(start),
          endTime: stamp(end),
        }),
      )
      console.log('ad group created', g.name, adGroupId)
    }
    const have = new Set((await query('/v1/keywords/query', 'adGroupId', adGroupId)).map((k) => `${String(k['text'])}|${String(k['matchType'])}`))
    const items = g.keywords
      .filter((text) => !have.has(`${text}|${g.matchType}`))
      .map((text, i) => ({ correlationId: i, data: { adGroupId, text, matchType: g.matchType, bid: money(g.bid), status: 'ENABLED' } }))
    if (items.length > 0) await call('POST', '/v1/keywords/bulk-create', { allowPartialSuccess: true, items })
    const adsHere = await query('/v1/ads/query', 'adGroupId', adGroupId)
    for (const [name, creativeId] of creativeIds) {
      if (adsHere.some((a) => Number(a['creativeId']) === creativeId)) continue
      await call('POST', '/v1/ads', { adGroupId, creativeId, name: `${g.name} - ${name}`, status: 'ENABLED' })
    }
  }
  console.log(`done: campaign ${campaignId} (${status}), ${CAMPAIGN.adGroups.length} ad groups, ${creatives.length} ad(s) each${DRY ? ' [dry run]' : ''}`)
}

try {
  await main()
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(e instanceof ApiError ? 1 : 2)
}
