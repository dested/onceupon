# Brief: insights agent (live admin)

Plan: `plans/2026-11-24-live-admin.md`. You are the **insights** agent. Preset opus-high. Lead = the session that spawned you.

## Goal

The seed data everyone develops against, then **Funnel**, **Acquisition**, **Errors** and the Overview "right now" strip. Reference (read, don't edit): `W:\code\mobile-game-2\apps\web\server\admin\{overview,acquisition,monetization}.ts` and the matching pages under `W:\code\mobile-game-2\apps\web\src\app\admin\`. Paint Paws' lessons: sequential per-device funnels from one shared definition (ours is `apps/web/server/admin/stages.ts`), spend per day would beat one lifetime number (we have no Apple Ads API: Sal declined a second Apple Account, so spend is typed by hand).

## Owns

New: `apps/web/scripts/seed-admin.ts`, `apps/web/server/admin/{funnel,acquisition,errors,now}.ts`, tests `apps/web/server/admin/{funnel,acquisition,errors}.test.ts`.
Edit (stubs the lead made): `apps/web/server/routers/admin-insights.ts`, `apps/web/src/app/admin/{funnel,acquisition,errors}.tsx`, and `apps/web/src/app/admin/overview.tsx` (add the strip on top only).
You are the **only writer of the `onceupon_admin` database.**

Not yours: `stages.ts` (lead; import it), `describe.ts` (activity agent; import it read-only if it exists, otherwise show the kind), Live/People/device pages, server capture code.

## Build, in this order

1. **`scripts/seed-admin.ts` first, and commit it as soon as it runs** (the activity agent is waiting on it). Refuses any `DATABASE_URL` whose host isn't localhost. Wipes and fills: ~120 devices over the last 21 days (mostly iOS, a few web bots with nothing else, a few web devices with stories), with drop-off that looks real along `FUNNEL` (stages.ts), story sessions, call logs (costs, first-token ms, some `overloaded_error` / `aborted` / `slow` errors, a few skips with masked `skip_words` like "f*** him", and `picture` lines: real kit-dialect lines with no quoted strings and no `say` lines, taken from the example in `src/llm/kit/prompt.ts` and similar, e.g. `place meadow day`, `dragon 600 525 happy`), app events of every `AppEventKind` and server events of every `ServerEventKind` (props exactly as typed in events.ts; uids unique), purchases (Production and a few Sandbox), shares, ledger grants, and `attribution` on devices: Apple Ads (campaign 2145180957 "Squiggletale - Search - US", two ad groups, ~6 keyword ids), organic `{attribution:false}`, and null. `--live` keeps appending a plausible event stream every 1–3 s (a couple of devices telling stories right now) until stopped. Run it into `onceupon_admin` (`DATABASE_URL=postgresql://postgres:postgres@localhost:5432/onceupon_admin bun apps/web/scripts/seed-admin.ts`), commit, then carry on. Leave `--live` running in the background only while you or the lead need it; stop it before you report.
2. **Server** (router `admin.insights.*`; every input zod; no BigInt on the wire):
   - `funnel({ days, platform })`: devices first seen in the range; counts and % (of previous step, of opened) for each `FUNNEL` step using `reached()`, and `OUTCOMES` among devices that started a story; a by-install-day table (cohorts); median time between steps; for each step, the devices that stopped there (code, first seen, link target) capped at 50.
   - `acquisition({ days })`: devices by source (Apple Ads / organic / pending-unknown / web), installs per day by source, and a table per campaign / ad group / keyword: installs, each funnel step, paid count and $, typed spend and CPI. Names and spend: a hidden Flag row `adLabels` (`{ [kind:id]: { name, spendUsd } }`, zod-validated, read and written directly the way `prompt-allowlist.ts` handles `knownPromptHashes`), with a `setAdLabel` mutation that also writes an audit row (`logAudit` in admin-queries.ts). Seed the campaign's name.
   - `errors({ days })`: drawing errors by code per day (normalise `call_log.error`: overloaded, aborted, slow, refusal, other), the share of calls that failed, refusals by the server (`refused` events by code and where), app `js_error` grouped by a fingerprint of message + source (count, devices, first/last seen, app versions), `draw_error` and `ears` errors from the app; every group lists its affected device ids for links.
   - `now()`: active now (same rule as Live: an event in the last 2 min or an open StorySession beat in the last 30 s), opens today, stories and pictures today, errors in the last hour, spend today (UTC days).
3. **Pages**: Funnel (step bars with counts and %, cohorts table, "stopped here" lists linking to `/admin/people/:id`), Acquisition (source split, installs-per-day chart by source, the campaign/ad group/keyword table with inline name + spend editing), Errors (per-day chart, grouped tables with device links), Overview strip (auto-refresh every 10 s). Use the admin's own parts and charts; design rules in standing answers.
4. **Tests** under the lock against `onceupon_srv` (insert your own rows): funnel counts on a hand-built set of devices, acquisition grouping by source, error normalisation.

## Verify

Dev server on **port 7722** against `onceupon_admin`; bx headless screenshots of Funnel, Acquisition (with an edited label), Errors and the Overview strip into `/w/junk/onceupon-f/live-admin/insights/`.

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
