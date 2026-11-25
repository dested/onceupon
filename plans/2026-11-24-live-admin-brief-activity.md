# Brief: activity agent (live admin)

Plan: `plans/2026-11-24-live-admin.md`. You are the **activity** agent. Preset opus-high. Lead = the session that spawned you.

## Goal

Sal's words: "a whole admin where I can see everything that everyone is doing at all times", modelled on Paint Paws' `/admin/live` and player pages. You build **Live**, **People** and the **device page**, with the picture replay. Reference (read, don't edit): `W:\code\mobile-game-2\apps\web\src\app\admin\{live,players,player}.tsx` and `W:\code\mobile-game-2\apps\web\server\admin\{live,players}.ts`. Paint Paws' own lessons: use the live cursor (append, don't re-fetch 200 rows every 2 s); polling, not SSE.

## Owns

New: `apps/web/server/admin/activity.ts`, `apps/web/server/admin/people.ts`, `apps/web/server/admin/describe.ts` (one-line human text per event kind, shared with the insights agent, who imports it read-only), tests `apps/web/server/admin/{activity,people,describe}.test.ts`, `apps/web/src/app/admin/{event-row,story-replay}.tsx`.
Edit (stubs the lead made): `apps/web/server/routers/admin-activity.ts`, `apps/web/src/app/admin/{live,people,device}.tsx`.

Not yours: `stages.ts` (lead; import it), the insights pages, the server capture code, the seed (the insights agent writes `apps/web/scripts/seed-admin.ts` and is the only writer of `onceupon_admin`).

## Build

1. **Server** (`activity.ts`, `people.ts`, router `admin.activity.*`; every input zod; BigInt ids go out as numbers or strings, never BigInt):
   - `live({ after?: id, limit, groups?, deviceCode?, platform? })`: newest events (first call) or everything after the cursor, plus the strip: active now (an event in the last 2 min or an open StorySession beat in the last 30 s), events in the last 5 min and the last hour, newest receivedAt, events per minute for the last hour.
   - Each row: id, at, receivedAt, kind, group (`EVENT_GROUP`), source, device code + platform + id, sessionId, appVersion, props, and `text` from `describe.ts` (e.g. "drew a picture · 6 lines · 0.6 s to first line", "the crayon refused: <masked skip words from that call's CallLog>", "grown-up gate failed (mic)", "story ended: said The End · 52 s"). For `draw` with outcome `skip`, join `call_log.skip_words` through `props.callId` (show "(words expired)" once retention nulled them).
   - `people({ q, platform, show: 'active' | 'all', sort, page })`: one row per device: code, platform, storefront, appVersion, first seen, last seen (latest of event, session, call), stage (`deviceMilestones` from stages.ts + `MILESTONE_LABEL`), outcomes reached, stories, minutes charged, pictures (drawn calls), refusals, spend $ (call cost), paid $ (real money only, same rule as admin-queries `REAL_MONEY`), source (Apple Ads with campaign/adGroup/keyword ids, organic, pending/unknown, web), comped/blocked. Default `show: 'active'` = iOS devices plus web devices with at least one story (hides the 04:54 UTC web bot). Search by device code (exact or prefix). Server-side sort and 50-row pages.
   - `device({ deviceId })`: header facts, stat grid, milestones with times (stages.ts), stories (each StorySession: start, length, charged, listened, typed, calls, drew/pass/skip/error counts, end reason, has picture), refusals (time + masked words), purchases, shares, attribution payload, and `timeline({ deviceId, before?: cursor, groups? })` keyset-paginated 200 at a time.
2. **Pages** (follow the existing admin's look and parts; design rules in standing answers):
   - `/admin/live`: the strip + events-per-minute bars (charts.tsx), group chips and device/platform filters kept in the URL, Pause button, no polling while the tab is hidden, new rows fade in, a row expands to its props JSON. Device code links to `/admin/people/:id`.
   - `/admin/people`: the table, search, filters, sort, paging.
   - `/admin/people/:deviceId`: header with badges + "Watch live" (`/admin/live?device=CODE`) + a link to its Ledger entry (comp/block live there), stat grid, milestones, stories (each with a Replay button), refusals, purchases, shares, timeline.
   - `story-replay.tsx`: the Replay button opens a PaperCard modal with an iframe of `/app/?player=admin:<sessionId>&embed=1` (built by the studio agent; served by the same origin in prod). On a dev server the studio isn't built into `/app/` unless `dist-hosted` exists: if it doesn't, the iframe shows whatever `/app/` serves; that's fine, verify the URL and the endpoint (`GET /api/admin/replay/:sessionId`, server agent) separately.
3. **Tests**: `describe.ts` for every kind (exhaustive over `EventKind`, so a new kind fails to compile), `live` cursor behaviour and `people` filters against `onceupon_srv` under the lock (insert your own rows in the test; the harness truncates).

## Verify

Dev server on **port 7721** with `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/onceupon_admin` (read only for you: the insights agent seeds it with `bun apps/web/scripts/seed-admin.ts`, and its `--live` mode keeps adding events; if the seed isn't there yet when you get to the browser, build on and check back). bx headless screenshots of Live (with rows arriving), People, a device page with a replay modal open, into `/w/junk/onceupon-f/live-admin/activity/`.

## Standing answers (every agent; the lead adds to this section, and this file wins over any message)

- **Read first:** `plans/2026-11-24-live-admin.md` (the plan and the frozen contract), `cliffnotes.md`, `ui.md` (studio look), and `CLAUDE.md` if present. Sal's global rules apply: senior bar, never `any`, zod at every boundary, no `as` casts to paper over a mismatch, no `!` where narrowing works, strict TS.
- **No story words, ever.** No event prop, column, log line or error message may carry what a child said or typed, a name, a title, or a model line. Counts, ids, enums, durations, our own error codes. If something you want to record could contain story text, don't record it.
- **Frozen contract, lead-owned. Do not edit:** `apps/web/prisma/schema.prisma`, `packages/shared/src/events.ts`, `packages/shared/src/api.ts`, `apps/web/server/admin/stages.ts`, `apps/web/server/routers/admin.ts`, `apps/web/src/app/admin/routes.tsx`, `apps/web/src/app/admin/layout.tsx`, `apps/web/src/app/privacy.tsx`, any doc at the repo root (cliffnotes/decisions/updates/verify) and `plans/`. If you need a change there, finish what you can and put the exact change you need in your report.
- **Only edit files you own** (your "Owns" list). Need a change in someone else's file? Put it in your report. Read anything.
- **`apps/web/.env` points at PRODUCTION.** Never run anything in `apps/web` without an explicit local `DATABASE_URL`. Never run `prisma db push`, `migrate` or `generate` (the lead did; the client is generated).
- **Server tests** use the local `onceupon_srv` DB and bind :7739, so they always run under the lock: `cd apps/web && flock /w/junk/onceupon-f/webtest.lock bun test ./server/<file>.test.ts` (or `bun run test` for all). Never without `flock`.
- **Typecheck before you report:** `cd apps/web && bun run typecheck` and, if you touched the studio or `packages/shared`, `bun run typecheck` at the repo root. Both green for your files. If another agent's half-done file breaks the build, say which file in your report; don't edit it.
- **Dev server** (only if your brief gives you a port): `cd apps/web && DATABASE_URL=postgresql://postgres:postgres@localhost:5432/<your db> PORT=<your port> BETTER_AUTH_URL=http://localhost:<your port> ADMIN_EMAILS=admin@test.local bun run dev` with `run_in_background: true`. Admin login: sign up at `/admin/sign-up` as `admin@test.local` (password of your choice; if sign-up wants `ADMIN_SETUP_CODE`, set one in the env). Stop the server before you report.
- **Browser checks** go through the `bx` skill (load it), headless: `bx.exe --headless …`. Screenshots to `/w/junk/onceupon-f/live-admin/<your agent>/` (mkdir -p).
- **Git:** commit only with `bash ~/.claude/sal/bin/commit-paths.sh "<message>" <your paths>`; every message ends with the two lines `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01UfAyetSFt98JH242T6QqEQ`. Commit as you finish each piece. Read-only git otherwise. Never push, stash, reset, clean, checkout --, restore or amend. No worktrees.
- **Tool calls under 4 minutes.** Anything longer runs with `run_in_background: true` and is checked in short calls.
- **Design rules (admin pages):** reuse the admin's own parts (`apps/web/src/app/admin/{parts,charts,format,layout}.tsx`). No eyebrow labels above headings, no taglines or helper text under titles, sections or fields, no period at the end of a heading, one theme (no dark mode). Labels a control needs, values, and empty/error states are fine.
- **Report** (short, structured): what you built (paths), commits (sha + one line), tests and typecheck results with the exact commands, screenshots (paths), anything left or wrong, and contract change requests.
- **(lead, run 2) Timestamps:** every DateTime column is `timestamp without time zone` holding UTC, and the local Postgres session timezone is not UTC. In raw SQL never use `now()` / `current_date` / `CURRENT_TIMESTAMP`: pass a JS `Date` as a parameter (e.g. `${new Date(Date.now() - 2 * 60_000)}`).
- **(lead, run 2) Seed ready** (insights, d87f1d7): `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/onceupon_admin bun apps/web/scripts/seed-admin.ts [--live] [--live --no-seed]`. Only the insights agent runs it (single writer); ask the lead if you need `--live` running.
- **(lead, run 2) Admin sign-up on a dev server** also needs `ADMIN_SIGNUP=open` in the env (activity found it).
