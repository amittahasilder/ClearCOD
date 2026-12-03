# ClearCOD v1.0.0 — Customization & Extension Guide

## 1. White-Label Branding & Theme
- **Environment-Based Brand Config (`src/lib/config/brand.ts`):**
  Set optional `NEXT_PUBLIC_APP_NAME`, `NEXT_PUBLIC_APP_TAGLINE`, and `NEXT_PUBLIC_SUPPORT_EMAIL` in `.env.local` to customize application identity without editing core logic.
- **Design System & Colors (`src/app/globals.css`):**
  - Primary Deep Navy: `#0B1B34`
  - Primary Blue Accent: `#1D4ED8`
  - Typography: `Geist` & `Geist Mono` loaded via `next/font/google` in `src/app/layout.tsx` (SIL Open Font License 1.1).
  - Update CSS custom properties in `src/app/globals.css` to re-theme the entire landing page, demo, auth flows, and dashboard consistently.

## 2. Database Host Safety Guards
- In `.env.local`, set `CLEARCOD_FORBIDDEN_PROD_HOST_PREFIX=<your-prod-db-host-prefix>` so development runtimes automatically refuse accidental connections to your production database (`src/server/db/app-db.ts` and `src/server/auth/auth-db.ts`).

## 3. Customizing Rate-Limit Policies
- Edit `src/server/rate-limit/policies.ts` (`RATE_LIMIT_POLICIES`) to tune per-endpoint request caps and windows (20 centralized policies covering auth, invitations, CSV imports, financial writes, reports, and exports).
- Never weaken the production fail-closed guard (`503` when Upstash Redis is unreachable or times out).

## 4. Adding a Validated Real Courier Adapter (Future Extension)
1. Collect authorized, anonymized merchant settlement statements & contractual rate cards (`docs/REAL_COURIER_EVIDENCE_CHECKLIST.md`).
2. Implement a new adapter implementing `CourierCsvAdapter` in `src/lib/csv/adapters/` and register it in `src/lib/csv/adapters/registry.ts`.
3. Implement an independent contractual fee schedule (never copying courier-reported fees as expected fees) and add full unit + live integration tests before enabling production posting.
