# Apple Ads seed campaign

Status: active (2026-11-21). Board: see updates.md. Sal, 2026-11-21: "lets create app ads api", "yes use the ad" (after: live since 2026-11-18, 2 installs, 1 story, $0 revenue).

## What runs

- Apple Ads **Platform API** (`https://api.ads.apple.com/v1`); the Campaign Management API is deprecated and shuts down 2027-01-26.
- One Search Results campaign, US, **$20/day** (Sal's pick, 2026-11-04), ad groups end 14 days after launch: about $280 at most.
- Spec: `store/ads/campaign.ts`. Launch / finish launching: `bun store/ads/launch.ts` (`--dry-run`, `--paused`); re-runs only add what is missing.

| Ad group | Match | Start CPT | Keywords |
| --- | --- | --- | --- |
| Brand | exact | $0.50 | squiggletale, squiggle tale, squiggletale app |
| Parents, exact | exact | $1.50 | story maker for kids, kids storytelling app, make your own story, story creator for kids, bedtime story app, bedtime stories for kids, drawing app for kids, kids drawing app, interactive stories for kids, story app for kids |
| Discovery, broad | broad | $1.00 | kids story maker, bedtime story, kids drawing, storytelling for kids |

Campaign negatives (exact): audible, kindle, for adults, pdf, printable. Competitor names (pok pok, sago mini, toca boca…) are left out at $20/day: costly taps from parents who already have a favourite.

## Landing page

- Default product page now (screenshots only; live-version media is locked).
- Custom product page **"Video first"** (ASC `8e401d5e-a653-4082-9f04-5337ceba0b32`, https://apps.apple.com/us/app/squiggletale/id6815029998?ppid=8e401d5e-a653-4082-9f04-5337ceba0b32): the default page's screenshots plus `store/marketing/preview-iphone-6.9.mp4` (iPhone preview, 29.7 s, poster at 10 s). Submitted for review 2026-11-22 02:50 UTC (reviewSubmission 8375d3b2). Once approved, re-run `launch.ts`: each ad group gets a second ad on it and Apple rotates them.

## What to watch (first week)

- Apple Ads: cost per tap, tap-through (target over 8%), conversion taps → installs (target over 50%), cost per install (target $2.50 or less).
- Ours (production DB, read-only; recipe in memory `squiggletale-metrics-recipe`): iOS installs per day, consent rate, first story, "The End" rate, first purchase.
- 1.0 sends no AdServices token, so purchases can't be tied to a keyword: compare totals by day.
- Rules (go-to-market 2026-09-22): after 100 taps a keyword over $6 per install is paused; a keyword under $2.50 per install gets +20% bid per day. Day 14: keep, scale or stop on the first-purchase rate.

## Setup (one time, Sal)

Apple Ads → Account Settings → User Management → invite a second Apple Account as **API Account Manager**; that user → Account Settings → API → paste `.secrets/apple-ads/public-key.pem` → Save → clientId/teamId/keyId go in `.secrets/apple-ads/apple-ads.env` as `APPLE_ADS_CLIENT_ID`, `APPLE_ADS_TEAM_ID`, `APPLE_ADS_KEY_ID`. Check: `bun store/ads/ads.ts me`, `acls`, `eligibility`.
