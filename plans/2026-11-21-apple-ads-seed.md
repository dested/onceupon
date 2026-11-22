# Apple Ads seed campaign

Status: active (2026-11-21, live pending Apple's app check). Board: #836. Sal, 2026-11-21: "lets create app ads api", "yes use the ad", then "wait im not creating another user why??" and "can you do it all in chrome": so no API, the campaign is built in the Apple Ads web UI with bx (profile `asc`, signed in as Sal).

## What runs

Apple Ads Advanced, org QuickGame World Inc (account 8307670), card on file. Campaign **Squiggletale - Search - US** (id 2145180957): Search Results, United States, Manage Bids, **$20/day**, Nov 21 to Dec 5 2026 (14 days, about $280 at most). Status on creation: "App pending review" (Apple Ads checks a new app before serving; ad groups "On hold" until then).

| Ad group | Search Match | Default max CPT | Keywords |
| --- | --- | --- | --- |
| Parents and brand, exact | off | $1.50 | [squiggletale], [squiggle tale], [story maker for kids], [kids storytelling app], [make your own story], [story creator for kids], [bedtime story app], [bedtime stories for kids], [drawing app for kids], [kids drawing app], [interactive stories for kids], [story app for kids] |
| Discovery, broad | on | $1.00 | kids story maker, bedtime story, kids drawing, storytelling for kids (broad) |

Campaign negatives (exact): audible, kindle, for adults, pdf, printable. Audience: all eligible users. Ads: the default product page. Apple rates most exact terms 1 of 5 for popularity, so the Discovery group is where volume should come from. Competitor names left out at this budget.

## Next

- Custom product page **"Video first"** (ASC `8e401d5e-a653-4082-9f04-5337ceba0b32`, https://apps.apple.com/us/app/squiggletale/id6815029998?ppid=8e401d5e-a653-4082-9f04-5337ceba0b32): default screenshots plus `store/marketing/preview-iphone-6.9.mp4`; submitted for review 2026-11-22 02:50 UTC (reviewSubmission 8375d3b2). Once approved, add a Custom ad on it in each ad group (Ad group → Ads → Create Ad → Custom) so Apple rotates it against the default page.

## What to watch (first week)

- Apple Ads: cost per tap, tap-through (target over 8%), taps → installs (over 50%), cost per install ($2.50 or less).
- Ours (production DB, read-only; recipe in memory `squiggletale-metrics-recipe`): iOS installs per day, consent rate, first story, "The End" rate, first purchase. 1.0 sends no AdServices token, so purchases can't be tied to a keyword: compare totals by day.
- Rules (go-to-market 2026-09-22): after 100 taps a keyword over $6 per install is paused; under $2.50 per install gets +20% bid per day. Day 14: keep, scale or stop on the first-purchase rate.

## Why not the API

Apple Ads issues API keys only to a login with an API role, and an Apple Account holds one role per org; Sal's login is the account admin, so the API needs a second Apple Account. Sal declined. The web UI through bx does the same work.
