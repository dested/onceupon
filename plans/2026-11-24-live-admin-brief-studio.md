# Brief: studio agent (live admin)

Plan: `plans/2026-11-24-live-admin.md`. You are the **studio** agent. Preset opus-high. Lead = the session that spawned you.

## Goal

The studio (the hosted single-file app the iPhone/iPad shell loads from squiggletale.com/app/) reports what people do, as the typed app events in `packages/shared/src/events.ts`, through `'events.track'`. It also sends the Apple Ads token, and its share player can show an admin replay. A studio change ships with a web deploy; the 1.0.0 shell already has every bridge call you need.

## Owns

New: `src/backend/track.ts` (+ `src/backend/track.test.ts`).
Edit: `src/boot.ts`, `src/app.tsx`, `src/main.tsx`, `src/backend/{api,device,meter,purchases,share,relay-provider}.ts`, `src/ui/{ConsentCard,ParentGate,Paywall,ParentArea,ShareCard,Bookshelf,ReplayScreen,StoryScreen,SharePlayer,Offline}.tsx`, `src/tutorial/IntroScreen.tsx`, `src/story/session.ts`, `src/speech/apple.ts`.
Anything else in `src/` you need: put it in the report first, unless it is a one-line call to `track()`.

Not yours: everything under `apps/` and `packages/` (server agent + lead).

## Build

1. **`track.ts`**: `track<K extends AppEventKind>(kind: K, props: AppEventProps[K], opts?: { sessionId?: string | null })`.
   - Inert unless hosted (`HOSTED` in `src/backend/config.ts`): the BYO-key dev app and the lab send nothing.
   - Envelope per `AppEventEnvelope`: `uid` = `crypto.randomUUID()`, per-install `seq` (persisted), `at` = Date.now(), `appSession` (new at launch and after 30 min in the background), `sessionId` = the current StorySession id when inside a story (read it from the meter/session; pass it explicitly where that's simpler).
   - Queue persisted so a killed app loses nothing (use the storage backend's kv the rest of the studio uses, write debounced), capped at `EVENT_QUEUE_MAX` (oldest dropped).
   - Flush through `api('events.track', …)`: every 10 s, at 50 queued, on background/pagehide (keepalive fetch), and once the device token exists (events before registration wait in the queue). Batches ≤ `EVENT_BATCH_MAX`. Backoff 2 s → 5 min with jitter; a 429 waits ≥ 30 s; a 400 drops the batch (resending can't fix it). Never throws, never blocks the UI, never logs to the console in production.
   - Unit tests for the queue, flush rules and backoff (fake clock + fake transport).
2. **Events** (exactly the kinds and props in `events.ts`; nothing else):
   - `boot.ts`: `app_open` (cold launch; warm after 30 min away), `app_foreground` / `app_background` (foregroundMs), `offline`, `js_error` (`window.onerror` + `unhandledrejection`; message ≤ 200 chars; skip errors whose message could contain story text, e.g. anything thrown by a dialect parser), and **attribution**: call `sendAttributionOnce()` from `device.ts` once the device is registered (remove the "waits for 1.1" comment). Make `sendAttributionOnce` retry on later launches until the server has stored an answer, not just until the first send (coordinate the exact rule with the server agent's report via the lead; a safe default: mark sent only after a 200 from `device.attribution`, and retry at most once per launch).
   - `app.tsx`: `screen` on every screen change (story, shelf, replay, intro, parent, paywall, share, settings).
   - `IntroScreen.tsx`: `intro_page`, `intro_end`.
   - `ConsentCard.tsx`: `consent_card` shown / accepted / declined. `ParentGate.tsx`: `gate` shown / passed / failed / closed with the purpose. Mic permission result where the studio asks for it.
   - Story: `mic` open/pause, `story_new`, `page_turn`, `typed` (open, send with word count only), `draw_error` (the studio gave up on a drawing: code + afterMs), `ears` ready/error (`src/speech/apple.ts` and the cloud path in `session.ts`).
   - Money: `paywall` shown/closed with reason, `purchase` start/success/cancel/fail, `restore`, `gift_redeem`.
   - Sharing: `shelf` (story count), `replay_open`, `story_delete`, `share` (card, link, sheet, unpublish).
   Keep each touch to one line where you can. Never pass a string that came from the story.
3. **Admin replay in the player** (`main.tsx`, `SharePlayer.tsx`): `?player=admin:<sessionId>` fetches `GET ${API_ORIGIN}/api/admin/replay/<sessionId>` with `credentials: 'include'` (same origin in production) and renders the `PublicShare` it returns exactly like a share (`&embed=1` = paper only). 401 → "Sign in to the admin first", 404 → "No picture for this story". No share-page chrome, no view counting.

## Verify

- Root `bun run typecheck` green; `bun test src/backend/track.test.ts` green; the studio's existing tests you touched still pass.
- End to end, web only: run apps/web on **port 7723** with `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/onceupon_studio` (your DB; see standing answers) and the hosted studio against it (`bun run dev:hosted` serves 7711; point its API origin at 7723 with a `VITE_API_ORIGIN` env for that command, don't edit `.env.hosted*`). Through bx (headless): open the studio, go through the intro, the consent card, the gate, start a typed story, open the shelf and the grown-ups area. Then query `onceupon_studio` and list the event kinds that arrived with counts; paste that in the report. The server's ingest may land while you work (the server agent builds it); if `'events.track'` 404s, finish everything else and verify at the end.
- Stop every server you started.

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
- **(lead, run 2)** Approved extra files for the studio agent: `src/ui/hosted.ts` (`gate(purpose: GatePurpose = 'other')` + `gatePurpose()`), `src/backend/consent.ts` (`gate('mic')`), `src/ui/MinutesChip.tsx` (`gate('parent')`), and root `vite.config.ts` (`define: { __STUDIO_BUILD__ }` = short git sha when `git rev-parse` works, else the ISO build time; never fail the build, the Drydock image may have no `.git`).
- **(lead, run 2) Timestamps:** every DateTime column is `timestamp without time zone` holding UTC, and the local Postgres session timezone is not UTC. In raw SQL never use `now()` / `current_date` / `CURRENT_TIMESTAMP`: pass a JS `Date` as a parameter (e.g. `${new Date(Date.now() - 2 * 60_000)}`).
- **(lead, run 2) Seed ready** (insights, d87f1d7): `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/onceupon_admin bun apps/web/scripts/seed-admin.ts [--live] [--live --no-seed]`. Only the insights agent runs it (single writer); ask the lead if you need `--live` running.
- **(lead, run 2) Admin sign-up on a dev server** also needs `ADMIN_SIGNUP=open` in the env (activity found it).
