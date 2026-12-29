# Incident response runbook

Purpose: severity levels, triage and customer messages. Last reviewed: 2026-12-24.

**Issue:** #705 · **Go-live gate:** G26 ([go-live](go-live.md)) · **Last reviewed:** 2026-12-24

What the on-call person does in the first hour of an incident: how bad it is,
who does what, which commands to run, what to tell customers in Arabic and
English, and what to do when personal data may be exposed.

Nothing here has been run on a live host yet. Commands are for the current
hosting, [Vercel and Supabase](supabase-vercel.md); the ones for the earlier
Google Cloud plan are in [section 8](#8-commands-for-google-cloud). Replace `<…>`
placeholders with real values; never paste secrets or customer personal data
into the incident channel, a GitHub issue or a status page.

## 1. Severity levels

Pick the highest level that fits. When unsure, pick the higher one and lower
it later. Raise the level if it touches personal data, payments or more than
one workspace. Support tickets use S1 to S4 ([support
playbook](support-playbook.md#4-escalation-by-severity)): S1 opens a SEV1 or
SEV2 incident, an S2 affecting many workspaces opens a SEV2 or SEV3.

| Level    | Meaning                                                                       | Examples from Baynun                                                                                                                                                                                                        | First response                                                     | Status page and customer updates                                                            |
| -------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| **SEV1** | Baynun is down or unsafe for many workspaces, or personal data may be exposed | Web app or `/api/ready` down; widget chat down on all sites; one workspace sees another's data; a leaked secret (`SECRETS_ENCRYPTION_KEY`, database password, Moyasar or Meta key); wrong charges to many owners; data lost | On-call acknowledges within **15 min**, any hour; backup at 15 min | First update within **15 min** of confirming, then **every 30 min** until resolved, AR + EN |
| **SEV2** | A core flow is broken for many workspaces, with no workaround                 | WhatsApp sends stuck in the outbox; payments not settling (webhook or reconciliation failing); knowledge files not indexing; sign-in failing; AI replies failing for all agents                                             | On-call acknowledges within **15 min**, any hour                   | First update within **15 min** of confirming, then **every 30 min** until resolved, AR + EN |
| **SEV3** | Degraded or limited: one workspace, one channel, or a workaround exists       | Widget slow but answering; one workspace's WhatsApp number disconnected; Salla sync failing; invoices delayed; a worker job retrying but completing                                                                         | Same business day (KSA)                                            | Status page only if customers notice; reply to affected owners via support                  |

Targets match go-live **G23** (status page: first update within 15 min, then
every 30 min, in Arabic and English) and **G24** (named on-call and backup,
alerts by phone, escalate to the backup after 15 min without an
acknowledgement).

For now there is no backup (owner decision, 2026-12-29): only the owner is
alerted, so these times can slip while they sleep or travel. Wherever this page
says "backup", there is nobody yet.

## 2. Roles and escalation

One person can hold more than one role in a small team, but name each role in
the incident channel at the start.

- **Incident lead:** owns the incident until it is resolved. Sets and changes
  the severity, decides on rollback, keeps the timeline, hands off explicitly
  ("you are now incident lead") if they step away.
- **Comms:** posts the status page updates and customer messages on the
  schedule in section 1, answers support tickets by linking the status page,
  and tells the incident lead when the next update is due.
- **Fixer(s):** engineers investigating and changing things. Every change is
  announced in the channel before it is made.

Escalation path (names are kept by the owner in the private on-call document
from G24, not in this repo):

| Step | Who                               | When                                                                                                                   |
| ---- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1    | On-call: `<OWNER: name, phone>`   | Paged by the G8/G9/G29 alerts or by support (S1)                                                                       |
| 2    | Backup: `<OWNER: name, phone>`    | No acknowledgement after **15 min**, or the on-call asks for help                                                      |
| 3    | Product owner: `<OWNER>`          | Any SEV1; any suspected personal-data breach (section 6); any customer refund                                          |
| 4    | Counsel: `<OWNER: firm, contact>` | Suspected personal-data breach, as soon as the owner confirms it is plausible                                          |
| 5    | Vendors                           | Vercel and Supabase support, Stripe (Moyasar after launch), Meta (WhatsApp), the AI provider: when the fault is theirs |

## 3. First-hour checklist

Start a timeline note now (UTC times) and keep it for the postmortem.

1. **Acknowledge** the alert; open the incident channel; name the incident
   lead and comms; set a first severity.
2. **Confirm from outside** (the public checks the G9 and G29 monitors use):

   ```bash
   DOMAIN=<domain>
   curl -sS -w ' %{http_code} %{time_total}s\n' https://$DOMAIN/api/health   # liveness: 200 {"status":"ok"}
   curl -sS -w ' %{http_code} %{time_total}s\n' https://$DOMAIN/api/ready    # database: 200, or 503 {"status":"unavailable"}
   curl -sS -w ' %{http_code} %{time_total}s\n' https://$DOMAIN/api/worker-health   # worker: 200, or 503 {"status":"unavailable"}
   curl -sS -o /dev/null -w '%{http_code}\n' https://$DOMAIN/ar               # pages render
   ```

   `/api/health` green and `/api/ready` red means the database (step 5).
   Both red means the web service (step 3). Only `/api/worker-health` red
   means the worker is stopped or stuck (step 4).

3. **Web service: save the logs, then read them** (Vercel). Vercel Hobby
   keeps runtime logs for **1 hour** only (Pro: 1 day), so save them before
   anything else, to a private place: they can hold personal data.

   ```bash
   PROJECT=<vercel project>
   vercel logs runtime --project $PROJECT --environment production \
     --since 1h --limit 10000 --json > incident-<date>-web.jsonl
   vercel logs runtime --project $PROJECT --environment production --query 'level:error' --since 1h
   vercel logs requests --project $PROJECT --environment production --query 'httpStatus >= 500' --since 1h
   vercel list $PROJECT --environment production   # recent deployments: did one happen just before the incident?
   ```

   Needs Vercel CLI 64 or later (`vercel --version`); older versions use other
   options. If the last line of the saved file says `"hasMore": true`, add the
   rest with only these options (`>>` keeps what is already saved):
   `vercel logs runtime --next <pagination.next> --limit 10000 --json >> incident-<date>-web.jsonl`.
   The dashboard shows the same under project →
   **Logs** and **Deployments**.

4. **Worker** (WhatsApp outbox, ingestion, billing reconciliation): open its
   container logs on the host it runs on ([options](supabase-vercel.md#6-where-the-worker-runs))
   and save them too. The alert lines are listed in go-live [Worker](go-live.md#worker)
   (`WhatsApp outbox sweep failed`, `Billing reconciliation failed`, `Baynun
worker loop crashed`, …). No `WhatsApp outbox swept` lines while sends are
   stuck means the worker is not sweeping, or not running.
   `Worker loop stuck; heartbeat withheld` names a loop that hangs: restart
   the worker.

5. **Database** (Supabase dashboard → project `baynun`):
   - **Paused?** A free project stops after 7 days without activity and
     refuses connections. Restore it from the dashboard.
   - **Logs:** kept for **1 day** on the free plan (Pro: 7 days). Export what
     covers the incident.
   - **Connections:** in the SQL Editor. Many `idle in transaction` rows, or a
     total near the limit, point to the pool:

     ```sql
     select state, count(*) from pg_stat_activity group by state order by 2 desc;
     ```

   - Supabase's own incidents: `https://status.supabase.com`. Vercel's:
     `https://www.vercel-status.com`.

6. **Mitigate first, diagnose later.** If a deploy is the likely cause, roll
   the web app back and run the previous worker image again:

   ```bash
   vercel rollback <previous production deployment URL>
   vercel rollback status $PROJECT
   ```

   - On Hobby you can only go back **one** production deployment.
   - A rollback brings back that deployment's old environment variables. After
     rotating a secret, deploy again instead of rolling back.
   - To go live again with the fix, use the release workflow
     ([steps](supabase-vercel.md#8-release-and-roll-back)). Do not run
     `vercel promote` by hand: it skips the approval and the migrations.

   Never run a destructive migration as a rollback. A bad migration or data
   corruption follows step 4 of the go-live [Rollback
   plan](go-live.md#rollback-plan), and is a SEV1 decided by the incident lead
   and the owner. On the Supabase free plan there is no point-in-time recovery:
   the last `pg_dump` is all there is ([limits](supabase-vercel.md#7-free-plan-limits)).

7. **Vendor checks** when the fault looks outside Baynun: Stripe dashboard (Moyasar after launch)
   (webhook deliveries), Meta WhatsApp Manager (number quality, template
   status), the AI provider's status page.
8. **Post the first status update** (section 5) within 15 min of confirming a
   SEV1 or SEV2, even if the cause is unknown ("investigating").
9. **Personal data involved?** Go to section 6 now, in parallel.
10. **Every 30 min:** comms posts an update; the incident lead re-checks the
    severity and whether a rollback or vendor escalation is due.

## 4. Closing an incident

- Resolve only after the public checks in step 2 stay green for 30 min and
  the affected flow works end to end (a widget reply, a WhatsApp send leaving
  the outbox, a test payment settling).
- Post the "resolved" message; reply to the support tickets that were linked.
- SEV1 and SEV2: a postmortem (section 7) within **5 business days**. SEV3:
  postmortem if it happened twice or taught something new.

## 5. Customer message templates

Use on the status page (G23) and in support replies. Follow
[`docs/BRAND.md`](../BRAND.md): plain words, no exclamation marks, no
promised fix times, no blame on a named vendor. Replace `<…>`. Times in KSA
time (AST, UTC+3).

### Investigating

> **AR:** نحقق حاليا في مشكلة تؤثر على `<الخدمة: الويدجت / واتساب / المدفوعات / لوحة التحكم>`. قد يلاحظ بعض العملاء `<الأثر>`. سننشر التحديث التالي في موعد أقصاه `<الوقت>`.
>
> **EN:** We are investigating an issue affecting `<service: widget / WhatsApp / payments / dashboard>`. Some customers may see `<impact>`. Our next update will be by `<time>`.

### Identified

> **AR:** حددنا سبب المشكلة التي تؤثر على `<الخدمة>` ونعمل على إصلاحها. `<ما الذي يحدث للبيانات أو الرسائل المعلقة، مثلا: الرسائل المعلقة سترسل تلقائيا بعد الإصلاح>`. التحديث التالي في موعد أقصاه `<الوقت>`.
>
> **EN:** We have identified the cause of the issue affecting `<service>` and are working on a fix. `<what happens to pending data or messages, e.g. queued messages will be sent automatically once fixed>`. Next update by `<time>`.

### Monitoring

> **AR:** طبقنا إصلاحا وعادت `<الخدمة>` للعمل. نتابع الوضع للتأكد من استقراره. إذا استمرت المشكلة لديك، تواصل معنا عبر `<رابط الدعم>`.
>
> **EN:** We have applied a fix and `<service>` is working again. We are monitoring to make sure it stays stable. If you still see the problem, contact us at `<support link>`.

### Resolved

> **AR:** تم حل المشكلة التي أثرت على `<الخدمة>` من `<وقت البداية>` إلى `<وقت النهاية>` بتوقيت السعودية. نعتذر عن الإزعاج. سنشارك ملخصا لما حدث وما نفعله لمنع تكراره.
>
> **EN:** The issue affecting `<service>` from `<start time>` to `<end time>` KSA time is resolved. We are sorry for the disruption. We will share a summary of what happened and what we are doing to prevent it.

## 6. Personal-data breach

> **Owner and counsel to confirm** (#118). This section states the process,
> not legal advice. Notice wording, thresholds and who signs come from
> counsel.

A personal-data breach is any access to, disclosure, change or loss of
personal data that was not authorised: one workspace seeing another's
conversations or contacts, a leaked database or storage credential, an
exposed export or attachment link, a leaked `SECRETS_ENCRYPTION_KEY`, a lost
backup. Always SEV1.

- **Who decides:** the incident lead raises it; the **product owner decides**
  whether it is a notifiable breach, with counsel. Engineers do not notify
  regulators or customers on their own.
- **Contain first:** rotate the exposed secret (new value in Vercel and on the
  worker host, then release again and restart the worker), revoke the exposed link or key, close the faulty route or
  roll back. Do not delete logs or data to "clean up".
- **`SECRETS_ENCRYPTION_KEY` is the exception:** do not just replace it. There
  is one key and no re-encryption, so every stored channel and tool secret
  becomes unreadable. Revoke those tokens at their providers first; then change
  the key and have each workspace connect again. Keep the old key in escrow:
  audit rows and exports from before the change verify only with it.
- **Evidence to keep** (in private storage, access limited to the incident
  team):
  - the timeline with UTC times, including **when Baynun became aware**;
  - Vercel, worker and Supabase logs for the affected routes and time window,
    saved at once: Vercel Hobby deletes its logs after 1 hour (section 3);
  - audit log rows for the affected workspaces (their keyed hashes need
    `SECRETS_ENCRYPTION_KEY` to verify, go-live G7), database and
    file storage access logs;
  - the deployments and commit SHAs at the time;
  - which workspaces, data categories and approximate number of people
    were affected, and how that was measured.
- **Notify SDAIA within 72 hours** of becoming aware, as the Saudi Personal
  Data Protection Law (PDPL) and its implementing regulations require when
  the breach may harm people: through SDAIA's breach notification channel,
  with what happened, the data and people affected, the likely
  consequences, what was done and the contact person. If not everything is
  known by then, notify with what is known and follow up.
- **Notify affected people** without undue delay when the breach may harm
  them, in Arabic and English, saying what happened, what data, what Baynun
  did and what they can do. Where Baynun processes data for a workspace
  owner (the owner's customers' conversations), tell the **affected
  workspace owners** first so they can meet their own duties, as the DPA
  says (#118).
- Record the decision (notify or not, and why) in the incident record, even
  when the answer is "not notifiable".

## 7. Postmortem template

Blameless: describe what the system and the process allowed, not who made a
mistake. Store it as a GitHub issue or `docs/postmortems/<date>-<slug>.md`;
no customer personal data or secrets.

```markdown
# Postmortem: <title> (<SEV>, <date>)

**Incident lead:** <name> · **Status:** draft | reviewed · **Duration:** <start>–<end> UTC

## Summary

Two or three sentences: what broke, who was affected, how it was fixed.

## Impact

- Customers / workspaces affected: <n, how measured>
- Channels: widget | WhatsApp | dashboard | billing
- Data: none | delayed | lost | exposed (link the breach record)
- Status page updates posted: <times>; SLA targets met: yes | no

## Timeline (UTC)

| Time  | Event                              |
| ----- | ---------------------------------- |
| hh:mm | First alert / report               |
| hh:mm | Acknowledged by on-call            |
| hh:mm | First status update                |
| hh:mm | Cause identified                   |
| hh:mm | Mitigation (rollback, fix) applied |
| hh:mm | Resolved                           |

## Root cause

What happened technically, and why the safeguards (tests, review, alerts,
deploy checks) did not stop it.

## What went well / what was hard

## Actions

| Action                        | Type                   | Owner | Issue |
| ----------------------------- | ---------------------- | ----- | ----- |
| <prevent / detect / mitigate> | prevent/detect/process | <who> | #<n>  |
```

Every action gets a GitHub issue linked in the table; the postmortem is done
when the table has no action without an issue.

## 8. Commands for Google Cloud

Only if hosting moves to the earlier Google Cloud plan
([`deploy.md`](deploy.md#google-cloud-staging-me-central2), Terraform in
`infra/gcp/`, resources named `baynun-<env>-…`). They replace steps 3 to 6 of
[section 3](#3-first-hour-checklist).

1. **Web service, revisions and logs** (Cloud Run, me-central2):

   ```bash
   ENV=production   # or staging
   REGION=me-central2
   gcloud run services describe baynun-$ENV-web --region $REGION \
     --format='yaml(status.conditions,status.traffic,status.latestReadyRevisionName)'
   gcloud run revisions list --service baynun-$ENV-web --region $REGION --limit 5
   gcloud logging read \
     'resource.type="cloud_run_revision" AND resource.labels.service_name="baynun-'$ENV'-web" AND (severity>=ERROR OR textPayload:"error" OR textPayload:"Error")' \
     --freshness=1h --limit 50 --format='value(timestamp,severity,textPayload)'
   ```

   Plain `console` lines may not carry a severity; if the filter returns
   nothing, open Logs Explorer on the service. Did a deploy happen just
   before the incident? Check the revision creation times, and for staging
   the latest `CD / Deploy staging` run in GitHub Actions.

2. **Worker pool** (WhatsApp outbox, ingestion, Moyasar reconciliation):

   ```bash
   gcloud run worker-pools describe baynun-$ENV-worker --region $REGION
   gcloud logging read \
     'resource.labels.worker_pool_name="baynun-'$ENV'-worker" AND (textPayload:"failed" OR textPayload:"crashed" OR textPayload:"unavailable" OR textPayload:"Unhandled")' \
     --freshness=1h --limit 50 --format='value(timestamp,textPayload)'
   ```

   If the filter returns nothing, open Logs Explorer and pick the worker
   pool as the resource. The alert lines are listed in go-live [Worker](go-live.md#worker)
   (`WhatsApp outbox sweep failed`, `Billing reconciliation failed`, `Baynun
worker loop crashed`, …). No `WhatsApp outbox swept` lines while sends are
   stuck means the worker is not sweeping.

3. **Cloud SQL status:**

   ```bash
   gcloud sql instances describe baynun-$ENV-db --format='value(state,settings.activationPolicy)'   # expect RUNNABLE ALWAYS
   gcloud sql operations list --instance baynun-$ENV-db --limit 5    # maintenance, restart, failover?
   ```

   Check connections and CPU in the console (Cloud SQL → Monitoring). Google
   Cloud's own incidents: `https://status.cloud.google.com` (me-central2).

4. **Roll back** when a deploy is the likely cause: send web
   traffic to the previous good revision and redeploy the previous
   worker image ([`deploy.md` rollback](deploy.md#rollback-on-gcp)):

   ```bash
   gcloud run services update-traffic baynun-$ENV-web --region $REGION --to-revisions <previous-revision>=100
   gcloud run worker-pools deploy baynun-$ENV-worker --region $REGION --image <previous worker image>
   ```

   For a bad migration or data corruption, restore with a Cloud SQL
   point-in-time clone (same link).
