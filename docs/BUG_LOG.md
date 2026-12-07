# Bug log

Bugs worked on in the recent sessions, with the cause, the fix and the commit. Older production
incidents (dialler, RLS, Insights, telephony) are recorded in CLAUDE.md with their dates; this file
covers the work logged from the marketing and sales work onward.

Status: **Fixed** = in `main`. **Open** = still to do. **Note** = decision or follow-up, not a bug.

## Fixed

| Date | Area | Symptom | Cause | Fix | Commit |
|---|---|---|---|---|---|
| 2026-11-28 | Sales → Team | "Creating the first salesperson needs the setup key" when a superadmin added someone from Sales → Sales Team | The server asked for the setup key whenever no salesperson existed, even for a signed-in superadmin, and that dialog has no key box | A signed-in superadmin can always add a salesperson; the key is only needed on /sales-setup when nobody is signed in as a superadmin | 207fe0d |
| 2026-11-29 | Sales → Leads | Clicking a lead kept showing the list, not the lead | The Leads route never rendered its child route (lead detail) | The Leads route renders the lead page when a lead is open | 5e63ee4 |
| 2026-11-29 | Sales → Admin users | Type check failed: `Record<Role, …>` missing "sales" | New role added without its label in the admin user table | Added the sales entry | 88d5f27 |
| 2026-12-07 | Activity History | Page lagged badly on open | Every call (6,000+ for the busiest agent) was drawn at once, and every call without a recording (63k of 72k rows) was checked with the server on each open | 100 rows per page with Show more; recording checks limited to the last 30 days, 200 per run, retried after 10 minutes | 3dd4b4a (merged e65f915) |
| 2026-11-26 | Messages / all screens | WhatsApp shown everywhere, though it was never integrated | Leftover UI and channel code | Removed from every screen and from the message store (the database still accepts the value; one old failed row) | 7356eec |
| 2026-11-27 | Monthly marketing mock-ups | Charts drew black; bar heights were zero | Colour variables were not defined where the chart read them; percentage heights in a flex column do not resolve | Used the raw tokens (`var(--primary)`); height set with `h-full justify-end` | not committed (marketing-screenshots) |
| 2026-11-27 | Screenshot set | Parallel headless Chrome renders collided | Shared browser profile | Render sequentially | not committed |
| 2026-11-27 | Spreadsheet mock-ups | Empty rows and a stretched Summary sheet | Fixed widths and heights | `width: max-content`; height fitted to the rows | not committed |
| 2026-11-20 | Agreement text | Wrong registered office (Vasai) | Address taken from the wrong source | Registered office set to Ghatkopar; test added | 7d36fe2, b807fdb (merged b8b0545) |
| 2026-11-20 | Agreement text | Short names ("Samvadx") and "Service Provider" appeared in the agreement | Template used short names | Replaced with the legal name everywhere, including the live agreement; tests added | 7d36fe2 |
| 2026-11-30 | Screenshot menus | Mock-ups showed a manager/admin menu that no longer matches the app | The menu list in the script was out of date | Manager and admin menus copied from the current sidebar | not committed |

## Open

| Area | Item | Notes |
|---|---|---|
| Sales | Outbound sales email not configured | `SALES_EMAIL_FROM`, `SALES_BULK_EMAIL_FROM` and the sales@samvadx.com mailbox are not set up (Railway / Hostinger) |
| Sales | Website form change needs upload | samvadx.com's `index.html` must be uploaded to Hostinger to send demo requests to SamvadX |
| Brochure / CLAUDE.md | "All Feedback" sheet | The Feedback File has four sheets (Feedback by Loan, Date-wise Feedback, CC Report, Summary). CLAUDE.md still lists "All Feedback" in two places. |
| Teams | No lock on the Teams page | The "fixed once created" rule is enforced in the database only. Add a lock to the Admin Teams screen if it should be visible. |
| Compliance | Calling window | Platform allows calls until 20:00; RBI directions (effective 1 Jan 2027) allow 08:00–19:00. Decision needed. |
| Compliance | Recording retention | SamvadX keeps recordings 120 days; RBI directions require six months. Decision needed. |
| Compliance | 1600-series numbers | TRAI deadlines for service/transactional calls (Feb/Mar 2026) have passed. Unclear whether recovery calls are covered. Check the TRAI text. |
| Performance | Call and payment reads | Each read of `call_logs` / `payments` takes ~300 ms because policies call `auth_client_debtor_ids()`. Rewrite pending (see CLAUDE.md, "A slow database must never sign anyone out"). |
| Type check | `outcome-report.tsx` | `string \| null` passed where `string` expected (seen during phase 2; not re-checked since). |
| Brochure | Lookup by Loan ID screenshot | Reused from the earlier set; it shows an older menu. |

## Notes (decisions, not bugs)

- WhatsApp is out of scope (CLAUDE.md, 2026-09-05 decision). The signed master agreement still names WhatsApp under Messaging Services.
- The sales portal is internal to SamvadX's own team; it is not for client brochures.
- Pushing to `main` restarts the single server. Push outside calling hours (08:00–20:00 IST) unless the fix is urgent.
