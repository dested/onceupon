# Live admin: see what everyone is doing

Status: active (2026-11-24). Board: #906. Lead: the Opus session that wrote this.

Sal, 2026-11-24: "I need like a whole admin where I can see everything that everyone is doing at all times. You can reference the Paint Pause admin" (Paint Paws, `W:\code\mobile-game-2`, `/admin`). Asked whether we start keeping what kids say: **"1 no"**. Asked to build the full set with 3–4 agents: **"2 yes"**.

## What we build

| Page | What it shows |
| --- | --- |
| `/admin/live` | Every event as it happens (2 s polling with an id cursor), group chips, device filter, active-now and events-per-minute strip, expandable rows |
| `/admin/people` | Every device: stage on the funnel, source (Apple Ads / organic / unknown), stories, minutes, spend, paid, first and last seen |
| `/admin/people/:deviceId` | One device: facts, milestones, stories with picture replay, refusals (masked), purchases, shares, full timeline |
| `/admin/funnel` | opened → saw the grown-up card → yes → story → picture → second story; came back / ran out / paid; by install day |
| `/admin/acquisition` | Installs and funnels by source and by Apple Ads campaign / ad group / keyword, typed names + spend for CPI |
| `/admin/errors` | Drawing errors (overloaded, aborted, slow), app crashes grouped, refusals by the server, ears failures |
| `/admin` (overview) | A "right now" strip on top: active now, opens, stories and pictures today, errors last hour, spend today |

## The rule that never bends

**No story words are kept.** Not in events, not in logs, not in columns. What we keep:
- Events (`event` table, typed in `packages/shared/src/events.ts`): counts, ids, enums, durations, our own error codes.
- `CallLog.picture`: the model's drawing lines with every quoted string blanked (names, titles) and every `say` line dropped. Replays the picture, carries no words.
- `CallLog.skipWords` (unchanged): masked refused words, nulled after 30 days.

Privacy policy updated (`apps/web/src/app/privacy.tsx`, "What we keep"): pictures without words, in-app events, Apple Ads source. App Privacy label in App Store Connect updated to match at deploy (`store/privacy-labels.md`).

## Contract (lead-owned, frozen for the run)

- `apps/web/prisma/schema.prisma`: `Event` model (BigInt id, `uid` unique, deviceId, source app|server, kind, appSession, sessionId, seq, at, receivedAt, appVersion, props jsonb; indexes at / device+at / kind+at / sessionId) and `CallLog.picture`.
- `packages/shared/src/events.ts`: `AppEventProps` (the studio sends), `ServerEventProps` (the server writes), `AppEventEnvelope`, `EVENT_GROUP`, batch limits. `packages/shared/src/api.ts`: `'events.track'`.
- `apps/web/server/admin/stages.ts`: `FUNNEL`, `OUTCOMES`, `MILESTONE_LABEL`, `deviceMilestones(filter)`, `reached()`. The only definition of "how far a device got".
- Admin replay endpoint (built by the server agent, used by the studio and activity agents): `GET /api/admin/replay/:sessionId` → `200 PublicShare` (`packages/shared/src/api.ts`; `title` "Story", `childName` null, `record.events` = the session's picture lines as `{k:'cmd', t, line}` in call order then one `{k:'end'}`, `record.dialect` from the calls, no voice, no cover) / `401` without an admin session / `404` unknown session or no picture lines. The studio's player shows it at `/app/?player=admin:<sessionId>&embed=1`.
- Wiring: `routers/admin.ts` mounts `activity` (`routers/admin-activity.ts`) and `insights` (`routers/admin-insights.ts`); `src/app/admin/routes.tsx` + `layout.tsx` NAV have the six new pages.

A change to any of these goes through the lead.

## Crew

| Agent | Preset | Brief | Owns (summary) |
| --- | --- | --- | --- |
| server | opus-high | `plans/2026-11-24-live-admin-brief-server.md` | ingest, server events, picture capture, replay endpoint, attribution on, retention, backfill |
| studio | opus-high | `plans/2026-11-24-live-admin-brief-studio.md` | the studio's `track()` queue and every app event, attribution send, admin replay mode in the player |
| activity | opus-high | `plans/2026-11-24-live-admin-brief-activity.md` | Live, People, device page, replay embed |
| insights | opus-high | `plans/2026-11-24-live-admin-brief-insights.md` | seed script, Funnel, Acquisition, Errors, Overview strip |

Databases (all local; `apps/web/.env` is PRODUCTION and nobody uses it):
- `onceupon_srv`: server tests, through `flock /w/junk/onceupon-f/webtest.lock` (they TRUNCATE and bind :7739).
- `onceupon_admin`: admin dev data. Single writer: insights (the seed). Activity reads it.
- `onceupon_studio`: the studio agent's end-to-end checks.

Ports: activity 7721, insights 7722, studio's server 7723 (+ the studio's own 7711). Lead 7724.

## Lead's checklist after the crew

1. Review every diff; typecheck both trees; full server tests; `bun run build:hosted` + apps/web build.
2. decisions.md (no words kept; attribution on in 1.0 via the web, reversing the "wait for 1.1" timing of 2026-11-04 with the policy line and label it asked for), cliffnotes, updates.md, `store/privacy-labels.md`, `store/review/kids-1.3-answers.md` note.
3. Push (deploy), verify prod: `/admin/live` shows events from a real phone; backfill ran; replay works for a new story.
4. App Privacy label in App Store Connect (bx profile `asc`).
5. Tell Sal: links, what's live, what history exists (events backfilled from tables; pictures only from deploy on).
