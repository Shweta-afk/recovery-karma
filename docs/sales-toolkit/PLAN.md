# SamvadX Sales Toolkit — Phase 1 plan (no code yet)

Status: **proposal, awaiting approval.** Nothing built, no migrations run, no production data touched, nothing pushed.

## 1. Where it sits

**Decision: sit beside the existing sales portal, not inside it.**

- The portal already has leads, pipeline, demos, clients, updates, invoice requests, reports and team (`src/routes/sales*.tsx`, `src/lib/sales/*`, `src/lib/sales*.server.ts`, tables `sales_*`). Keep it. Don't rebuild any of it.
- New toolkit code goes in new files: `src/routes/sales.toolkit.*.tsx`, `src/lib/sales/toolkit/*` (pure rules), `src/lib/sales-toolkit*.server.ts`. Add one nav group in `sales.tsx`.
- Collections code is touched only through a single server file that calls a SQL function. No toolkit file imports a `*-store.ts` or a collections component.

## 2. Hard limits that shape every idea

- **Sales never sees collections.** Salespeople see usage counts and invoices only (CLAUDE.md, sales portal). Benchmarks may use calls, contacts, talk time and seats. Recovery or PTP or payment figures are out unless you change that rule.
- **No borrower data is used for sales.** Prospects are lenders and agencies, not borrowers. Recordings and call content from a customer's tenant are used only inside that customer's own tenant, under its own login.
- **RLS:** no existing policy changes. New tables are server-only (RLS on, no `authenticated` grant), as the other `sales_*` tables are. Any SQL function is `SECURITY DEFINER`, `plpgsql`, `service_role` execute only, and passes `bun run check:sql`.
- **Calling hours and DNC:** nothing in the toolkit dials. Any demo or pilot that places calls goes through `prepareCall`.
- **No vendor name on company screens.** Proposal text and any company-facing output say "the calling service", never SkyCRM.
- **WhatsApp:** out of scope.
- **Voice demos with the Sarvam pilot are blocked**: Sarvam's terms forbid "on behalf of any third party" until they grant written permission. Not used in any idea below.

## 3. The ideas, ranked (build cost vs value for a small lending or collections-services company)

Cost: S = days, no migration. M = a migration or a new page family. L = needs policy, legal or a new product line.

| # | Idea | Cost | Value | Why SamvadX can do it and others can't |
|---|------|------|-------|----------------------------------------|
| 1 | **Capacity & pricing sizer** — enter portfolio size, contact rate and shift; get agents, lines and numbers needed, plus a plan price | S | High | Built on SamvadX's own pacing rules (`linesPerAgent`, 150/day number cap, 08:00–20:00 window, talk/wrap seconds). A competitor has to guess these. |
| 2 | **Bank-format fit check** — prospect sends its sample file's header row (no borrower rows); we score how well it maps onto our Allocation and Feedback File layouts and list what's missing | S–M | High | Feedback File (36-column Allocation layout) and the call-export column layouts already exist. Removes the "will it fit our bank's format?" objection. |
| 3 | **Compliance evidence pack for RFPs** — generated, dated document of platform controls: calling window and DNC enforcement, 120-day recording retention, audit trail, purge certificate sample, RLS tests | M | High | Health checks, the calling-hours CHECK constraint, recording retention job and the Data Purging certificate already exist. Banks ask for this in procurement. |
| 4 | **Synthetic demo tenant** — a fixed, fictional company on the Demo tenant with seeded accounts, calls, audits and Insights reports; sales can run the full product without real data | M | Medium-High | Uses the existing `sim` provider (no real calls) and the Insights PDF renderer. Nothing real is shown. |
| 5 | **Two-week audited pilot** — the prospect's own auditor runs the existing call-audit scorecard and AI tone on a sample of its calls; a before/after report is produced inside the prospect's tenant | M | High | Scorecard and AI tone exist (`call-audit.ts`). Proof on their own calls is stronger than any demo. Needs consent. |
| 6 | **Incumbent-agency audit (lender-side)** — a lender uploads recordings from its current agency and gets the same scorecard | L | High, uncertain | Unique, but it means processing a third party's recordings under a data agreement. Parked until you decide. |

Considered and dropped:
- **Recovery-rate benchmarks for sales.** Breaks the usage-only rule above.
- **Lead scoring from pipeline signals.** HubSpot and Apollo already do this well; no edge.

## 4. Reuse, data and RLS, per idea

**1. Capacity & pricing sizer (recommended first)**
- Reuse: `linesPerAgent()`, `pickCallerNumber` caps, calling window constants, `daily-run-rate.ts`, Calling Services Schedule text (`service-allocation.ts`).
- Pure rules in `src/lib/sales/toolkit/capacity-rules.ts`; tested in `scripts/sales-toolkit-capacity.test.ts`.
- Data: first version uses only the salesperson's inputs and documented constants. **No DB, no migration.** Later, optional company-wide medians from a `SECURITY DEFINER` aggregate function with a minimum-company threshold (needs a migration).
- RLS: none. Nothing is stored unless the salesperson saves it to a lead (then `sales_leads` activity, which already exists).

**2. Bank-format fit check**
- Reuse: `csv-parse`, mapping-template logic, `portfolio-feedback.ts` layout, `call-audit-reports.ts` export columns.
- Data: header row only, parsed in memory. Rows beyond the header are rejected and not stored.
- RLS: none if not stored. If stored on a lead: one server-only table `sales_format_checks` (RLS on, service role only).

**3. Compliance evidence pack**
- Reuse: `platform_health_checks` (counts only), calling-hours CHECK, recording retention (120 days), Data Purging certificate template, RLS fingerprint and smoke tests.
- Data: aggregate counts and fixed policy text. No company names, no borrower data.
- RLS: none. Output is generated on demand (PDF or Excel) and not stored in v1.
- Gate: every claim must be a fact the code enforces. Legal reviews the wording before it goes to a bank.

**4. Synthetic demo tenant**
- Reuse: Demo company, `sim` telephony provider, `insights-pdf` renderer, `report-layout`.
- Data: fully fictional names, numbers (test ranges) and call outcomes, seeded by a script in `scripts/debug/` run by hand. Never in a migration.
- RLS: none. The demo company is just a tenant. Test: a seed row must never carry a real borrower or a real phone.

**5. Two-week audited pilot**
- Reuse: `call-audit.ts` scorecard (`SCORECARD_VERSION`), AI tone (`call-audit.server.ts`), auditor role (already company-scoped).
- Data: recordings and call rows stay in the prospect's own tenant. The before/after report is produced by its own auditor. SamvadX sales sees only the headline numbers that the company chooses to share.
- RLS: no change. New server-only table `sales_pilots` (consent date, scope, dates, headline numbers). Sales never reads `call_audit_rows`.
- Gate: written pilot consent from the prospect, stored with the pilot.

**6. Incumbent-agency audit** — parked. Needs a data-processing agreement, a retention rule for third-party recordings and a decision on whether this is a product line at all.

## 5. Phase 2 proposal

Build **idea 1 (capacity & pricing sizer)** first.
- No migration, no production data, no change to any collections file.
- Pure rules + tests in `scripts/` following the existing pattern (`scripts/sales-rules.test.ts` style).
- Route `/sales/toolkit/sizer` (sales role, gated by `verifySalespersonOnly`), linked from `sales.tsx`.
- Verify in the preview with the sales login on the preview server; screenshots shared.

Idea 2 is the next candidate; it also needs no migration if the result is not stored.

## 6. Decisions I need from you

1. **Approve the ranking and idea 1 as the first build.** Or pick another.
2. **Benchmarks:** may the sizer later use company-wide medians of talk time, wrap time and contact rate (usage figures, no collections)? If yes, what minimum number of companies before a figure is shown (I suggest 3)?
3. **Bank-format check:** should a prospect's header row be stored on the lead (needs a server-only table), or only shown and discarded?
4. **Compliance pack:** may we state the controls in writing to banks (calling window, DNC, 120-day recording retention, audit trail)? Legal wording review first?
5. **Pilot (idea 5):** do you want it in the plan now? It needs a consent template and a decision on whether the prospect's auditor runs it.
6. **Incumbent audit (idea 6):** park it, or open a separate product decision?
7. **Demo tenant (idea 4):** OK to seed the Demo company with fictional data by hand, outside any migration?

## 7. What I will not do without asking

- Run any migration, or change any table, policy or function in the live project.
- Write to production data (including the Demo company).
- Push to `main` or merge anything.
- Use any real borrower, recording or payment data in a toolkit screen or test fixture.
