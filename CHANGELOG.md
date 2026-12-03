# Changelog — ClearCOD SaaS Starter Kit

All notable changes to ClearCOD are documented in this file.

## [1.0.0] — 2026-12-03

### Initial Commercial Digital Product & Synthetic-Data SaaS Starter Kit Release
- **Full-Stack FinTech Architecture:** Next.js `16.4.6` (App Router, Turbopack, React `19.3`, TypeScript `5`), Tailwind CSS `4`, Geist typography, deep navy (`#0B1B34`) & blue accent (`#1D4ED8`) enterprise UI.
- **PostgreSQL 18.7 Defense-in-Depth Security:** 18 public tables, 5 isolated auth tables, 28 forward-only SQL migrations (`0000`–`0027`), 103 indexes, 54 composite tenant foreign keys (`0` `CASCADE DELETE`), 41 integrity triggers, `FORCE RLS` on all 17 tenant-scoped tables, 52 hardened `SECURITY DEFINER` gateways, and 13 permanent least-privilege roles.
- **Exact Integer-Poisha Financial Ledger:** 64-bit PostgreSQL `BIGINT` poisha arithmetic (`1 BDT = 100 poisha`), verified above `Number.MAX_SAFE_INTEGER`.
- **Complete Synthetic Reconciliation Workflow:** Orders, couriers, shipments, CSV import preview & atomic commit (`SYNTHETIC_TEST_V1`), independent reconciliation snapshots, discrepancy review queue, synthetic settlements, merchant receipts, concurrency-safe receipt allocation with durable SHA-256 idempotency, 7 analytical reports, and formula-safe CSV exports.
- **Authentication & 5-Role Multi-Tenant RBAC:** Better Auth (`auth` schema), email verification, password recovery with session revocation, team invitations with token rotation/revocation, and deny-by-default RBAC (`OWNER`, `ADMIN`, `FINANCE`, `OPERATIONS`, `VIEWER`).
- **Production Hardening & Ops:** Global HTTP security headers (`CSP`, `HSTS`, `X-Frame-Options`, `nosniff`, `Permissions-Policy`), distributed **Upstash Redis** rate limiting (fail-closed `503`), **Resend** transactional email transport (acceptance vs delivery honesty, idempotency, bounded retries), `GET /api/health/live` & `GET /api/health/ready`, sanitized structured logging, low-cardinality metrics hooks, and verified **Neon PITR** disaster recovery runbooks & verification scripts.
- **Commercial Portability & Packaging:** Configurable white-label branding (`src/lib/config/brand.ts`), configurable endpoint host guards (`CLEARCOD_FORBIDDEN_PROD_HOST_PREFIX`), buyer installation & customization guides, third-party license audit, and clean release packager (`npm run release:package`).

### Deferred to Future Commercial Launch (Intentional Fail-Closed Safeguards)
- Real Bangladesh courier adapters (`Pathao`, `Steadfast`, `REDX`, `Paperfly`) remain `NOT_VALIDATED` pending buyer-supplied contractual statements & fee schedules.
- Production real-money posting remains fail-closed (`403`) until buyer completes courier validation and production infrastructure provisioning.
