# Brief: site (opus-xhigh), squiggletale.com rebuilt from scratch, and the page draws itself in like a story

**Goal.** Sal (2026-11-05): "redo the website from scratch", then: "the website should draw in like the story's do haha make it fucking incredible!!!!!!". The site's job is to send a parent to the App Store, and it should feel like the app: as you scroll, the crayon draws the page's pictures stroke by stroke, the way it draws a child's story. It should be the best kids-app site a parent has seen.

**Sample first.** Build **the home page only** and report it. Nothing else gets rebuilt until Sal passes it (`pass sample`). After that, the other pages follow the passed look: how it works, pricing, FAQ, support, privacy, terms, delete-my-data, shop, gift, redeem and their thanks pages.

**Read first.**
- `/w/code/onceupon-f/cliffnotes.md` and `/w/code/onceupon-f/ui.md`. `ui.md` is the app's visual language. The site belongs to the same crayon-and-paper world but doesn't have to copy the app's chrome.
- `apps/web/src/app/*.tsx` (current pages; `site-routes.tsx` has the routes), `apps/web/src/components/paper.tsx` and `apps/web/src/app/site-parts.tsx`.
- The engine: `src/engine/*` (Stage, dsl, brush, paper, scene, fx, audio), `src/story/replay.ts` and `src/ui/SharePlayer.tsx`. SharePlayer plays a saved story record (`src/tutorial/tutorial-record.json` is one) and is iframed today as `/app/?player=tutorial&embed=1`.
- Real stories to draw: `src/tutorial/tutorial-record.json`, and the marketing takes behind `store/marketing/hero-1080p.mp4` (`scripts/marketing/stories.ts` and `export-story.mjs`, `store/marketing/edl/*.json`). Watch `W:\code\onceupon-f\store\marketing\hero-1080p.mp4` to see the real crayon.

**The idea, and what's fixed.**
- Every picture on the page is drawn by the **real engine**, stroke by stroke, with the crayon visible, when it scrolls into view, and then it lives (the app's idle motion). Use real story drawings (DSL from real records) so a parent sees exactly what their child will get. Hand-drawn SVG or a video of drawing doesn't count.
- How the engine reaches the page is your call. Choose between an iframe of the studio player, a light bundle of `src/engine` imported by `apps/web`, and anything better. Pick what's fastest on an iPhone and keeps one engine (no second renderer). Say why in the report.
- Beyond the pictures (crayon underlines, circled words, the App Store button scribbled around, page-turns between sections), invent freely. Make it delightful, not busy.
- Text stays real HTML text, server-rendered: headings, copy and links readable with JavaScript off. The drawing is an enhancement on top.
- `prefers-reduced-motion`: every picture appears already drawn, with no crayon motion.
- The hero ad stays on the home page: `/media/squiggletale-hero.mp4` with poster `/media/squiggletale-hero.jpg`, as passed by Sal. It can move and get a better frame, but it isn't cut or re-edited.
- The App Store CTA uses the official badge `store/marketing/brand/app-store-badge-black.svg` (copy it into `apps/web/public/`) linking `BRAND.appStoreUrl`.
- Copy: what the app does, first story free, minute packs with no subscription, safe for kids (on-device ears, grown-up gate, no accounts), send it to grandma. Use only facts from the current pages and `store/asc/listing.json`; invent nothing (no reviews, user counts or awards).
- No sound unless the visitor taps something that plays it.
- Phones first: it must look and run great at 390 px on an iPhone and at 1440 px on desktop. Text is on screen at first paint, drawing starts within about 300 ms of a picture entering the viewport, nothing janks while scrolling, and the engine loads lazily.

**Sal's rules (never break).** No eyebrows or kicker labels above headings. No taglines, subtitles under headings or helper text. No period at the end of any heading. One theme, never dark mode, and never read `prefers-color-scheme`. No `any` and no papering `as`. `tsc` stays green in the root and in `apps/web`.

**Owns.** `apps/web/src/app/home.tsx`, `apps/web/src/app/layout.tsx`, `apps/web/src/app/site-parts.tsx` (keep `StudioFrame` working for `share.tsx`), `apps/web/src/components/**`, `apps/web/src/styles/**`, `apps/web/public/**`, and any new folder under `apps/web/src/` for the site's drawing (e.g. `apps/web/src/draw/`).
**Ask the lead before touching** anything under root `src/**` (the studio, which ships inside the iOS app). Exporting an engine entry point is fine if you ask first.
**Don't touch.** `/app/` (the studio the app loads), `/api/*`, `apps/web/server/**`, `share.tsx` and the `/s/:id` page, `admin/**`, the legal pages' text, and route paths. App Review is reviewing 1.0 right now against `/privacy`, `/terms` and `/support`, so they must keep working and stay static HTML readable without JavaScript.

**Facts.**
- Local dev for the website + API: `cd /w/code/onceupon-f/apps/web && DATABASE_URL=postgresql://postgres@localhost:5432/onceupon_srv PORT=7721 bun --watch server.ts`.
- **Never use `apps/web/.env`'s DATABASE_URL**: it is PRODUCTION.
- Port 7721 is yours. Another session's server may be on 7720. Stop the servers you start, by PID; never `pkill -f` a pattern.
- The studio dev server, if you need it: `bun run dev:hosted` (7711).
- Look with `bx`.

**Steps.**
1. Home page sample. Commit through `bash ~/.claude/sal/bin/commit-paths.sh "<msg> (site)" <your paths>`.
2. Show it working:
   - Full-page screenshots at 390x844 and 1440x900, taken after the drawing finishes.
   - A screen recording of the draw-in while scrolling, on a phone viewport and on desktop: `bx record start … --follow`, then `bx record stop --mp4`.
   - Look at every shot at full size and fix what you wouldn't show Sal before reporting.
3. Report, then stop and wait for `pass sample` or changes.

**Don't.** Push; change production data or env; print a key; add a dependency without saying so in the report; put Stripe keys anywhere (shop comes after the sample, with its own answers).

**Report** (≤ 12 lines):
- `ready site 1 <sha>`
- how the engine reaches the page, and why
- absolute paths of the screenshots and both recordings
- the page's JS weight and when drawing starts on a phone viewport
- doubts

## Standing answers
- (2026-11-05, lead) **Yes to `scripts/site-reels.ts`** (root, new file, yours). It's a build-time generator: real story records → the real kit/ops dialect → typed command reels in `apps/web/src/draw/reels/`, with the site importing only `src/engine/{stage,scene}` read-only by relative path. Conditions:
  - Deterministic: same input, byte-identical output.
  - `--help`, and exit non-zero on any failure.
  - Generated reel files start with a header naming the script and how to rerun it.
  - Commit the reels, so the Docker build doesn't need to run the dialects.
  - The reels are typed against the engine's own command types, so a change to `src/engine` turns `apps/web` tsc red instead of failing silently.
  - Root `bun run typecheck` must still pass with the script in the tree.
