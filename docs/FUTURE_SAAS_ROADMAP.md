# ClearCOD Future Commercial SaaS Roadmap

ClearCOD is currently finalized as a verified **synthetic-data fintech portfolio prototype**. Transitioning to a live commercial SaaS platform requires completing the following phased roadmap (matching [`docs/RELEASE_BLOCKERS.md`](./RELEASE_BLOCKERS.md)):

## Phase 1 — Real Bangladesh Courier Validation & Contractual Fee Engine
1. Obtain authorized, anonymized merchant settlement statements, shipment exports, and contractual rate cards (`docs/REAL_COURIER_EVIDENCE_CHECKLIST.md`).
2. Implement versioned `merchant_courier_fee_schedules` (weight slabs, zones, COD basis points, return & partial-delivery surcharges, VAT rules) and optional `.xlsx` ingestion if required.
3. Build and validate the first real courier adapter (**Steadfast Courier** or **Pathao Courier**) against real anonymized fixtures, then expand to REDX and Paperfly.

## Phase 2 — Production Infrastructure & External Providers
1. Provision dedicated production Neon PostgreSQL roles (`clearcod_owner`, `clearcod_app`, `clearcod_auth`) with rotated credentials in a managed secret store.
2. Configure production **Resend** custom sending domain with verified **SPF, DKIM, and DMARC** (`p=quarantine`/`p=reject`) + delivery webhooks.
3. Provision a dedicated production **Upstash Redis** database co-located in `ap-southeast-1`.
4. Provision automated daily client-side encrypted `pg_dump` backups to WORM offsite object storage (S3/R2) + Neon Launch/Scale PITR retention.
5. Connect structured diagnostic logs and `registerAlertHandler` hooks to a hosted observability & on-call alerting platform.

## Phase 3 — Commercial Launch Readiness
1. Complete legal/compliance review, terms of service, privacy policy, and merchant billing integration.
2. Run controlled pilot onboarding with 3–5 friendly Bangladesh e-commerce merchants in shadow reconciliation mode before enabling full production posting.
