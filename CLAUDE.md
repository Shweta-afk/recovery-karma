# RecoveryAI (product name "SamvadX") — Project Context & Workflow

## Naming note

The repo/internal codename is **RecoveryAI**. The user-facing product is branded
**SamvadX** (by Axiotta Technologies Private Limited) — that's what appears on the login
screen, page titles (`· SamvadX`), and footer. Don't be thrown by the mismatch; they're the
same app.

## Project Overview

An AI-assisted collections platform for debt recovery agents: agents call/message debtors,
log outcomes, and the system prioritizes the call queue. Built with React + Vite + TanStack
Start + Supabase.

**Status:** Live in production (Railway, **`axiotta.samvadx.com`**). Most core pages are wired to
real Supabase data. A few pages are still mock/placeholder — see "Page-by-page status" below.
**This file was rewritten from scratch on 2026-08-20** because the previous version described
a Phase 1/2/3 plan (TanStack Query hooks in `src/lib/queries.ts`, Razorpay, Interakt,
Anthropic-scored debtors) that was **never actually built that way** — the app evolved a
different, consistent pattern instead. Trust this file over any older doc that contradicts it
(see "Other docs in this repo" at the bottom — several are badly stale, describing an entirely
different Cloudflare D1 backend from an earlier iteration of the project).

---

## Architecture

### Tech Stack (verified against `package.json`)

- **Frontend:** React 19 + TanStack Router (file-based) + `@tanstack/react-query` is
  installed and mounted at the router root, but **nothing in the app calls `useQuery`** — see
  "Data layer" below for the pattern actually used.
- **Backend:** TanStack Start (nitro, `preset: "node"`) + Node 22 (`.nvmrc`)
- **Database:** Supabase Postgres + Row-Level Security
- **Package manager:** bun
- **UI:** Tailwind CSS v4 + shadcn/ui (Radix primitives)
- **Real external APIs wired:** Supabase, Exotel (telephony), Groq (Whisper transcription),
  Gemini (tone classification), ProfileX/Neokred (skip tracing — the only _paid-per-call_
  integration in the app). **Present in `.env.example` but NOT wired to anything:**
  `ANTHROPIC_API_KEY`, `INTERAKT_API_KEY`, `RAZORPAY_KEY_ID`/`SECRET`,
  `ELEVENLABS_API_KEY`/`VOICE_ID` — zero references in `src/`. Don't assume any of these do
  something; see "What's real vs. aspirational" below.

### Build & Deploy

- **Vite config:** Uses `@lovable.dev/vite-tanstack-config` with `nitro: { preset: "node" }`
- **Build output:** `dist/` (client) + `.output/server/` (nitro server)
- **Start command:** `node .output/server/index.mjs`
- **Deployment:** Railway (`railway.json`, nixpacks builder). Project `bubbly-communication`,
  service `recoveryai-app`. Custom domain **`axiotta.samvadx.com`** (verified 2026-08-21 in
  Railway → Settings → Networking, serving on port 8080). Sibling custom domains on the same
  service: `rrdebt.samvadx.com`, `kuber.samvadx.com`, `abhiyanta.samvadx.com`. The old default
  domains `recoveryai-app-production.up.railway.app` and `karmaapp-production.up.railway.app`
  now return Railway's "Application not found" (checked 2026-09-23) — don't use them.
  ⚠️ An earlier version of this file said `axiora.axiotta.com` — that domain is DEAD and
  returns Railway's `x-railway-fallback` "Application not found" 404. Checking it wastes real
  debugging time (it did on 2026-08-21); use `axiotta.samvadx.com`. Auto-deploys on push to
  `main`, GitHub repo `Shweta-afk/recovery-karma`.
- **Company addresses (2026-10-10, `src/lib/company-address.ts`).** A company with
  `clients.subdomain` signs in ONLY at `<subdomain>.samvadx.com`; one without (new/pending) at
  the platform address `app.samvadx.com`, which is assigned to no company (user's decision —
  Axiotta's own team has `axiotta` like any other company; Demo held `app` and moves to `demo`). Wrong address → signed out locally and sent to the right one, at login
  (`verifySubdomainAccess`) and on page load (`auth.tsx`). Superadmins may be anywhere; hosts
  outside `*.samvadx.com` (localhost, previews) are never checked. `/setup` always runs on the
  platform address. Saving a subdomain refuses reserved names (`RESERVED_SUBDOMAINS`) and any address that doesn't answer `/api/samvadx-ping` yet — saving one
  before its Railway domain + Hostinger record exist would lock that company out. This is routing,
  not data security; RLS is the boundary. A company on its own custom domain (not
  `*.samvadx.com`) is not handled yet.
- **⚠️ Railway's env vars can silently drift from `.env.local`/`.env.example`.** This has
  already broken production once: `TELEPHONY_PROVIDER` stayed `"tata"` on Railway for over a
  week after Tata was removed from the code, silently no-op'ing every call in production. When
  touching any env-dependent feature, check Railway's Variables tab actually matches — don't
  assume local and deployed env are in sync.

### User roles & routes

| Role       | Entry route   | What they do                                                                                                                      |
| ---------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Agent      | `/dashboard`  | Work the call queue, log outcomes, view debtor profiles, daily targets                                                            |
| Manager    | `/manager`    | Upload portfolios, assign accounts, audit calls, view team performance                                                            |
| Admin      | `/admin`      | Assign portfolios to managers, manage teams/users, org settings, reports                                                          |
| Superadmin | `/superadmin` | SamvadX itself (Axiotta): approve companies, Insights wallets, invoices, platform usage + revenue — see "Superadmin portal" below |

`login.tsx` routes by `role` after auth (`homeRouteForRole` in `src/lib/auth.tsx`): `superadmin` →
`/superadmin`, `admin` → `/admin`, `manager` → `/manager`, else `/dashboard`. Superadmins live in
the `superadmins` table, not `agents`, and every superadmin read goes through the service role
after `verifySuperadminCaller`. Route files live in `src/routes/`; nested routes use dot-notation
(`dashboard.call-queue.tsx`). `src/routeTree.gen.ts` is auto-generated — never hand-edit it.

---

## Data layer — the actual pattern (read this before wiring any new page)

There is no `src/lib/queries.ts` and no TanStack Query hooks anywhere in the app. Instead,
every resource has its own **`*-store.ts`** file in `src/lib/` following one consistent shape:

```typescript
// getX() — sync read from an in-memory/localStorage cache. Safe default ([] or similar).
export function getPortfolios(): UploadedPortfolio[] { ... }

// refreshX() — async: queries Supabase (joining whatever debtor/agent/portfolio context the
// UI needs), writes the result into the cache, then dispatches a CustomEvent so every open
// component picks up the change without a page reload.
export async function refreshPortfolios(): Promise<void> {
  const { data } = await supabase.from("portfolios").select(/* ... */);
  cache = data;
  window.dispatchEvent(new CustomEvent("portfolios-updated"));
}

// saveX() / other writes — call Supabase directly, then call refreshX() themselves so the
// cache and every listener update immediately.
export async function updatePortfolioMeta(id: string, patch: Partial<PortfolioSettings>) {
  await supabase.from("portfolios").update(patch).eq("id", id);
  await refreshPortfolios();
}
```

A route typically does: call `getX()` for an immediate render, call `refreshX()` in a
`useEffect` on mount, and listen for the `x-updated` event (often via the shared
`useStorageSync` hook in `src/lib/storage-sync.ts`) so a write from _anywhere else_ in the app
shows up live.

**Existing stores** (`src/lib/*-store.ts`): `portfolio-store.ts` (portfolios + debtors, the
biggest one), `disposition-store.ts` (call_logs — also backs the Calls tab on debtor
profiles, Call Audit, and the IVR tab on Messages), `payments-store.ts`
(payments + settlement_requests), `messages-store.ts`, `team-store.ts` (agents/teams),
`client-store.ts`, `escalation-store.ts`, `notification-store.ts`, `org-settings-store.ts`,
`reminder-store.ts`, `retention-store.ts`,
`mapping-template-store.ts` (CSV column-mapping templates).

**Pure helper modules** in `src/lib/` that are NOT stores and hold no cache — import freely:
`date-filter.ts` (IST range tests), `daily-run-rate.ts` (DRR + `istMonthKey`),
`monthly-trend.ts` (`istDayKey`, month comparisons), `agent-time-stats.ts` (mostly
placeholders — see the warning below), `call-queue/build-queue.ts`.

**`extra` on a list-fetched debtor is a SUBSET (2026-09-23).** List queries select the computed
columns `extra_named` (address/city/…/language, pos, Principal) and — Call Queue only —
`extra_head` (first 25 keys), not the ~2.4KB `extra` bag
(`migrations/20260923_debtors_extra_preview.sql`, `src/lib/debtor-extra.ts`). Screens that show
every bank-file column read the full bag themselves (`useFullExtra`, `fetchPortfolioFullExtra`).
Never write a cached row's `extra` back to the database; the client falls back to plain `extra`
if the functions are missing.

**Debtors page and Call Queue are paged by the database (2026-10-13).** They never hold the
whole book: `debtor-page-store.ts` calls the SQL function `debtor_list(p jsonb)`
(`migrations/20261013_debtor_list_page.sql`, live; SECURITY INVOKER, so RLS still decides what
exists) in three modes — `rows` (one page of ≤100, filters + sort in SQL), `count`, and
`facets` (grouped counts over the whole scope, for dropdown counts and Call Queue's KPI cards).
`useDebtorList()` re-fetches on the usual `*-updated` events. Queue status is derived in SQL
from the latest visible call log (same mapping as `build-queue.ts`); Call Queue's Disposition
filter uses the latest call by the queue's own agent(s). Actions that need every filtered row
(dialer start, CSV export) fetch them on click with `fetchAllDebtorRows`. If a filter changes
meaning on one screen, change `debtor_list` too — the browser no longer filters these lists.
**Queue status: "Fresh" = never called (user, 2026-11-24).** Every outcome has its own status:
voicemail → No Answer, paid/partial_paid → Paid, refused/dispute/wrong_number/deceased/escalated
by name. One mapping, `queueStatusForOutcome` (`call-queue/types.ts`), mirrored by `status_expr`
in `debtor_list` (`migrations/20261124_queue_status_fresh_means_never_called.sql`); change both
together. Productive = callback, PTP, settlement, paid.
**Call Queue "Intensity" (user, 2026-11-25)** = times the account has been called, by anyone
(call_logs on the debtor minus `dial_mode 'no_call'`, the Feedback File's "Intensity of Calls"
rule). Column + sort (`sort: 'intensity'`) + band filter (`p.intensity`, `INTENSITY_BANDS` in
debtor-page-store.ts) in `debtor_list` (`migrations/20261125_debtor_list_call_intensity.sql`,
live). Sorting by it on a 9,274-account agent took ~1.7 s under RLS.
**Every Call Queue column has a filter (user, 2026-12-18).** Phone (digits contained, `p.phone`),
Scheduled (open PTP date today / overdue / upcoming / none, `p.scheduled`), Reason (= the portfolio
filter — the text is "Uploaded via <lender>") and each bank-file column ("contains", case ignored,
`p.extra_filters` `{column: text}` on `debtors.extra`). In `debtor_list`
(`migrations/20261218_debtor_list_column_filters.sql`); values in `call-queue/column-filters.ts`.

**If asked to wire another page/table, match this pattern** — it's a deliberate, established
convention across the whole app, not an oversight. Don't introduce `useQuery` for it.

### Server actions

Live directly as flat files, `src/lib/*.server.ts` (there is **no** `src/lib/server/`
subdirectory — an older plan called for one, never happened). Use TanStack's
`createServerFn`. Real ones: `call-sentiment-actions.server.ts` (Groq transcription + Gemini
tone classification, manager-triggered from Call Audit), `setup-actions.server.ts`,
`supabase-admin.server.ts`, `user-admin-actions.server.ts`. Telephony's server dispatch lives
in `src/lib/telephony/server.ts`.

---

## Database

### Schema (9 tables, `src/supabase/schema.sql`)

```
clients
  ├─ agents (auth_user_id, role: agent/manager/admin, daily_target)
  ├─ portfolios (lender_name, product_type, priority, total_accounts, settings jsonb)
  └─ debtors (portfolio_id, assigned_agent_id, loan_amount, outstanding_balance, dpd,
              ai_score, status, extra jsonb, ...)
      ├─ call_logs (debtor_id, agent_id, outcome, call_type, promise_amount, ...)
      ├─ messages (debtor_id, agent_id, channel: whatsapp/sms/email, content, status)
      ├─ payments (debtor_id, agent_id, amount, status, payment_type)
      ├─ disputes (debtor_id, raised_by, dispute_type, status)
      └─ settlement_requests (debtor_id, requested_by, proposed_amount, status)
```

**RLS:** every table is scoped by `client_id` via helper functions (`auth_client_id()` etc.),
plus per-role visibility rules on top (agents see only their own rows; managers/admins see
their team's).

### ⚠️ The live database has drifted from `schema.sql` before — don't trust the repo file alone

Confirmed at least once: RLS was switched **off** on `agents`/`portfolios`/`debtors` in the
live project while `schema.sql` showed it enabled, and the live schema has columns
`schema.sql` doesn't (`portfolios.manager_id`/`team_id`/`settings`, `debtors.extra`). When a
security or schema question matters, verify against the running database (Supabase SQL
Editor), not just the committed SQL. `SUPABASE_SERVICE_ROLE_KEY` has been known to be stale —
if it 401s, migrations have to be pasted into the SQL Editor by hand rather than run via CLI.

### ⚠️ RLS "infinite recursion detected in policy" — SOLVED 2026-08-21, guarded by a check

**Took production down twice (2026-08-14, 2026-08-21). Root cause found and fixed on
2026-08-21 — read this before touching anything under `src/supabase/`.**

**Why it kept coming back:** migrations apply in **filename order**, and
`20260814_scope_remaining_tables_to_agent_and_manager.sql` sorts _after_ both
`20260814_disable_row_security_in_auth_helpers.sql` and `20260814_fix_auth_agent_id_recursion.sql`.
So every replay of the directory re-declared `auth_agent_id()` as `LANGUAGE sql` and restored
the inline policy bodies — silently re-breaking production **on every deploy**. A fix applied
by hand in the SQL Editor survives only until the next deploy, which is why this looked
unfixable and was misattributed for weeks.

**Fixed by making every file converge on the correct end state** — `20260730_harden_rls.sql`,
`20260814_scope_remaining_tables...`, `schema.sql` and `migration_rls_hardening.sql` were all
amended so every `auth_*` helper is `plpgsql`. Replay is now idempotent, full or partial. The
authoritative policy definitions live in
`src/supabase/migrations/20260821_rls_no_direct_table_reads.sql`.

**A guard now enforces this: `bun run check:sql`** (`scripts/check-rls-safety.ts`), wired into
`bun run build` and `bun run test:logic`, so a bad migration fails the Railway deploy instead
of taking the app down. It fails on:

- any `auth_*` helper declared `LANGUAGE sql STABLE SECURITY DEFINER` (gets inlined — see below)
- any migration containing its own `BEGIN;`/`COMMIT;`/`ROLLBACK;` — runners supply a
  transaction, and a nested one can abort the migration or silently roll back its DDL. This
  bit us directly: the breaking file applied while the fixing file did not.
- any migration containing debug scaffolding (`SET LOCAL ROLE`, `_rls_probe`,
  `request.jwt.claims`) — keep verification in `scripts/debug/`, never in a file a runner executes.
- **Table grants (added 2026-09-23).** From 2026-10-30 Supabase stops auto-granting Data API
  access to new `public` tables. Any migration dated `20260924` or later that creates a public
  table must `GRANT` it to `service_role`, and to `authenticated` unless marked
  `-- check:sql server-only: <table>`. No SQL file may grant a table to `anon`/`PUBLIC` — every
  live table (checked 2026-09-23) has RLS on and no `anon` access; Supabase's own notice suggests
  `grant select ... to anon`, which this project must not copy.

**Two rules that follow from all of this:**

1. **No policy may read an RLS-protected table directly.** Every lookup goes through a
   `SECURITY DEFINER` helper (`auth_agent_id`, `auth_client_id`, `auth_role`,
   `auth_visible_agent_ids`, `auth_visible_portfolio_ids`, `auth_client_debtor_ids`). Fixing
   policies one at a time just relocates the cycle — observed live moving
   agents → team_agents → debtors → portfolios across four rounds.
2. **`SET row_security = off` does NOT grant a bypass** (a belief that misled three earlier
   fixes). Per the Postgres docs it makes a query _error_ instead of applying a policy; it only
   ever looked load-bearing because the roles involved were already exempt. The real mechanism
   is `SECURITY DEFINER` + an owner that can bypass RLS (here `postgres`, `rolbypassrls=true`).
3. **Never call an `auth_*()` function per row (2026-10-18).** In a policy write
   `(SELECT auth_client_id())`, not `auth_client_id()` — the subquery runs once per query, the
   bare call once per row checked. In a helper, read the caller into a variable first and use
   `= ANY (array)` rather than `IN (SELECT set-returning fn)`. Breaking this made reading 66
   call_logs take 9.8 s (limit 8 s) and timed out queries app-wide; fixed by
   `20261018_rls_helpers_evaluate_once.sql` (live). Before/after any policy change, compare
   `scripts/debug/rls-visibility-fingerprint.sql` output — identical fingerprints = nobody's
   visibility changed. Rollback: `scripts/debug/rollback_20261018_rls_helpers_evaluate_once.sql`.
   Other policies (`payments`, `ptp_escalations`, `live_calls`, `teams`, …) still have bare
   calls; harmless while their tables are small.

**Diagnose with a smoke test over ALL tables at once**, never one 500 at a time — see
`scripts/debug/rls-smoke-test.sql`. Which _relation_ each error names tells you where the cycle
really is (8 tables all naming `agents` meant one bug, not eight). Note the Supabase SQL Editor
renders **only the last statement's result**, so UNION diagnostics into a single result set or
they come back blank.

--- Original notes on the two underlying causes ---

Two distinct causes, two different fixes:

1. A `SECURITY DEFINER` function written `LANGUAGE sql` and simple enough gets **inlined** by
   Postgres's planner, silently discarding the privilege escalation `SECURITY DEFINER` is
   supposed to give — so a helper like `auth_agent_id()` called from a policy _on `agents`
   itself_ recurses into that same policy. Fix: `LANGUAGE plpgsql` (never inlined).
2. Two different tables' policies querying each other (e.g. `debtors_select` reads
   `portfolios`, `portfolios_select` reads `debtors`) trips the same recursion guard even with
   a correct `SECURITY DEFINER` + `plpgsql` function. The only fix that reliably worked: wrap
   the **entire cross-table traversal** — not just the final lookup — in one function with
   `SET row_security = off` for its whole execution, so none of its internal reads (across any
   table) ever re-enter RLS. See `src/supabase/migrations/20260814_disable_row_security_in_auth_helpers.sql`
   and `20260817_fix_debtors_portfolios_mutual_recursion.sql` for worked examples.

Diagnose fast by reproducing directly in the SQL Editor (bisect the policy, don't guess from
reading it):

```sql
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims TO '{"sub":"<a real auth_user_id>"}';
SELECT <same columns the failing request used> FROM <table>;
ROLLBACK;
```

Migrations live in `src/supabase/migrations/`, applied roughly chronologically (35 as of this
writing) — several of the most recent ones are exactly this class of RLS fix.

### RLS changed on 2026-08-27 — call notes are now shared per debtor

`call_logs_select` used to allow an agent only `agent_id = auth_agent_id()`. An account that
changed hands — reassignment, or a borrower returning as a retained account — showed the new
agent an empty history. Now an agent may also read **any call log on a debtor they can already
see**: `OR debtor_id IN (SELECT auth_visible_debtor_ids())`. Scoped by DEBTOR, not by tenant.
**SELECT only** — nobody can edit another agent's notes.

`auth_visible_debtor_ids()` is a new helper in
`migrations/20260827_notes_visible_on_shared_debtor.sql`, written to the rules above
(`plpgsql`, `SECURITY DEFINER`, `SET row_security = off`). **Its body mirrors `debtors_select`;
if that policy changes, this must change with it**, or notes visibility drifts away from debtor
visibility.

The same date, `ptp_escalations`' two policies were moved off reading `debtors` directly (the
banned pattern — they had been doing it since 20260811 and simply never recursed, which was
luck) onto `auth_client_debtor_ids()`.

⚠️ **This policy did not actually reach production until 2026-10-11** — live was still running
the pre-08-21 inline-read bodies (found via the Supabase advisor). Applied then by
`20261011_rls_policies_converge_and_initplan.sql`, whose NULL-debtor branch leaked ad-hoc calls
across companies to admins for a few minutes; `20261011_scope_null_debtor_rows_to_company.sql`
ties NULL-debtor rows to the caller's company via `auth_client_agent_ids()`. `20260919_debtors_update_scoped_and_guarded.sql` and `20260920_rls_hardening_round2.sql` were
found fully live on 2026-11-16 (policies, both guard triggers, no anon-executable functions). Never assume a migration file is live —
check `pg_policies`.

**If a debtor profile or Activity History starts 500ing, this is the first thing to revert** —
restore `call_logs_select` to its `20260821_rls_no_direct_table_reads.sql` definition. Note
that is a DATABASE change: rolling back application code will not undo it.

---

---

## Telephony

**Auth (2026-09-19):** every function in `src/lib/telephony/server.ts` is a public HTTP endpoint (TanStack
server functions ship their ids in the client bundle), so each takes `accessToken` and calls
`verifyCaller` first — get it in the browser with `getAccessToken()` (`src/lib/access-token.ts`). Agent numbers
are checked against `agents.agent_phone`, dialer-run phones come from the `debtors` table (never the
request), runs/calls are tied to the starting company, and dial/SMS are rate-limited per user. The webhook
(`/api/telephony/webhook`) requires `TELEPHONY_WEBHOOK_SECRET` and returns 503 while it is unset. There is no
`ingestProviderWebhook` or `sendWhatsAppMessage` server function any more; WhatsApp sends are recorded `failed`.

Single entry point: `src/lib/telephony/index.ts` → `getTelephonyProvider()`, keyed off the
server-side `TELEPHONY_PROVIDER` env var. **Never import a vendor file directly** from feature
code — always go through this.

| Provider          | Env value       | Status                                                                                                                                                             |
| ----------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Simulator         | `sim` (default) | Local dev — no real calls, drives the same dialer engine/state machine so the UI behaves identically to production                                                 |
| Exotel            | —               | **Removed 2026-09-19** (`exotel-provider.ts` deleted, `exotel` no longer a valid `TELEPHONY_PROVIDER`). Old notes elsewhere in this file about Exotel are history. |
| KooKoo (Ozonetel) | `kookoo`        | Implemented (`kookoo-provider.ts`) but not the active choice — evaluated as an alternative, not currently used in production                                       |
| SkyCRM-ACD        | `skycrm`        | **Chosen 2026-09-26** (MSA with Intellect Infotrade signed, effective 2026-09-25). `skycrm-provider.ts`. Not yet switched on in production — see "SkyCRM" below.   |

### SkyCRM (2026-09-26) — one account shared by every company

**Companies never see the vendor's name** (user, 2026-11-21), like Insights never names ProfileX:
company screens say "the calling service" / "the dialler". Only superadmin screens (Health Check,
the company Telephony card, Numbers & Lines) name SkyCRM. `scripts/vendor-name-hidden.test.ts`
fails if a route or component outside the superadmin ones mentions it outside comments.

- **Every dial goes through `prepareCall` (`telephony/guard.server.ts`)**, with the rules in pure
  `guard-rules.ts` (tested in `scripts/telephony-check.ts`). It checks, in order: the company's
  `do_not_call` list, whether `telephony_settings` is enabled, the IST calling window (never wider
  than 08:00–20:00, enforced by a CHECK constraint — was 08:00–19:00, RBI's recovery-call guidance; the
  user chose 8 pm on 2026-11-30 knowing that, `migrations/20261130_calling_hours_until_8pm.sql`, live.
  Axiotta's window and its open portfolios' dialer windows were moved to end 20:00 the same day), and
  that SkyCRM agents have an extension. It then reserves a channel through the
  `telephony_reserve_channel` RPC, which runs under an advisory lock and caps each company at its
  `channel_limit` and the platform at 60. A company with no settings row can still use `sim`;
  a real provider requires the row.
- **`telephony_calls` is the server-only call ledger**: one row per dial, written before the
  provider is called. `call_logs` can't do this job because it's written at disposition time,
  after the call. SkyCRM hangup needs extension + phone, which are read back from the ledger, so
  hangup works after a restart. Webhooks are matched by SkyCRM `callid`, else by "the open call
  on this extension" (`webhook-reconcile.server.ts`).
- **`ingestCallStatusEvent` in `telephony/server.ts` must stay free of provider/DB imports.**
  `server.ts` is imported by browser code, and anything an exported plain function references
  ships in the client bundle. This leaked SkyCRM's JWT code once during development, and again
  on 2026-11-17 via `sweepRuns` → queue logout (fixed 2026-11-20; `sweepRuns` now only queues
  evicted sessions, a test pins it). Check with `grep -rl dialing_phone .output/public` after a build.
- **One server instance only** (`railway.json` pins `numReplicas: 1`). Dialer runs, the dial rate
  limiter and the call-status cache live in process memory (`telephony/server.ts`,
  `rate-limit.server.ts`); a second replica would split them silently. Move them to the database
  before raising it. Runs are evicted 10 min after stop / 2 h idle (`sweepRuns`), and each webhook
  touches only the runs holding that call.
- Webhook events are idempotent against the ledger: `vendor_callid` is unique (simultaneous
  inbound events can't double-insert), and a ringing/connected event arriving after the call ended
  is dropped rather than reopening it (`webhook-reconcile.server.ts`).
- **`call_logs.duration_seconds` is talk time, copied from the ledger (2026-11-09).** Only a
  ledger row with `status='completed'` counts; any other status's figure is ringing time
  (`talkSeconds`, `telephony/talk-time.ts`). The final event and the disposition arrive in either
  order, so each copies after writing its own row: `reconcileWithLedger`, and `saveDisposition`
  via `syncCallLogTalkTime` (agents have no UPDATE on call_logs). `answered_at` is NULL on every
  ledger row, so don't use it to tell a connected call. Rows from before the fix need
  `scripts/debug/20261109-backfill-call-log-talk-time.sql`, run by hand.
- SkyCRM's API reads **form-encoded** bodies only. Its `recordfile` is a path on the vendor's
  private network, not a URL. Playback needs `download-audio` (returns a zip), which isn't built.
- `agents.agent_extension` is unique platform-wide, and only a superadmin sets it (the
  company page's Telephony card; a trigger blocks self-edits). Presence `available` joins and
  unpauses the company's inbound queue; any other status pauses it.

### Browser phone route: SkyCRM's own WebRTC through our gateway (option B, user, 2026-11-04)

Agents call from the SamvadX page; no FortiClient/Zoiper on their computers either way. The
gateway (`infra/sip-gateway`, `voice.samvadx.com`, IPsec to SkyCRM) has two routes, picked by
`SKYCRM_WSS_URL` on Railway: `/ws` = Kamailio + rtpengine, extensions as plain softphones (built
first, worked 2026-11-03); `/skycrm-ws` = nginx passes the WebSocket to SkyCRM's WebRTC
`wss://10.173.16.10:8089/ws`, extensions as WebRTC, audio via our coturn relay (relays only to
10.173.16.0/24, from the tunnel address). SkyCRM switched the extensions to WebRTC on 2026-11-04
(route A then had no audio) and the user chose B. Enable with `enable-skycrm-webrtc.sh`; it
prints `SKYCRM_WSS_URL`, `TURN_URLS`, `TURN_SECRET`. `getMyWebphoneLogin` mints short-lived
coturn REST credentials (`telephony/webrtc/turn-credentials.server.ts`, tested in
`scripts/turn-credentials.test.ts`) and forces `iceTransportPolicy: "relay"` when TURN is set.
Until 2026-11-04 SkyCRM sent no call events at all (206 calls, 0 matched): the webhook URL was
not configured on their side, so calls sat at "dialling" and agents re-dialled.
Events started arriving 2026-11-04 ~13:19 IST. Live statuses then used words the spec doesn't list,
and any unknown word was mapped to "failed": every call was ended ~8 s in on screen ("line never
rang" toast) while it carried on, and `answered_at` was never set. `liveStatusFor`
(`skycrm-provider.ts`, tested in `telephony-check.ts`) now recognises the usual progress words and
treats an unknown one as ringing (logged as `unknown live call status`) — only a recognised end
word or the CDR ends a call.

**Productive Dial and the browser phone (2026-11-18).** A dialer run (`use-dialer-run.ts`, server
mode) announces itself with `samvadx:dialer-run` `{active}` (`DIALER_RUN_EVENT` in
`browser-phone.tsx`), first thing inside the Start click: the phone unlocks its `<audio>` then and
auto-answers every SkyCRM ring until the run stops (stop, run ended on a tick, unmount, failed
start). Before this, run legs never fired the single-call `dial-started` event, so rings weren't
picked up by themselves and the far end played silently (testers: "can't hear the debtor").
Only the browser that started the run is told — a manager running lines for other agents' phones
does not auto-answer on their browsers.
The line that connects opens its own call screen (`joinLiveLeg` in `dashboard.call-queue.tsx`,
agent's own queue only, one line at a time): `startCall(..., { instant: true })` + the leg's
`providerCallId`, so End and the disposition reach that call. Live Calls' **Take** joins the
line too; until 2026-11-18 it called `startCall` without `instant`, i.e. dialled the borrower again.

**Managers can run both dialers on one agent's queue or the whole team's (user, 2026-12-23).** Manager → Call Queue →
Agent Live View → pick an agent (`bulkDial` → `canRunDialer`, `dashboard.call-queue.tsx`). Always the
MANAGER's own phone/extension (never the team's), logged as the manager's calls; "Viewing" is locked
while a dialer runs. "All" uses the lowest lines per agent of its portfolios (`settingsForMixedRun`). So two people don't ring one borrower: Progressive
asks `isCalledElsewhere` before each call (someone else's call open, or in the last 30 min; the AI's only
while open; rules `dialer/called-elsewhere.ts`), and every Productive round leaves out anyone called
since the run started or on a call now (`notCalledByOthers`, telephony/server.ts). Both fail open. The
Call Queue's PTP tracker and due-today bar follow the picked portfolio (`ptpFollowupsInPortfolio`).

### Calling numbers: prefixes, Manual Dial numbers, portfolio numbers (2026-11-20)

**SkyCRM shows the borrower the number whose PREFIX is sent with the call** (`prefix` on
`dialing_phone` / `predictive_call` / `hangup_phone`). SkyCRM's list (email, 2026-11-20): 50 DIDs
`00917969263701…3866`, prefix = last 4 digits (3701 → 079 6926 3701), and queues 3101–3110 (one
per company, `telephony_settings.predictive_queue`; any number works with any queue). Until this,
every call sent the agent's extension as the prefix, so each agent always showed one number —
borrowers in escalations tied those numbers to us. That is why numbers now rotate.

Who decides what (user, 2026-11-20):

- **Superadmin** → Numbers & Lines: paste numbers WITH prefixes (`parseNumbersWithPrefixes` reads
  SkyCRM's two-column list), give each company its numbers. Prefix editable per number; unique.
  A number with no prefix can't be used on SkyCRM. Taking a number back clears its Manual Dial
  flag and its portfolio lists.
- **Company admin** → Settings → **Calling numbers** (`CompanyCallingNumbersCard`): marks numbers
  for **Manual Dial** (`telephony_dids.manual`). Manual Dial uses ONLY those; they are never used
  for queue calls (marking one manual removes it from portfolio lists).
- **Manager** → on upload (step 4) and the portfolio header's **Calling numbers** button: picks
  which of the other numbers the portfolio calls from (`portfolio_dids`, server-only; owner =
  `manager_id` or the team's manager, or any admin). Used by EVERY Call Queue call on its
  accounts: click-to-call, Progressive and Productive Dial.
- **Blocked until chosen**: a portfolio with no numbers can't dial ("no_portfolio_numbers"); Manual
  Dial with no manual numbers can't either. A company holding NO numbers at all keeps the old
  behaviour (extension as prefix, vendor default) — that is what every company runs on until
  numbers are handed out.
- **Always rotates** (user): least-used allowed number today, ties to the lowest number
  (`pickCallerNumber`, `did-rules.ts`, tested in `scripts/telephony-numbers.test.ts`). The old
  "same number as this borrower's last call" rule was dropped. Manual Dial may pick one of its
  manual numbers or "Any (rotates)"; queue calls ignore a browser-sent caller ID.
- **The daily cap (150) is a WARNING, not a block (user, 2026-11-21).** A number the agent picks
  on Manual Dial is used whatever its count; rotation (Manual "Any" and queue calls) prefers
  numbers under their cap and, once all are over it, keeps calling on the least-used one —
  `all_numbers_at_cap` is never returned now. Manual Dial's picker shows a dot per number
  (`capLevel`: green < 120, yellow 120–149, red ≥ 150 of a 150 cap) with "N/150 today", and a red
  note when a red number is chosen; counts reload every minute and after each call. Resting still
  blocks.
- `startCall` takes `manual: true` from the Manual Dial dock (so a loan-ID-bound manual call still
  uses manual numbers); a call with no account behind it is always manual.
- Server: `src/lib/calling-numbers.server.ts`; picking in `guard.server.ts` `chooseDid` (from
  `prepareCall`, which now requires `kind`). Migration
  `20261120_calling_numbers_prefix_manual_portfolio.sql` (applied live 2026-11-20; code still
  falls back without it — no prefixes, nothing manual). `telephony_dids.portfolio_id` is superseded by
  `portfolio_dids` (carried over by the migration; no longer read when picking).
- An outbound CDR's `dst` is prefix + number; `parseStatusWebhook` keeps the last 10 digits.
- **Confirmed by test call (user, 2026-11-21):** the number the borrower's phone shows matches
  `telephony_calls.did_number`, so per-number stats are real. 50 numbers went live on Axiotta
  2026-11-21 ~10:06 IST.
- **"Picked up (7d)"** = outbound ledger rows with `status='completed'` (or `answered_at`). It used
  `answered_at` alone, which SkyCRM never sends, so every number showed 0% until
  `20261121_did_usage_answered_from_status.sql` (live).

**Daily fresh number (user, 2026-12-08).** On top of its regular numbers, a company may hold its
own set of ~10 **daily-rotation** numbers (`telephony_dids.rotation`, set by a superadmin with
"Daily fresh set" on Numbers & Lines; `migrations/20261208_daily_rotation_numbers.sql`, live).
Each day ONE of them is the company's fresh number, used by **Manual Dial only and only when the
agent ticks "Use today's fresh number"** for that call (user, 2026-12-08: never in the "Call from"
list, never picked by "Any (rotates)"; the tick clears after each dial); the rest make no
outgoing calls that day, and none is ever on a
portfolio. They stay with the company, so inbound callbacks reach it. `rotation_active_on` = the
IST day it was last fresh. The job `telephony/daily-number.server.ts` (every minute 07:30–20:00
IST, started in `server.ts`) keeps or picks today's number — longest-rested first, skipping rested
numbers and ones whose pick-ups say spam (`didHealth` "rest") — and notifies the admins. Rules
`pickRotationNumber` / `isManualDialNumber` (did-rules.ts, tested in `scripts/daily-rotation.test.ts`).
The 109 unused numbers (prefixes 3734–3899) were added 2026-12-08 labelled "Fresh pool (added
2026-12-08)"; Axiotta's set = 3734–3759 (10 numbers).

**Numbers only the AI uses (user, 2026-12-23).** `telephony_dids.ai_only`
(`migrations/20261223_ai_only_numbers.sql`): each company's AI has its own numbers, given by a
superadmin on Numbers & Lines ("For AI only", company's own numbers only). AI calls (`CallKind`
"ai", both the ordinary and Productive bridge dials and superadmin test calls) use only these; Manual
Dial, portfolios and the daily set can never use one (CHECK constraint + `pickCallerNumber`). A
company with none: its AI list WAITS and says why (`aiNumberRefusal`), it never borrows agents'
numbers. For the AI the daily limit is a STOP (for people it is a warning). The admin sees them in
Settings → Calling numbers (calls today, pick-up share) and sets one limit for all of them
(`setAiDailyLimit`, up to the platform's 150); Number Usage counts AI calls apart. A trigger clears
the flag when a number leaves its company. Tested in `scripts/telephony-numbers.test.ts`.

Older rules from 2026-10-26 still hold: one owner per number, the DIALLED number decides an
inbound call's company (`recordInbound`), a number taken back rests `did_cooling_days` (history:
`telephony_did_assignments`), daily caps per IST day, `channel_reserved` + `channel_limit` per
company and `telephony_platform.inbound_reserve` (`channelHeadroom` and
`telephony_reserve_channel_v2` are the same rule — change them together). The webhook's
dialled-number field is still a guess (`did`/`dnid`/… in `parseStatusWebhook`). Screens:
Superadmin → **Numbers & Lines**, company page → **Calling** tab, **Missed calls** card.

**Tata SmartFlo was evaluated, went live briefly, then was fully removed on 2026-08-06** ("nothing we did was working and aligning with our goals" — user's call). If you see "Tata" or "SmartFlo" referenced anywhere outside this note, it's stale.

### ⚠️ Decision (2026-09-07): moving off Exotel for voice too — vendor not chosen yet

**Direction set, nothing executed.** The user has said the org is done with Exotel's
click-to-call and will bring in a new telephony vendor — this is broader than the 2026-09-05
WhatsApp decision above, which was scoped to messaging and explicitly left voice alone. This
one covers voice/click-to-call itself.

**Exotel is still the live production provider right now** — `TELEPHONY_PROVIDER` is unchanged,
every real call still goes through `exotel-provider.ts`, and nothing in this note is a
migration in progress. No new vendor has been named yet; don't assume KooKoo, WebRTC/SIP, or
anything else is the successor without being told.

What this DID change: the Live Calls board (`live-calls-board.tsx`,
`docs/LIVE_CALLS_SCOPE.md`) got Listen/Whisper/Merge buttons back, **deliberately disabled and
not wired to anything** — a placeholder for whichever vendor lands next, per the user's explicit
instruction not to omit them again. Do not wire them up against Exotel; that wall (legs bridged
inside the provider, no conference API) is exactly why they were removed once already. Wire
them only once a real vendor with call-control support is chosen and integrated.

**Late end records landed on the wrong call (found 2026-11-20).** SkyCRM's end record (CDR) often
arrives after the agent has ended that call and dialled the next. If the ended call never got a
callid, `ledgerForWebhook` fell back to "the open call on this extension" and applied the OLD
call's NO ANSWER, callid and recording to the call in progress: the screen ended it mid-
conversation (Babu Gurava Vaidya, ext 8616, 20 Nov 14:30, ended at 13 s, talked 5 min). About
0.5–1.3% of calls per day since 12 Nov carry another call's recording (the number in
`recording_path` ≠ `remote_phone`). Now: a CDR naming a number first matches this extension's own
callid-less call to THAT number, and the open-call fallback is skipped when the numbers differ
(`differentNumber`, guard-rules.ts, tested in telephony-check.ts). Rows matched wrongly before the
fix are not corrected. Also, while the browser phone is still connected (`isPhoneInCall`,
`telephony/phone-status.ts`), `use-single-call.ts` keeps the call screen open whatever the server
says; the phone's own end closes it.

**Progressive Dial rang the previous borrower under the next one's name (fixed 2026-12-01).**
Starting a call takes several seconds; agents saved "No answer" before the dial was placed and
Progressive moved on, so requests piled up and landed late (Aditi, 1 Dec 15:39–15:41: each dial
reached SkyCRM 5–14 s after its form was saved). A late reply then (a) kept ringing — the agent's
phone connected the PREVIOUS borrower while the screen showed the next — and (b) its status poll
wrote onto whatever call had no id yet (`!c.providerCallId`), so 5995's "no answer" ended 7501's
screen and 7501's form was saved with 5995's call id. Now in `use-single-call.ts`: one server dial
at a time across every screen (`inflightDial`), a dial superseded while waiting is never placed,
a reply that comes back after a newer dial (`seq !== dialSeq`) is hung up at once, and status only
lands on its own call (`isSameCall`, `dialer/same-call.ts`, tested in `scripts/same-call.test.ts`:
by call id, else by borrower — never "has no id"). Forms saved wrongly before are not corrected.

**A dial the browser gave up on is never placed late (2026-12-01).** Every push to `main`
restarts the ONE server; dial requests sent during the restart were held up to ~2 min and then
placed — the browser had stopped waiting at 20 s and the agent was on the next borrower, so the
phone rang someone else (Gaurav, 1 Dec: Dheeraj's form saved 17:13:25, dial placed 17:15:39). Late
dials came in bursts at 12:54, 15:16, 15:39 and 17:13 — each just after a deploy. Now each single
call carries a one-time `dialToken`; on its 20 s timeout (or when a newer dial replaced it) the
browser calls `abandonDial`, which records it in server-only `telephony_dial_abandons`
(`migrations/20261201_dial_tokens.sql`, live; `telephony_calls.dial_token`). `startCall` checks the
token before reserving, before ringing and after the vendor returns; an abandoned call already
placed is ended — but NOT with the calling service when the agent already has a newer call on that
extension (hang-up is by extension + number and would cut the live conversation; ledger only).
Rules pure in `telephony/abandon-rules.ts` (tested in `scripts/abandon-dial.test.ts`).
**Push to `main` outside calling hours (before 08:00 / after 20:00 IST) unless it is an urgent fix
— a restart mid-shift drops dialer runs and holds calls.**

**Mute = the browser phone's microphone (2026-12-04).** The call screen's Mute used to ask SkyCRM
(`mute_calls`), turned red on its "success"/"queued", and the borrower still heard the agent. Every
mute button now goes through `usePhoneMute` → `mutePhone` (`telephony/phone-status.ts`), which turns
off the outgoing mic track and shows only what the phone reports. Don't use `mute_calls` again.
Tested in `scripts/phone-mute.test.ts`. Hold (`hold_calls`) also turns the mic off. The call screen's
Dialpad sends real DTMF through the same phone (`sendPhoneKey`); before 2026-12-04 it sent nothing.

**End Call reaches the phone in every tab (2026-12-07).** Agents: "screen says call ended but we
still hear the borrower". End dropped only the browser phone in its OWN tab, but every SamvadX tab
runs a phone and the call can ring in another one (e.g. a borrower profile opened in a new tab).
`HANG_UP_EVENT` is now also sent to the browser's other tabs (BroadcastChannel
`samvadx-phone-hang-up`, browser-phone.tsx). `SipWebphone.hangup` waits for an answered call still
in Establishing before sending BYE (it failed twice at once and kept the call). 2.5 s after End,
`hangUpBrowserPhone` checks the SAME call is gone (`phoneStillOnCallSince`, never the next call),
retries once, then tells the agent to press the phone's red button. Tested in
`scripts/end-call-phone.test.ts`. SkyCRM's own `hangup_phone` is still sent as before.

**What ended a call is recorded (2026-12-22).** Abhiyanta's Productive Dial calls dropped a few
seconds after the borrower answered (58% of answered calls ≤ 20 s vs ~5–15% for single calls), and
the same borrower then rang the agent again — with no new call in our ledger (4 of 126 had one), so
it looks like the agent's browser leg dropped while the borrower stayed with SkyCRM, which offered
them again. `ended_by` only said "agent". Now every SamvadX hang-up carries a source
(`telephony_calls.end_source` / `end_source_at`, `migrations/20261222_ledger_end_source.sql`;
values in `telephony/end-source.ts`): the button pressed (end_button, take_now, call_bar_end,
live_calls_end…), run_stop / abandoned_dial, or `phone_ended:<cause>` when the browser phone's
call ended first — cause from `sip-webphone.ts` (`local:<reason>`, `remote_bye[: Reason]`,
`media_failed`, `terminated`). Also logged as `[hangup] <source>` on Railway. NULL = SamvadX never
hung it up.

**No pretend successes (2026-12-04).** Buttons that only showed a message are gone (user: no SMS is
linked to SamvadX; Send Pay Link stays removed) or made real: Share Details (text to copy/email),
Settlement, Create Follow-up (a `callback` reminder whose message starts `FOLLOW_UP`), Escalate.
`scripts/no-pretend-buttons.test.ts` guards this.

- **Call outcomes**: `saveDispositionKeepingIt` keeps the form in localStorage (`outcome-outbox.ts`)
  until the log, its reminder (`reminderFor`) and settlement proposal are all saved; retried every
  minute and on the next sign-in (`UnsavedOutcomes`). All three reuse the call's own id, so retries
  can't double. Managers' pages never showed reminder popups before this (only the team picker did).
- **Settlements** (`case-actions.server.ts`): the button or a Settlement outcome with an amount
  writes `settlement_requests` and tells the manager, who approves/rejects in Payments → Settlements.
- **Hold** = microphone and speaker off in the browser phone (`holdPhone`); `hold_calls` is only
  asked for the borrower's hold music.

### Listen / Whisper / Barge (`call_monitor_api`) — status 2026-11-17

Testers: no error, phone silent. Two changes: (1) the listener is now sent as `monitor_extention`
and the agent as `user_extention` (spec §14 keys hang-up by `monitor_extention`);
`SKYCRM_MONITOR_FIELDS=original` on Railway restores the old order. (2) Live Calls reports what
reached the manager: no ring within 15 s → toast; 8 s after connecting, the browser phone's
WebRTC stats (`audioStats`, verdict in `telephony/monitor-audio.ts`) say **no-media** (no RTP —
our gateway/TURN path) or **silence** (RTP but no energy — SkyCRM connected the manager but did
not join them to the agent's call) or **sound**. After the swap the manager's phone rings but is
silent; the spy call's media comes from the same SkyCRM host as normal calls (which have audio),
so the gateway is the less likely cause. If the check says "silence", ask SkyCRM (their spec says
monitoring works "extension to extension" — maybe not on extension→PSTN calls).

### The dialer's architectural ceiling — and SkyCRM predictive dialling (2026-11-17)

Click-to-call (`dialing_phone`, and what Exotel/KooKoo/Tata offered) **rings the agent first**,
then bridges the debtor, so it can never overdial: `dial()` in `telephony/server.ts` caps at one
line per free agent. That is still how Progressive Dial, single calls and Manual Dial work.

**"Productive Dial" (internally `dialerMode: "predictive"`) now uses SkyCRM's own predictive dial
(API spec v1.2 §24)** when the provider offers one (`TelephonyProvider.predictive`) and the
company has a **predictive queue** (superadmin → company → Calling card,
`telephony_settings.predictive_queue`; `migrations/20261117_predictive_dialing.sql`, applied live
2026-11-17; Axiotta has queue 3101 since 2026-11-20, no other company has one). Without a queue — or before the migration — it falls back to click-to-call.
Flow (`predictiveDial()`): `login_in_queue1` once per agent on the run → `predictive_call`
(`extension`, `prefix`, `queue`, `mobile_no`, form-encoded) per borrower → `logout_queue1` when the
run stops or is evicted by `sweepRuns`. SkyCRM dials the borrower and connects the answer to any
free extension in the queue. Rules are pure in `telephony/predictive-rules.ts`, tested in
`scripts/predictive-dial.test.ts`:

- **Lines per agent (user, 2026-11-20): `PortfolioSettings.linesPerAgent`, default 5, 1–10.**
  Set by the portfolio's manager (upload step 4 / Edit Portfolio) or an admin (the "N lines /
  agent" button on the portfolio header, `dial-lines-button.tsx`). Pacing:
  `free agents × linesPerAgent − calls still waiting for an agent`, capped by calls-per-cycle
  (how many open per 1.5 s tick), the company's free lines and what is left (`predictiveBatchSize`).
  Read it through `linesPerAgent()` — portfolios saved earlier have no value (default 5) and the
  browser sends it, so the server clamps. The abandon-rate throttle was removed with this: the
  manager's number is what dials. The click-to-call fallback (no queue) still can't overdial.
- The agent's Productive Dial button always runs `dialerMode: "predictive"`, whatever mode the
  portfolio was saved with.
- **Pacing counts the LEDGER, across every run on the agent (2026-11-21).** Before, each run
  counted only its own legs and a second Start didn't stop the first: ext 8603 pressed Start 5×
  in 24 s, ~25 lines opened, 19 were never acknowledged by SkyCRM and held every Axiotta line for
  2 h ("lines busy" for everyone). Now `openPredictiveCalls` (guard.server.ts, rules
  `sortOpenPredictive`) counts open predictive rows per extension and closes rows with no callid
  and no event after `SILENT_PREDICTIVE_SECONDS` (45) as `no_answer` — SkyCRM sends NO event for
  an unanswered predictive call, only for a pickup (user, confirmed with SkyCRM, 2026-11-21).
  Ticks are one at a time per run (`tickingRuns` + browser guard): overlapping ticks dialled one
  borrower up to 6 times in seconds and wiped each other's legs. A new run replaces older runs sharing an
  agent (`runsSharingAgents`); `use-dialer-run.ts` ignores Start while one is starting.
  Axiotta's `predictive_queue` was cleared (was 3101) the same day at the user's request —
  Productive Dial falls back to click-to-call until it is set again. (Set back to 3101 later
  that day for testing.)
- **A run says why it stopped (2026-12-08).** RBL's runs "stuck after 10–11 dials" twice: once a
  push to `main` restarted the server (runs live in memory) and the browser kept looking busy;
  once the list simply ran out (people called today are skipped). Now `topUpRun` ends a
  Productive Dial run whose every borrower has been rung with no call open (`listDone`,
  engine.ts; `endReason: "list_done"`), and the browser (`tickOutcome`, dialer/tick-outcome.ts,
  tested in `scripts/dialer-tick-outcome.test.ts`) shows "everyone in this list has been called
  today" or, after 3 replies with no run, "SamvadX restarted — press Productive Dial again".
- **Rounds (user, 2026-12-09).** Productive Dial skips borrowers rung in the agent's CURRENT ROUND,
  not just "today": stop/start carries on where it was; when nobody is left the server refuses with
  `ROUND_DONE_MESSAGE` and Call Queue asks to start round N+1, which rings everyone again. The round
  (day, number, start time) lives in the browser per agent + portfolio filter
  (`roundStorageKey`, `dial-rounds.ts`, tested in `scripts/dial-rounds.test.ts`); the server clamps
  `roundSince` to today (`skipSince`). Round 1 = from midnight IST, the old rule. Manager queue
  Productive Dial has no rounds yet (always round 1).
- **Late pick-ups crossed calls (fixed 2026-12-23).** A predictive call with no event after
  `SILENT_PREDICTIVE_SECONDS` is closed as no answer, but SkyCRM rings up to ~60 s: ~1% of answers
  come after 45 s (max 58 s seen). Such a borrower reached the agent as an "incoming call", the run
  thought the agent free and dialled the next borrower, whose screen opened while the agent was
  talking to the late one (Abhiyanta, ext 8626, 23 Dec 14:59: Mayank heard, Jay's screen shown).
  Now 65 s, and an agent on an answered incoming call (`busyOnInbound`, 20 min, unless their phone
  reports idle) is not counted free. Tested in `scripts/predictive-dial.test.ts`.
- **A borrower reaches only the agent who dialled them (user, 2026-12-24).** SkyCRM gives an
  answered borrower to ANY free extension in the call's queue; with three Abhiyanta agents running
  Productive Dial in team queue 3108, 5 of 16 answers went to another agent (their screen showed
  only "Inbound call in progress", the dialling agent's screen never opened). Now `pickRunQueue`
  (predictive-rules.ts, tested in `scripts/predictive-dial.test.ts`) gives a run a queue only for
  ONE agent and only one no other run is in and no other agent dialled on in the last
  `QUEUE_QUIET_SECONDS` (90): the team's queue first, then `SKYCRM_SPARE_QUEUES` (Railway,
  comma-separated, must exist at SkyCRM; team and AI queues are skipped — `spareRunQueues`). No
  free queue = the run rings the agent first, one line at a time. So a manager's run for several
  agents is always one line per agent. "Send to a teammate" is off (server refuses), and on a
  live call an agent's Add person / transfer reaches only managers and admins, no phone numbers
  (`listCallTargets`, `controlMyCall`). More agents dialling several lines at once needs one
  SkyCRM queue per agent.
- **Two runs at once froze each other (fixed 2026-12-08).** `openPredictiveCalls` closes EVERY
  silent predictive row of the company, so run A's tick closed run B's unanswered calls; B never
  ended those legs, counted them as pending, and stopped for good once pending reached free agents
  × lines (Aditi and Akil, 8 Dec: stopped after 34 and 41 calls). Each tick now ends this run's
  agent-less legs whose ledger row is no longer open (`legsClosedInLedger`, predictive-rules.ts,
  15 s grace; tested in `scripts/predictive-ledger-closed.test.ts`).
- **"Waiting for you" (2026-11-21).** A predictive ledger row with any vendor event and no
  `agent_handle` = the borrower picked up and waits in SkyCRM's queue (SkyCRM sends nothing while
  a phone rings) → `CallRecord.waitingSince`, listed in the Productive Dial box. **Take now** =
  end the current call (SkyCRM then gives the longest waiter); **Send to a teammate** =
  `sendWaitingToTeammate` logs the teammate's extension into the run's queue
  (`PredictiveSession.guests`, logged out with the run). SkyCRM can't be told WHICH borrower goes
  to WHOM, and can't hold a borrower not yet with an agent (hold/transfer work only on a live
  call). The Call Queue opens only connected legs whose `agentHandle` is this phone's extension
  (`getPhoneExtension`). A teammate sees the borrower's number but not the account unless it is
  theirs (agents see only their own accounts).
- **One queue per TEAM (user, 2026-11-23).** SkyCRM gives an answered borrower to any free agent
  in the call's queue, so a company-wide queue let one team's (lender's) borrowers reach another
  team. `teams.predictive_queue` (`migrations/20261123_team_predictive_queues.sql`, live; unique
  platform-wide) is now the queue a run uses: `predictiveQueueForPortfolios` (guard.server.ts,
  rule `teamQueueForRun`). Accounts of two teams in one run are refused; a team with no queue
  falls back to click-to-call (one line per agent). `telephony_settings.predictive_queue` no
  longer routes (only a fallback before the migration). Set per team on the superadmin company
  Calling card (`setTeamPredictiveQueue`). "Send to a teammate" lists only the run's team.
  Axiotta (user, 2026-11-23): RBL Bank 3101, AU BANK 3102, liquiloan 3103, TVS BUCKET 3104,
  TVS Writeoff 3105, UNI PC 2 3106, UNI-PC 3107. 3108–3110 free. Not yet confirmed that SkyCRM
  has 3102–3107 set up: if `login_in_queue1` fails, Productive Dial says "No agent with an
  extension could join the calling queue".
- **Axiotta's company queue was 3101** (set 2026-11-20). Queues 3101–3110 come from SkyCRM.
- **Axiotta's numbers (2026-11-21): 30 Manual Dial, 20 Call Queue (on all 20 open portfolios).**
  First split 10/40; on 21 Nov by 13:30 IST 1,437 of ~1,530 calls were Manual Dial (dock), the 10
  manual numbers were at ~144 of their 150/day cap, so 20 more were moved to Manual Dial. Watch
  the cap: 150 × numbers per pool is that pool's daily ceiling.
- **Every number still goes through `prepareCall`** (`predictive: { queue }`): DNC, IST window,
  channel reservation, DID, ledger row before the vendor is called. The ledger row has
  `agent_id`/`agent_handle` NULL plus `predictive_queue` + `request_extension`; it is not
  "superseded" by the requesting agent's other calls.
- Webhooks: `ledgerForWebhook` matches callid → **open predictive call to that borrower's number**
  (`pickPredictiveLedger`) → open call on the extension. Only a `connected` event names the agent
  (`predictiveAgentFromEvent`) — a ringing event's extension may be our own request — and only an
  agent of the call's company. The run's leg gets `agentHandle` from the answer event.
- A vendor-routed leg that ends "completed" without ever reaching an agent is **abandoned**
  (`engine.applyLegEvent`); that feeds `liveAbandonRate`.
- The simulator implements the same flow (stand-in queue `SIM_QUEUE`), so Productive Dial in
  development is now borrower-first too.

⚠️ UNCONFIRMED against a real SkyCRM account: whether the Answered event carries the extension
that took the call (not the request's), what the first ringing event carries, and whether an
abandoned borrower's CDR says ANSWERED. Check the ledger's `vendor_events` on the first real run.
Known gaps: an agent writing a disposition is "free" to SkyCRM's queue and can be handed the next
call (pause during wrap-up isn't wired); queue membership lives in process memory, so a restart
mid-run leaves agents logged in (harmless — nothing dials into that queue until the next run);
two runs sharing an extension would log each other out.

### Dial-mode UI naming — a deliberate rename, internal values unchanged

The buttons say **"Productive Dial"** (opens several lines at once — internally
`dialerMode: "predictive"`) and **"Progressive Dial"** (one debtor at a time, in list order —
internally `dialerMode: "productive"`). Yes, the display labels and the internal enum values
are swapped from each other on purpose (a rename commit changed only the on-screen text). Read
the code comments, not just the variable names, when working in `dashboard.call-queue.tsx`,
`manager.queue.tsx`, or `portfolio-store.ts`'s `PortfolioSettings.dialerMode`.

---

## AI calling agent — pilot (user, 2026-12-07)

Two tracks: **Sarvam Voice Agents** for the pilot (₹3.50/min, Hindi/English/Marathi, hands over to
a human), and our own model built alongside it. Superadmin → **AI Calls (pilot)**
(`superadmin.ai-calls.tsx`, actions `ai-call-actions.server.ts`) places test calls; server
`ai-agent/sarvam.server.ts`, pure rules `ai-agent/sarvam-rules.ts` (tested in
`scripts/sarvam-ai-call.test.ts`). Results arrive at `/api/ai-agent/webhook`; each call's URL
carries its own HMAC token, and the endpoint returns 503 without `SARVAM_WEBHOOK_SECRET`. Results
are stored in server-only `ai_calls` (`migrations/20261207_ai_calls.sql`, live 2026-12-15; also added
to `erase_company_data`). Agent instructions and the vendor console setup are in
`docs/AI_AGENT_INSTRUCTIONS.md`.

- **AI calling per company (user, 2026-12-23; `migrations/20261224_ai_calling_per_company.sql`,
  live 2026-12-23; without the table AI is off for
  everyone).** Server-only `client_ai_settings`, one row per company, off unless a row says on; it
  replaced the company list in the code (`pilot.ts`). Read through `ai-agent/settings.server.ts` (10 s
  cache), rules pure in `ai-agent/settings.ts` (tested in `scripts/ai-company-settings.test.ts`).
  **Superadmin** (AI Calling page, and company → Settings; `AiCompaniesCard`): on/off, AI agents
  assigned (`max_calls`), minutes a month. **Company admin** (Admin → AI Calling, hidden while off;
  `ai-settings-actions.server.ts`): pause, hours within 08:00-20:00, whether the AI may name the file's
  settlement amount, automatic hand-over. **Per portfolio** (user, 2026-12-23): on/off (`ai_call_portfolios.enabled`) and
  the lender name the AI says (typed, never copied from `lender_name`), set by the admin or the
  portfolio's own manager on upload step 4 or its header's "AI calls" button
  (`ai-portfolio-button.tsx`; rule `requirePortfolioOwner`, `portfolio-owner.server.ts`).
  **Loan details**: `ai-agent/loan-details.ts` turns KNOWN bank-file columns into facts the AI may tell
  the borrower (`loan_details`); sent only with `SARVAM_LOAN_DETAILS=on`, which needs agent version 15.
  Add a new lender's headers there; never send the whole `extra` bag (PAN, relatives, agents' remarks),
  and never tell a slash date that could be read two ways. **Managers** start and stop calls in
  Call Queue → AI Queue, where the Needs an agent card now also is.
  **The AI has 3 extensions: 8612, 8622, 8623 (2026-12-23).** 8638 8639 8641 8642 went to RR debt's
  agents, which stopped every AI call for an hour. To move an extension between the AI and people,
  change all three: `PRODUCTIVE_EXTRA_EXTENSIONS` / `FORMER_AI_EXTENSIONS`, the gateway's
  `AI_PRODUCTIVE_LINES` (it signs in as each one), and `client_ai_settings.max_calls`. Assigning an AI
  extension to a person is now refused, and `aiLinesProblem` holds the list instead of failing accounts.
  AI agents are assigned per company by COUNT (user, 2026-12-23); the server keeps the total within
  `AI_AGENTS` (`agentsFree`), so nobody uses another company's. No particular extension is a
  company's: all sit in one calling queue, with one script and voice. `teamsToDial` caps each company and skips one that can't call now, so it never holds up the others. A new company
  needs calling set up, its own AI-only numbers and a portfolio switched on. Switching off (company or
  portfolio) takes its waiting accounts off the list; pausing keeps them. One phone number is on one AI
  call at a time across companies (`assertNotBeingCalled`): the gateway knows a borrower only by number.
  ⚠️ The vendor's written permission to call for other companies is still not recorded.
- **Listen first (2026-12-24, off until `LISTEN_FIRST` is set on the gateway):** the gateway answers the
  borrower and listens before the AI joins, because the AI service bills a whole minute per answered
  call. Only a clear recorded message (`isRecordedGreeting`) ends the call; it is saved as a voicemail at
  0 minutes (`HEARD_FIRST`, which the vendor's later result can't overwrite). See `infra/ai-bridge/README.md`.
- **Settlement amounts (user, 2026-12-24):** `ai_settlement_offers` (server-only,
  `migrations/20261226_ai_settlement_offers.sql`, live) holds the lowest settlement the AI may
  accept, set by the portfolio's manager or an admin on the borrower's Overview or by Excel
  (portfolio header → Settlement offers; blank = no change). It wins over the bank file's "Settlement
  Offer" column; amount NULL = no offer. Never told when it isn't less than the amount due
  (`offerForAi`, `settlement-offers.ts`). A re-uploaded portfolio has new borrower rows, so its
  offers must be entered again.
- **Demo calls (user, 2026-12-25):** Superadmin → AI Calling can ring ANY mobile for a demo, with a
  made-up loan. The superadmin must tick that the person agreed; phones on any company's borrower are
  refused; 30 a day (`DEMO_CALLS_A_DAY`); 08:00–20:00, do-not-call and the calling pause still apply.
  The company's AI pause does not (it holds its lists). `ai_calls.dial_mode = 'demo'`. The lists wait
  while one is on (`testCallOn`). Everything else keeps the pilot rule below.
- **Pilot rule:** calls go ONLY to `SARVAM_PILOT_NUMBERS`, between 08:00 and 20:00 IST, with the
  do-not-call list and the calling pause honoured. The reason: Sarvam's terms forbid resale and
  use "on behalf of any third party" until they give written permission.
- **Agent version 2 (2026-12-16)**: greeting doesn't mention AI (only when asked), one first settlement
  offer (`settlement_offer`, typed per call), weekdays from `calendar`. Versions live in the vendor's
  console; live calls use `SARVAM_APP_VERSION`, and v2 needs this code live. Dropping the AI
  disclosure conflicts with the vendor's BFSI terms: settle in writing before real borrowers.
  Rerun the test list in the instructions doc before publishing a version.
- **Call bridge (built and installed 2026-12-15; first call worked that evening):** `infra/ai-bridge` (Asterisk on the
  gateway server) puts AI calls on our own Tata line. It holds the AI service's call, asks
  `/api/ai-agent/bridge` to dial, and SamvadX dials with `predictive_call` into the AI's own queue,
  so extension 8612 rings only after pickup (`dialing_phone` sends no answer event). Extension 8612
  and queue 3106 must belong to no person/team or every dial is refused.
  One call at a time, 60 s gap. Rules `ai-agent/bridge-rules.ts` (tested in
  `scripts/ai-bridge.test.ts`); go-live steps and the unproven parts are in its README.
- **Languages:** six (user, 2026-12-18: Hindi, English, Marathi, Kannada, Tamil, Gujarati),
  `ai-agent/languages.ts`, browser-safe; the CHECK on `ai_calls.language` still allows the older 11.
- **Agent v3 (user, 2026-12-16):** "Shraddha", voice Simran; what it may say and why is in
  `docs/AI_AGENT_INSTRUCTIONS.md`. Live calls use the version in `SARVAM_APP_VERSION` (Railway).
- **Manager → AI Calls (user, 2026-12-18: on a manager's page, not admin's).** Only the manager whose
  id is `portfolios.manager_id` of the AI test portfolio sees it (`managesAiCalls` / `testPortfolio`,
  `features.aiCalls`): Priyanka N. Gaikwad. To move it, change that `manager_id` and the test
  borrowers' `assigned_agent_id`. She pastes our own team's phones (`parseTestPeople`); each becomes a
  made-up borrower assigned to her (shown in Call Queue → AI Queue)
  and a row in server-only `ai_test_numbers` (`migrations/20261217_ai_test_people.sql`, live), which
  the pilot check reads beside `SARVAM_PILOT_NUMBERS` (`aiNumbers`). A phone on a real borrower is
  refused. The page shows each call's words and recording, and a Good / Needs fixing mark with
  a note (`ai_calls.review`): read those notes before changing the agent's instructions. A portfolio
  with its own calling numbers uses them for AI calls (the test one has Axiotta's 30 Call Queue
  numbers). Test portfolios (`ai_call_portfolios.is_test`) raise no missed-promise alerts and are left
  out of the Manager Scorecard (`20261218_scorecard_skips_ai_tests.sql`, live); keep `team_id` NULL,
  or they enter Collection MIS. One AI call at a time is the limit of one extension (8612), not of
  lines or numbers; the voice service's basic plan allows 4 at once.
- **AI calls from Call Queue (2026-12-16).** The AI Queue tab lists only
  portfolios in server-only `ai_call_portfolios` (insert a row by
  hand; `bank_name` = the bank the AI says). Accounts wait in `ai_call_queue` and
  `ai-agent/queue.server.ts` calls them one at a time (10 s timer, live server only), through
  `placeAiCall`, so every pilot limit still applies. The result becomes a `call_logs` row with
  `call_type 'bot'` and NO agent (the AI's calls never count in anyone's figures) plus reminders for
  the assigned agent. "Paid" is the borrower's word: saved as a callback to check, never Paid and
  never a payment; a settlement is only noted as needing approval. The AI is told the file's
  `Amount Due`, `Due Date`, `POS`, `Settlement Offer`, `Language` columns (`queue-rules.ts`, tested
  in `scripts/ai-call-queue.test.ts`). Test portfolio: Axiotta "AI Calls Test", 5 made-up
  borrowers on pilot phones, now assigned to Priyanka N. Gaikwad. Superadmin test calls still
  belong to no borrower and write no call log.
- **AI Queue = the Call Queue screen in AI mode, and the AI's work on every manager page (user,
  2026-12-18).** `CallQueueContent` with `aiPortfolio` set: same filters, cards and columns, plus tick
  boxes, "AI call N selected" (max 200, confirm says REAL or test) and today's results
  (`ai-calls/ai-queue-panel.tsx`). Add a filter once and both tabs have it; never fork the screen again.
  Its Disposition filter counts the AI's agent-less calls through `debtor_list`'s `p.with_ai`
  (`migrations/20261218_debtor_list_ai_outcomes.sql`).
  `AiQueueProvider` (`ai-calls/ai-live.tsx`, in `manager.tsx`) holds the one copy of the AI's state,
  polling `getAiLive` every 3 s while the AI works, 20 s otherwise, never where AI calls are off. It
  draws the bar (green = the borrower is talking), the pick-up alert, and the live window.
- **Listening to and reading an AI call live.** Not SkyCRM's Listen: the manager's phone stays free. The
  bridge records the call into three growing files and `infra/ai-bridge/samvadx-ai-audio` posts them
  once a second to `/api/ai-agent/audio` (same `AI_BRIDGE_SECRET`); `ai-agent/live.server.ts` keeps them
  in memory only, for the length of the call. Words come from Groq Whisper only while somebody is
  watching; they are a rough live copy, never stored. The saved transcript is the record. Rules pure in
  `ai-agent/live-rules.ts` (tested in `scripts/ai-live.test.ts`). No sound arriving = the window says so.
- **Calling again because they asked (user, 2026-12-18; agent v8).** `followUp` (`ai-agent/history.ts`) reads
  the LAST conversation: a call back the borrower asked for, or a settlement (with its state from
  `settlement_requests`), goes first in `account_history` as "WHY WE ARE CALLING AGAIN" and sets
  `call_purpose`. She introduces herself and the bank first, always, then mentions the earlier call. Callbacks that nobody asked for (`NOT_ASKED`: someone else answered, message left, cut
  off) never say "you asked us". A call back due today may be made although they were spoken to today
  (`callbackDueNow`), still within 2 AI calls a day. What the AI must never tell a borrower is the NEVER
  TELL THE BORROWER block in `docs/AI_AGENT_INSTRUCTIONS.md`; what it needn't know isn't sent at all.
- **Four AI lines (user, 2026-12-22).** Up to four AI calls at once, one per line = a spare
  extension + its own queue: 8612/3106, 8625/3108, 8626/3109, 8627/3110 (Railway `AI_BRIDGE_LINES`;
  without it the single `AI_BRIDGE_EXTENSION`/`_QUEUE`). The gateway puts each AI service call on a
  free line and names it; SamvadX dials into that line's queue and records `ai_calls.bridge_line`
  (`migrations/20261222_ai_call_lines.sql`). One call per line, 60 s gap per line (`bridgeBusy`,
  `freeLines` in `ai-agent/bridge-rules.ts`). The queue runner starts one call per tick while a
  line is free, without waiting for the last call's result. Live bar/window show every line. Each
  AI call takes one of the company's 20 lines. Rollout steps: `infra/ai-bridge/README.md`.
  A gateway restart sends `event=restarted`, and SamvadX closes the calls it held (`bridgeRestarted`);
  before that, a restart mid-call held a line 10 min and accounts were marked AI no-answer unrung.
  **Agents first:** the AI starts a call only while more than `LINES_KEPT_FOR_AGENTS` (4) of the
  company's lines are free (`channelsFor`, queue.server.ts).
  **Still one AI call at a time** (trigger `ai_queue_one_calling_guard`, 2026-12-22): dropping the
  old index while Railway listed 4 lines and the gateway had only 8612 sent 11 accounts out unrung
  ("busy"; undone). Drop the trigger only when Railway's `AI_BRIDGE_LINES` = the lines registered.
- **Two AI queues + borrower History (user, 2026-12-22).** Manager → Call Queue → AI Queue has a
  switch: **Queue** (the Call Queue screen, by the agents' dispositions) and **AI results** (every
  account the AI has called in that portfolio, by the AI's own result on its LATEST AI call — filters
  Conversation / Picked up, no conversation / Voicemail / No answer, then the AI's dispositions,
  period, search, "AI call these again"). Server `getAiResults` (ai-queue-actions.server.ts; names read
  as the caller), rules `ai-agent/results-queue.ts` (tested in `scripts/ai-results-queue.test.ts`). The
  borrower window has a **History** tab (`components/debtor-history.tsx`): agents' and the AI's calls in
  one timeline; an AI call's call_logs row shares its ai_calls id, which adds the AI's word + summary.
- **Whole list, carried over (user, 2026-12-22).** "AI call all shown" hands over the whole filtered
  Call Queue (`AI_QUEUE_MAX` 5,000, was 200). At 8 pm waiting accounts are NOT stopped any more: they
  carry on at 8 am, in order, until Stop or `AI_QUEUE_KEEP_DAYS` (7). The AI Queue panel shows today's
  calls plus everything still waiting. One line ≈ 27 calls an hour: a no answer is reported by the AI
  service ~92 s after the line rings out, and the queue waits for that report (not yet shortened).
- **Call screening (2026-12-19).** A phone's own assistant ("Thanks. Please stay on the line.") is not
  a person: `onlyCallScreening` (transcript.ts) → `call_screening`, no answer, no call back. Agent
  version 10 tells it who is calling and waits for the person.
- **Four groups for a finished AI call (2026-12-18):** Conversation / Picked up, no conversation /
  Voicemail / No answer (`aiCallGroup`, live-rules.ts). Every AI screen counts and filters by it; never
  add a plain "picked up" number, which mixed voicemails and hang-ups with conversations. Read
  `ai_calls.ai_outcome`, not `outcome` (it says "no_answer" for voicemails and silent pick-ups).
- **Left to a person (2026-12-18, after the first real calls).** `leaveToPeople` (`ai-agent/history.ts`) skips,
  when its turn comes, anyone who paid on a settlement and anyone whose promise isn't due yet (unless they
  asked for a call); the reason shows on the AI Queue row. A voicemail is saved as Voicemail, never a call
  back (`isVoicemail`), and "wrong number" from someone who had said it was paid or settled goes to a person
  as `wrong_number_unclear` instead of marking the number wrong. Agent v9 carries the matching wording.
- The AI never rings a borrower somebody is on a call with (`callAccount`, open `telephony_calls` row).
- **After an AI call (user, 2026-12-18; `migrations/20261218_ai_handoffs.sql`, live).** Borrower profile
  → **AI calls** tab (only when there are any): summary, outcome, full words + English. A settlement the
  borrower accepted becomes a `settlement_requests` row (`ai_call_id`, no `requested_by`) for the manager
  to approve in Payments → Settlements. A settlement / callback / dispute / "paid" opens a row in
  server-only `ai_handoffs` = the **Needs an agent** card on AI Calls, with a suggested agent
  (`suggestAgent`, `ai-agent/handoff-rules.ts`: already has it → spoke to them before → fewest AI
  accounts not yet called → best 30-day result rate). Giving it moves the account and its reminders and
  tells the agent. `ai_call_portfolios.auto_assign` (default off) does it without a click.
- **AI Report** (Manager → AI Report, `ai-agent/report.ts`, tested in `scripts/ai-handoffs.test.ts`): the
  AI's credit starts at its first real conversation; paid with no agent conversation after = "Collected by
  the AI alone", after one = "Started by AI, closed by an agent" (that agent). `call_type 'bot'` is left
  out of the Manager Scorecard, Collection MIS, admin reports and portfolio outcome counts. ⚠️ Payments
  themselves still count to the assigned agent in those reports; undecided before real borrowers.
- **Agent v5 (user, 2026-12-18)** (v4 skipped): names ONLY the lender, never the agency, even when asked
  (then "the bank's collection partner, check with the bank"; never claims to be bank staff; says
  nothing of collections before the borrower confirms who they are). Hinglish, firmer, no threats.
  Settlement: tells the outstanding, asks THEIR amount; at or above `settlement_offer` accepts it and says
  the letter will come, below it names ours and offers a call for a better one. SamvadX makes no letter:
  the manager approves in Payments → Settlements and sends it. Ends every call with the recording line.
  It reads `account_history` (`ai-agent/history.ts`, `history.server.ts`: calls, promises, notes, payments;
  never address, family, employer or agents' names). **Deploy this code and set `SARVAM_APP_VERSION=5`
  together, or the vendor refuses calls.**
- **Real borrowers (user, 2026-12-18: "Yes, go live", after being told about the open permissions: vendor, RBL, AI disclosure, telecom).** An `ai_call_portfolios` row with
  `is_test = false` lets the AI ring that portfolio's borrowers on their own phones (`aiNumbers`, by
  debtor); deleting the row stops it at once. ON since 2026-12-18 14:51 for Priyanka's RBL cards ("Dec2026") only. AI Queue
  picks the portfolio and "My accounts" / whole team; agents get no AI buttons; only TEST accounts leave
  the manager's own queue. `enoughForToday`: not after a conversation that day, at most 2 AI calls a day.
  The AI Report drops test calls once a real portfolio is on. A card's `dpd` is days since the bill date
  (never told), and RBL's "Settlement Amt." is an old expired settlement, not an offer.
- **Agent v6 (2026-12-18):** one amount all through (`principal_outstanding` is sent only when more than the
  amount due), says credit card not loan, and with no settlement offer notes theirs for the team.
- Never name the vendor on company screens.
- Never train our own model on Sarvam's transcripts (their terms forbid it).
- **AI call campaigns (user, 2026-12-23; `migrations/20261225_ai_campaigns.sql`, live 2026-12-23).**
  Manager → Call Queue → AI Queue: "Schedule" beside "AI call all shown" saves the filtered / ticked
  accounts (max 5,000, FIXED at that moment) with days, hours, calls per borrower (in all, and 1 or 2 a day,
  3 h apart); the **Campaigns** view shows progress, Pause / Resume / Change / Stop. `campaignStep`
  (`ai-agent/campaigns.server.ts`) runs first in every `aiQueueTick` and only FEEDS `ai_call_queue`
  (30 waiting at a time, `campaign_id`), so every rule of the list still applies; it never dials. When the
  hours end or it is paused, its waiting rows are DELETED (they come back next time). Who is next, tries and
  figures are worked out in SQL from the queue rows (`ai_campaign_state`); its list of results that aren't a
  conversation = `NO_TALK` (live-rules.ts), a test compares them. "Stop" on the AI's list also pauses the
  campaigns calling now, or they would refill it. A list started by hand earlier goes before a campaign's
  accounts in the same portfolio. Rules `campaign-rules.ts`, tested in `scripts/ai-campaigns.test.ts`.
- **AI Queue tab (user, 2026-12-18)**: Manager → Call Queue → AI Queue (`ai-calls/ai-queue-tab.tsx`),
  shown only when `useAiQueue().available`. It replaced the AI button that sat in the normal queue. The
  server runs the list on the AI's own extension, so the manager calls from My Queue at the same time.
  AI portfolios are left out of the manager's OWN queue (`withoutPortfolios`) so both never ring one
  borrower; agents' queues keep them, because accounts the AI hands over must appear there. Managers see
  no line / number / "calls at once" figures (user: "of no use for the manager"). AI call recordings play
  on the borrower's AI conversations and on AI Calls (`recordingsOf`, `ai-agent/access.server.ts`).

## What's real vs. aspirational

**AI call scoring is NOT an LLM call.** `debtors.ai_score` is a deterministic formula —
`Math.max(1, Math.min(10, Math.round(10 - dpd / 20)))` — computed client-side at CSV upload
time (`portfolio-store.ts`). `ANTHROPIC_API_KEY` is unused. If asked to "wire up AI scoring,"
that's still an open task, not something to assume already exists.

**There is no conversational AI voice bot.** `ELEVENLABS_API_KEY`/`VOICE_ID` are unused.
When a call log's `call_type` is `"ai"` or `"ivr"`, that's a routing category chosen by the
portfolio's `callMode` setting (`hybrid`/`ai_only`/`agent_only`/`ivr_agent` — see
`routeAnsweredCall()` in `dialer/engine.ts`), not an actual AI conversation happening.

**Call sentiment analysis IS real** — the one genuine AI feature in the app. Manager-triggered
only (never automatic) from Call Audit: Groq's Whisper API transcribes the recording, Gemini
classifies agent/debtor/overall tone. Requires
`migrations/20260814_call_logs_ai_sentiment.sql`. See `call-sentiment-actions.server.ts` and
the `AiSentimentPanel` in `manager.audit.tsx`. It's a _suggestion_ alongside the manager's own
manual sentiment tag — never overwrites it.

**ProfileX skip tracing IS real, and it costs money per call.** Shown to users as **Insights**
(the vendor name is deliberately absent from the UI). Manager/admin-triggered from the Insights tab
on a debtor profile. The services are data, not code: `src/lib/profilex/catalogue.ts` — as of
2026-09-17: Skip Tracing (the ₹46 "VRE Skip Tracing" card — `/exp/vre-skip-tracing`, NOT "VRE
Skip Tracing V2" at ₹15, which was wired by mistake for a day and replaced before it ever ran), Mobile→UAN, Employment Latest/History, Phone to
Prefill, Alternate Phone Numbers, Alternate Addresses, UPI IDs, LPG Connection, Mobile→GST,
GST→Contact. Note a couple of
endpoints name the debtor's number `phone` rather than `mobile` in the body — that is what
`input: "phone"` means; sending the wrong key returns "Missing required input fields: phone".

**Prices come from "Samvdx Axiotta.xlsx" (user, 2026-10-29).** Its ProfileX columns are
`defaultPrices` (SamvadX's COST, read only by `providerCost` — actual wallet, margins); its
"Samvadx found / not found" columns are `SAMVADX_PRICES` in `catalogue.ts`, what a company with no
price of its own for a service pays (it used to pay ProfileX's cost). `priceFor` = company price →
SamvadX price, never cost. When wiring a new ProfileX service, take both from that sheet.
SamvadX's not-found price = ProfileX's not-found cost, no margin; a not-found ProfileX's sheet
leaves blank costs ProfileX's found price (Skip Tracing miss ₹46), a listed ₹0 stays free (UAN,
Alternate Phone) — user, 2026-10-29, "Samvdx Axiotta (2).xlsx" MAIN tab. A test pins
`priceFor(svc, "2") === providerCost(svc, "2")` for every ProfileX service.
**Not-found detection is money-critical:** many endpoints answer a miss with status `"OK"` +
"No record(s) found", `201` "Record Not Found", or an empty body — `readProviderStatus` maps all of
these to `"2"`. Before 2026-10-29 they were read as unknown and charged (and shown) at the found
price (≈₹334 over 108 lookups, 20 Sep–29 Oct). Toasts now say found / not found next to the amount charged.
**Correcting them:** `scripts/debug/20261029-correct-misread-not-found.sql` (needs
`migrations/20261029_insights_charge_corrections.sql`) re-reads each stored reply, sets the
not-found price, refunds the wallet that paid (ledger `manager_refund` / `company_refund`,
SamvadX's tracker `actual_refund`) and records each lookup in server-only
`insights_charge_corrections`. Idempotent — run it again after deploying the fix. Lookups whose
old charge never left a wallet (pre-wallet, or admin lookups not yet back-charged: Axiotta, Demo,
Kuber) are recorded `not_deducted` and lower what is still to bill by hand.
**⚠️ NOT RUN — user, 2026-10-29: "dont refund anything".** The migration is live (empty table,
new ledger scopes); no wallet, lookup or ledger row was changed. Don't run the script without asking.
**A "found" with nothing in it is a not-found (2026-12-04).** Since 26 Aug ProfileX's Mobile → UAN
answers `data.status "1"` with `uan: null` ("Mobile number not registered with any UAN") on ~half
its lookups (Mobile → GST 4; no other service): shown "Found" with nothing to show and charged ₹5.
`readProviderStatus` now maps a "1" whose `data` holds only envelope keys to "2" (UAN miss = ₹0).
Tested in `scripts/profilex-billing.test.ts`. **ProfileX DOES bill us ₹3 for each** (its Dec 2026
sales sheet counts them as status 1) — take it up with them. **Every company was refunded
2026-12-04/05 (user: "refund people with all the clients affected")**: R & J's 17 (₹85) first,
then 2,786 lookups, 18 companies: ₹8,675.82 to manager wallets (`manager_refund`), ₹3,672.84 to
company wallets (`company_refund`), ₹719 `not_deducted` (charged before wallets / never
back-charged — Axiotta, Demo). One `insights_charge_corrections` row per lookup; lookups set to
`2`/₹0. The set + wallet balances before are in `uan_empty_refund_20261204` /
`uan_empty_refund_wallets_backup_20261204` (server-only). Lookups made before the fix is deployed
are still charged — re-run the same selection after deploying.
**Our own provider balance running out = "server down" (user, 2026-12-07).** When ProfileX
answers "Insufficient Balance" (HTTP 500, seen 16–24 Nov) or PayPrime's wallet is empty, the company
is told "The Insights server is down right now. Nothing was charged — please try again in a while."
(`SERVER_DOWN_MESSAGE`, codes SX-1908 / SX-1909 / SX-2107), shown as an amber warning
(`showLookupError`, `lookup-error-toast.ts`), never a red error. Detection: `PROVIDER_BALANCE_LOW`
(`provider-balance.ts`); tested in `scripts/server-down-error.test.ts`. The raw reply stays in
the server log and the lookup row's `error`, for us.
**Mobile → UAN can answer a LIST (2026-12-16).** Since 16 Dec the provider may return `data.uan`
as `[{ uan, name }, …]` (one person, several EPFO accounts) instead of one string. `String()` on it
showed "[object Object],[object Object]" and sent that as the employment lookups' UAN → HTTP 500
(SX-1904, not charged). `uanList` (catalogue.ts, tested in `scripts/uan-list.test.ts`): display
lists every UAN; Employment Latest/History use the first by default.
**Which UAN? (user, 2026-12-16):** when the borrower's Mobile → UAN (or the skip-tracing bundle) returned
several, the Run dialog asks which one (`uanChoices` / `pickUan`, `profilex/uan-choice.ts`, tested in
`scripts/uan-choice.test.ts`). The server re-reads the stored lookups and refuses a UAN not in them; the
trace's `response.requestedUan` records the UAN used, the cache only reuses a result on the same UAN, and
the card shows the newest result per UAN ("UAN used: …"). Each UAN is a separate paid lookup.
**Charges report** (Reports → Insights → "Charges report", `components/profilex/charges-report.tsx`,
server `insights-charges.server.ts`, pure `lib/profilex/charges-report.ts`): admins see every
lookup their company paid for, managers only their own — found vs not found per service, each
lookup's price and any correction/refund, and wallet top-ups/refunds; Excel download. Typed-in
numbers are not shown.

**Insights PDF downloads (2026-11-25).** Borrower Insights tab: managers + admins get "Download
all (PDF)" = every completed lookup on that borrower in one file; admins also get a "PDF" per
lookup, per CIBIL report, and per typed-in lookup on Admin → Insights. Agents get none. Server
`insights-pdf.server.ts` (`getInsightsPdf`, read-only — never runs or charges a lookup; borrower

- traces read AS THE CALLER so RLS decides; CIBIL only while the company's switch is on) returns
  a model; the browser draws a real .pdf with jsPDF + jspdf-autotable loaded on demand
  (`insights-pdf-render.ts`). Pure rules in `lib/profilex/insights-pdf.ts` (tested in
  `scripts/insights-pdf.test.ts`): body from `buildReportLayout`, lists wider than 7 columns print
  one record per item, Latin-1 only (₹ → "Rs", other scripts → "?"). Every page: faint diagonal
  tiled "SamvadX" / company-name watermark + "Downloaded by <name> (<role>) on <IST time>" (server
  time) in each tile and the footer; header = the full SamvadX logo (`public/logo.png`). Companies have no logo stored, so the company mark is its
  name. Typed-in mobile/UAN/GSTIN/PAN are left out of the PDF.

**A blank price on a company's price list = that company's "found" price (user, 2026-10-21).**
`priceFor(service, status, rateCard)`: a status the company's `rate_card` sets → that price; a
known status it leaves blank → its `"1"` price; unknown/null status → the highest of ITS prices.
The provider's `defaultPrices` apply only when the company has no price at all for the service.
Before this, Financial Behaviour priced ₹15 for found only was quoted and charged the provider's
₹11.25 for a miss. Both price editors show a blank box at the price it will actually charge.

**Every report on screen is tables, not a flat list (2026-10-21).** `lib/profilex/report-layout.ts`
(pure, tested in `scripts/report-layout.test.ts`) peels response envelopes, turns each object into
a section with a label/value table and each list (loan accounts, enquiries, `{VARIATION: [...]}`
wrappers) into a row table; `components/profilex/report-view.tsx` renders it. Used by the debtor's
Insights tab (`FullReport` — open by default for services with no hand-picked summary), Admin →
Insights, the CIBIL panel, and the downloadable CIBIL file (`reportLayoutHtml`). `flatten()` is
still the format for Excel exports. A credit-report lookup that comes back `"OK"` with empty data
is a not-found (the bureau has no record for that number + name) and is shown and charged as one.

**Each company only gets the services a superadmin puts on its plan** —
`profilex_settings.enabled_services`, set per company on the superadmin company page, and enforced
in `runProfilexTrace` (not just by hiding buttons). It is an allow-list: empty means none, never
"all", so a newly catalogued (possibly pricier) service reaches no tenant until opted in.
`loadSettings` falls back to `LEGACY_SERVICE_IDS` if the column is missing, so code deployed ahead
of `migrations/20260917_profilex_enabled_services.sql` does not switch Insights off everywhere; a
test keeps that constant identical to the migration's backfill.

⚠️ **Some endpoints must be called WITHOUT a `service-id` header** (the skip-tracing bundles).
Sending any service-id to them returns HTTP 500 `Invalid service url`. `serviceId` is optional in
the catalogue for this reason — omit it where the provider's docs do.

⚠️ **The alt-numbers writeback must never store a third party's number.** `extractPhones`
skips keys naming someone else (distributor, dealer, branch, office, employer…): LPG Connection
returns the gas distributor's landline, and "08023…" normalises to a 10-digit number starting 8 —
indistinguishable from a mobile. An agent ringing a dealer about somebody's debt is a disclosure
problem, not just a wasted call.

⚠️ **`client-user-id` is the console's _Client_ Hash ID, not the User Hash ID beside it** (env
`PROFILEX_CLIENT_HASH_ID`). The wrong one returns `You Dont Have UAT Access!!!`, which is also
what a genuinely unentitled service returns — so that message alone does not tell you which.

Unlike every other integration here:

- **A "not found" is still billed.** ProfileX's rule is HTTP 200 + status `1` (found) → billed,
  HTTP 200 + status `2`/`3` (not found) → **also billed**, HTTP 500 → not billed. Prices are per
  service _and_ per status (₹5 found / ₹1 not, etc.), so the rate card is
  `{service: {status: ₹}}`, never a flat per-call cost. `priceFor()` deliberately fails
  _expensive_ on an unrecognised status — Employment Latest has been seen returning a null status
  on success, and under-recording spend is the failure that matters.
- **There is no balance or usage endpoint.** `debtor_traces` is the only record that spend
  happened; it is what gets reconciled against Neokred's invoice. The `x-ratelimit-*` response
  headers are a rate limit, _not_ a credit balance — don't confuse the two.
- **Chained inputs (UAN, GSTIN) come from stored traces, never the browser.** Employment takes a
  UAN, GST→Contact a GSTIN; each declares `derivedFrom.sources` — the standalone service first,
  then any bundle that nests the same block. Skip Tracing carries `vreMobileToUan`, so a paid skip
  trace unlocks the employment lookups. It has **no** GST block, so it does not unlock GST→Contact. The phone and name are read from the debtor row
  server-side; that is what keeps every lookup to data already in a portfolio.

**CIBIL reports via PayPrime (2026-10-10, reworked 2026-10-11).** Catalogue id `cibil-report`
(`provider: "payprime"`), ₹65 + 18% GST = ₹76.70 per report from the PayPrime wallet
(b2b.payprime.in; API spec at `/cibilDocs`). Server `src/lib/cibil-actions.server.ts`, pure logic
`src/lib/cibil/payprime.ts` (tested in `scripts/cibil-payprime.test.ts`); `runProfilexTrace` /
`runManualInsight` refuse it.

- **One switch per company** (superadmin → company → Insights card → "CIBIL reports",
  `setCompanyCibil`). On = `cibil-report` in `enabled_services` AND `cibil_consent_at` set —
  turning it on asks where the consent agreement is (every request asserts borrower consent).
  Off → admin, manager and agent see nothing CIBIL and the server refuses. Independent of the
  ProfileX "Enable Insights" toggle; the plan checkbox list can't change it.
- **Borrower pulls — managers** (`runCibilBorrower`, `components/profilex/cibil-panel.tsx` at the
  top of the borrower's Insights tab). Phone = the borrower's own; PAN/DOB/address prefilled from
  the bank file + earlier lookups (Skip Tracing returns PAN). Manager wallet hold/settle like other
  lookups. Ledger `debtor_traces`. Visible to whoever can see the borrower (checked by running
  `debtors_select` AS the caller) — so the assigned agent sees it too.
- **Manual pulls — admins** (`runCibilManual`, `cibil-admin-section.tsx` on Admin → Insights):
  any person's details typed in. Ledger `insights_manual_lookups` (admins only). `debtor_id` NULL.
- **Required fields: name, PAN, date of birth, email, state + mobile** (user's call 2026-10-11 was
  name/PAN/DOB/mobile only, but PayPrime itself rejects a request without email or region — "The
  email/region field is required.", no txn, not charged; seen live 2026-10-10). State fills itself
  from the PIN code (`stateForPin`, 3-digit prefixes; shared prefixes like 160/605 left blank).
  Other blank fields are left out of the request.
- **As of 2026-10-13 no pull has ever returned a report**: 13 charged "No Record Found" / "No Bureau
  Record Found For The Provided Inputs" (code 2 / 7) on 2026-10-10 and 2026-10-13. Unresolved whether the inputs
  were wrong or the request format is — the spec at /cibilDocs needs a PayPrime login.
- **Reports download as an .html file** (`downloadCibilReport`; open in a browser, print → PDF).
  At pull time the server saves a copy of CIBIL's own page (`report_html`, captured from htmlUrl —
  https on cibil.com/payprime.in only, content-checked); if none, the file is built from the
  structured data. A manual pull downloads automatically.
- Reports in server-only `cibil_reports` (`trace_id` or `lookup_id` → ledger row); ledger rows
  hold billing fields only. No RLS policy was changed.
- **IP allow-list:** PayPrime accepts calls only from the IPs/domain on its portal (Developer
  Setting → Api Token): `152.55.177.192/.193`, `162.220.232.251` = Railway's static outbound IPs
  (all three "Shared"; any call may leave from any). Can't work from localhost.
  `PAYPRIME_API_TOKEN` = all three tokens comma-separated; tried in order, moving on only on
  "Invalid Api token" (no transaction, never charged). Confirmed working 2026-10-10.
- Billing: success → status "1"; a `txn_id` without a report → "2", treated as charged — e.g.
  "No Record Found" (details match nobody at the bureau; seen live 2026-10-10). Not deducted from
  the ProfileX actual-balance wallet — PayPrime's balance is only on its portal.
- Migrations `20261010_cibil_reports.sql`, `20261010_cibil_ledger_admin_only.sql`,
  `20261011_cibil_borrower_and_manual.sql`, `20261011_cibil_report_html.sql` (all live).

**Monthly archive + cross-upload lookup reuse (2026-09-22).** `monthly_archive_rows` /
`monthly_archive_runs` (`migrations/20260922_monthly_archive.sql`) permanently keep every Insights
lookup, call log/feedback, payment etc. per IST month; admins download a month as Excel from
**Admin → Archive History**. `runProfilexTrace` reuses an earlier paid lookup for the same
phone + service (other debtor rows, then the archive) at ₹0 instead of re-buying it after a
re-upload. The schedule is deliberately NOT a migration — see `docs/MONTHLY_ARCHIVE.md`.
**The Insights tab also shows lookups from earlier uploads of the same loan (2026-11-25).**
Lookups live on a debtor ROW and every upload makes new rows, so after Rohit Tambe's "11 Nov 26"
continued "9 NOV 26" the tab looked empty. `getEarlierLookups` (`earlier-lookups.server.ts`, rule
`sameLoanAndBorrower` in `profilex/earlier-lookups.ts`, tested in `scripts/earlier-lookups.test.ts`)
returns done lookups on other rows with the same loan ID AND the same borrower (phone or name),
for a caller who can see the borrower; `refreshTraces` merges them, marked "from the earlier
upload …". Read-only: nothing copied or charged; Re-run reuses at ₹0 as before. Not yet in the
borrower PDF or the Lookup-by-Loan-ID report, which still read the row's own lookups.

**Admin lookups come off the company wallet (2026-10-28).** Until then only managers were
charged (their `profilex_wallets`); an admin's lookup — borrower Insights tab, Admin → Insights
typed-in, CIBIL — was priced in its ledger but moved no wallet. Now every path goes through
`holdInsightsSpend` (`src/lib/insights-wallet.server.ts`): manager → own wallet, admin →
`profilex_company_wallets` via `profilex_company_hold`/`profilex_company_settle`
(`migrations/20261028_company_wallet_admin_charges.sql`, live), ledger scope `admin_charge`. An
admin can't run a lookup the company wallet doesn't cover. Past admin spend — 2,390 lookups,
₹24,359.81, 20 Sep–28 Oct 2026 18:13 IST, ALL typed-in (Admin → Insights), none from a borrower
tab — was charged once by hand on 2026-10-28: one `admin_charge` row per company whose note
carries the dates, counts and amounts. Deliberately NOT in a migration, so a replay never charges
twice. **Wallets were not allowed below ₹0** (user's call): ₹18,102.92 deducted, ₹6,256.89 left
to bill manually — Axiotta ₹3,593.37 (₹100 deducted), Demo ₹1,672.52, Kuber ₹578, Kothule ₹413
(those three had nothing to deduct, so no ledger row; Demo/Kothule got ₹0 wallet rows).
`scripts/insights-wallet-guard.test.ts` fails the build if any server action that writes a
`debtor_traces` / `insights_manual_lookups` row does not call `holdInsightsSpend`. Reconciled live
2026-10-29: every admin lookup since the fix has a matching `admin_charge` row.

**Taking Insights money back (2026-11-21, user).** Money can move back UP the wallet chain:
admin → Settings → Manager Wallets **Take back / Take all** (`takeBackFromManager`, RPC
`profilex_manager_reclaim`, ledger `manager_to_company`) and Superadmin → Insights Wallet **Take
back** (`takeBackFromCompany`, RPC `profilex_company_reclaim`, ledger `company_to_master`).
Never below ₹0; a superadmin can take only what the company hasn't handed to managers. People
who left / changed role stay listed on Manager Wallets while they hold money. **A recharge not
yet invoiced** opens on the Insights invoice tab at recharge − taken back (`takenBackByTopup`,
`src/lib/topup-takebacks.ts`, newest earlier recharge first; tested in
`scripts/topup-takebacks.test.ts`), and its amount is editable (`createInvoice` `amount`, never
above the recharge). An invoice already issued is not changed — issue a credit note. Migration
`20261121_wallet_take_back.sql` (applied live 2026-11-21).

**SamvadX keeps its own copy of every company archive (2026-10-29;
`migrations/20261029_saved_archive_files.sql` applied live 2026-10-29).** So a company that forgot to download
an archive can be handed one. Private Storage bucket `saved-archives` (created on first use) +
server-only ledger `saved_archive_files`; job `src/lib/saved-archives.server.ts`, rules
`saved-archives.ts` (tested in `scripts/saved-archives.test.ts`), screen **Superadmin → Saved
Archives** (`superadmin.archives.tsx`, actions `saved-archive-actions.server.ts`). Two kinds:
`portfolio_end` — the daily archive run saves, for each portfolio that ENDED (closed, or end date
passed) within the last `AUTO_SAVE_WINDOW_DAYS` (7), a full Excel: every account with the whole
bank file, calls, Insights, payments, settlements, disputes. One copy per ending (reopen + close
on another day = a second copy). Runs BEFORE the dead-account strip, so the bank file is intact.
`month` — on the 1st, the company's Archive History file for the month that just ended, frozen
(Admin "Archive now" can otherwise rebuild past months). Older endings/months are never
back-filled automatically: they show under "Not saved yet" with a "Save copy" button. Chosen over
a local MacBook folder (off/asleep laptop, no backup, one person's disk); a local mirror could be
added later as a script that downloads new files. Copying data never changes company data.

**Insights outcome report + lookup feedback (2026-09-27).** `insights_outcome_report` RPC
(`migrations/20260927_insights_outcome_report.sql`, applied live) gives one row per lookup with the
calls/contacts/PTPs/payments on that account AFTER it — attribution by time, not causation; logic
in `src/lib/profilex/outcome.ts`, UI `components/profilex/outcome-report.tsx` (Admin Reports →
Insights, Manager Reports → Insights). Called via `asCaller` so RLS scopes it (verified: manager =
own lookups, admin = own company). `call_logs.dialed_phone` (written best-effort by
`saveDisposition`) is what lets it say a found number connected; older calls are NULL.
Paid-file payments (`payments.source 'bank_reported'`, or a no-amount paid-file row that only
set `debtors.status='paid'`) are split out as "Paid Via: Bank paid file". They carry the UPLOAD
time as `received_at`, so "paid after" means "reported after". **No usefulness rating** — a manual
Useful/Not useful and then a calculated one were both built and removed on 2026-09-27 at the
user's request (`_v2.sql` drops the manual columns); don't reintroduce either without asking.

**Lookup data by Loan ID** (same Insights tab, second view; `components/profilex/loan-lookup-report.tsx`,
pure logic `src/lib/profilex/loan-lookup-data.ts`, server `getPortfolioLookupData`): pick a
portfolio → one row per loan with every lookup ever run on it merged (new numbers, emails,
PAN/UAN/DOB/father's name, employer, addresses, UPI, GST) beside the bank file's
`extra_named` address/city/dob/employer, with Match/Differs per field. Excel download = "By Loan
ID" sheet + "All fields" sheet (every flattened field of every lookup). Fields are extracted by
KEY NAME across the whole response, so the skip-tracing bundle and standalone services share one
extractor.

**Insights downloads switch (user, 2026-11-29).** Superadmin → company → Insights card → "Allow
downloading Insights data" (`profilex_settings.downloads_allowed`, default true,
`migrations/20261129_insights_downloads_switch.sql`, live). Off = nobody in the company can
download Insights: `getInsightsPdf`, `downloadCibilReport`, `requestLookupExport` and
`getPortfolioLookupExport` refuse (`requireInsightsDownloads`, `insights-downloads.server.ts`),
the PDF / CIBIL Download buttons hide (`useInsightsDownloadsAllowed`) and the Lookup Excel shows a
note; results stay on screen. Separate from "Direct Excel download" below, which only skips the
request step.
**That Excel is request-only for companies** (`migrations/20260927_insights_export_requests.sql`).
A company admin/manager clicks Request → a superadmin approves/declines on **Superadmin → Insights
Activity → Excel requests** → approval opens that portfolio's download for 7 days (requester is
notified; decision is in the superadmin activity log). `profilex_settings.direct_export` exempts a
company — ON for Axiotta Technologies (`0a3aedc6…`, set 2026-09-27), off for everyone else; toggle
on the superadmin company page. Enforced server-side: the "All fields" data only leaves via
`getPortfolioLookupExport`, which checks direct_export or an unexpired approval;
`getPortfolioLookupData` (the on-screen view) returns per-loan rows only. `insights_export_requests`
is server-only (RLS on, no policies, no `authenticated` grant).

**Dead accounts are stripped, not deleted (2026-09-23).** 60 IST days after a portfolio closes,
each account with no open PTP/callback or retention request is written to an Excel file in the
private `dead-accounts` Storage bucket (ledger: `dead_account_files`), then its `extra` and
`email` are cleared and `debtors.archived_at` is set (`src/lib/dead-account-archive.server.ts`,
rules in `dead-accounts-shared.ts`). Never delete debtor rows instead: call_logs/payments/disputes/
settlements reference them with no cascade and Reports' past months read payments. Runs from
Admin → Archive History ("Archive now") and daily via `POST /api/cron/archive` (needs
`ARCHIVE_CRON_SECRET`; 503 without it).

Guardrails, all server-enforced in `profilex-actions.server.ts` (budget/TTL live in the
`profilex_settings` table, **not** `org-settings-store.ts`, which is localStorage-only and so
unreadable by the server): manager/admin role gate, per-client monthly budget in IST, a
found/not-found cache TTL, and a partial unique index that stops a double-click paying twice.
`debtor_traces` has a SELECT policy only — every write goes through the service-role action, so an
agent cannot create a trace and a manager cannot forge one. Agents see results read-only via the
same `debtors_select` visibility the rest of the app uses.

**No Razorpay.** Payment links are provided by the lending bank directly; an agent
pastes/enters the bank's link manually, then shares it via WhatsApp/SMS/logs it. The
`razorpay_payment_id`/`razorpay_link_id` DB columns are just generic text storage for that —
not FK'd to an actual Razorpay integration. `RAZORPAY_KEY_ID`/`SECRET` in `.env.example` are
vestigial; don't build against them without confirming this has changed.

**WhatsApp/SMS now go through Exotel — this section was stale until 2026-08-27.**
`messages-store.ts`'s `sendMessage()` calls `sendWhatsAppMessage` / SMS in
`telephony/server.ts`, which hit Exotel's real API before the row is written; `status` records
whether the provider accepted it, and a failure is stored as `"failed"` rather than optimistic
"sent". `INTERAKT_API_KEY` remains unused — Interakt was never the gateway.

⚠️ Two caveats that decide whether a message actually lands: `sendWhatsApp` in
`exotel-provider.ts` is marked **UNCONFIRMED against a real account** (the payload shape was
written from Exotel's overview docs, not a tested integration), and WhatsApp sends fail until
each template in `WA_TEMPLATES` is registered and Meta-approved. So "wired" is not the same as
"delivering" — but it is no longer true that nothing leaves the building, and the Messages page
no longer claims otherwise.

**2026-11-26: WhatsApp was removed from every screen** (Messages tab, profile button, history
channel, `MessageChannel`); `WA_TEMPLATES` and the WhatsApp send branch no longer exist. The
signed master agreement still names WhatsApp under Messaging Services.

### ⚠️ Decision (2026-09-05): do NOT pursue Exotel as the WhatsApp path — Tata and SkyCRM are also off the table

The `sendWhatsApp` code above still physically exists and is described accurately, but **the
user has decided against completing the Exotel WhatsApp Business API route** (WABA connection +
Meta template approval). **Tata SmartFlo and SkyCRM are equally not being considered** for
WhatsApp. A different way to connect WhatsApp will be found later — nothing chosen yet.

**Until the user names a new direction, do not propose or default to Exotel/Tata/SkyCRM again
when asked about WhatsApp integration** — surface this decision instead and ask what they'd
like to explore. This is a product-direction decision, not a code change: Exotel's _voice_
calling (click-to-call, the production telephony provider) is unaffected and keeps working
exactly as documented above — this note is scoped to WhatsApp only.

---

## One account, one device — and tabs of one browser are not devices

Signing in runs `enforceSingleSession` (`session-actions.server.ts`): revoke every other session,
then rotate `agents.session_nonce`; open tabs watch the nonce over Realtime. A changed nonce alone
does NOT mean another device: tabs of one browser share one session, so a sign-in in another tab
rotates it too. Until 2026-10-29 every other tab then signed out with `scope: "local"`, which
cleared the SHARED session, so the tab just signed in on said "Your session has expired" on its
next action. `confirmEvictionThenSignOut` (`auth.tsx`) now asks Supabase first
(`auth.getUser()`): revoked → sign out; still valid → adopt the new nonce.

**A slow database must never sign anyone out (2026-12-02).** Users reported logouts + lag.
Cause: `refreshDispositions()` re-read the caller's WHOLE call history (`call_logs` page by page,
~10 pages for an agent) 3+ times per call — 4,705 full reloads in 5 h on 2 Dec, each page ~400 ms
under RLS (`pg_stat_statements`: 350,000 s of DB time since 3 Nov, the top query). PostgREST
logged "Thread killed by timeout manager" every 5 min, Auth `/user` returned 504 "context deadline
exceeded" at 11:55, 12:50 and 14:50 IST, and edge p95 hit 6 s. The auth code then turned slowness
into logouts: every token refresh re-ran the profile lookup, and a timed-out lookup did
`setUser(null)` → login page (re-logins clustered on exactly those spikes); `confirmEvictionThenSignOut`
also signed out on ANY `getUser()` error. Fixed: `fetchAgentProfile` falls back to the last cached
profile on failure, `resolveSession` clears the user only when the session itself is gone, eviction
signs out only on 401/403 (`isSessionGone`); `refreshDispositions` is coalesced (one read shared by
concurrent callers, `refresh-coalesce.ts`, tested in `scripts/refresh-coalesce.test.ts`) and, after
one full read per tab, re-reads only the last 3 h (`mergeRecent`), full every 10 min or on
`{ full: true }`. `refreshPayments` is coalesced too. And pushes to `main` on 1 Dec (15:07–18:06 IST) and 2 Dec
(14:37 IST) were inside calling hours; see the deploy rule under Telephony.

**Fewer, cheaper reads (2026-12-04).** Measured over 6.5 h: `debtor_list`, call_logs and payments
reads were ~95% of listed database time, ~12 / 10 / 7 of them per saved call. Three causes, fixed:

- `fetchAllRows` always asked for 4 pages; now one, and more only if it is full.
- `dispositions-updated` carries `{ listChanged }`; `useDebtorList` ignores it when false (nothing a
  debtor list shows changed — `noteListCalls`, refresh-coalesce.ts, tested). **After writing a call
  log, call `refreshDispositions({ wrote: true })`** so the lists reload.
- The call screen mounts up to 3× per call; it now reuses a read under a minute old (`maxAgeMs`).
- `call_logs_select` / `payments_select` check the company by the row's AGENT, not by building the
  whole company's borrower list (~60–90 ms → 2–16 ms):
  `migrations/20261205_calls_payments_company_check_by_agent.sql`. **NOT LIVE as of 2026-12-04** —
  apply outside calling hours, fingerprint before/after; rollback in `scripts/debug/`.

## Deactivating a user: erase the person, keep the work (user, 2026-11-21)

Admin → Users → Delete never deletes (calls, payments, dispositions reference `agents(id)`); it
calls `deactivateUser` (`user-admin-actions.server.ts`, rules in `user-deactivation.ts`, tested in
`scripts/user-deactivation.test.ts`): `is_active=false`, **extension freed** (out of the company's
inbound + predictive queues, `agent_extension` NULL), phone erased, `session_nonce` rotated, login
**banned** in Supabase Auth. A manager who still owns open portfolios or teams must hand them to
another active manager first (hand-over dialog). Name and email stay — history and the bank's
Feedback File are keyed on them. `reactivateUser` unbans; the extension is NOT given back. The SkyCRM login named after an extension
("8604", `skycrm_users`) stays with the old person until the extension is assigned again; then
`adoptExtensionLogins` (telephony-actions.server.ts, rule `extensionLoginMoves` in skycrm-users.ts)
moves it to the new holder — on `setAgentExtension` and before "Create SkyCRM users", which would
otherwise try to create a duplicate name SkyCRM refuses. 8604 → Richa, 8608 → Nazjri (2026-11-21).
**`verifyCaller` now refuses `is_active = false`** — before 2026-11-21 a deactivated person could
still sign in and use every server action. On 2026-11-21 the 9 already-inactive users were given
the same treatment by SQL (8604 freed, phones cleared, logins banned). Manishchand (inactive
manager) still owned 4 open Axiotta portfolios then — they need a new manager.

## An agent may be on more than one team (2026-11-03)

User's call: two managers can each give the same agent a portfolio. The database always
allowed it (`team_agents` key is team + agent); only the pickers (Admin → Teams, the manager's
team dialog on Team Activity) hid agents already on a team — they now show "Also in: <team>".
The agent's Call Queue already shows a portfolio switcher whenever their accounts span 2+
portfolios. A manager viewing a shared agent sees only their OWN portfolios' accounts, because
`debtor_list` joins `portfolios` under RLS. Anything that belongs to one manager must use the
account's portfolio team, not "the agent's team": `getTeamByAgent(agentId, portfolioTeamId)`
(missed-PTP escalation), and `DispositionRecord.teamId` (portfolio's team if the agent is on
it, else their first team). Known gap: `call_logs_select` lets a manager read every call by an
agent on their team, so Manager A can read the shared agent's call notes on Manager B's accounts.

## Dates: every day boundary is midnight IST

`src/lib/date-filter.ts` (`inDateRange`, `inDayRange`, `todayIstKey`) over `istDayKey` from
`monthly-trend.ts`. `src/components/date-range-filter.tsx` is the one date control, used by
Activity History, Manager Activity, Call Audit, Payments, Messages, Debtors and Reports.

**Never bucket a day with `toISOString().slice(0, 10)`.** That is the UTC day: anything logged
between midnight and 05:30 IST lands on the _previous_ day, silently dropping rows out of
same-day filters and moving collections across month boundaries on the 1st. This bug was found
and fixed in three separate places on 2026-08-27 (`fetch-debtors.ts`'s `lastContacted`, four
sites in `dashboard.reports.tsx`, and `agent-time-stats.ts`), and it had been producing wrong
numbers in production the whole time. `enumerateDays`-style helpers that build a `Date` from
`` `${iso}T00:00:00` `` are the same trap in reverse — that is LOCAL midnight.

---

## DRR (Daily Run Rate) — and the target column it depends on

`src/lib/daily-run-rate.ts`. `DRR = max(0, monthlyTarget − collectedThisMonth) / calendarDays
Remaining`. **Calendar** days (an explicit product decision, 2026-08-27), counted in IST;
`remaining` includes today and never drops below 1. Shown on the agent dashboard (replacing the
old "Run Rate" tile) and as Team DRR on the manager dashboard.

⚠️ **`portfolio_agent_targets.target_amount` is read as a MONTHLY figure, and the schema does
not enforce that.** The column has no period of its own. Anyone who sets a portfolio-lifetime
number there silently distorts every DRR on the platform — no error, just wrong numbers. The
target-setting UI labels it "per month"; that is the only guard.

Note the agent dashboard now mixes two notions of "a day" on one screen, knowingly: the ₹ DRR
is calendar-based, while the call-count target beside it is still scaled by Mon–Fri working
days (`workingDaysInMonth`).

---

## ⚠️ Numbers that are NOT measured

Two places generate plausible figures that are not observations. Both are labelled in the UI;
do not quietly promote either to fact.

- **Time is counted 08:00–20:00 IST only (user, 2026-11-27: "timing should be recorded from morning 8 to evening 8").** `getAgentTimeStats` clamps status intervals to that window (`workWindow`, `WORK_START_HOUR`/`WORK_END_HOUR`) and drops calls outside it, so logged-in, idle, break, ringing, wrap-up, talk and login/logout all agree on every screen. **Each call is clipped too (user, 2026-11-30):** a call runs ring → talk → wrap ending when its form is saved, and only the seconds of each part inside the shift and outside the fixed break count (before, a call counted in full if its form was SAVED in the shift — Aditi's form left open 5:36 pm → 10:03 am counted 16 h of wrap-up; now 2 h 3 m, the part after 8 am). Calls during the fixed break count nothing (leaderboard, By Team, Team Activity, agent dashboard, Reports). Raw call logs and the status log are untouched; this only changes what is summed. Tested in `scripts/agent-time-window.test.ts`.
- **A company's fixed break is cut out of time stats (user, 2026-11-28; Axiotta 1:10–2:30 pm = 13:10–14:30).** `clients.fixed_break_start/_end` ("HH:MM" IST, `migrations/20261128_company_fixed_break.sql`; Axiotta's values were set by hand, live), read in `auth.tsx` with the profile (`AuthUser.fixedBreak`; old cached profiles refetch) and handed to `setFixedBreak` — module state in `agent-time-stats.ts`, so every screen that calls `getAgentTimeStats` applies it. Signed-in, picked-break and idle time exclude that window; it is reported on its own as `lunchSeconds` (the part of it the agent's day reached, up to now). Calls saved inside it still count as talk/ring/wrap but are not taken off idle. **Admins set the shift and the break on Admin → Settings → Shift & break** (`WorkScheduleCard`, server `work-schedule.server.ts`, rules `work-schedule.ts`): `clients.shift_start/_end` ("HH:MM" IST, `migrations/20261128_company_shift_hours.sql`, live; NULL = 08:00–20:00) feed `setWorkShift`, which `workWindow` uses — so every time figure follows the company's shift. Other users pick a change up within the 2-min profile cache. **The agent report's time section (`reports/agent-time-breakdown.tsx`) is built so agents can check it**: Talking + Ringing + Wrap-up + Break + Idle = Signed in, a plain-English line for each, the counting rules stated on the page, and the last day's sign-in segments and call-by-call list. If calls outlast recorded sign-in, signed-in is raised to match and says so.
- **`agent-time-stats.ts` is MEASURED since 2026-08-30** (this note said "seeded RNG" until
  2026-11-21 — stale). Talk = `call_logs.duration_seconds`, ring = `ring_seconds` (dial → answer),
  wrap = `wrap_seconds` (call ended on screen → disposition saved, `dashboard.call-queue.tsx`),
  break/idle/login/logout from `agent_status_log`. Caveats measured 2026-11-21: 71% of wraps are
  < 10 s because agents type during the call, so wrap is not "time to fill a disposition"; and
  0.5% of calls (forms left open, up to 18 h) supply ~52% of all wrap seconds. A typing-time
  measure and a per-call wrap cap were proposed, not built.
- **Idle was hugely inflated until 2026-11-27.** The 25 Nov presence change closed every
  agent's stale open `agent_status_log` rows (some open since September) with "now" as the end,
  and `getAgentTimeStats` summed overlapping rows, so logged-in time (and idle = logged-in − talk −
  ring − wrap − break) ran to thousands of hours. Now: stale rows close at their last heartbeat
  (`closeOtherOpenRows`), and the calculation caps each row at `last_seen_at` + 3 min
  (`effectiveEnd`) and merges overlaps (`unionSeconds`). 3,563 rows were repaired by
  `scripts/debug/20261127-repair-status-log-ends.sql`; originals in
  `agent_status_log_end_backup_20261127` (undo in the script). Days before 25 Nov had no
  heartbeat, so their logged-in time is an estimate (ends at the next status row / last call /
  8 pm). Nobody uses Break/Lunch, so breaks still show as idle.
- **`debtors.outstanding_balance` is a straight copy of `loan_amount`** (three write sites in
  `portfolio-store.ts`). Principal and outstanding are the same number; do not render them as
  two columns. A real recovery-rate denominator needs the bank file to carry outstanding.

---

## Manual Dial lives in a dock, and calls carry how they were dialled

`src/components/manual-dial-dock.tsx`, mounted in `dashboard.tsx` and `manager.tsx` beside
`GlobalCallBar` so it survives navigation. The panel that used to be inside Call Queue was
removed on 2026-08-27.

A **Loan ID** field binds an off-queue call to a real account via
`findDebtorByLoanReference()` (portfolio-store), matched on the same trimmed/lowercased
`loan_reference` key `mergePortfolioRows` and retention reconciliation use. Optional: blank or
unmatched still dials and still logs, as an ad-hoc call with `debtor_id: null`. An unmapped
call can be attached afterwards from the disposition screen (`attachLoanId`).

`call_logs.dial_mode` records HOW a call was placed, as opposed to `call_type`, which records
who handled it. It exists _because_ loan-ID mapping destroys `debtor_id IS NULL`, which was
previously the only thing identifying a manual call.

⚠️ **Its stored values deliberately use none of the confusing words**, given the swapped
labels documented above: `manual` / `single` / `multi_line` (button "Productive Dial",
internally `predictive`) / `sequential` (button "Progressive Dial", internally `productive`).
`DIAL_MODE_META` in `call-queue/types.ts` is the ONLY place that translation happens — keep it
that way rather than spreading either vocabulary into new queries.

---

## Partially Paid disposition (2026-11-16)

Outcome `partial_paid` (label "Partially Paid", offered beside Paid). The agent enters the amount
paid now + UTR (`promise_amount`, and a `payments` row with `payment_type 'partial'`, like Paid),
and optionally a balance amount + due date (`call_logs.balance_amount` / `balance_date`,
`migrations/20261116_partial_paid_disposition.sql`, live). In `DispositionRecord` the balance is
`ptpAmount` / `ptpDate`, and the form reuses its PTP fields for it. With a balance date the call
IS a PTP for the balance (`isOpenPromise`): queue status `ptp`, reminder, escalation if missed,
sticky until a later Paid / Partially Paid / Settlement. Any Partially Paid ends an earlier PTP.
`debtor_list` reports such a row as `promised` with the balance as amount/date — same rule as
`effectiveDisposition`; change them together. Collections totals count it (`isPayment`,
`isPaymentOutcome`). Tested in `scripts/case-followups.test.ts`.

**Paid date (user, 2026-12-04).** Paid and Partially Paid need "Paid On" (`PaidOnInput`, starts on
today, never later): saved as `call_logs.paid_date` (`migrations/20261204_call_logs_paid_date.sql`,
live) and as the payment's `received_at`. Payments-based figures follow the paid date; "collected"
figures built from dispositions still go by the day the agent logged it.

## Escalations cover any dated commitment, not just PTPs

Sent by the server every 10 minutes, 09:00–20:00 IST (`case-alerts.server.ts`, never from a dev
server; rules in `case-recipients.ts`, tested in `scripts/case-alerts.test.ts`). Missed commitment →
the account's manager (the admins if that manager has left); still open the next day → every admin.
Until 2026-12-04 browsers did it and admins were never told: a manager can't read admins' `agents`
rows. Never look people up by role from the browser. SQL `missed_commitments()` decides what is
missed (last 7 days, live portfolios); it mirrors `effectiveDisposition` / `computeCaseFollowups` —
change them together. `ptp_escalations`: read `ptp_date` as "due date".

The dedupe key is `UNIQUE(debtor_id, ptp_date, level, case_type)`. **`case_type` is
load-bearing** — without it a PTP and a callback due on the same date for the same debtor
collapse into one row and one escalation silently never sends.

Callback dates live in `call_logs.callback_date`/`callback_time`, deliberately NOT in
`promise_date`: a callback carries no `promise_amount`, and any query reading "rows with a
promise_date" as promises would start counting callbacks.

---

## Sales portal (2026-11-27 → 29) — SamvadX selling SamvadX

`/sales`, for Axiotta's own sales team. Role **`sales`** lives in server-only `sales_users` (not
`agents`, not `superadmins` — superadmins see company money, salespeople must not). Sign-in needs
the emailed code (`roleNeedsEmailOtp`). Superadmins see all of it plus Sales Team and Sales
Activity. First salesperson: `/sales-setup` with `SALES_BOOTSTRAP_SECRET` (like
`/superadmin-setup`); after that only a superadmin adds people. Every table below is server-only;
all reads/writes go through `verifySalesCaller` in `src/lib/sales.server.ts`. No RLS policy on any
existing table was touched.

- **Leads** (phase 1, `20261127_sales_portal.sql`): `sales_leads` / `_contacts` / `_activities`
  (per-lead timeline) / `_tasks`. A salesperson sees their own leads + the unassigned pool; edits
  only their own (`canSeeLead` / `canEditLead` / `canAssign`, `sales/sales-rules.ts`). Duplicates by
  `phone_key` (last 10 digits). Pages Pipeline, Leads & Prospects (Excel/CSV import of the old
  Google Sheet), lead detail. `sales.leads.tsx` renders `<Outlet/>` when `/sales/leads/$id`
  matches — without that the detail page never shows (bug caught 2026-11-29).
- **Website form**: samvadx.com's demo form ALSO posts to `/api/sales/lead`
  (`sales-lead-endpoint.server.ts`, routed in `src/server.ts`): rate-limited, honeypot, always 204.
  The Google Sheet + operations@ email still get every request.
- **Activity log** (`20261127_sales_activity_log.sql`): `sales_activity_log`, `/sales/activity`
  (superadmin), written by `logSalesActivity`.
- **Demos** (phase 2, `20261128_sales_demos.sql`): `sales_demos`, `sales_demo_feedback`. Mark done
  emails each chosen attendee a public link `/demo-feedback/<32-hex token>` (14 days, one answer,
  rate-limited); answers go on the lead timeline; rating ≤ 2 or "not now" emails the owner. Rules
  in `sales/demo-rules.ts`.
- **Clients, invoices, updates** (phase 3, `20261129_sales_clients_and_updates.sql`): a won lead is
  linked to its company (`sales_leads.client_id`, "Company on SamvadX" card). Clients page reuses
  `computePlatformUsage` (split out of `getPlatformUsage`) but `usageForSales` strips wallet,
  Insights charges and costs — **salespeople see usage counts and invoices (number, date, amount,
  Paid/Unpaid/Overdue), never payments, credit notes, wallets or collections.** They can't issue
  invoices: `sales_invoice_requests` emails every superadmin, who issues it on Superadmin →
  Invoices and marks the request issued (picking the invoice) or declined; the requester is
  emailed. **Updates** = bulk email (`sales_campaigns` / `_recipients`): clients' admins or leads by
  stage, `{{name}}`/`{{company}}`, every email has its own `/unsubscribe/<token>` link +
  List-Unsubscribe header; `sales_unsubscribes` is skipped by every later send. Sent in batches of
  50, 1.2 s apart, after the request returns (single Railway instance). Max 5,000 per send, 5 sends
  an hour per person.
- **Reports** (phase 4, `/sales/reports`, `20261129_sales_reports.sql`): pure
  `sales/sales-report.ts` (`buildSalesReport`, tested in `scripts/sales-report.test.ts`), server
  `sales-report.server.ts`. A salesperson's report covers only leads they OWN (not the pool) and
  their own logged activity; a superadmin's covers the team, one row per person. Won/lost = stage
  changed in the period (IST days); the funnel follows leads created in the period by
  `furthest_stage` (never 'lost'; kept by `furthestAfter` on every stage move — keep it that way
  when adding a new path that changes `stage`). Per-person activity counts use
  `sales_activities.actor_sales_id`, set by `logActivity(…, caller)`; entries before 2026-11-29
  have none. Values are the monthly deal value typed on each lead, not invoiced revenue.
- **Sales email sender**: `salesSendOptions()` (`email.server.ts`) — `SALES_EMAIL_FROM` (e.g.
  "SamvadX Sales <sales@samvadx.com>") else `EMAIL_FROM`; reply-to `sales@samvadx.com`; bulk may use
  `SALES_BULK_EMAIL_FROM` (a separate sending subdomain protects invoice/sign-in mail from spam
  complaints). None of these are set as of 2026-11-29.

## Call Auditor portal and the banker's feedback file (2026-11-09)

New company role `auditor` (`/auditor`: Overview, All Calls, Teams & Managers, Reports; no dialer).
Sees every call in their company, by team and manager; admins can look in read-only. Created from
Admin → Users, not counted against agent/manager seats.

- **No RLS policy changed.** Everything goes through `call-audit.server.ts` (service role after
  `verifyCaller`, scoped to the caller's company). `call_audits` and `team_audit_reviews` are
  server-only. SQL: `migrations/20261109_call_auditor.sql` (view `call_audit_rows`, functions
  `call_audit_list` / `call_audit_summary`, service_role only).
- **Rules are pure** in `call-audit.ts`: scorecard (weights sum to 100; N/A leaves the
  denominator; any fatal error = 0%). The server recomputes scores. Bump `SCORECARD_VERSION` when
  changing parameters.
- **Speed (2026-12-24, `migrations/20261227_auditor_portal_faster.sql`, live 2026-12-25).** Overview took ~2 s × 3
  queries on 85,000 calls and sometimes hit the 8 s limit. In `call_audit_rows`, `call_audits` is
  joined SECOND on purpose: Postgres reorders at most 8 joins, and with it last every call's team and
  ledger row was looked up before the reviewed ones were picked (1,640 → 12 ms). Keep it there when
  recreating the view. `call_audit_summary` sums per agent + portfolio team first, then finds teams.
  All Calls shows its page at once; the total is a separate read (`countAuditCalls`).
- **AI still only runs on click** (now also for auditors). It never completes a review: a call
  shows "AI done, waiting for you" until the auditor records whether the AI was right. The
  auditor's review is separate from the manager's `call_logs.sentiment` tag and never overwrites it.
- **Receiving end**: agents → My Call Reviews, managers → Call Reviews, with acknowledge + reply.
  `internal_note` is never sent to them; `feedback_manager` only to the team's manager.
- **Manager → Call Audit** (`manager.audit.tsx`, tabs Calls / Team Performance / Reviews) replaced
  the old tone-tag page on 2026-11-09. Every read pins `manager_id = verified caller` on
  `call_audit_rows` and lists columns by name (`MANAGER_COLUMNS`), so internal notes can't reach a
  manager and the browser's team id can only narrow. A shared agent's call belongs to the team
  owning the account's portfolio; manual calls to the agent's first team. The tone tag
  (`call_logs.sentiment`, labelled "Manager's tag") is now saved by `setManagerTone`; it used to go
  through RLS, which silently saved nothing on calls with no debtor. The auditor's score is
  read-only there.
- **Download recordings (zip)** on All Calls (2026-12-15; `components/audit/download-recordings.tsx`,
  rules + zip writer + download loop pure in `recording-zip.ts`, tested in
  `scripts/recording-zip.test.ts`): every call matching the filters, split into zips of ≤ 400 MB, max
  20,000 recordings per selection, `_index.xlsx` in each. Zips are built IN THE BROWSER from 10-minute
  signed links (`listRecordingsForZip`, `getRecordingZipLinks`; auditors + admins, own company, refused
  while "downloads" is paused) — never build them on the server, it also runs live calling. Only
  `recording_status='stored'` is ever given; `mismatched`/`expired`/failed ones are listed on screen and
  in the index, never counted. All Calls' list and the zip run the same query (`auditorQuery` on
  `call_audit_rows`); the SQL `call_audit_list` now serves only the Excel reports. Filter "Not Contacted
  (NC)" = `NC_OUTCOMES` (`no_answer` + `voicemail`). Measured 2026-12-15 (Axiotta, 30 days): 79,430 NC
  calls, 9,979 with a recording (12.6%), 10.7 GB — the rest were never picked up.
- **Audit Queue** (`/auditor/queue`): `buildAuditQueue` picks a stable sample per agent of answered
  calls of at least `MIN_AUDIT_SECONDS`, up to a per-agent target (remembered per browser). Nothing
  is stored, so two auditors see one sample. Batch AI (`BatchAiButton`) runs one call at a time, at
  most `MAX_AI_BATCH`, with a confirm and Stop, on auditor click only.
- **Reports** (`call-audit-reports.ts`) follow the company's own CSVs: Call Log starts with their
  49 export columns then adds everything else plus one `Bank: <field>` column per `debtors.extra`
  key; Audit + Feedback has three columns per scorecard parameter; Performance is their per-agent
  per-day layout. Blank = not recorded, never 0 (no source yet: Cause Code, Drop Reason, Provider
  Cause, Disconnected By, Tea/Meeting/Mobile/Bio breaks).
  **Audit + Feedback, Fatal Errors and Auditor Productivity go by the day of the REVIEW**
  (`listReviewedCalls`, 2026-12-24); every other report, the overview and the manager's download go by
  the day of the CALL. Until then picking "today" gave a headings-only file, because auditors review
  earlier days' calls. An empty report now says so instead of downloading.
- **Feedback File** (Manager → Feedback File, `portfolio-feedback.ts`): per portfolio and period,
  sheets Feedback by Loan (their Allocation report layout, `Grouping Disposition` = the dated trail),
  All Feedback, Summary. It goes to the bank, so it must never contain audit data (a test pins
  this). Recording links are opt-in and are 7-day signed URLs.
  Defaults to ALL feedback ever (2026-11-09). A loan's history is gathered from: this portfolio's
  rows; other uploads of the same loan (same loan ID AND same borrower by phone or name, never by
  `lender_name`, which holds things like a manager's name); and manual calls with no debtor whose
  number belongs to exactly one loan in the company. Also payments, settlements, disputes,
  messages, retention requests and reminders; a Source column says how each call got there.
  Sheets: Feedback by Loan (first 36 columns = the company's Allocation report in its order; a test
  pins it), Date-wise Feedback (a column per date), All Feedback, Summary. Access is enforced in
  `portfolioScope`: a manager gets portfolios with their `manager_id` or one of their teams, not
  everything RLS shows them; admins (`/admin/feedback-file`) and auditors get the whole company.
- **Closed portfolios (user, 2026-11-29):** the Feedback File page's picker lists OPEN portfolios
  only (`closed_at` NULL); a closed portfolio's file is downloaded from its Portfolio Overview
  header (`ClosedFeedbackButton` → `FeedbackFileForm fixedPortfolioId`), shown for EVERY closed
  portfolio — closed by hand or by its end date passing (2026-12-01: it showed only for `closed_at`,
  so 305 end-date-closed portfolios had no way to their file). Same server checks.
  Auditors have no Portfolio Overview, so they can't reach closed portfolios' files any more.
- **Feedback File wording (user, 2026-11-10).** Generation Date/Amount = the loan's FIRST PTP: the
  PTP date moves when a promise is renewed, the generation date never does, whatever period the
  file covers (`firstPtpBy`, `earlierPtps`). Date-wise Feedback has a Disposition and a Feedback column per
  date. **Disposition is words since 2026-12-07** (user: "instead of code write the feedback"; was a number):
  `dateWiseDisposition` — PTP, Paid, Call Back…, and a not-contacted call shows its reason (Ringing,
  Busy, Switched Off, Voicemail…), not one lumped "Not Contacted". `DISPOSITION_CODE` (the old numbers, from the company's call export: Paid 100, PTP 200,
  Call Back 300, Settlement 400, Dispute 500, Not Contacted 600, RTP 700; Partially Paid shares 100) is no longer used by the file. The per-event sheet is named **CC Report**.
- **Disconnected By** (`telephony_calls.ended_by`, `20261110_ledger_ended_by.sql`): SkyCRM's events
  don't say who hung up, so SamvadX records it. An End press = agent (`providerHangup`,
  `markAgentEndedCall` for the browser phone's own button); a final `completed` event with no End
  press = customer. Older calls are blank unless the ledger still says `canceled`.
- **DID Used** comes from `telephony_calls.did_number` — the number `chooseDid` picked, whose
  prefix SkyCRM dialled with (confirmed 2026-11-21: recording names read `out-<ext>-<prefix><phone>`,
  e.g. `out-8620-3743…` on a call recorded as …3743). Filled on every outbound call of a company
  that holds numbers since the 2026-11-20 evening deploy; blank on inbound calls, earlier calls and
  companies without numbers. Every report writes it via `formatDidUsed` (0 + 10 digits, the
  company's own export format). `call_audit_rows.duration_seconds` falls back to the
  ledger for calls not yet copied: `telephony_calls.duration_seconds` for `status='completed'` only (on an unanswered call that
  figure is ringing, not talk). Connected = ledger `completed`, else the disposition (`isAnswered`);
  the SQL summary and JS reports must stay in step. Contact Group stays disposition-based.
- **Recording retention (user, 2026-11-20): SamvadX keeps its copy 120 days** (`RECORDING_RETENTION_DAYS`,
  `recording-file.ts`). `purgeOldRecordings` (recordings.server.ts, every 6 h from the import timer)
  deletes the Storage file and sets the ledger row `recording_status='expired'`. SkyCRM keeps its
  own original under its own terms; only answered calls are copied, and only since 2026-11-16.
- **Storage buckets must ask for ≤ 50 MB** (`scripts/storage-buckets.test.ts`): Supabase refuses a
  bucket above the project's upload limit. `call-recordings` asked 100 MB and `saved-archives`
  200 MB, so neither bucket ever existed: from 2026-11-15 (when SkyCRM's download started
  working) every recording sweep died creating the bucket, and no archive copy was ever saved.
- ⚠️ Until 2026-11-12 SkyCRM's `download_audio` answered 500 (`host='disk'`); as of 2026-11-16 no
  recording had been stored (bucket bug above), so `call_logs.recording_url` was NULL everywhere. The portal's player and
  AI work once the importer starts storing files.

## Collection MIS + emailing reports (2026-11-27)

**Collection MIS** (`/admin/mis`, `/manager/mis`, `components/reports/collection-mis.tsx`): the
company's five daily sheets (Differences vs last month, Ranking, Zero Numbers, Daily Collection,
Client) built from SQL `collection_mis()` (`migrations/20261127_collection_mis.sql`, live,
service_role only) via `collection-mis.server.ts` (manager = teams they manage); layouts pure in
`collection-mis.ts` (tested in `scripts/collection-mis.test.ts`). Client = the portfolio's TEAM
(`lender_name` holds manager names). Paid = completed payments by IST day, credited to
`payments.agent_id` else the assigned agent. Projection (user) = open PTPs + Partially Paid
balances due from the MIS date to month end, by the account's latest call. Only as complete as
payments recorded in SamvadX — the company's own MIS uses bank files. Image = html-to-image PNG.
**Email a report** (`components/report-email.tsx`, `report-email.server.ts`): admin keeps
recipient lists (Admin → Settings; `report_email_lists`, log `report_email_log`, server-only,
`migrations/20261127_report_email.sql`, live). The button arms `captureNextDownload`
(`download-capture.ts`): the page's next `downloadCsv`/`downloadXlsx`/`downloadBlob` file opens the
send dialog instead of saving. One Resend email per recipient (batch API takes no attachments).
Internal recipients only. WhatsApp was considered and dropped (no API group posting).
**Both are paid add-ons, switched per company (user, 2026-11-28)**: `client_features`
(`mis_reports`, `report_emails`; off unless a row says on; superadmin → company → Settings →
Report features, `company-features.server.ts`). ON for Axiotta only. Every server action checks
`requireFeature`; the sidebar link, MIS page, Email button and lists card hide when off.
**Scheduled MIS emails** (Collection MIS page → Scheduled emails, admins; needs BOTH features):
`report_email_schedules` (`migrations/20261128_report_email_schedules.sql`, live). A
once-a-minute timer in `server.ts` (`report-schedule-runner.server.ts`, single replica) sends
due schedules, claiming each by moving `last_sent_on` to today in one conditional update so it
can't send twice; a send missed while down goes out later the same day. Email body = the sheets
as inline-styled HTML tables (`collection-mis-email.ts`), plus an Excel attachment; the PNG
images are browser-only. Rules pure in `report-schedule.ts` (tested in
`scripts/report-schedule.test.ts`). MIS data via `collection-mis-data.server.ts`.
**Scheduled Feedback Files** (Admin → Feedback File → Scheduled emails; needs only
`report_emails`): same table, `kind='feedback'` + `period` (day / month to date / all,
`migrations/20261128_feedback_schedules.sql`, live). ONE EMAIL PER TEAM, one Excel per open
portfolio of that team, built by the same `buildFeedbackSheets` as the download over
`loadPortfolioFeedback` (`portfolio-feedback-data.server.ts`, shared with the download's server
action); split into parts above 25 MB. Never includes recording links. Day/month list only loans
worked in the period; "all" lists every loan.
A feedback schedule may name `portfolio_ids` (`20261128_feedback_schedule_portfolios.sql`, live):
then ONE email with just those portfolios' files (e.g. AU portfolios to the AU bank's list);
empty = every live portfolio, one email per team. A chosen portfolio that later closes is skipped.
**Portfolio pickers show live portfolios only (user, 2026-11-28)**: `isLivePortfolio`
(`portfolio-live.ts`: not closed and not past `end_date`, same rule as `debtor_list`) on the
Feedback File picker, Insights Loan ID lookup, Insights outcome filter, auditor call filter,
the manager Portfolio page dropdown and the schedule picker. Closed portfolios stay reachable
where that's the point: Reopen, the Portfolio table's Closed pill, Archive.

## Incoming Calls (Admin / Manager → Incoming Calls, 2026-12-02)

`/admin/incoming-calls`, `/manager/incoming-calls` (`components/telephony/incoming-calls-view.tsx`):
every inbound ledger row (`telephony_calls`, direction inbound) in a date range — answered or
missed, who it rang/who took it, number dialled, and for a missed call when anyone at the company
first called that number back (any later outbound ledger row to it, or `callback_done_at`).
Server `incoming-calls.server.ts` (service role after `verifyCaller`; admin = company; manager =
borrowers RLS shows them AS the caller, calls that rang an agent on their teams, and unknown
numbers). Rules pure in `telephony/incoming-calls.ts` (tested in `scripts/incoming-calls.test.ts`).
Managers get "Call back" (fires `requestRedial` → Manual Dial dock); admins have no dock.
**A call back counts only if it got through (user, 2026-12-02).** An outbound call to the number
counts as "called back" only when answered (`isOutboundAnswered`: `answered_at` or `completed`);
an unanswered try is shown as "Tried N× — no answer" and the caller stays on the Missed calls card,
Activity History and Incoming Calls with the Call back button (before, one unanswered try hid it).
The admin Overview now shows the Missed calls card and Incoming Calls / Manager Scorecard tiles.
**Answered incoming calls are recorded by the browser phone (2026-12-02).** SkyCRM's inbound events
stopped after 20 Nov (every inbound ledger row since is a browser-logged miss), so Incoming Calls
showed no answered call. On Answer the phone calls `logAnsweredInbound` (ledger row `connected` +
`answered_at`) and, when the call leaves the phone, `endAnsweredInbound` (`completed`, talk
seconds). If the previous call's form is still open when the agent answers, the incoming call's
screen opens as soon as that form is saved (before, it never opened and the call went without a
disposition).
**Answered = `answered_at` set OR status `completed`/`connected`** (`isInboundAnswered`) — SkyCRM
does not always send an answer time. The three missed-call queries in `telephony-actions.server.ts`
(Missed calls card, Activity History's missed rows, clearing) now add `MISSED_STATUS_FILTER`; before,
completed calls with no answer time showed as missed (4 rows on 20 Nov). Agents' answered inbound
calls have never had a disposition form, so Activity History still shows only missed inbound rows.

## Teams are fixed once created (user, 2026-12-03)

A company can create teams, rename them and change who is on them; the manager and deletion go through
SamvadX (superadmin → company → Users → Teams, `company-teams.server.ts`). Enforced by trigger
`teams_fixed_once_created` (`migrations/20261203_lock_teams.sql`), which lets the service role through
and allows an unchanged save. Agents staying editable was our default — the user was asked and didn't
choose. Deactivating a manager still hands their teams over. Don't drop the trigger for a new screen:
write through a server action.

**`agents.contact_phone`** (`20261203_agents_contact_phone.sql`) = the person's own number, contact info
only (user: "calling is not related to it"). Never use it for dialling, and never put it in
`agent_phone`, which the dialler matches agents by. Required when inviting an agent.

**Calling Services Schedule** (superadmin → company → Calling): the agreement listing a company's numbers,
lines (`channel_limit`) and extensions. `service-allocation.ts` builds the text; it is saved as an ordinary
company `contract_documents` row titled `ALLOCATION_TITLE`, so send / view / sign are the existing ones.
It is frozen when shared; the card says when the lists have changed since. No prices in it.
It prints on the invoice letterhead (user, 2026-12-03): an `@letterhead {json}` line in the body, which
`ContractBody` draws with the invoices' own footer. Documents without that line keep the plain layout.

## Number Usage (Admin / Manager → Number Usage, 2026-12-02)

`/admin/number-usage`, `/manager/number-usage` (`components/telephony/number-usage-view.tsx`): for
one IST day, each manager's Manual Dial and Call Queue calls and share, each live portfolio's
numbers vs the calls it is heading for (calls so far ÷ share of the shift gone by) with a verdict
(Enough / Close to the limit / Needs more / No numbers), and each number's calls vs its daily cap
with who used it. Server `number-usage.server.ts` (service role after `verifyCaller`, company
scope; reads `telephony_calls` outbound rows with a `did_id`); rules pure in
`telephony/number-usage.ts` (tested in `scripts/number-usage.test.ts`). A call's kind = the kind
of NUMBER it went out on (current `manual` flag). Manager = the account's portfolio's team
manager, else `portfolios.manager_id`; no account → the caller's first team's manager (a
predictive row's caller comes from `request_extension`). A portfolio's "numbers' load" counts
every portfolio sharing those numbers. **Managers see only their own row, "Rest of the company"
and their own portfolios** (`scopeForManager`) — never another manager's name or figures.
Numbers are not owned by managers (user asked, 2026-12-02: "how will managers know they get a
proper share"); this page is the answer, not an allocation.

## Manager Scorecard (Admin → Manager Scorecard, 2026-12-02)

`/admin/manager-scorecard`, admins only: one row per manager for a date range (default this
month), with arrows against the same number of days just before. Counts from SQL
`manager_scorecard(client, from, to)` (`migrations/20261202_manager_scorecard.sql`, live,
service_role only) via `manager-scorecard.server.ts`; rates, previous period and Excel in pure
`manager-scorecard.ts` (tested in `scripts/manager-scorecard.test.ts`). A portfolio belongs to ONE
manager: its team's manager, else `portfolios.manager_id`. Columns: coverage (live accounts
called in the range), contact rate (calls on their accounts by anyone; contact rule = platform-usage's),
collected (completed payments), PTPs kept (promises/Partially Paid balances due in the range up to
yesterday, paid between promise and due date), missed → admin (`ptp_escalations` admin ÷ manager),
team idle (`agent_day_stats`, finished days only), auditor reviews + how many the manager opened,
Insights lookups/cost, own calls, retention requests waiting. Not measured: settlement response time,
manager sign-in time. Shared agents count on every team they're on.

## Superadmin portal (platform owner) — rebuilt 2026-10-09

The view for SamvadX/Axiotta itself, across every company. Pages (sidebar order): **Overview**
(`/superadmin`, the home page), **Companies** (`/superadmin/companies`), **Insights Wallet**,
**Insights Activity**, **Invoices**, **Revenue**, **Contracts**, **Saved Archives**, **Superadmin Activity**, **Help**.

⚠️ **Feature usage only — never a company's collections.** No payments, promise amounts,
recovery figures or anything a company collected from borrowers appears in this portal (product
decision, 2026-10-09). Calling = calls, contacts, talk time, active callers, seats; Insights =
lookups, found, billed, ProfileX cost, margin, wallet. Call outcomes are used only to tell a
contact (any outcome except `no_answer`/`voicemail`) from a non-contact. Counts only, never
borrower details. Revenue means SamvadX's OWN invoices to companies, which is fine.

**Not the store pattern.** Superadmin pages call server functions directly (no `*-store.ts`) —
the data is cross-company and only the service role may read it.

- **Usage report** — `getPlatformUsage` (`src/lib/platform-usage.server.ts`) feeds Overview,
  Companies, the company detail page (with `clientId`) and Revenue. Sums come from the SQL function
  **`superadmin_usage_totals`** (`migrations/20261009_superadmin_usage_totals.sql`, applied live
  2026-10-09; EXECUTE for `service_role` only). If the function is missing (PGRST202/42883) the
  server pages raw rows and sums them with `aggregateUsageRows` instead — same numbers, slower.
  The response's `source` (`"database"` | `"rows"`) says which ran; `"rows"` in production means
  the function was lost. The contact rule exists in BOTH the SQL and `NON_CONTACT_OUTCOMES` in
  `platform-usage.ts` — change them together. "Actual ProfileX cost" is priced in JS per group
  (catalogue `priceFor`), deliberately not copied into SQL. Rules (health labels, attention list,
  previous period) are pure in `platform-usage.ts`, tested in `scripts/platform-usage.test.ts`.
- **Health labels** (Companies): Active; Slowing = calls + lookups below 60% of the previous
  period (only once that period had ≥10); Dormant = none this period; New = joined < 14 days ago
  with no usage; Not live = pending/rejected.
- **Overview "Needs attention"**: pending approvals, companies that went quiet, Insights wallets
  that run out within 7 days at the current pace (only judged when the range reaches today),
  seat use ≥ 90% of a cap, pending Excel export requests.
- **Company detail** (`superadmin.companies.$clientId.tsx`) is four tabs kept in `?tab=`
  (`overview` | `users` | `billing` | `settings`). Users shows each person's **last sign-in**,
  read from Supabase Auth (`auth.admin.listUsers` → `last_sign_in_at`) — the app itself records
  no login history. **Billing** holds seat limits, the company's **price list**, its invoices
  (setup + monthly forms prefilled from the price list, top-ups to invoice, and each invoice's
  payments/credit notes) and its Insights wallet history — see "Billing" below.
- **Revenue has its own password (user, 2026-12-22)**: being a superadmin is not enough.
  `getRevenueReport` refuses (`REVENUE_LOCKED`) without an unlock token from `unlockRevenue`
  (`revenue-lock.server.ts`; check in `revenue-unlock-check.server.ts`, kept out of the browser
  bundle). Password = salted scrypt hash in server-only `superadmin_page_locks`
  (`migrations/20261222_revenue_password.sql`, live; no row = nobody can open it). Unlock lasts 2 h,
  this tab only (sessionStorage), is tied to the superadmin, and is signed with the hash, so
  changing the password (page button, needs the current one) ends every unlock. 5 tries / 10 min;
  opens, failures and changes go to the superadmin activity log. Forgotten password = reset by
  SQL with a new hash (`hashPassword`, `page-lock-crypto.server.ts`, tested in
  `scripts/revenue-lock.test.ts`). The Invoices page still shows invoices and payments without it.
- **Revenue** (`superadmin.revenue.tsx`; pure logic `src/lib/revenue-report.ts`, tested in
  `scripts/superadmin-reports.test.ts`) reads `invoices`, `invoice_payments` and `credit_notes`:
  billed (issued in range, not cancelled), credit notes (issued in range) and net billed;
  received = **payments by the date the money arrived** (`received_on`; an invoice marked paid
  before payments were recorded counts once on its `paid_at`); outstanding/overdue = what is
  **still owed today after payments and credit notes, whatever the dates**, with ageing buckets
  by days past `due_date`; GST by month (invoices by invoice date, less credit notes in the month
  THEY were issued); Insights margin per company (flags rate cards below ProfileX cost);
  seat-upsell list. Excel adds the invoice register, credit-note register (recipient GSTINs, for
  filing), payments received and unpaid invoices. Says so instead of failing if `invoices` is
  missing.

**Company Controls (superadmin → company → Controls tab, user, 2026-12-01).**
`migrations/20261201_company_controls.sql` (live). Rules pure in `company-controls.ts` (tested in
`scripts/company-controls.test.ts`); actions `company-controls.server.ts`; tab
`components/superadmin/company-controls-tab.tsx`.

- **Block** (`clients.blocked_at/_reason`): every login of the company banned (`ban_duration`),
  session nonces rotated (open tabs evicted), `verifyCaller` refuses (`companySignInAllowed` in
  supabase-admin.server.ts), the app shows a "company blocked" screen with the reason. Data kept.
  Unblock unbans only `is_active` users. Logins that are ALSO a superadmin or salesperson are never
  banned (`protectedAuthIds`). An already-issued access token still reads its own data through RLS
  until it expires (≤ 1 h) — RLS helpers were not changed.
- **Delete = close, erase later** (user's choice): `closed_at/_reason`, `erase_after` (default 30
  days, 7–365, typed company name to confirm). Same lock-out as block; hidden from Companies unless
  "Show closed". **Restore** any time before `erase_after`. On that IST day the hourly job
  (`company-erasure.server.ts`, started in `server.ts`, imported nowhere else) deletes the company's
  recordings / dead-account / saved-archive Storage files, calls SQL `erase_company_data` (service
  role only; refuses unless closed and due) and deletes the logins. Erased: borrowers, call logs,
  payments ON borrowers, lookups, CIBIL, archives, portfolios, teams, status logs, notifications,
  settings lists; users are ANONYMISED (rows are referenced by ledgers); numbers go back to the pool.
  Kept: `clients` row (`erased_at`), invoices, invoice payments, credit notes, billing details,
  contracts, Insights wallets + ledger, superadmin log. Tested on live in a rolled-back transaction.
  **When adding a table that holds company data, add it to `erase_company_data`.**
- **Pause a service** (`client_service_pauses`, server-only): `requireService` (`service-pause.server.ts`,
  30 s cache) — calling in `prepareCall`; insights in `runProfilexTrace`, `runManualInsight`, both CIBIL
  actions and `holdInsightsSpend`; downloads in `requireInsightsDownloads`, Feedback File data,
  dead-account files, `sendReportEmail`, `sendSchedule` (scheduled and "send now"); uploads in
  `clearBankReportedPayments` and DB triggers `refuse_paused_upload` on portfolios / debtors /
  bank_reported payments INSERT (uploads are browser writes). Browser-built Excel/CSV downloads from
  data already on screen are NOT stopped by "downloads".
- **Questions** (`company_questions` + `_messages`, server-only): superadmin raises one → in-app
  notification to every active company admin + email (when Resend is set up); admins answer on
  **Admin → Questions from SamvadX** (`admin.questions.tsx`, blue banner on every admin page while
  one is open); a reply emails the superadmins. Status open → answered → closed (`statusAfterMessage`).
  **Calling Tracker (`/superadmin/tracker`, user, 2026-12-18)** — one page listing every line,
  queue, number and extension and who holds each; tracking only (giving out stays on Numbers & Lines
  and the company Calling tab). Extensions and queues have no table: the blocks SkyCRM gave us are
  ranges on `telephony_platform` (`extension_from/_to`, `queue_from/_to`,
  `migrations/20261218_calling_tracker_ranges.sql`; defaults 8601–8669 and 3101–3120 until applied),
  editable on the page; held ones outside a range (e.g. inbound queue 1081) are listed too. Server
  `calling-tracker.server.ts`; rules `telephony/calling-tracker.ts` (tested in
  `scripts/calling-tracker.test.ts`). A company's line cap is a ceiling, not lines set aside: "not
  given" = outgoing lines (trunk − inbound reserve) minus the sum of calling-on companies' caps.
  **Health Check (`/superadmin/health`, 2026-11-20)** — the daily check for bugs we have already
  had once: wrong recording on a call, calls ended on screen while the agent talked, stuck-open
  calls, extensions with no end records, phones going offline, failed-call share, calls with no
  SkyCRM id, talk time not copied, data crossing between companies, Insights errors / ProfileX
  wallet empty / stuck lookups / lookups charged below ProfileX's cost or ₹0. SQL only counts
  (`platform_health_checks(since, until)`, `migrations/20261120_platform_health_checks.sql`, live,
  service_role only); thresholds and wording are pure in `src/lib/health-checks.ts` (tested in
  `scripts/health-checks.test.ts`); server `health-checks.server.ts`; Overview shows a one-line
  banner. **When you fix a new class of bug, add its symptom here** so it can't hide for days again.
  **Failed calls and missing call ids (2026-12-01).** SkyCRM's end record calls a call FAILED when
  the AGENT pressed End before the borrower answered (186 of 240 "failed" on 1 Dec). The webhook now
  records those as `canceled` (`agentCancelled`, webhook-reconcile.server.ts; ledger `ended_by` is
  read for it), and `calls_failed` leaves agent-ended calls out; `no_callid` leaves out `canceled` /
  `superseded` calls (ended or redialled before SkyCRM's first event — no id is expected)
  (`migrations/20261201_health_check_failed_and_callid.sql`, live). 1 Dec after: 66/1,259 failed,
  0 without an id. Past ledger rows were not relabelled.
  **Callback / PTP reminders (2026-12-01, user: agents "don't get to know").** `CallbackReminders`
  (`components/callback-reminders.tsx`), mounted in `dashboard.tsx` and `manager.tsx`, checks every
  minute: an earlier day's reminder pops at once, today's at its time (`isReminderDue`,
  reminder-store.ts); the popup stays until closed, has "Open" to the borrower (agents), and a system
  notification if the browser allows. Before, Call Queue showed due reminders once on page load,
  ignoring the time, for 7 s, then marked them notified.
  **Answered calls with no recording (`recording_missing`, 2026-11-26,
  `migrations/20261126_health_check_recording_missing.sql`, live).** ~2,100 answered calls of 4–20 Nov
  were marked "no recording" though SkyCRM had one: the importer asked `cdr_report` for one multi-day
  range and SkyCRM answered with only its newest part, and an old call was given up after ONE miss.
  Now `cdrIndex` asks one IST day at a time (logs `[recordings] cdr_report <process> <day>: N rows`)
  and gives up after 4 misses. The importer also refuses to store a recording whose call record
  names another number (`cdrNumberDiffers`, recording-file.ts) → `recording_status='mismatched'`.
  **`cdr_report` returns at most the NEWEST 1,000 rows per request (proven 2026-11-26)** — per day,
  by id descending; `page`, `offset`, `start`, `limit`, `length`, `per_page`, `page_size`,
  `start_time`/`end_time` are all ignored, and a time inside `start_date` is refused. So a call's
  record is findable only while it is among the day's newest 1,000 outbound calls: the importer
  must look within minutes of the call ending (it does), and a backlog of a busy day cannot be
  recovered without a vendor-side paging option. CDR fields: id, agentname, sub_dispos, callid,
  src, srctech, dst, dsttech, start, end, billsec, disposition, direction, recordfile, module,
  audio_token.

**Live Calls leaderboard = EVERY agent (user, 2026-11-27).** `TodayLeaderboard`
(`components/today-leaderboard.tsx`) under the KPI cards: five ranked boards — most ringing,
wrap-up, idle, break and time on calls — each listing every agent with time recorded, most first, the
full length with no inner scroll (it was top 3; a table replacing it was tried and rejected the same day). Figures
from `getAgentTimeStats`, RLS-scoped (manager = team, admin = company). Reports → By Team
(`admin.reports.tsx`) loads today's `agent_status_log` for all team members and passes the
intervals in: before this it passed none, so **Idle was always "—" and Avg Idle always 0%**, and
there was no break column. It now has "Right now" (who is on break/lunch/training, since when),
Break and a "N on break now" count per team; Avg Idle is averaged over tracked agents only (it
divided by all agents, against its own comment). Shared rule `currentStatusOf` /
`isOnBreak` (`agent-current-status.ts`, tested): the open interval with a heartbeat in the last 3
min (`agent-presence-constants.ts`), else "not signed in". Break here = a status the agent PICKED;
unlike "Agents right now", idle over 5 min is NOT turned into a break in these two places.

**Search/filters on superadmin tables (user, 2026-11-27: "add filters everywhere").** One shared
box, `components/superadmin/list-search.tsx` (`useListSearch` + `ListSearch`, case-insensitive,
any word order, client-side, shows "N of M"), now on Insights Wallet (companies), Insights Activity
(by company, by service, recent lookups), Revenue (by company), plus Health Check pills (all /
needs attention, by area). Excel exports from those tables export what is shown. Companies,
Invoices, Numbers & Lines, Contracts, Activity and Archives already had their own filters. Use
`useListSearch` for any new superadmin table. **Manager → Portfolio Overview opens on "Open"
(everything not closed)**; Closed and All are one click away, and the header totals follow the pill.

**One date filter on every superadmin page**: `SuperadminDateFilter` in
`src/components/superadmin/usage-shared.tsx` = the admin `DateRangeFilter` plus presets (7/30/90
days, this month, last month). The range is shared across superadmin pages and remembered per
browser (localStorage, preset stored as a preset so "30 days" keeps rolling). IST maths in
`src/lib/superadmin-range.ts`; reports clamp to a bounded range (default last 30 days, max 366),
list pages also allow "All". The **Invoices** list follows it too, so it opens on the last 30 days.

**Built-in help.** Every number and column heading has an ⓘ (hover, or tap on a phone), each
page has a closable "How to read this page" box, and **Help** (`/superadmin/help`) lists it all.
The text lives in ONE place, `src/lib/superadmin-glossary.ts` — **when you change what a number
means (e.g. the Slowing threshold), update its glossary entry too.** A test fails if a glossary
entry is missing from the Help page.

**Every superadmin table downloads as Excel** via `downloadXlsx` (`src/lib/xlsx-export.ts`,
exceljs loaded on demand). The one exception is the invoice table on a company's Billing tab
(`components/billing/company-invoices-card.tsx`) — Revenue and the Invoices page cover those. Excel exports
leave out the typed-in mobile/UAN of manual Insights lookups on purpose.

### Billing: price lists, three invoice kinds, payments, credit notes — 2026-10-10

`migrations/20261009_billing_price_lists.sql` (applied live 2026-10-10, when zero invoices
existed). Server: `invoice-actions.server.ts` (issue/cancel), `billing-actions.server.ts`
(price lists, payments, credit notes), `price-list.server.ts` (`loadPriceList`, shared so
billing ↔ contracts don't import each other). Rules: `invoice-math.ts` (pure, tested).

- **No GSTIN yet → Bill of Supply (2026-10-16).** The supplier is Samvadx AI Technologies
  (proprietorship, not GST-registered as of 2026-10-16). With `billing_profile.gstin` blank,
  `gstBreakdown(..., supplierRegistered=false)` charges no GST, the document prints "BILL OF
  SUPPLY" with no tax rows, and credit notes follow. Saving a GSTIN switches new invoices back to
  Tax Invoices; issued ones keep their snapshot. Invoices print the signatory name/designation.
- **Supplier is now Axiotta Communications Private Limited (user, 2026-11-20)**, GSTIN
  27ABHCA1346E1ZY, CIN U62013MR2026PTC482338, prefix `SX` (new series from SX/2627/0001; the old
  proprietorship's SAT series is kept for its own invoices and credit notes). Invoice and
  credit-note counters are per prefix + FY (`invoice_counters.fy` = "SX:2026-27",
  `migrations/20261120_invoice_series_and_letterhead.sql`, live). Invoices print on the company
  letterhead (blue bar, `public/letterhead/` logo + X watermark, footer with registered office,
  office, website, CIN, GSTIN) only when `billing_profile.letterhead` was on when issued — the
  fields are snapshotted into `supplier`, so SAT invoices keep the old look.
- **Price list per company** (`client_price_lists`, company Billing tab): setup lines, monthly
  lines, per-agent-seat price, payment terms (NULL = supplier default). Invoices open prefilled
  from it. Insights prices stay in `profilex_settings.rate_card` — one place each.
- **One recharge, up to two invoices (user, 2026-11-26)**: the recharge the company paid for and
  the extra credit SamvadX gave on top; the superadmin picks the split. The part rides on the
  invoice's first line (`part: "extra_credit"`; no mark = recharge, `topupPartOf`), and
  `invoices_topup_once` is now unique per top-up PER PART (`migrations/20261126_invoice_topup_split.sql`).
  Together the live invoices on a top-up can't exceed the recharge (`createInvoice`); a top-up stays
  on the Insights tab while a part is free and money is left (`invoicedSoFar`, `availableParts`).
  Each invoice states its own credit (`walletCreditOf`); an extra-credit one prints "Credit given on".
  Cancelling an invoice frees its part. Tested in `scripts/topup-split.test.ts`.
- **Extra credit shown on the paid recharge's invoice (user, 2026-12-07)**: the Insights invoice form
  has "Extra credit given (free) ₹" for a recharge invoice, prefilled with recharge − taken back −
  invoiced amount. Stored as `extraCredit` on the first line (jsonb, no migration); the invoice
  prints it under the line and in the wallet box as free / not charged, with the total credited
  (`walletCreditOf().extra/totalCredited`). Never part of taxable value or GST. Invoice + extra ≤
  the recharge (server-checked). Invoices issued before this show no extra.
- **Calling invoice (user, 2026-12-12)**: kind `calling`, one live per company per month
  (`invoices_calling_once`), Superadmin → Invoices → **Calls** tab. Lines = quantity × monthly
  price for agent seats, admin seats, manager seats, call-recording storage (GB kept now, SQL
  `company_recording_bytes`), calling numbers (non-rotation `telephony_dids`) and daily fresh
  numbers (`rotation`). Quantities start from today's counts (`loadCallingCounts`), prices from
  `client_price_lists.calling_prices` (price list card → Calling); both editable per invoice.
  Prints a **billing period** (from–to, default the whole month, editable; `periodFrom`/`periodTo`
  on each line, `billingPeriodOf`). Line quantities may have 2 decimals (storage GB).
  **Managers have two prices (user, 2026-12-14)**: reports only (`managerReportsSeat`) or calling +
  reports (`managerCallingSeat`); the Calls tab starts on the company's `managers_can_call`
  switch and can be flipped for one invoice (`callingItems(managersCall)`). An old single
  `staffSeat` price fills any of the admin/manager prices not yet set (`toCallingPrices`).
  **Each agent seat includes DIDs (user, 2026-12-14)**: `calling_prices.didsPerAgent` (0–20,
  usually 2–3, price list + editable per invoice). The agent line prints "N DIDs included per
  agent, M in all"; the numbers line is **"Extra DIDs"** = held − agents × N (`extraDids`), priced
  by `perNumber` ("Extra DID"). **Managers who call include DIDs too** (`didsPerManager`, starts
  as the per-agent number until set; counted only on the "Calling + reports" choice):
  extra = held − agents × perAgent − managers × perManager (`includedDids`).
  Rules `callingInvoiceLines` (invoice-math.ts, tested in `scripts/calling-invoice.test.ts`).
  Migration `20261212_calling_invoices.sql`.
- **Pro forma invoice (user, 2026-12-14)**: every invoice form (Setup · Insights · Monthly · Calls)
  has **Pro forma** beside Preview, and the Preview dialog has "Download pro forma". It is
  `createInvoice({preview:true})` (nothing saved, no number used) printed as `InvoiceDocument
proforma` → Save as PDF (`PrintNow` / `PrintButton`): title "PRO FORMA INVOICE", no invoice
  number or due date, "Pro forma date", and `PROFORMA_NOTE` (not a tax invoice, may change).
  Download only — never sent or stored (user: "Just download it").
- **Three invoice kinds**: `insights_topup` (from a wallet allocation), `setup`, `monthly`
  (`period_month`; partial unique index `invoices_monthly_once` = one live invoice per company per
  month). Due date uses the company's terms, else the supplier's.
- **Charge date (2026-10-20)**: setup and top-up invoices carry the day the charge was actually
  taken, as `chargedOn` ("YYYY-MM-DD" IST) on the line inside `invoices.lines` (jsonb — no
  column, no migration). The invoice header prints TWO dates: "Invoice date" (`issue_date`, the
  day it is issued) and "Setup fee charged on" / "Wallet recharged on"; it is also in the
  description. Setup: typed in by the superadmin, **required** (nothing in the app records
  when a setup fee was taken). Top-up: prefilled from the wallet ledger row's `created_at`,
  editable; the server falls back to that date if none is sent. Future dates refused on both
  sides. It is NOT the invoice date. Invoices issued before this have no `chargedOn`.
- **Payments** (`invoice_payments`): date received, amount, method, reference; part payments.
  `invoices.status` is synced — `paid` once payments (less credit notes) cover it. "Mark paid" is
  gone; `setInvoiceStatus` only cancels, and refuses once a payment or credit note exists.
  Revenue's "Received" counts payments by `received_on`; an invoice marked paid before this (no
  payment rows) counts once on its `paid_at`.
- **Credit notes** (`credit_notes`, `issue_credit_note()`): own number series `<prefix>C/2627/0001`
  (≤16 chars for GST), same CGST/SGST vs IGST split as the invoice, capped at the taxable value
  left. They count in the month THEY are issued and reduce what is owed.
- **Price change → draft contract change**: saving a price list that already had prices, or
  changing an existing Insights plan's prices/services, drafts a `contract_changes` row
  (`status='draft'`, never shown to companies) for review on Superadmin → Contracts.
- **Contract templates** (`contract_templates`, `src/lib/contract-template.ts`): text with
  `{{placeholders}}` filled from billing details, price list, seats and Insights prices; a
  generated document stores its frozen text in `contract_documents.body` (file XOR body).
- **Screens**: company Billing tab = `CompanyPriceListCard` + `CompanyInvoicesCard` (setup form
  prefilled with "Reset to price list"; monthly form = month picker of the current + 3 previous
  IST months, seats default to active agents, already-invoiced months disabled). Opening an
  invoice anywhere (`InvoiceTable` with `onChanged`) shows `InvoiceLedger`: what is still owed,
  record/remove payments, issue/print credit notes, cancel. The invoice table's status badge and
  "Still owed" column come from `invoiceBalance` (Paid / Part paid / Overdue / Unpaid /
  Credited / Cancelled).
- **Printing**: `PrintButton` (`invoice-document.tsx`) mounts its print copy ONLY while printing —
  several print buttons can be on screen (invoice + credit notes) and print CSS shows every
  `.invoice-print-root`. Credit notes print on the invoice layout (`InvoiceDocument` with
  `credit`), generated contracts via `ContractBody` (`components/contracts/contract-body.tsx`).
- **Types**: `database.types.ts` was regenerated after this migration (51 tables), but
  `billing-actions.server.ts`, `price-list.server.ts`, `contracts.server.ts` and parts of
  `invoice-actions.server.ts` / `revenue-report.server.ts` still read the new tables through an
  untyped client cast (written before the regeneration). Safe to replace with the typed client.

### Company details — required from every company admin (2026-10-11)

Admin → Settings → "Company details for invoices & agreements" (`components/company-details-card.tsx`,
server `company-details.server.ts`, rules `company-details.ts`, tested in
`scripts/company-details.test.ts`). Stored in **`client_billing`** — the same row invoices and
contract templates read, extended by `migrations/20261011_company_details.sql` (PAN, CIN, city,
PIN, phone, signatory name/designation, `gst_unregistered`, `updated_by_agent`). Required: legal
name, GSTIN (unless "not registered"), PAN, address, city, PIN, state, billing email, phone,
signatory name + designation; CIN optional. Catches a GSTIN from another state and a PAN that
isn't the one inside the GSTIN. **Every admin page shows a red, non-dismissible banner**
(`CompanyDetailsBanner` in `admin.tsx`) until complete. Invoices print `fullAddress` + PAN +
phone; templates gained `{{company_pan}}`, `{{company_cin}}`, `{{company_email}}`,
`{{company_phone}}`, `{{company_signatory_name}}`, `{{company_signatory_designation}}`.
Superadmins still edit the basic fields from the company's Billing tab (same row).

### Sending invoices & agreements, and seeing them viewed/signed — 2026-10-12

`migrations/20261012_billing_delivery.sql` (live): `invoices.emailed_at/_to/_via`, `viewed_at`,
`viewed_by_agent`; server-only `contract_document_status` (one row per document × company:
sent / viewed / signed with typed name + email). Email text and links in `billing-delivery.ts`
(links always go to the company's own `<subdomain>.samvadx.com`).

- **Superadmin → Invoices** = tabs _Make & send_ (company picker → `CompanyInvoicesCard`:
  Bill-to from the company's own details, tabs Setup · Insights · Monthly · Calls (coming soon),
  **Preview** = `createInvoice({preview:true})` — same builder, nothing saved, no number used —
  then Issue → Send), _All invoices_, _SamvadX details_. `sendInvoiceEmail` uses Resend if set up,
  else returns a mailto (recorded `emailed_via='mail_app'`).
- **Company side: Admin → Billing & Agreements** (`admin.billing.tsx`; `/admin/contracts`
  redirects there). Invoices via `company-billing.server.ts` — `openMyInvoice` sets `viewed_at`
  once. Terms & agreements (`components/contracts/admin-agreements.tsx`): current agreement and
  platform terms with **Sign** (`signContractDocument`); opening a document marks it viewed.
- **Superadmin → Contracts** = tabs _Agreement_, _Changes & notices_, _Other documents_.
  **One master agreement for every company** (user, 2026-10-12; text from "Samvadx
  Aggrement.docx" → `src/lib/master-agreement.ts`): published once as a platform
  `contract_documents` row with `{{blanks}}` (`publishMasterAgreement`); each company sees it
  filled with ITS details and SamvadX's own (`billing_profile` incl. `short_name`, `cin`,
  `signatory_*` — set on Invoices → SamvadX details), via `bodyForCompany`.
  The opening describes each party from its CIN/PAN via `{{supplier_entity}}` / `{{company_entity}}`
  (`entityPhrase`: CIN → company/LLP, PAN 4th letter P → sole proprietorship, F → firm) — SamvadX
  is a proprietorship, so never "incorporated under the Companies Act". Re-checked against
  "Samvadx Aggrement (1).docx" on 2026-10-16: same clauses; registered office is the Dharavi
  address (billing_profile), short name "Samvadx".
  **2026-10-16: the text is generated from the Word file and prints in its layout** — A4, Word's
  margins, Calibri/Carlito 12pt, justified, Word's spacing, lettered recitals, gridded tables,
  the SamvadX logo above the title, a faint logo watermark on every page (stamp-paper gap
  dropped, user 2026-10-16) and
  "<legal name> — Master Service Agreement — Page N". Markup: `### `, `^ ` centred, `+ ` lettered,
  `---page---`, `@footer` (contract-template.ts); renderer contract-body.tsx. When the Word file
  changes, regenerate the body from it (docx → markup, then party details → blanks) rather than
  hand-editing, and check word-for-word against the file.
  **Annexures A–E removed (user, 2026-10-16: "not needed for now")** — the agreement ends at
  the signatures. Clauses 5.6, 10.2, 11.3, 13.2, 21.1 and 21.2 still mention annexures (wording
  left as the user wrote it). Signing freezes the
  exact text in `contract_document_status.signed_body`. `master-agreement-panel.tsx` lists every
  company Not sent → Sent → Viewed → Signed, with "Their copy" and Send. Change notices record
  first view per company in `contract_change_views` (`migrations/20261012_master_agreement.sql`,
  live). A test keeps the text free of hard-coded company names and unknown blanks.
- `CONTRACTS_VISIBLE_TO_COMPANIES` is now **true** (user, 2026-10-12); the test pins it.
- **Who viewed (2026-10-16):** superadmin lists show the admin who first opened an invoice
  ("Viewed 13 Oct by …", from `invoices.viewed_by_agent`, resolved in `withBalances`), and the
  agreement panel shows who first opened (`contract_document_status.viewed_by_agent`,
  `migrations/20261016_document_viewed_by.sql`, live) and who signed (typed name + email).
  Views recorded before this date have no name.
- Email is OFF until `RESEND_API_KEY` + `EMAIL_FROM` are set on Railway (not set as of 2026-10-12).

### Data purging certificates — 2026-10-20

One per portfolio, **from SamvadX to the company** (user's choices, 2026-10-20), modelled on a
lender's "Data Purging" letter ("North Data Purging-.docx"): To-block + date, "Subject: - Data
Purging <Month-YYYY>", allocation table by DPD bucket (accounts + outstanding, empty buckets
dropped, buckets in `PURGE_BUCKETS`), assurance, SamvadX signatory. **A document only — issuing
deletes no data** (user's decision); the letter's "we have purged" wording is the user's to stand
behind. Flow: manager/admin clicks **Request purging certificate** on the portfolio header
(`PurgeRequestButton` in `PortfolioDetail`) → **Superadmin → Contracts → Data purging**
(`purge-requests-panel.tsx`) fills the letter, superadmin edits date / month / lender / To-lines,
Issue (or Decline with a reason) → requester notified → the button becomes "Data purging
certificate" (open + print; each open counted). The allocation and both parties are FROZEN into
`data_purge_requests.certificate` at issue time, so later stripping/archiving doesn't change it.
Table server-only (`migrations/20261020_data_purge_certificates.sql`; one pending per portfolio);
server `data-purge.server.ts`, pure rules + wording `data-purge.ts` (tested in
`scripts/data-purge.test.ts`), document `components/data-purge/purge-certificate-document.tsx`.
⚠️ The superadmin sees the portfolio's **outstanding totals** here — a deliberate exception to the
"usage only" rule, since SamvadX issues this letter itself. Outstanding = `outstanding_balance`
(a copy of `loan_amount`, see "Numbers that are NOT measured").

### Contracts (Admin → Contracts, Superadmin → Contracts) — 2026-10-09

Tables `contract_documents` / `contract_changes` / `contract_acceptances`
(`migrations/20261009_contracts.sql`, server-only like invoices); server `src/lib/contracts.server.ts`,
rules `src/lib/contracts.ts`. Files live in the private Storage bucket `contracts` (created by the
server on first upload; the browser uploads straight to a signed upload URL).

- **Documents**: `client_id NULL` = SamvadX platform terms for every company; otherwise one
  company's signed agreement. Versions are kept; "current" = latest already in effect.
- **Changes**: a superadmin writes and publishes one when a feature is added or changes, to every
  company or selected ones. Publishing inserts an in-app notification for each active admin of
  those companies. With "Admins must accept", one admin per company accepts (ticks a box + types
  their name) — recorded once per company with name, email and time. An admin-wide banner
  (`admin.tsx`) shows while anything is waiting. Withdrawn changes are kept, marked Withdrawn.
- **Email** goes through **Resend** (`src/lib/email.server.ts`, REST API, no SDK), one email per
  admin. Off until `RESEND_API_KEY` and `EMAIL_FROM` are set on Railway (EMAIL_FROM's domain must
  be verified in Resend). Supabase can't send these — its email is sign-in only, Pro included.
  Without Resend, "Email the admins" opens the superadmin's own mail app instead (`changeMailto`).
- ⚠️ **Superadmin-only for now** (user, 2026-10-09): `CONTRACTS_VISIBLE_TO_COMPANIES = false` in
  `src/lib/contracts.ts` hides the admin link and banner, makes the company-admin actions refuse,
  and makes publishing notify/email nobody. Flipping it to `true` opens everything to admins; a
  test pins it to `false` so it can't flip by accident — change the test with it.
- Company admins only (`role = 'admin'`); managers/agents don't see contracts.

---

## Page-by-page status

| Page                                                                                        | Status                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dashboard/` (Call Queue)                                                                   | ✅ Real debtors via `portfolio-store.ts`, real dialer. Manual Dial is **no longer on this page** — see `ManualDialDock` below                                                                                                                                     |
| `dashboard/debtors`                                                                         | ✅ Real debtor list + Calls/Payments tabs. Messages/Disputes tabs are intentionally honest empty-states (no write path yet)                                                                                                                                       |
| `dashboard/history` (Activity History)                                                      | ✅ Real `call_logs`, with async recording backfill. Filters by date range and by dial type (`call_logs.dial_mode`)                                                                                                                                                |
| `dashboard/payments`                                                                        | ✅ Real `payments`/`settlement_requests` via `payments-store.ts`                                                                                                                                                                                                  |
| `dashboard/messages`                                                                        | 🟡 IVR Calls + SMS logs only. **WhatsApp removed from the whole app 2026-11-26** (user: never integrated) — no tab, button or channel; the DB CHECK still allows it                                                                                               |
| `dashboard/reports`                                                                         | ✅ Real. **Was wrongly listed here as an unwired placeholder until 2026-08-27** — it has been reading real dispositions/payments/portfolios for a while, and the page says so on screen. Seven reports incl. Time & Effort (see the estimated-time warning below) |
| Debtor profile → Insights tab (`components/profilex/`)                                      | ✅ Real ProfileX lookups; manager/admin run them, agents read-only. Needs `PROFILEX_*` env + the admin toggle                                                                                                                                                     |
| `manager/portfolio` (Portfolio Overview)                                                    | ✅ Real, full-screen dashboard per portfolio incl. call-activity/AI-handling breakdown                                                                                                                                                                            |
| `manager/queue`, `manager/audit`, `manager/upload`, `manager/activity`                      | ✅ Real                                                                                                                                                                                                                                                           |
| `admin/portfolio` (Portfolio Assignment)                                                    | ✅ Real; reuses the same full-screen dashboard as Manager Portfolio Overview, read-only                                                                                                                                                                           |
| `admin/reports`, `admin/users`, `admin/teams`, `admin/settings`                             | ✅ Real                                                                                                                                                                                                                                                           |
| `admin/index`                                                                               | ✅ Real (navigation tiles)                                                                                                                                                                                                                                        |
| `superadmin/` (Overview), `superadmin/companies`, company detail tabs, `superadmin/revenue` | ✅ Real (2026-10-09) — usage via `superadmin_usage_totals`, revenue via `invoices`. See "Superadmin portal" above                                                                                                                                                 |
| `superadmin/wallet`, `superadmin/insights`, `superadmin/invoices`, `superadmin/activity`    | ✅ Real; shared date filter + Excel added 2026-10-09. Invoices: payments, credit notes and "Still owed" since 2026-10-10                                                                                                                                          |
| `superadmin/contracts`, `superadmin/help`                                                   | ✅ Real. Contracts = uploads, templates, drafts, published changes + acceptances; superadmin-only for now (`CONTRACTS_VISIBLE_TO_COMPANIES`). Help = glossary + page guides                                                                                       |
| `auditor/*`, `manager/feedback-file`, `manager/reviews`, `dashboard/my-reviews`             | ✅ Built 2026-11-09; `20261109_call_auditor.sql` is live. See "Call Auditor portal" above                                                                                                                                                                         |
| `superadmin/archives` (Saved Archives)                                                      | ✅ Live 2026-10-29: SamvadX's own copies of portfolio-end and month archives; download + "Save copy"                                                                                                                                                              |
| `admin/billing` (Billing & Agreements)                                                      | ✅ Real (2026-10-12): the company's invoices (opening = Viewed) and terms/agreements with Sign. `admin/contracts` redirects here                                                                                                                                  |

---

## Local Setup

```bash
cd ~/recovery-karma-main
bun install
bun run dev
```

Serves on **port 8080** by default (`.claude/launch.json`), auto-incrementing to the next free
port if busy — not Vite's default 5173. HMR reloads on save.

### Testing data changes

1. Edit a `*-store.ts` file or a route.
2. HMR reloads automatically.
3. DevTools → Network tab to see the actual Supabase REST calls.
4. An RLS error means the query above's "verify against the live DB" note applies — don't
   assume `schema.sql`'s policies are what's actually enforced.

### Useful scripts

- `bun run lint` / `bun run typecheck` / `bun run format`
- `bun run test:logic` — `scripts/telephony-check.ts`, logic tests for the dialer engine
- `scripts/debug/*.js` — one-off ad-hoc Supabase debugging scripts from past incidents (RLS
  probing, etc.). Not part of any workflow; read before trusting one still applies.

---

## Common patterns

### Fetch + display

```typescript
const [items, setItems] = useState(() => getItems());
useEffect(() => {
  refreshItems();
  window.addEventListener("items-updated", () => setItems(getItems()));
}, []);
```

(Or use the shared `useStorageSync` hook from `src/lib/storage-sync.ts` to dedupe this.)

### Write + refresh

```typescript
await saveDisposition({ ...data });
// saveX already calls refreshX() internally — no manual invalidation needed
```

---

## Known cleanup opportunities (not yet done — flag if picking one up)

- `src/lib/mock-debtors.ts` holds only types and helpers now (the mock array was deleted 2026-12-04).
- `CallOutcome` lives in `call-queue/types.ts`; `disposition-store.ts` re-exports it.
- **`bun run typecheck` is clean as of 2026-10-09** (0 errors) now that Supabase `Database`
  types are generated into `src/lib/database.types.ts` — it used to fail with ~313 `never`
  errors from the untyped client. Keep it at zero, and **regenerate the types after a migration**
  (a new function or table is invisible to them until then; `platform-usage.server.ts` casts
  `rpc` for `superadmin_usage_totals` for that reason). `bun run build` still runs `check:sql` +
  `test:routes` + `vite build` and **not** `typecheck`, so CI won't catch a type error — run it
  yourself.
- `contactHistory` and `paymentHistory` on `Debtor` are only ever populated by the dead
  `MOCK_DEBTORS` array. **Both were un-wired from the UI on 2026-08-27** — the in-call notes
  panel and Contact History tab now read real `call_logs`, and the Payments tab reads real
  `payments`. The two fields themselves survive only as the fallback for an ad-hoc manual call
  (no debtor row behind it) and go away with the `MOCK_DEBTORS` array.

**Paid-file uploads are dated (user, 2026-11-28).** `applyBulkPaidFile(portfolioId, rows, fileName)`
stamps `debtors.paid_reported_at` on every account it marks paid and logs one `paid_file_uploads`
row per upload (who, when, file, rows / marked / already paid / not found / amount), even when it
marks nothing (`migrations/20261128_paid_file_uploads.sql`, live; RLS: same company + visible
portfolio, insert by manager/admin as themselves). The portfolio dashboard shows a "Paid files
uploaded" table and "Paid · file 27 Nov" on each account (`fetchPaidFileInfo`, `PAID_FILES_UPDATED`).
Backfilled 2026-11-28 from bank_reported payments: 123 accounts dated, 14 earlier uploads rebuilt
(named "Earlier upload (rebuilt from its payments)", no uploader). Amount-less files before this
left no date, so ~1,000 paid accounts have none. **Paid files can be uploaded to a CLOSED portfolio
too** (user, 2026-11-28) — the bank's file often arrives after the cycle ends; it only marks
accounts paid and records payments (RLS `debtors_update` has no closed check).
**Paid-file rules (user, 2026-11-29):** a Paid Date column is required and a row without a
readable, non-future date is rejected (`parsePaidDate`, `paid-date.ts`, tested in
`scripts/paid-date.test.ts`; day-first, Excel serials ok); the payment's `received_at` is that
date (midday IST), not the upload time. **Each file is the current state (user, 2026-11-29: "uploaded every day … just to update"):** for
every loan in the file, its earlier `bank_reported` payments (on every debtor row of that loan in
ANY portfolio of the company — 2026-11-30) are deleted by `clearBankReportedPayments`
(`paid-file.server.ts` → SQL `clear_bank_payments_for_loans(client, refs)`,
`migrations/20261130_clear_bank_payments_company_wide.sql`, live, service_role only; managers have
no DELETE on payments) and the file's rows written; loans not in the file are
untouched; a row repeating loan + amount + date in one file counts once (different
amounts = separate instalments). Before this, re-uploads of the August files double-counted
~₹2.34 lakh on 29 Axiotta accounts; cleaned 2026-11-29 (user: keep only the most recent paid file per loan): 33 payment rows deleted, originals in `payments_paidfile_dup_backup_20261129`.
**The bank's paid file is final (user, 2026-11-30;
`migrations/20261130_bank_paid_file_is_final.sql`, live).** Trigger `payments_bank_confirms_agent`:
inserting a `bank_reported` payment turns every still-`completed` agent payment on the same loan
(any debtor row, same company, `lower(trim(loan_reference))`) into status `bank_confirmed` — kept,
not counted (every total sums `completed` only). Trigger `payments_skip_duplicate_agent` silently
skips an agent payment identical to one already on the debtor (same amount, same IST day). New
statuses `bank_confirmed` / `duplicate` in `PaymentStatus`. Before this an agent's "Paid" and the
bank file counted the same money twice. Fixed on existing rows 2026-11-30 by
`scripts/debug/20261130-apply-bank-final-rule.sql` (63 agent payments ₹8,81,177 bank-confirmed,
4 ₹24,000 duplicates, all Axiotta; originals in `payments_bankfinal_backup_20261130`, undo in the
script). The same loan's bank payment repeated across portfolios (Aug 2026, 17 rows, ₹1,16,484) was marked `duplicate` on 2026-11-30, originals in `payments_bankdup_backup_20261130`.
**Daily agent summary (user, 2026-12-01: "save some data and just keep it static").**
`agent_day_stats` = one row per agent per IST day (calls, contacts, PTPs + amount, paid + amount,
talk, ringing, wrap-up, break, idle, signed-in, lunch, login/logout); `agent_day_stats_runs` = which
company-days are built (with the shift/break used). `migrations/20261201_agent_day_stats.sql`, live;
RLS select: admin = company, others = `auth_visible_agent_ids()`; writes service role only. Built by
`agent-day-stats.server.ts` with the SAME `getAgentTimeStats` (company's shift/break set for the
synchronous compute, then restored) over calls SAVED that day: nightly after 00:30 IST for the 3
days before today (`startAgentDayStats` in `server.ts`); a company with nothing built back-fills
from 2026-08-30; saving Shift & break rebuilds this month's finished days (earlier months keep the
times they were measured under). Today is never stored. Pure rules `agent-day-stats.ts` (tested in
`scripts/agent-day-stats.test.ts`: a stored day = the live figures). **Team Activity reads it**
(`fetchStoredDays`, `agent-day-stats-store.ts`): built day → stored row (no row = nothing that
day), any other day (today) → live. An open-start range keeps call counts on the full call list.
Not yet used by Reports or the agent/manager dashboards.
**Manager → Team Activity (2026-11-28)** shows every figure as a column (Now, login–logout,
signed in, talking, ringing, wrap-up, break, idle, calls + contact %, PTPs, collected), team totals
on top, and a click on an agent opens the same `AgentTimeBreakdown` + outcome split as the agent
report. Time follows the date filter (`getAgentTimeStatsRange`; an open start = 31 days back).

**Closing and reopening portfolios (2026-10-22).** Picking an old portfolio under "Continues
portfolio" on the upload page closes it the moment the new file is saved (`createPortfolio`) —
on 2026-10-22 a 1-account RBL test file closed "AU BANK" (594 accounts, 470 lookups), which looked
deleted and had to be reopened in SQL. Now the picker shows what will close (red when
`lendersDiffer`, `src/lib/portfolio-continuation.ts`, tested in
`scripts/portfolio-continuation.test.ts`), and the upload button asks first, counting the
accounts / lookups / calls (`getPortfolioFootprint`). Admins get **Reopen** on a closed
portfolio's header (`ReopenPortfolioButton` → `reopenPortfolio`, which only clears `closed_at` —
closing never changed anything else). Not shown for a portfolio that merely passed its end date.

**Done (2026-10-18):** no store reads the whole `debtors` table just to label its own rows any
more — settlements, retention requests, reminders, messages and disputes use
`fetchDebtorsByIds` (the last four used an unpaged read that silently stopped at 1,000 debtors, so
rows on later debtors showed no name). `refreshPortfolios()` reads the newer debtor columns on its
main read instead of three more whole-table passes (120 → 30 requests for a 29,813-debtor
company), falling back to the passes only if a column is missing. Same day, `ANALYZE` was run on
`debtors`/`payments`/`portfolios`: `debtors` had never been analysed.

**Done (2026-08-27):** the agent Reports page was listed as an unwired placeholder for weeks
while being fully wired — check a page before believing this file about it. Manual Dial moved
out of Call Queue into `ManualDialDock`. Notes/feedback surfaced during a call from real
`call_logs` rather than the mock-only `contactHistory` field.

**Done (2026-08-20):** `dashboard.call-queue.tsx` and `manager.portfolio.tsx` used to double as
the de facto shared module other routes cross-imported components from. Extracted the
genuinely-shared pieces into proper homes: `buildAssignedQueue` → `src/lib/call-queue/build-queue.ts`;
`DialerModeBar`/`DialingBoard`/`ProductiveDialBoard`/`LiveCallsPanel` →
`src/components/call-queue/dialer-boards.tsx`; the whole portfolio dashboard
(`Portfolio` type, `toPortfolio`, `PortfolioDetail`, `StatCard`, the call-activity/AI-handling
breakdown, and its supporting `AccountsTable`/`RemovedAccountsPanel`/`RetentionRequestsPanel`) →
`src/components/portfolio/portfolio-dashboard.tsx`. The two route files still re-export these
(so nothing else that imported from the old route paths breaks), but `manager.queue.tsx` and
`admin.portfolio.tsx` now import directly from the real modules.

---

## Other docs in this repo — trust level

- `CLAUDE.md` (this file) — kept current.
- `RAILWAY.md` — deploy steps are broadly right, but it names the GitHub repo as
  `recovery-karma-main` (actual: `Shweta-afk/recovery-karma`) and lists Razorpay/Interakt
  among the webhook sources Railway's always-on hosting matters for — neither is actually
  wired (see "What's real vs. aspirational" above). Useful for the Railway walkthrough itself,
  not as a source of truth on what's integrated.
- `CONTEXT.md`, `ARCHITECTURE.md`, `DATA_MODELS.md`, `FLOWS.md` — **describe an entirely
  different, older backend** (Cloudflare Workers + D1 SQLite, React 18, "no global store").
  None of that is true of the current app (Railway/Node + Supabase, React 19, the store-file
  pattern above). Don't use them for architecture questions.
- `docs/archive/tata-smartflo-2026-07/` — 8 docs (`API_REQUIREMENTS.md`,
  `ENVIRONMENT_SETUP.md`, `STAGING_TEST_SETUP.md`, `TELEPHONY_IMPLEMENTATION_PLAN.md`,
  `WEEK3_SUMMARY.md`, `PRODUCTION_DEPLOYMENT.md`, `PRODUCTION_RUNBOOK.md`,
  `QA_CHECKLIST_PRODUCTION.md`) written around the since-removed Tata SmartFlo integration —
  archived 2026-08-20, historical reference only, don't follow their setup/deploy steps.
- `AGENTS.md` — accurate (a short Lovable.dev git-history warning; this project is still
  connected to Lovable, so avoid force-pushing/rewriting published history on `main`).
