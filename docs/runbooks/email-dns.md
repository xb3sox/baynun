# Email DNS: SPF, DKIM and DMARC

Go-live gate **G25** ([go-live.md](go-live.md#g25-email-deliverability), #142). The owner publishes these records at the DNS host; an agent verifies them and runs the mail-tester check.

## What the app sends with

- `packages/email/src/providers/index.ts` exports one provider: **nodemailer (SMTP)**. The other folders under `providers/` (resend, sendgrid, postmark, mailgun, plunk) are not wired in.
- Env (see [deploy.md](deploy.md), Environment): `EMAIL_FROM`, `NODEMAILER_HOST`, `NODEMAILER_PORT`, `NODEMAILER_USER`, `NODEMAILER_PASSWORD`.
- So the DNS records belong to **whichever SMTP relay `NODEMAILER_HOST` points at**. The relay is the owner's choice (still open in G25).

Placeholders used below:

| Placeholder     | Meaning                                                 | Source                        |
| --------------- | ------------------------------------------------------- | ----------------------------- |
| `<domain>`      | Domain part of `EMAIL_FROM` (e.g. `noreply@<domain>`)   | `EMAIL_FROM`                  |
| `<selector>`    | DKIM selector                                           | Provider dashboard            |
| `<dkim-value>`  | DKIM public key (`v=DKIM1; k=rsa; p=…`) or CNAME target | Provider dashboard            |
| `<spf-include>` | Provider's SPF include (table below)                    | Provider docs / dashboard     |
| `<region>`      | Provider region (e.g. SES `eu-central-1`)               | Provider dashboard            |
| `<rua-mailbox>` | Mailbox that receives DMARC aggregate reports           | Owner (e.g. `dmarc@<domain>`) |

## Records to publish

### 1. SPF (one TXT per name, never two)

| Type | Name                                       | Value                               |
| ---- | ------------------------------------------ | ----------------------------------- |
| TXT  | `<domain>` (or the provider's bounce host) | `v=spf1 include:<spf-include> ~all` |

- If `<domain>` already has an SPF record (e.g. Google Workspace), **merge**: `v=spf1 include:_spf.google.com include:<spf-include> ~all`. Two `v=spf1` records = SPF permerror.
- Max 10 DNS lookups in total.
- Move `~all` to `-all` only after DMARC reaches `p=reject` with clean reports.

### 2. DKIM

| Type         | Name                             | Value          |
| ------------ | -------------------------------- | -------------- |
| TXT or CNAME | `<selector>._domainkey.<domain>` | `<dkim-value>` |

- Copy name and value exactly from the provider dashboard; most give 1–3 records. Use 2048-bit keys where offered.
- Some DNS hosts append the zone automatically: enter `<selector>._domainkey` only.

### 3. DMARC

| Type | Name              | Value (phase 1)                                                              |
| ---- | ----------------- | ---------------------------------------------------------------------------- |
| TXT  | `_dmarc.<domain>` | `v=DMARC1; p=none; rua=mailto:<rua-mailbox>; adkim=r; aspf=r; fo=1; pct=100` |

Phases 2 and 3 are in [DMARC rollout](#dmarc-rollout).

### Per-provider values

Pick the row matching `NODEMAILER_HOST`. Values marked _dashboard_ are unique per account.

| Relay (`NODEMAILER_HOST`)                                  | SPF                                                                          | DKIM                                                                                       | Extra                                                                                                                           |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Amazon SES `email-smtp.<region>.amazonaws.com`             | On custom MAIL FROM `mail.<domain>`: TXT `v=spf1 include:amazonses.com ~all` | 3 CNAMEs `<token>._domainkey.<domain>` → `<token>.dkim.amazonses.com` (_dashboard_ tokens) | MX `mail.<domain>` → `10 feedback-smtp.<region>.amazonses.com`                                                                  |
| Resend `smtp.resend.com`                                   | On `send.<domain>`: TXT `v=spf1 include:amazonses.com ~all`                  | TXT `resend._domainkey.<domain>` (_dashboard_)                                             | MX `send.<domain>` → `10 feedback-smtp.<region>.amazonses.com` (_dashboard_)                                                    |
| SendGrid `smtp.sendgrid.net`                               | Covered by the CNAME `em<id>.<domain>` (_dashboard_)                         | CNAMEs `s1._domainkey`, `s2._domainkey` (_dashboard_)                                      | Use "Domain Authentication" with automated security on                                                                          |
| Postmark `smtp.postmarkapp.com`                            | Covered by Return-Path CNAME `pm-bounces.<domain>` → `pm.mtasv.net`          | TXT `<id>pm._domainkey.<domain>` (_dashboard_)                                             | —                                                                                                                               |
| Mailgun `smtp.mailgun.org` (EU `smtp.eu.mailgun.org`)      | TXT on the sending domain: `v=spf1 include:mailgun.org ~all`                 | TXT `<selector>._domainkey.<domain>` (_dashboard_)                                         | MX `mxa.mailgun.org`, `mxb.mailgun.org` (10) if Mailgun receives; CNAME `email.<domain>` → `mailgun.org` (EU: `eu.mailgun.org`) |
| Google Workspace `smtp.gmail.com` / `smtp-relay.gmail.com` | `v=spf1 include:_spf.google.com ~all`                                        | TXT `google._domainkey.<domain>` (Admin console → Gmail → Authenticate email)              | Workspace sending limits apply; not meant for bulk mail                                                                         |

DMARC alignment: when the provider uses its own bounce domain (SPF on a subdomain), DMARC passes through **DKIM** with `d=<domain>`. Make sure DKIM signs with your domain, not the provider's.

## Verification

Run after publishing (DNS can take up to the record TTL, usually minutes):

```sh
DOMAIN=<domain>; SELECTOR=<selector>

# SPF: exactly one line starting with "v=spf1"
dig +short TXT "$DOMAIN" | grep -i 'v=spf1'

# DKIM: TXT key (v=DKIM1; … p=…) or a CNAME to the provider
dig +short TXT "$SELECTOR._domainkey.$DOMAIN"
dig +short CNAME "$SELECTOR._domainkey.$DOMAIN"

# DMARC: exactly one line starting with "v=DMARC1"
dig +short TXT "_dmarc.$DOMAIN"

# Bounce / MAIL FROM subdomain, if the provider uses one
dig +short MX "mail.$DOMAIN"

# Check against a public resolver too (avoids a stale local cache)
dig +short TXT "_dmarc.$DOMAIN" @1.1.1.1
```

Then send one message to a Gmail inbox, open **Show original**, and confirm `SPF: PASS`, `DKIM: PASS` and `DMARC: PASS`.

G25 evidence: paste the three `dig` outputs and the Gmail result into #142.

## DMARC rollout

| Phase | When                                               | `_dmarc.<domain>` value                                                           | Move on when                                                           |
| ----- | -------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1     | At launch                                          | `v=DMARC1; p=none; rua=mailto:<rua-mailbox>; adkim=r; aspf=r; fo=1; pct=100`      | 2 weeks of reports: every legitimate source passes SPF or DKIM aligned |
| 2     | After phase 1                                      | `v=DMARC1; p=quarantine; pct=25; rua=mailto:<rua-mailbox>; adkim=r; aspf=r; fo=1` | 1 week clean → raise `pct` to 50, then 100 (1 week each)               |
| 3     | After `p=quarantine; pct=100` is clean for 2 weeks | `v=DMARC1; p=reject; rua=mailto:<rua-mailbox>; adkim=r; aspf=r; fo=1`             | Steady state; optionally SPF `~all` → `-all`                           |

- Read reports with a free DMARC report viewer or parse the XML; look for unknown sources sending as `<domain>`.
- Any other service sending as `<domain>` (helpdesk, CRM, marketing tool) must be added to SPF and given DKIM **before** phase 2.
- Rollback: if legitimate mail lands in spam or bounces, set `p=none` again (one TXT edit), fix the source, restart the phase.
- If `rua` points to a different domain, that domain needs `<domain>._report._dmarc.<rua-domain>` TXT `v=DMARC1`.

## Mail-tester check (≥ 9/10)

Run on **staging** with production-like `EMAIL_FROM` and SMTP relay (same domain as production), after the records above pass.

1. Open <https://www.mail-tester.com> and copy the one-time address (`test-xxxx@srv1.mail-tester.com`).
2. Staging is invite-only by default: set `AUTH_INVITE_ONLY=false` on its web app for this check, then unset it.
3. **Arabic:** on staging open `/ar/auth/register`, sign up with that address. This sends the Arabic `confirm-email` template (`packages/email/src/templates/auth/`). Click **Then check your score**. Record the score and link.
4. **English:** get a new address, repeat on `/en/auth/register` for the English template.
5. Both scores must be **≥ 9/10**. Common deductions and fixes:
   - SPF/DKIM/DMARC missing or failing → recheck [Verification](#verification).
   - No reverse DNS / blacklisted IP → provider issue; use the provider's dedicated or shared pool, not a self-hosted relay.
   - "Message only has HTML" → the app already sends `text` with `html`; check the relay does not strip it.
   - Link or domain on a blocklist → check `NEXT_PUBLIC_*` URLs point to the production domain, not a tunnel.
6. Paste both scores and report links into #142 (G25 evidence).

Sign-up from mail-tester leaves two unverified test users on staging; delete them after the check.
