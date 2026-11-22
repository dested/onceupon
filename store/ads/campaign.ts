/**
 * The Apple Ads seed campaign for Squiggletale (Sal, 2026-11-04: Apple Ads only, $20/day, US; go 2026-11-21).
 * Read by store/ads/launch.ts. Bids are USD cost per tap. Plan and what to watch: plans/2026-11-21-apple-ads-seed.md.
 */
export interface AdGroupSpec {
  name: string
  bid: string
  matchType: 'EXACT' | 'BROAD'
  keywords: string[]
}

export const CAMPAIGN = {
  name: 'Squiggletale - Search - US',
  dailyBudget: '20.00',
  currency: 'USD',
  country: 'US',
  /** Ad groups end this many days after launch; the campaign itself has no end. */
  days: 14,
  /** The custom product page with the preview video (App Store Connect id); used once Apple approves it. */
  productPageId: '8e401d5e-a653-4082-9f04-5337ceba0b32',
  negatives: ['audible', 'kindle', 'for adults', 'pdf', 'printable'],
  adGroups: [
    {
      name: 'Brand',
      bid: '0.50',
      matchType: 'EXACT',
      keywords: ['squiggletale', 'squiggle tale', 'squiggletale app'],
    },
    {
      name: 'Parents, exact',
      bid: '1.50',
      matchType: 'EXACT',
      keywords: [
        'story maker for kids',
        'kids storytelling app',
        'make your own story',
        'story creator for kids',
        'bedtime story app',
        'bedtime stories for kids',
        'drawing app for kids',
        'kids drawing app',
        'interactive stories for kids',
        'story app for kids',
      ],
    },
    {
      name: 'Discovery, broad',
      bid: '1.00',
      matchType: 'BROAD',
      keywords: ['kids story maker', 'bedtime story', 'kids drawing', 'storytelling for kids'],
    },
  ] satisfies AdGroupSpec[],
} as const
