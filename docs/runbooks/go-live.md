# Go-live runbook (public launch gate)

Purpose: the launch gate: every check, who does it, evidence.

**Issue:** #142 · **Epic:** #25 Launch · **Last reviewed:** 2026-12-24

Launch is a paid, invite-only beta on 2027-01-26, on Stripe ([DECISIONS.md](../DECISIONS.md)). It happens only when every gate is **pass** with an evidence link, except gates marked **after launch**. Current state, order of work and open decisions: [LAUNCH.md](../LAUNCH.md).

## Hosting

| Part                 | Where                                                                                                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app and API      | Vercel, region `dub1` ([setup](supabase-vercel.md))                                                                                                               |
| Database and storage | Supabase, `eu-west-1` (Ireland)                                                                                                                                   |
| Background worker    | AWS Lightsail, Ireland, **not set up** ([#1037](https://github.com/xb3sox/baynun/issues/1037), D9)                                                                |
| Test environment     | Site, database and files ready ([address](supabase-vercel.md#test-environment)); worker has no server yet ([#1040](https://github.com/xb3sox/baynun/issues/1040)) |
| Saudi host           | Not used. See [Later: Saudi host](#later-saudi-host)                                                                                                              |

- Gates marked **(worker host)** cannot pass until that exists.
- The test environment has its own Supabase project and holds no production value or customer data.
- The `Load test / staging (G11)` and `Security / ZAP staging scan` workflows keep their names; point `STAGING_URL` at the test environment.

**Owner** = the product owner (accounts, dashboards, keys, DNS). **Agent** = a coding agent with the repo, `gh` and CI; it never sees a secret value. Status: **open** (not done), **blocked** (needs something named in the row), **pass** (evidence linked; the owner of the gate sets it), **after launch**.

## Gate table

| #   | Gate                              | Owner | Command or screen                                                                                                                                             | Expected result                                                                                                                                     | Status                              | Evidence                                            |
| --- | --------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------- |
| G1  | Host, region, plan, domain        | Owner | [G1](#g1-host-region-plan-domain): Vercel and Supabase settings; `curl -sSI https://<domain>/api/health`                                                      | `dub1` and `eu-west-1`; HTTP 200 on the domain; #135 closed; counsel's answer on Ireland (#1044)                                                    | open                                |                                                     |
| G2  | Release path and test environment | Owner | `gh run list --workflow release-vercel.yml --limit 3`; `npx vercel env ls --environment preview` (CLI 64.6 or later)                                          | A run whose `🚀 Release` job ran (not skipped) and passed; no production value in Preview; the test environment answers `/api/ready`                | open (site ready; release not run)  |                                                     |
| G3  | Production-config guard           | Owner | Vercel → the deployment → Logs, and the worker log: search `Invalid production configuration`; `curl /api/ready`                                              | No match on web or worker; `/api/ready` 200; the worker logs `Starting Baynun background ingestion worker` (worker host)                            | open                                |                                                     |
| G4  | Migrations applied                | Agent | Log of the release run, or `pnpm -F @workspace/db db:status` ([recipe](#migrations))                                                                          | `(none)` under `Pending migrations:`; `pgvector: <version> (minimum 0.8.0)`                                                                         | open                                |                                                     |
| G5  | Database backup and timed restore | Owner | [G5](#g5-postgres-backup--timed-restore-drill): Supabase → Database → Backups; `restore:check`                                                                | Paid plan with PITR (RPO < 1 h); restore into a new project within 30 min; `restore:check passed`; counts match the source                          | open                                |                                                     |
| G6  | File backup and restore           | Owner | [Storage copy and restore](#s3-bucket-backup-and-restore)                                                                                                     | A scheduled copy runs; one deleted test file comes back with the same SHA-256 and its knowledge source opens                                        | open                                |                                                     |
| G7  | `SECRETS_ENCRYPTION_KEY` escrowed | Owner | [G7](#g7-secrets_encryption_key-escrowed)                                                                                                                     | A copy outside Vercel and the worker host; the G5 drill verifies the audit chain with it                                                            | open                                |                                                     |
| G8  | Error tracking (PostHog)          | Owner | PostHog → Error tracking ([recipe](#error-tracking))                                                                                                          | A browser, a server and a worker test error appear; an alert reaches a person                                                                       | open                                |                                                     |
| G9  | Outside monitor: web and widget   | Owner | Uptime service on `/api/health`, `/api/ready`, `/widget.js` ([recipe](#uptime-alerts))                                                                        | Alert after 2 failures; one deliberate failure reached a phone                                                                                      | blocked (account, #1038)            |                                                     |
| G10 | Worker running                    | Owner | Worker host screen; [job checks](#worker)                                                                                                                     | One instance that restarts by itself; an uploaded file becomes ready; a forced error raises an alert                                                | blocked (worker not set up)         |                                                     |
| G11 | Load test at target               | Agent | `gh workflow run load-test-staging.yml` ([recipe](#load-test))                                                                                                | Vercel's written authorisation first (Owner); `Merge and verdict` passes                                                                            | blocked (Vercel's answer)           |                                                     |
| G12 | Security pass                     | Agent | `pnpm audit:deps`; [register](../audit/07-security-register.md) ([process](#security-findings-process))                                                       | 0 open P0/P1; audit green on the release commit                                                                                                     | open                                |                                                     |
| G13 | Accessibility pass                | Agent | CI E2E run and the [manual list](#accessibility-pass); screen reader: Owner (#1048)                                                                           | ar and en done; no open `accessibility` issue titled `[P0]` or `[P1]`                                                                               | open                                |                                                     |
| G14 | Stripe live keys and prices       | Owner | Stripe Dashboard (Brngt LLC); Vercel → Settings → Environment Variables ([prices](#stripe-prices-to-create-902))                                              | Live keys and webhook secret set for Production only; prices and coupons exist; tax confirmed (#1042)                                               | open                                |                                                     |
| G15 | Stripe test-mode run              | Owner | Stripe test mode against the test environment ([G15](#g15-stripe-test-mode-run))                                                                              | One test payment activates the plan; one refund shows in billing status                                                                             | open (prices, webhook)              |                                                     |
| G16 | ZATCA seller profile              | Owner | `/admin` (`docs/OPERATIONS.md` section 3)                                                                                                                     | Invoicing on; one invoice checked by an accountant (#73)                                                                                            | after launch                        |                                                     |
| G17 | Legal pages approved              | Owner | Open the beta agreement page in AR and EN, then `/ar/legal/privacy-policy`, `/en/legal/privacy-policy` and the other draft legal pages, which must answer 404 | #118 and #910 closed: the approved beta agreement shows in AR and EN, and the draft pages are hidden. Counsel-signed texts follow in #950           | built; check on the live site       | [#1185](https://github.com/xb3sox/baynun/pull/1185) |
| G18 | Live AI model and embeddings      | Owner | `curl -sSD - -o /dev/null -H "Origin: https://<allowed-domain>" https://<domain>/api/widget/<agentId>/config`                                                 | HTTP 200 with no `X-Ai-Offline` header; #136 closed                                                                                                 | open                                |                                                     |
| G19 | WhatsApp production acceptance    | Owner | Real number (#140, #68)                                                                                                                                       | **After launch.** Not a launch gate                                                                                                                 | after launch                        |                                                     |
| G20 | Launch journey green              | Agent | `gh run list --workflow e2e-web.yml --commit <sha>`; one manual run on the test environment                                                                   | Green on the release commit; manual run passes                                                                                                      | open (repeat on the release commit) |                                                     |
| G21 | Rollback rehearsed                | Owner | `npx vercel rollback <address>` ([plan](#rollback-plan))                                                                                                      | The previous release is live, checks pass, time recorded                                                                                            | open                                |                                                     |
| G22 | Stripe live webhook verified      | Owner | Stripe → Developers → Webhooks: `https://<domain>/api/billing/webhook/stripe`                                                                                 | One real low-value payment delivered with 2xx, then refunded (#1043)                                                                                | open                                |                                                     |
| G23 | Public status page                | Owner | The status page URL ([recipe](#status-page-and-on-call))                                                                                                      | Own domain, linked from the footer and help center (#353); one test incident posted and resolved                                                    | open                                |                                                     |
| G24 | On-call and support contact       | Owner | Uptime service → alert contacts ([recipe](#status-page-and-on-call))                                                                                          | The owner gets G8, G9, G29 alerts on the phone (no backup person yet: owner decision, 2026-12-29); support answers within 4 h in KSA business hours | blocked (account, #1038)            |                                                     |
| G25 | Email deliverability              | Agent | `dig +short TXT ...` ([G25](#g25-email-deliverability))                                                                                                       | SPF, DKIM, DMARC with `rua=`; AR and EN templates score 9/10 or more                                                                                | open                                |                                                     |
| G26 | Incident response runbook         | Agent | [`incident-response.md`](incident-response.md)                                                                                                                | Severity levels, AR/EN messages, breach notice, postmortem template; on-call people named in the private on-call doc; counsel's wording in (#118)   | open                                | [#711](https://github.com/xb3sox/baynun/pull/711)   |
| G27 | Pentest or security scan          | Owner | Vendor report, or `gh workflow run security-scan-staging.yml` ([recipe](#staging-security-scan-zap))                                                          | Vercel's written answer first (see [load test](#load-test)); report saved privately; 0 open High or Critical (#1046)                                | blocked (Vercel's answer)           |                                                     |
| G28 | Supabase Data API off             | Owner | Supabase → Integrations → Data API → Overview ([test](#data-api-off))                                                                                         | **Enable Data API** is off in every project Baynun uses; the public-key request returns no table data                                               | open (#1100)                        |                                                     |
| G29 | Outside monitor: worker           | Owner | Uptime service on `https://<domain>/api/worker-health` ([recipe](#uptime-alerts))                                                                             | 200 `{"status":"ok"}`; with the worker stopped about 7 min, a "worker" alert reaches a phone                                                        | blocked (worker not set up)         |                                                     |
| G30 | Sign-up is invite-only            | Owner | [G30](#g30-sign-up-is-invite-only): account check, then try an uninvited address at `/ar/auth/register`                                                       | No account is created and the waitlist shows; an invited address can sign up                                                                        | open                                |                                                     |
| G31 | Agreement promises hold           | Owner | Go through [G31](#g31-agreement-promises-hold) before the first real customer accepts                                                                         | Every line there is true (#118)                                                                                                                     | open                                |                                                     |

## Gate details

Only gates that need more than the table.

### G18 Live AI model

The `X-Ai-Offline` header shows only when chat **and** embeddings are both offline. So also check in Vercel and on the worker host that neither `AI_CHAT_PROVIDER` nor `AI_EMBEDDING_PROVIDER` is `offline`.

### G1 Host, region, plan, domain

- Vercel → project → Settings → Functions → Function Region: `dub1`.
- Supabase → project → Settings → General: region `eu-west-1` (screen not verified).
- Supabase plan: see [backups by plan](../BACKUP_AND_RESTORE.md#2-backups-by-plan).
- Cost and approval: [LAUNCH.md](../LAUNCH.md#7-decisions-for-the-owner) (D5).

### G5 Postgres backup + timed restore drill

1. Upgrade and turn on PITR ([supabase-vercel.md](supabase-vercel.md#7-free-plan-limits)).
2. Run the [restore drill](#postgres-backup-and-restore-drill) and time it.
3. Compare the row and constraint counts with the source: `restore:check` prints them but passes even when rows are missing ([how](../BACKUP_AND_RESTORE.md)).
4. Evidence: the backup screen, start and end times, data loss in minutes, the `restore:check` output, both sets of counts, the drill project deleted (#1041).

### G7 `SECRETS_ENCRYPTION_KEY` escrowed

1. When you create the key, save it in a password manager or offline, before you paste it into Vercel and the worker host. A [Secret value in Vercel](https://vercel.com/docs/environment-variables/sensitive-environment-variables) cannot be read back.
2. In the G5 drill, use the escrowed copy, not the live one. The audit chain check proves it is the right key.
3. Evidence: where it is kept (never the value), the date, the drill result.

### G15 Stripe test-mode run

- **Owner:** set Stripe test keys in the test environment only; register its webhook; make one payment and one refund.
- **Evidence:** the audit rows (`source` = `webhook` or `reconcile`) and the billing status.

### G25 Email deliverability

- **Owner:** publish the records and add a `rua=mailto:` address ([email-dns.md](email-dns.md#dmarc-rollout)).
- **Agent:** `dig +short TXT send.<domain>` (SPF), `dig +short TXT _dmarc.<domain>`, `dig +short TXT <selector>._domainkey.<domain>`; then one Arabic and one English template from the test environment to a mail tester ([email-dns.md](email-dns.md)).
- **DNS, 2026-12-23:** published for Resend on `baynun.com`: DKIM at `resend._domainkey`, SPF on `send` (through its CNAME), DMARC `v=DMARC1; p=none;`.

### Data API off

Baynun connects to Postgres directly and does not use this API. Screen and setup: [supabase-vercel.md](supabase-vercel.md#0-turn-off-the-data-api-first). Do it for production, the test environment and every drill project (#1100).

```bash
# publishable key: Supabase -> Settings -> API Keys
curl -sS -i "https://<ref>.supabase.co/rest/v1/organization?select=id&limit=1" \
  -H "apikey: <publishable key>"
```

Fail: HTTP 200, even with `[]`. Pass: the request reaches your project and is refused because the API is off (the exact response is not verified). A wrong `<ref>` or key also errors and proves nothing: copy both from the dashboard, and check the toggle too. Evidence: the screen and the response, without the key.

### Accessibility evidence so far

- **Keyboard, 2026-12-23:** passed in Chrome, Firefox and WebKit at 375 and 1440 px ([run 51297717267](https://github.com/xb3sox/baynun/actions/runs/51297717267)): public and dashboard routes in ar and en; sign-in, sign-up and inbox reply; widget chat in en on a stubbed API.
- **Automated, 2026-12-24:** axe and the Tab walk passed on every route in `apps/web/e2e/routes.ts`, ar and en, at 249cbde2 ([run 51464203816](https://github.com/xb3sox/baynun/actions/runs/51464203816)).
- **Left:** repeat on the release commit; the not-found page, flagged-off competitor pages and other blog and docs articles (**Agent**); screen reader (**Owner**, #1048).

### Stripe setup

Production and test mode need the same prices, coupons and webhook settings.

#### Stripe prices to create (#902)

Checkout finds each price by its `lookup_key`, which is the catalog variant id (`packages/billing/shared/src/config/index.ts`). Create one recurring price per row in test mode and live mode, under the plan's product, with that lookup key. Annual = 10 x monthly. USD prices get no tax (Brngt LLC is not VAT-registered); SAR prices are before 15% VAT.

**SAR VAT is not settled (#1042).** The Billing page shows SAR totals with VAT (SAR 171.35 for Starter), but the app does not ask Stripe to add it, so a price of 149.00 SAR charges 149.00. Checkout from that page refuses when the two totals differ, and tells the store to contact us or choose USD (#1033): SAR checkout stays refused until the owner decides how VAT is charged in Stripe. A refused store does not use up a founding seat. USD is not affected.

| Lookup key          | Amount     | Interval |
| ------------------- | ---------- | -------- |
| `starter-month-usd` | 39.00 USD  | month    |
| `starter-year-usd`  | 390.00 USD | year     |
| `growth-month-usd`  | 119.00 USD | month    |
| `growth-year-usd`   | 1,190 USD  | year     |
| `starter-month-sar` | 149.00 SAR | month    |
| `starter-year-sar`  | 1,490 SAR  | year     |
| `growth-month-sar`  | 449.00 SAR | month    |
| `growth-year-sar`   | 4,490 SAR  | year     |

Free (`free-month-sar`, `free-month-usd`) needs no Stripe price. Visitors see USD outside Saudi Arabia and SAR inside, by the trusted proxy's country header (`TRUSTED_PROXY_PROVIDER`); with no trusted header they see SAR, and either can switch by hand. Tests and CI never call Stripe.

#### Stripe coupons to create (Founding-50, #942)

Checkout applies the Founding-50 offer by coupon id, one per paid plan; without it, an eligible store's checkout fails. Create both in test mode and live mode (Products → Coupons, or `stripe coupons create`):

| ID (exact; set by hand) | Applies to (products) |
| ----------------------- | --------------------- |
| `founding-50-starter`   | Starter product only  |
| `founding-50-growth`    | Growth product only   |

Both: percentage discount `50` % off; duration multiple months (`repeating`), `24`; no redemption limits (the app caps seats at 50). The product restriction keeps the seat locked to its plan: after a plan change in the portal, the coupon no longer discounts the new plan.

No promotion code is needed: the app attaches the coupon only to checkouts of stores holding a Founding-50 seat (`FOUNDING_OFFER` in `packages/billing/shared/src/config/index.ts`). Keep its terms equal to `FOUNDING_OFFER`.

The Stripe webhook endpoint (`/api/billing/webhook/stripe`) must send, besides the subscription and `checkout.session.completed` events: `checkout.session.async_payment_succeeded` (delayed payments start the seat), `invoice.paid`, and `refund.created`, `refund.updated` and `refund.failed` (refunds show in billing status, #980). On a paid founding invoice whose period ends after the seat's 24 months (a monthly → yearly switch late in the window, or a yearly renewal crossing it), the app bills back the discount on the time past month 24 on a new invoice and removes the coupon, so no time after month 24 stays discounted.

Also set, in test and live mode (#980):

- **Webhook API version:** create the endpoint with version `2026-07-29.dahlia`, the one the installed `stripe` package uses (`node_modules/stripe/cjs/apiVersion.js`). Events in an older version have another shape. Change it together with the package.
- **Customer portal:** turn on subscription cancellation. A refunded customer cancels there before choosing a plan again or deleting the workspace.

## Recipes

Commands that need a live host are **not executed** yet, including `aws s3 sync` and `restore:check` against Supabase Storage (not verified). Record the real output as the evidence.

### Migrations

The release workflow applies them ([release and roll back](supabase-vercel.md#8-release-and-roll-back)). By hand, with the Supabase **session pooler** URL in the environment:

```bash
pnpm -F @workspace/db db:check
pnpm -F @workspace/db db:migrate
pnpm -F @workspace/db db:status   # "(none)" under "Pending migrations:", then "pgvector: <version> (minimum 0.8.0)"
```

- `db:status` exits 0 with migrations pending: read its output. It exits 1 when `vector` is missing or older than 0.8.0.
- Migrations are forward-only, and each one must also work with the release before it.

### G30 Sign-up is invite-only

A new database has no admin to send invitations: create the [first admin](#first-admin) first.

Once, before production sign-up opens (#1030). Accounts with a password and an unconfirmed email from before password sign-up needed the invitation link should not stay. Production is expected to have none. In the Supabase SQL editor:

```sql
select u.id, u.created_at
from "user" u
where not u.email_verified
  and exists (
    select 1 from account a
    where a.user_id = u.id and a.provider_id = 'credential'
  )
order by u.created_at;
```

- **No rows:** record the result as the evidence.
- **Rows:** show the list to the owner. Remove an account only with the owner's approval, after a backup, by its id: `delete from "user" where id = '<id>' and not email_verified;`. Then run the check again.

### G31 Agreement promises hold

The beta agreement (`/legal/beta-agreement`) promises these, so each must be true before a real customer accepts it:

- The worker runs on AWS in Ireland (#1037).
- PostHog uses its EU address; the code defaults to the US one.
- Resend is the live email sender.
- No other AI provider and no tracing export is on.
- Every backup copy has an expiry date.
- One person owns the 30 days' notices and the refunds.
- Stripe shows the full amount with any tax (#1042).
- Counsel has answered on Saudi data in Ireland and the US (#1044).

### First admin

Once, on a new production database (#1139). Sign-up needs an invitation, invitations come from an admin, and a new database has no admin. Owner only. Needs working email. Use your own work address, in lowercase, in every step.

1. Invite yourself, in the Supabase SQL editor:

   ```sql
   insert into waitlist_entry
     (id, email, store_url, platform, locale, consented_at, confirmed_at, invited_at)
   values
     (gen_random_uuid()::text, '<you@example.com>', 'https://<domain>', 'other', 'ar', now(), now(), now());
   ```

2. Ask for a sign-in link. The form for it is off by default, but the server accepts the request:

   ```bash
   curl -X POST https://<domain>/api/auth/sign-in/magic-link \
     -H "content-type: application/json" -H "origin: https://<domain>" \
     -d '{"email":"<you@example.com>","callbackURL":"/dashboard"}'
   ```

3. Open the link in the email within 5 minutes. It creates your account, with the email confirmed. If it shows an error, a mail scanner may have opened it first: go on to step 4. One row there means the account exists; no row means repeat step 2.
4. Make that account an admin. It must answer with one row:

   ```sql
   update "user" set role = 'admin'
   where email = '<you@example.com>' and email_verified
   returning email, role;
   ```

5. Sign out if you are signed in: the old session can lack the role for up to 5 minutes. On the sign-in page choose **Forgot password**, set a password from the email, and sign in.
6. Open `/admin`, then turn on two-factor sign-in under **Settings → Security**.
7. Remove your invitation, so it cannot be used again: `delete from waitlist_entry where email = '<you@example.com>';`

**Check:** run step 2 with an address nobody invited, adding `"errorCallbackURL":"/auth/error"` to the JSON, and open the link. The address bar shows `SIGNUP_INVITE_REQUIRED` (`INVALID_TOKEN` means a scanner opened it first), and `select email, role from "user";` lists only you.

From here, invite stores in **Admin → Waitlist**. Make another admin the same way as in step 4, after that person has an account.

Run on 2026-12-25 on an empty local database, with invite-only on and a local mail catcher. Not run: Supabase, Vercel, step 6's two-factor part, and the check with `errorCallbackURL` (it was run without it).

### Postgres backup and restore drill

Commands: [BACKUP_AND_RESTORE.md](../BACKUP_AND_RESTORE.md#4-restoration). Targets: RPO under 1 h, RTO under 30 min.

1. Start the clock. In Supabase → Database → Backups → **Restore to a New Project**, pick a point about 15 minutes ago. Never restore over production.
2. In the new project: turn off the [Data API](#data-api-off), set the [role timeouts](supabase-vercel.md#2-set-the-timeouts-on-the-database-role).
3. Restore the files copy into a private bucket in the new project ([files](#s3-bucket-backup-and-restore)). Database backups and new-project restores do not carry files.
4. Run `restore:check` against the new project and that bucket.
5. Start the app against the copy, under the [isolation rules](../BACKUP_AND_RESTORE.md#5-check-the-restored-copy). Open one conversation and one uploaded file; verify the audit chain.
6. Stop the clock, record the times, delete the drill project and the drill files.

### S3 bucket backup and restore

Supabase database backups hold no files, and its S3 API has no versioning. So the backup is a **scheduled copy you run** ([commands](../BACKUP_AND_RESTORE.md#32-files-storage-bucket)).

1. Drill on the test environment's bucket (or a drill bucket), never the production bucket.
2. Upload a test knowledge file; run the copy; note its SHA-256 in the copy.
3. Delete the knowledge source only after the copy holds the file.
4. Copy the file back, compare the SHA-256, and check the object exists again.
5. For the whole bucket, restore files as they were at the database's recovery point, then run `restore:check`: it lists every missing key.

### Error tracking

- PostHog is the only wired provider (`packages/monitoring/web/src/providers/index.ts`); Sentry is not wired (#142 names Sentry: **Owner** to confirm PostHog).
- It is **off** when `NEXT_PUBLIC_POSTHOG_KEY` is unset, and the production guard does not check it. Set the key and `NEXT_PUBLIC_POSTHOG_HOST` in Vercel (Production) **and** on the worker host. They are build-time values on the web: deploy again after setting them.
- What is sent: [privacy](../PRIVACY_AND_DATA_LIFECYCLE.md#21-product-analytics-and-error-reports).

Test on the test environment:

1. **Browser:** accept analytics cookies, then run `setTimeout(() => { throw new RangeError("go-live G8 test") })` in the console.
2. **Server:** pause the test Supabase project (dashboard; not verified for paid projects), call `GET /api/widget/<agentId>/config`, resume it.
3. **Worker:** the same pause makes the worker log an error; it arrives tagged `service: worker`.
4. **Alert:** a PostHog alert on new errors reaches a person.
5. **Outages:** a second PostHog alert on the count of `$exception` events where `outage` is set, split by `outage`, reaches a person. One refused address, bad picture or over-long prompt also counts (`statusCode` 400 to 499), so alert on several in a short time, not on one.

### Uptime alerts

Use an uptime service outside Vercel, Supabase and the worker host ([#1038](https://github.com/xb3sox/baynun/issues/1038)). It must be free and allow business use; Better Stack's free plan is for personal use only (checked 2026-12-26). Check every 1 minute if the plan allows; alert after 2 failures, to a phone and an email.

| URL                  | Healthy               | Alert name |
| -------------------- | --------------------- | ---------- |
| `/api/health`        | 200 `{"status":"ok"}` | web        |
| `/api/ready`         | 200 `{"status":"ok"}` | database   |
| `/widget.js`         | 200                   | widget     |
| `/api/worker-health` | 200 `{"status":"ok"}` | worker     |

- `/api/health` does not touch the database. `/api/ready` answers 503 when the database fails or takes over 3 s.
- `/api/worker-health` answers 503 when no worker beat for 5 minutes, or ever, or the database fails. The web app serves it, so it keeps answering when the worker host is down. What a beat proves: [Worker](#worker).
- Do not monitor `/api/status`: it needs a signed-in admin.
- Test each alert: point a temporary check at a wrong address and record the time to the alert. For the worker also stop the test worker for about 7 minutes (worker host).

### Worker

The worker (`apps/worker`, image `apps/worker/Dockerfile`) runs background jobs and has no HTTP port. Host options: [supabase-vercel.md](supabase-vercel.md#6-where-the-worker-runs). The host is AWS Lightsail in Ireland; nothing on it is tested yet.

- **Settings:** `DATABASE_URL_UNPOOLED` = session pooler, plus the same production config as the web app.
- **Stop grace:** 45 s (it drains for up to 30 s). If the host gives less, set `WORKER_DRAIN_MS` below it.
- **Restart:** the host must restart it by itself. Turn on the host's restart or unhealthy alert (the Dockerfile `HEALTHCHECK` fails when the heartbeat file is over 60 s old).
- **Stored heartbeat (#1036):** every minute, read by `/api/worker-health`. It stops when the worker is down, cannot reach the database, or has a stuck loop (one pass running over 15 min, 45 min for long loops: `MAX_PASS_MS` in `apps/worker/src/heartbeat.ts`). So a stop shows after 5 min, a stuck loop after 20 or 50 min. It does not prove jobs succeed. With several workers, one healthy worker keeps it green.
- **Log alerts:** `Baynun worker loop crashed`, `Worker loop stuck; heartbeat withheld`, `Billing reconciliation failed`, `Billing reconciliation unavailable`, `WhatsApp outbox sweep failed`, `Unhandled promise rejection in worker`.
- **Prove the jobs:** upload a knowledge file and see it become ready; send a staff reply in an email conversation and see it arrive (#1024). WhatsApp: after launch.

### Load test

**Proposed target (an assumption to confirm, not a measured need).** No launch-scale figure exists in the repo. Assumed first-launch scale: 50 active workspaces, 2 concurrent visitor conversations each at peak (100 conversations), one visitor turn per 30 s (~3.5 chat turns/s), and about 10 lightweight requests (widget config, message history, dashboard reads) per turn. That gives ~35 RPS; with ~1.5x headroom the proposal is **50 RPS sustained for 10 min, of which 5 RPS are chat turns**. Latency targets come from `docs/QUALITY_GATES.md` (time to first token p95 < 800 ms, total turn p95 < 3.5 s); non-chat p95 < 500 ms and 5xx < 0.1 % are proposed here.

Before running:

- **Vercel authorisation (Owner):** Vercel's [fair use rules](https://vercel.com/docs/limits/fair-use-guidelines) forbid load testing without authorisation and list penetration testing as never fair use. Ask Vercel in writing before G11 and G27.
- **Vercel settings:** `TRUSTED_PROXY_PROVIDER=vercel`. The test address must be reachable without Vercel's login wall (#1040).
- The decided chat limit is tracked in #1047; the script's thresholds below are what it gates today.

- **Rate limits will dominate a naive test.** Every API route except `/api/health` shares a global limit of 300 requests/min per client IP (`GLOBAL_IP_LIMIT_PER_MINUTE`). The widget chat adds, per workspace, 120/min per IP and 20/min per session by default (`packages/api/src/modules/abuse/service.ts`), plus a per-workspace limit that defaults from the plan. A new conversation's session key is the client IP, so fresh chats from one IP share one 20/min bucket whatever `visitorId` they send. `IP_RATE_LIMIT_MULTIPLIER` has no effect off localhost (and the production guard rejects any value other than `1`).
- **So:** generate load from enough correctly attributed source IPs (at 45 RPS through the global limit that is at least 9 IPs; plan for 15+), for example a distributed load-test service or several runners, with `TRUSTED_PROXY_PROVIDER` set so the app sees the real client IPs. Raise the per-IP, per-session and per-workspace limits for the one test workspace through `PATCH /api/organizations/<workspaceId>/abuse-controls` (body fields `ipRequestsPerMinute`, `sessionRequestsPerMinute`, `workspaceRequestsPerMinute`; audited), and reset them afterwards.
- **Model mode:** run the full 10 min with `AI_CHAT_PROVIDER=offline` and `AI_EMBEDDING_PROVIDER=offline` to measure the platform itself without model cost, then a short run with the real provider to measure first streamed text. Never load-test a production workspace, or a live model key without a spend cap.
- **Test agent:** a published test agent whose pre-chat form has no required fields (or pass the answers with `--prechat '<json>'`), with the load generator's origin in its allowed domains: every widget request sends that `Origin` header. Give it an indexed knowledge source that answers the `--message` questions: a question with no matching chunk is refused before the model is called (`X-Refusal`), which measures nothing, so the script fails the gate when over half the turns are refusals.
- **Message quota:** every turn counts against the test workspace's monthly message allowance (100 on the free plan, `packages/billing/shared/src/config/entitlements.ts`, plus any message credits). A 10 min run at 5 turns/s is 3,000 turns, and each re-run adds more. Past the allowance a turn still answers 200, with a static notice and `X-Quota-Exceeded`, and never reaches the model; the same goes for out-of-hours (`X-Out-Of-Hours`) and hand-off (`X-Escalated`) replies. The script counts those as "without model" and fails the gate, so put the workspace on a plan or give it credits that cover every run, keep its business hours open for the run, give it no Chatwoot hand-off, and let no staff take over the test conversations.
- **pgvector 0.8.0 or later** on the test database: retrieval sets `hnsw.iterative_scan` (`packages/api/src/modules/knowledge/vector-store.ts`), which older pgvector rejects, so every knowledge-backed turn fails with a 500 (#463). Check with `SELECT extversion FROM pg_extension WHERE extname = 'vector';`.

Each virtual user is one visitor conversation:

1. First turn: `POST /api/widget/<agentId>/chat/stream` with body `{"messages":[{"role":"user","content":"..."}],"visitorId":"<unique per virtual user>"}`. Keep the `X-Conversation-Id` and `X-Visitor-Token` response headers.
2. Later turns: the same route with `"conversationId":"<id>"` in the body and the `X-Visitor-Token` header.
3. Between turns: `GET /api/widget/<agentId>/config` and `GET /api/widget/<agentId>/conversations/<conversationId>/messages` (with `X-Visitor-Token`).

Target mix per second: 5 chat turns, 30 config reads, 10 message-history reads, 5 `GET /api/health`.

**Tool:** `pnpm load-test` (`tooling/scripts/src/load-test.mjs`; Node's own `fetch`, no load-test package is a repo dependency). It runs the flow above at that mix on an open-loop schedule (a slow server cannot slow the generator down and hide its own latency), times the first streamed text chunk of each chat turn, and prints the G11 verdict. Exit code 0 = gate passed, 1 = failed, 2 = bad flags. Run it on each runner with that runner's share of the rate, then merge the reports:

```bash
# On each runner (its own source IP); --rps is this runner's share of the 50.
pnpm load-test --base-url https://<test-host> --confirm-host <test-host> \
  --agent-id <agentId> --origin https://<allowed-domain> \
  --rps 5 --duration 600 --model offline --out runner-1.json

# Then, in one place: sums targets and counts, recomputes percentiles from all samples.
pnpm load-test merge runner-*.json --out g11-offline.json
```

- `--confirm-host` must repeat the host of any non-local `--base-url`, so a typo cannot point the load at another host. Never point it at production.
- Each virtual user is a visitor conversation of `--turns` turns (default 5), with `--turn-gap` seconds (default 30) between the end of one turn and the next. Keep the gap: a conversation's later turns share one 20/min session bucket. `--message` (repeatable) sets the questions; the defaults are generic English and Arabic support questions, so pass ones the test agent's knowledge answers.
- The real-model run: `--model real --duration 60` (or longer) at the same mix. Only that run gates chat first text p95 < 800 ms and complete turn p95 < 3.5 s, computed over answered turns only (refused turns and broken streams are counted but never timed); the offline run gates everything else and needs the full 600 s.
- Start every runner together with the same `--duration`: `merge` fails unless all of them were running for at least 90 % of the run (within 60 s of each other for 600 s, 6 s for 60 s) against the same `--base-url`, `--agent-id` and `--origin`, with each runner's report listed once. The merged report keeps each runner's window (`runs`) and all samples.
- The verdict fails on: any route below 98 % of its target in **2xx** RPS, 429 share ≥ 1 %, errors (5xx, other 4xx, timeouts, broken streams) ≥ 0.1 %, non-chat p95 ≥ 500 ms, any chat turn answered without the model (quota, out of hours, hand-off), refusals on over half the turns, requests the generator dropped at `--max-in-flight` (add runners), a run shorter than the minimum, or merged reports that were not one concurrent run against one target. A run that reaches its RPS through 429s fails.

G11 evidence: the merged report (`g11-offline.json` and the real-model one; per route the 2xx RPS, p50/p95/p99, status counts with 429 and errors apart, and chat first text), plus database CPU and connection count during the run from the host's metrics, which the script cannot see.

#### From GitHub Actions

The `Load test / staging (G11)` workflow ([`.github/workflows/load-test-staging.yml`](../../.github/workflows/load-test-staging.yml)) runs the recipe above from `runners` GitHub-hosted jobs at once, each at `total_rps / runners`, then merges their reports and writes the verdict to the run summary.

1. **Variables (Owner, once):** repository variables `STAGING_URL` and `PRODUCTION_URL`, both https origins with no path. The workflow refuses to run when either is unset or malformed, or when their hosts match (case and trailing dots ignored). It compares host names only, so keep `STAGING_URL` pointed at the test environment, never at a production alias.
2. **No spend (Owner, before every run):** the workflow calls no provider itself, but each chat turn runs the test environment's chat path. Before an `offline` run set `AI_CHAT_PROVIDER=offline` and `AI_EMBEDDING_PROVIDER=offline` on the test environment's web app and redeploy. The workflow's probe job reads widget config first (no model call) and stops the run unless the test environment answers `X-Ai-Offline: true`, a header widget config and chat send only while chat and embeddings are both offline (a `real` run stops if it is there). During an `offline` run each runner stops and fails the gate on any chat turn without it. Give the test workspace no WhatsApp number, no Chatwoot hand-off, no tools or integrations (Shopify, Salla) and no outgoing webhooks, so a turn reaches nothing outside the test environment. A `real` run calls the test environment's live model: use a key with a provider-side spend cap, keep it short (`duration` 60 to 120), and tick `confirm_spend_cap` (the workflow refuses `real` without it). Afterwards restore the provider settings.
3. **Test workspace:** the steps in [Before running](#load-test) (published agent, the workflow's `origin` in its allowed domains, limits raised through `abuse-controls`, message allowance, open hours, pgvector 0.8.0+).
4. **Run:** Actions → `Load test / staging (G11)` → Run workflow, with `agent_id`, `origin`, `total_rps` (50), `duration` (600 offline, 60 or more real), `runners` (15), `model`. Or from a shell:

   ```bash
   gh workflow run load-test-staging.yml -f agent_id=<agentId> -f origin=https://<allowed-domain> \
     -f total_rps=50 -f duration=600 -f runners=15 -f model=offline
   ```

5. **Read:** the `Merge and verdict` job passes only when the gate passes, every runner reported and the merged target equals `total_rps`. Its summary shows the merged verdict and the 429 share per route; the `load-test-g11-<run id>` artifact holds `g11-offline.json` (or `g11-real.json`), the G11 evidence. A run below 50 RPS or shorter than the minimum (600 s offline, 60 s real) is a smoke run: its verdict line reads "Smoke run, not G11 evidence" and its artifact is `load-test-smoke-<run id>` with `smoke-<model>.json`, never G11 evidence. Each runner's own report is kept as `load-test-runner-<n>` for 30 days.

- **Source IPs:** each GitHub-hosted job usually gets its own public IP, but GitHub does not guarantee it. If two runners share an IP, that IP carries twice the per-IP rate and collects 429s: with the test workspace's limits raised, a per-route 429 share well above 0 % in the merged report means IPs collided. Re-run with more runners, or use self-hosted runners or a load-test service with known IPs.
- **Start together:** runners wait for a common start two minutes after the probe job. Keep `runners` below the account's concurrent job limit (GitHub Free: 20 Linux jobs); queued jobs start late and `merge` refuses runs that overlap less than 90 %.
- **Inputs:** `agent_id` (letters, digits, `_`, `-`), `origin` (http(s) origin), `total_rps` (above 0, at most 500), `duration` (10 to 3600 s), `runners` (1 to 40); anything else is refused before a runner starts. A warning shows when one runner's share is over the 300/min per-IP limit.

**Local dry run (2026-12-08, not G11 evidence):** one runner, 50 RPS for 600 s, against `pnpm --filter web start` with the local compose database (pgvector 1.0) and the offline model; the seeded agent with one indexed knowledge source; `IP_RATE_LIMIT_MULTIPLIER=20` (local only) and the test workspace's widget limits and message credits raised. Verdict PASS: every request 2xx (chat 3,000 over 610 conversations, config 18,000, message reads 5,998, health 3,000), 0 dropped, 0 refusals, 0 turns without the model; p95 chat turn 144 ms (first text 128 ms), config 32 ms, message reads 41 ms, health 18 ms. One local host is not the test environment: it shows the tool and the flow work, not the capacity. On a database with pgvector 0.6.0, 597 of 600 turns failed with a 500 (#463).

### Security findings process

The register is [`docs/audit/07-security-register.md`](../audit/07-security-register.md) (today: the audit and the PR review verdicts, triaged; the test-environment scan's findings are added when it runs). The `security` label exists; severity labels do not yet, and no workflow enforces the review steps below. This section is the process to follow, and the severity labels are a **proposal**.

1. **Findings sources:** the Codex review run on each PR by the build process (its final verdict is posted as a PR comment), `docs/archive/audit/06-codex-review.md` (the pre-launch audit), the [ZAP baseline scan of the **test environment**](#staging-security-scan-zap) (or a vendor pentest, G27) before launch, and `pnpm audit:deps` (fails on high/critical advisories not allowlisted in `tooling/scripts/audit-allowlist.json`; the weekly `CI / Advisories (weekly report)` workflow lists current advisories without failing).
2. **Register:** every finding from those sources is listed once in the G12 evidence (a table: source, finding, severity, issue link, status), so nothing depends on a label being applied correctly.
3. **Triage:** each P0 or P1 finding becomes a GitHub issue with `type:bug` and `release-blocker`. P0 = exploitable now (auth bypass, cross-tenant data, payment tampering, secret exposure); P1 = exploitable with preconditions, or a broken security control. Label it `security` too (the label exists). Proposal: create `severity:P0` and `severity:P1` labels and apply them.
4. **Gate check on launch day:** every register row marked P0/P1 is closed with a linked fix (and, for scan findings, a re-scan showing it is gone), and once the labels exist this returns an empty list (an error from the command is a failed check, not a pass):

```bash
gh issue list -R xb3sox/baynun --state open --label security --label severity:P0
gh issue list -R xb3sox/baynun --state open --label security --label severity:P1
```

### Staging security scan (ZAP)

`Security / ZAP staging scan` (`.github/workflows/security-scan-staging.yml`) runs the OWASP ZAP baseline scan (passive: it spiders and reads responses, no attack payloads) with ZAP 2.17.0, pinned by image digest. It runs on demand only and scans nothing but the `STAGING_URL` repository variable.

- **Targets:** `/`, `/ar`, `/en`, `/pricing`, `/auth/login`, `/api/health`, and one hosted chat page: the `chat_path` input, else the `STAGING_CHAT_PATH` repository variable (for example `/ar/chat/<workspace>/<agent>` of a test agent in the test environment). Without either, the run warns and skips the chat page.
- **Guards:** the job fails before scanning when `STAGING_URL` or `PRODUCTION_URL` (both repository variables, both required) is unset or not an `https://` origin without userinfo or path, when either holds a newline, or when their hosts match (case and trailing dots ignored). It compares host names only: an alias of production under another name (its `*.vercel.app` address, a CNAME) is not caught, so keep `STAGING_URL` on the test environment.
- **Rules:** [`tooling/zap/rules.tsv`](../../tooling/zap/rules.tsv) lists each ignored rule and why. Only informational or low-risk noise may be ignored, in a reviewed PR. An ignored rule never hides a High.
- **Result:** the job fails on any High alert or when a scan does not complete. The run summary counts alerts by risk; the `zap-staging-<run id>` artifact holds the HTML, JSON and Markdown report per path (`NN-<path>`, numbered so names never collide) for 90 days.

Run it (owner or agent with `actions: write`):

```bash
gh workflow run security-scan-staging.yml -R xb3sox/baynun -f chat_path=/ar/chat/<workspace>/<agent>
gh run list -R xb3sox/baynun --workflow security-scan-staging.yml --limit 1   # note the run id
gh run watch <run-id> -R xb3sox/baynun --exit-status
gh run download <run-id> -R xb3sox/baynun -D zap-reports
```

Add the findings to [the register](../audit/07-security-register.md):

1. Add a section "Test-environment scan (ZAP)" with the run link, the commit it scanned, and the date; update the summary's "Not run yet" line.
2. One row per alert (rule ID and name, not per URL): rule, finding, severity, issue, status. Map ZAP risk to the register's scale by impact: a High is at least P1; a Medium is P1 when it breaks a security control (for example a missing CSP or HSTS on a page), else P2; Low and Informational are P2 or "accepted" with the reason.
3. Each P0 or P1 gets an issue (`type:bug`, `release-blocker`, `security`), per [Security findings process](#security-findings-process). Close it only with a fix and a re-run of the scan showing the alert gone; link that run.
4. An alert accepted as a false positive goes into `tooling/zap/rules.tsv` as `IGNORE` (Low or Informational rules only) with its reason, in the same PR as the register row.

G27 evidence for the scan path: the run link, the artifact, and the register commit with 0 open High.

### Accessibility pass

- The E2E suite in `apps/web/e2e` (Arabic RTL smoke test, launch journey) runs in CI on every PR; use the CI run of the release commit as evidence. Running it locally (`pnpm with-env pnpm --filter web test:e2e`) needs Playwright browsers and the local services, and it migrates and seeds the configured database, so never point it at a shared or production database.
- Check by hand, in ar and en, at 375 px and desktop: landing, sign-in, sign-up, dashboard home, inbox, agent setup, knowledge, billing, the widget and the hosted chat page. Keyboard only, screen reader (NVDA or VoiceOver) on sign-in, widget chat and inbox reply, and an automated audit (Lighthouse accessibility in Chrome DevTools, no repo dependency).
- File each problem as an issue with the `accessibility` label (it exists in the repo), title starting `[P0]` or `[P1]` when it blocks launch: P0 = a core task (sign up, sign in, chat in the widget, reply in the inbox) cannot be done by keyboard or screen-reader users; P1 = it can, with a serious barrier, or primary actions fail WCAG AA contrast. Record the pages, locales, browsers and tools covered in the G13 evidence.

### Moyasar webhook

> After launch (#72): use this when billing switches back to Moyasar. At launch the provider is Stripe (#839).

1. **Provider:** the build selects Stripe today. First select Moyasar: change `selected.ts`, `index.ts` and `env.ts` in `packages/billing/web/src/providers/`. The webhook route is `/api/billing/webhook/<provider>` (`packages/api/src/modules/billing/router.ts`), so `/api/billing/webhook/moyasar`; `STRIPE_*` settings are not read.
2. **Keys:** production build and start (web) and start (worker) require `MOYASAR_SECRET_KEY` (`sk_test_...` or `sk_live_...`) and `MOYASAR_WEBHOOK_SECRET` (16+ chars); `MOYASAR_PUBLISHABLE_KEY` is optional (`pk_test_...`/`pk_live_...`). Set them in the web build environment, the web runtime and the worker (rules: `docs/OPERATIONS.md` section 4). A live key (`sk_live_...`) is refused until the ZATCA seller profile is complete in those same places (G16).
3. **Register the webhook:** set `MOYASAR_LOG_WEBHOOK_VERIFICATION_CODE=true` on the web app **only for the setup window**; in the Moyasar dashboard register `https://<domain>/api/billing/webhook/moyasar` with the `MOYASAR_WEBHOOK_SECRET` value as the secret token and the `payment_paid`, `payment_failed`, `payment_refunded` and `payment_voided` events; read the dashboard's verification code from the log line `[moyasar] webhook verification code: ...`, finish verification, then remove the variable and redeploy.
4. **Sandbox run (G15):** do steps 2 and 3 on the test environment with Moyasar **test** keys first. Then, on production with live keys (#72), repeat them for the webhook verification only (G22).
5. On the test environment (G15): make one test payment for a test workspace and confirm it settles via the webhook (`GET /api/billing/entitlements?referenceId=<workspaceId>`, signed in as that workspace's owner, shows the plan and billing status); make a second while the webhook is not delivered (for example not yet registered) and confirm the worker's reconciliation settles it. Prove which path settled each one from the billing audit rows, recording the payment id and source for both: `SELECT created_at, action, actor_type, diff->>'paymentId' AS payment_id, diff->>'source' AS source FROM audit_event WHERE workspace_id = '<workspaceId>' AND action LIKE 'billing.%' ORDER BY created_at;` (`source` is `webhook` or `reconcile`). Refund one test payment and void another from the Moyasar dashboard (#141) and confirm billing status follows. With invoicing on, each gets a credit note against its tax invoice (#144): `SELECT credit_note_number, invoice_number, reason, total FROM tax_credit_note WHERE reference_id = '<workspaceId>' ORDER BY sequence_number;`.

### Status page and on-call

- **Status page:** use a hosted status page fed by the same external monitor as G9 and G29, so there is no extra infrastructure. Hosting it apart from the app's host keeps it up during an outage. Add components for Web app, Widget and hosted chat, Billing (WhatsApp after launch).
- **Incident updates:** post within 15 min of a confirmed customer-facing outage, then every 30 min until resolved, in Arabic and English.
- **On-call:** only the owner for now, with no backup (owner decision, 2026-12-29). G8, G9 and G29 alerts go to their phone.
- **Incidents:** severity, roles, first-hour commands, customer messages and the personal-data breach process are in the [incident response runbook](incident-response.md) (G26).
- **Support:** the Baynun-run support inbox (#353) is watched in KSA business hours. First reply within 4 h. Outages are linked to the status page instead of being answered one by one. Macros, refund rules and escalation: [support playbook](support-playbook.md).

### Rollback plan

Releases and the one-step web rollback: [supabase-vercel.md](supabase-vercel.md#8-release-and-roll-back). Rehearse (G21) before the beta opens.

1. **Web:** [`npx vercel rollback <address>`](https://vercel.com/docs/cli/rollback) (the release run's summary prints it; Hobby goes back one release only). Check `/api/health`, `/api/ready`, `/ar`. A rollback also brings back that build's old environment values. Then check Auto-assign Custom Production Domains is still off.
2. **Worker (worker host):** stop the new one (`docker stop --time 45`), then run the image of the same earlier commit. Check that `docker ps` shows it healthy and, at least 6 minutes after stopping the new one, that `/api/worker-health` answers 200 (earlier, the stopped worker still counts). A release from before that check existed answers 404 (its web) or, after 5 minutes, 503 (its worker): silence the alert and watch the worker's log instead.
3. **Database:** not rolled back. **Hold requests to erase a customer** until you are on the newer release again: an older one can leave part of their data behind where no later erase finds it.
4. **Bad migration or corrupted data:** stop the worker and block web traffic (how, on Vercel: **Owner** to confirm in the rehearsal). Restore into a **new** Supabase project ([commands](../BACKUP_AND_RESTORE.md#4-restoration)) and, for files, a new bucket. Run `restore:check` and compare its row counts with the source. Before anything goes live, do the steps in [After the backup's moment](../BACKUP_AND_RESTORE.md#6-after-the-backups-moment). Point `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `S3_*` (Vercel and worker host) and the GitHub secret `PRODUCTION_DATABASE_URL_UNPOOLED` at the copy, then release again through the workflow, from a commit on `main` that no longer contains the bad migration: the same commit would apply it again. Keep the originals until the incident is closed; write the data loss in the incident note.
5. Record the time in the G21 evidence.

## Later: Saudi host

Not a launch gate. Use only if hosting moves to Google Cloud in `me-central2` for data residency. None of it has been applied to a real project.

- **Setup, alerts, region rules:** [`infra/gcp/README.md`](../../infra/gcp/README.md).
- **Release and rollback:** [`deploy.md`](deploy.md#google-cloud-staging-me-central2), workflows `deploy-staging.yml` and `deploy-production.yml`.
- **Incident commands:** [incident response, section 8](incident-response.md#8-commands-for-google-cloud).
- **Load test:** `TRUSTED_PROXY_PROVIDER=gcp-lb`.
- **Encryption key:** compare `gcloud secrets versions access latest --secret <env>-SECRETS_ENCRYPTION_KEY | sha256sum` with the escrowed copy's.
- **Database restore:** Cloud SQL has daily backups and PITR (`infra/gcp/main.tf`). Clone, never restore over the source: `gcloud sql instances clone <instance> <new-instance> --point-in-time <RFC 3339 time>`.
- **File restore** (the bucket is versioned, noncurrent versions kept 30 days): `gcloud storage ls --all-versions gs://<bucket>/<key>`, then `gcloud storage cp "gs://<bucket>/<key>#<generation>" gs://<bucket>/<key>`.
- **Checks by hand** (`<env>` is `staging` or `production`, region `me-central2`):

```bash
gcloud certificate-manager certificates describe baynun-<env>-web --location me-central2   # ACTIVE
gcloud run jobs executions list --job baynun-<env>-migrate --region me-central2 --limit 1
gcloud sql instances describe baynun-<env>-db --format='yaml(settings.backupConfiguration)'   # backups and PITR on
gcloud sql backups list --instance baynun-<env>-db --limit 3
gcloud sql instances delete <drill-instance>                                              # after a drill
gcloud storage buckets describe gs://<bucket> --format='value(versioning_enabled)'       # True
gcloud storage objects describe gs://<bucket>/<key> --format='value(md5_hash)'           # same before and after a restore
gcloud storage rm gs://<bucket>/<test-key>                                               # drill object only
gcloud monitoring uptime list-configs
gcloud run worker-pools describe baynun-<env>-worker --region me-central2
```

- **Alert tests, never on production:** stop the database with `gcloud sql instances patch baynun-staging-db --activation-policy NEVER` (then `ALWAYS`); stop the worker with `gcloud run worker-pools update baynun-staging-worker --region me-central2 --instance-count 0` (then `1`; flag not verified).
- **Restore check inside the VPC** (Cloud SQL has no public IP), from the migrate image, with drill secrets only:

```bash
gcloud run jobs deploy baynun-<env>-restore-check \
  --region="$REGION" --image="$MIGRATE_IMAGE" \
  --service-account="<a runtime account that can read only the secrets below>" \
  --network=baynun-<env> --subnet=baynun-<env>-run --vpc-egress=private-ranges-only \
  --max-retries=0 --task-timeout=900s \
  --command=node --args=--import,tsx,src/scripts/restore-check.ts \
  --set-env-vars=S3_BUCKET="$DRILL_BUCKET",S3_ENDPOINT=https://storage.googleapis.com,S3_REGION=auto \
  --set-secrets=DATABASE_URL=restore-check-database-url:latest,S3_ACCESS_KEY_ID=restore-check-s3-key-id:latest,S3_SECRET_ACCESS_KEY=restore-check-s3-secret:latest
gcloud run jobs execute baynun-<env>-restore-check --region="$REGION" --wait
```
