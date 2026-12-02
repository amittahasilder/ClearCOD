# Resend Production Email Setup Guide for ClearCOD (Project Owner Runbook)

This guide documents the manual steps required by the project owner to provision Resend and verify the ClearCOD sender domain before enabling production email delivery. **Do not commit API keys to Git.**

---

## 1. Create a Resend Account & Add Your Sending Domain
1. Sign in to [Resend](https://resend.com/).
2. Go to **Domains -> Add Domain** and enter a dedicated transactional subdomain (recommended: `mail.yourdomain.com` or `auth.yourdomain.com`).
3. Choose the region closest to your infrastructure (`ap-southeast-1` / Singapore if available).

---

## 2. Configure DNS Records (SPF, DKIM, DMARC)
Add the exact DNS records provided by Resend to your domain registrar / DNS provider:

1. **SPF (`TXT` record on sending subdomain):** Authorizes Resend/Amazon SES mail servers to send on behalf of your subdomain (e.g., `v=spf1 include:amazonses.com ~all`, exact value shown in Resend UI).
2. **DKIM (`CNAME` or `TXT` records):** Resend provides 3 cryptographic DKIM keys (`resend._domainkey` / SES DKIM records). Add all of them without modification so receiving mail servers can verify message integrity.
3. **MX / Return-Path record:** Add the bounce-handling `MX` record provided by Resend on the sending subdomain.
4. **DMARC (`TXT` record at `_dmarc.yourdomain.com`):**
   - Initial rollout (monitoring):
     `v=DMARC1; p=none; rua=mailto:dmarc-reports@yourdomain.com; pct=100; adkim=s; aspf=s`
   - After confirming clean alignment, enforce quarantine/reject:
     `v=DMARC1; p=quarantine; rua=mailto:dmarc-reports@yourdomain.com; pct=100; adkim=s; aspf=s`
     and ultimately `p=reject`.
5. Wait until Resend shows **Verified** for both SPF and DKIM.

---

## 3. Create a Scoped Server-Only API Key
1. In Resend, go to **API Keys -> Create API Key**.
2. Name it `clearcod-prod-sending` and restrict permission to **Sending access** scoped ONLY to your verified sending domain (least privilege).
3. Store the key in your production secret manager (never commit to Git):

```env
EMAIL_TRANSPORT=resend
RESEND_API_KEY=re_<your_scoped_production_key>
EMAIL_FROM="ClearCOD Security <no-reply@mail.yourdomain.com>"
EMAIL_PROVIDER_TIMEOUT_MS=5000
BETTER_AUTH_URL=https://app.yourdomain.com
```

Note: In `NODE_ENV=production`, ClearCOD automatically rejects `.local`, `example.com`, and `onboarding@resend.dev` sender addresses, as well as non-HTTPS or loopback `BETTER_AUTH_URL` values.

---

## 4. Live Verification Checklist (After Provisioning)
1. Confirm domain status is **Verified** in Resend (SPF + DKIM green).
2. Send a controlled test verification email and password-reset email to a project-owner-controlled test mailbox.
3. Inspect the received email headers to confirm `SPF: PASS`, `DKIM: PASS`, and `DMARC: PASS`, and verify the link targets your trusted HTTPS `BETTER_AUTH_URL`.
4. Update `docs/RELEASE_BLOCKERS.md` and `docs/PRODUCTION_SECURITY_CHECKLIST.md` only after live verification succeeds.
