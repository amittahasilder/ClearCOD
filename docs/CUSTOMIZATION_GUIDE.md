# ClearCOD v1.0.0 — Customization & Extension Guide

## 1. White-Label Branding, Theme & Default Language
- **Environment-Based Brand Config (`src/lib/config/brand.ts`):**
  Customize application identity without modifying core business or security code by setting optional `NEXT_PUBLIC_*` variables in `.env.local`:
  - `NEXT_PUBLIC_APP_NAME` (default: `ClearCOD`)
  - `NEXT_PUBLIC_APP_TAGLINE` (default: `Courier COD Settlement Reconciliation`)
  - `NEXT_PUBLIC_SUPPORT_EMAIL` (default: `support@example.com`)
  - `NEXT_PUBLIC_LOGO_URL` (optional relative `/logo.png` or `https://` logo image; falls back to built-in SVG mark)
  - `NEXT_PUBLIC_FAVICON_URL` (optional relative or `https://` favicon URL)
  - `NEXT_PUBLIC_DEFAULT_THEME` (`light`, `dark`, or `system` — default: `system`)
  - `NEXT_PUBLIC_DEFAULT_LOCALE` (`en`, `bn`, or `zh-CN` — default: `en`)
  - `NEXT_PUBLIC_ACCENT_COLOR` (validated 6-digit hex color — default: `#1D4ED8`)
- **Theme System (`src/lib/theme/config.ts` & `src/app/globals.css`):**
  - Supports **Light**, **Dark**, and **System** modes with zero-flash pre-hydration initialization and `localStorage` persistence.
  - Primary Deep Navy (`#0B1B34`) and Blue Accent (`#1D4ED8` / `#3B82F6` in dark mode) tokens live in `src/app/globals.css`.
- **Internationalization (`src/lib/i18n/`):**
  - Ships with **English (`en`)**, **Bengali (`bn`)**, and **Simplified Chinese (`zh-CN`)** using `Geist`, `Noto Sans Bengali`, and `Noto Sans SC` (all SIL OFL 1.1).
  - To add a new language, add the locale code to `src/lib/i18n/config.ts`, create a typed dictionary implementing `TranslationDictionary` in `src/lib/i18n/dictionaries/`, and register it in `src/lib/i18n/index.ts`.
  - Merchant-entered data, consignment IDs, database enums, and API machine-readable error codes are never translated.

## 2. Database Host Safety Guards
- In `.env.local`, set `CLEARCOD_FORBIDDEN_PROD_HOST_PREFIX=<your-prod-db-host-prefix>` so development runtimes automatically refuse accidental connections to your production database (`src/server/db/app-db.ts` and `src/server/auth/auth-db.ts`).

## 3. Customizing Rate-Limit Policies
- Edit `src/server/rate-limit/policies.ts` (`RATE_LIMIT_POLICIES`) to tune per-endpoint request caps and windows (20 centralized policies covering auth, invitations, CSV imports, financial writes, reports, and exports).
- Never weaken the production fail-closed guard (`503` when Upstash Redis is unreachable or times out).

## 4. Adding a Validated Real Courier Adapter (Future Extension)
1. Collect authorized, anonymized merchant settlement statements & contractual rate cards (`docs/REAL_COURIER_EVIDENCE_CHECKLIST.md`).
2. Implement a new adapter implementing `CourierCsvAdapter` in `src/lib/csv/adapters/` and register it in `src/lib/csv/adapters/registry.ts`.
3. Implement an independent contractual fee schedule (never copying courier-reported fees as expected fees) and add full unit + live integration tests before enabling production posting.
