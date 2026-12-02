# Upstash Redis Setup Guide for ClearCOD (Project Owner Runbook)

This guide covers the manual steps required by the project owner to provision Upstash Redis for ClearCOD distributed rate limiting. **Do not commit credentials to Git.**

---

## 1. Create an Upstash Redis Database
1. Sign in to the [Upstash Console](https://console.upstash.com/).
2. Click **Create Database**:
   - **Name:** `clearcod-prod-ratelimit` (and optionally a separate `clearcod-staging-ratelimit` for staging/testing).
   - **Type:** Regional (or Global if deploying across multiple regions).
   - **Region:** Select `ap-southeast-1` (Singapore) to co-locate with Neon PostgreSQL (`ap-southeast-1.aws.neon.tech`) for minimal latency.
   - **TLS:** Enabled (mandatory; ClearCOD rejects non-HTTPS REST URLs).
   - **Eviction:** Enabled (`allkeys-lru` or `volatile-ttl` — all ClearCOD keys include explicit sliding-window TTLs).

---

## 2. Store Credentials in Your Production Secret Manager
Copy the **REST URL** and **REST Token** from the Upstash database dashboard and store them in your production platform secret manager (e.g., Vercel Environment Variables, AWS Secrets Manager, or Doppler) — **never** in `.env` files committed to Git:

```env
RATE_LIMIT_BACKEND=upstash
RATE_LIMIT_TIMEOUT_MS=2000
UPSTASH_REDIS_REST_URL=https://<your-upstash-endpoint>.upstash.io
UPSTASH_REDIS_REST_TOKEN=<your-upstash-rest-token>
```

If deploying behind a verified CDN/edge proxy (Cloudflare, Vercel, Fly.io, Fastly), optionally set:
```env
CLEARCOD_TRUSTED_PROXY_HEADER=cf-connecting-ip
# Allowed values only: cf-connecting-ip | x-vercel-forwarded-for | fly-client-ip | fastly-client-ip
```
Never set `CLEARCOD_TRUSTED_PROXY_HEADER=x-forwarded-for` (ClearCOD rejects it by design).

---

## 3. Live Verification Checklist (After Provisioning)
1. Configure a dedicated **non-production** Upstash test database in `.env.local` (Git-ignored).
2. Run `npm.cmd run test:rate-limit-email` and verify `LIVE-PROVIDER-CHECK` runs cleanly.
3. Verify two independent local instances pointed at the same Upstash test database share atomic counters and return `429` + `Retry-After` on burst traffic.
4. Update `docs/RELEASE_BLOCKERS.md` and `docs/PRODUCTION_SECURITY_CHECKLIST.md` only after live verification passes.
