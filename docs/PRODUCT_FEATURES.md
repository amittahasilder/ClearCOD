# ClearCOD v1.0.0 — Complete Feature Specification

## 1. Public & Onboarding Experience
- **Enterprise FinTech Landing Page (`/`):** Clear product positioning, financial workflow showcase, and direct CTA to the interactive demo and authentication.
- **Interactive Synthetic Demo (`/demo`):** Zero-signup hands-on COD reconciliation sandbox with exact integer-poisha totals, receipt recording, search/status filtering, reset, and formula-safe CSV export.
- **Hardened Authentication (`/register`, `/login`, `/verify-email`, `/forgot-password`, `/reset-password`):** Better Auth with PostgreSQL-backed sessions in an isolated `auth` schema, mandatory email verification, single-use password reset with full session revocation, and open-redirect protection.

## 2. Multi-Tenant Workspace & RBAC
- **Organization Onboarding & Workspace Switching (`/onboarding`, `/account`):** Immutable `auth.user -> public.users` identity mapping and multi-organization support.
- **5-Role Deny-by-Default RBAC (`/dashboard/team`):** `OWNER`, `ADMIN`, `FINANCE`, `OPERATIONS`, and `VIEWER` enforced in both Next.js services and PostgreSQL `SECURITY DEFINER` gateways.
- **Team Invitations (`/invite/accept`):** 256-bit hashed single-use tokens, token-rotated resend, atomic revocation, and email-match verification.

## 3. Core COD Financial & Operational Modules
- **Orders (`/dashboard/orders`):** Exact `BIGINT` poisha COD validation, strict mass-assignment allowlists, optimistic locking, and settlement-link protection.
- **Couriers & Shipments (`/dashboard/couriers`, `/dashboard/shipments`):** Courier management, consignment tracking (preserving leading zeros), shipment status lifecycle, and audit-derived history.
- **CSV Import Preview & Atomic Commit (`/dashboard/import`, `/dashboard/import/history`):** Strict UTF-8 RFC-4180 parser, binary/formula-injection defense, HMAC-SHA256 tamper-proof preview confirmation tokens, exact-file & business-event deduplication (`SYNTHETIC_TEST_V1`).
- **Reconciliation & Discrepancies (`/dashboard/reconciliation`, `/dashboard/discrepancies`):** Independent expected-vs-reported calculation, immutable reconciliation snapshots, evidence-backed discrepancy classification, and auditable review events.
- **Settlements, Receipts & Payment Reconciliation (`/dashboard/settlements`, `/dashboard/receipts`, `/dashboard/payment-reconciliation`):** Snapshot-derived synthetic settlements, merchant bank/MFS receipt recording, and over-allocation-proof concurrent receipt allocation with durable SHA-256 idempotency.
- **Financial Reports & CSV Exports (`/dashboard/reports`):** 7 analytical views (overview, couriers, shipments, discrepancies, settlements, receipts, outstanding), native SVG charts, and spreadsheet formula-neutralized CSV exports.

## 4. Security, Reliability & Operations
- **HTTP Hardening:** Global CSP, HSTS (production), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `COOP`, `X-Powered-By` disabled, `Cache-Control: private, no-store` on all API routes, same-origin CSRF guards.
- **Distributed Rate Limiting:** Upstash Redis sliding-window engine with 20 centralized policies, privacy-preserving HMAC-SHA256 keys, spoofed `X-Forwarded-For` resistance, and fail-closed `503`.
- **Production Email Infrastructure:** Resend SDK transport with strict domain validation, idempotency keys, bounded transient retries, HTML escaping, and acceptance-vs-delivery honesty.
- **Observability & Disaster Recovery:** `GET /api/health/live`, `GET /api/health/ready`, sanitized structured diagnostic logs, low-cardinality metrics hooks, bounded `15s` PostgreSQL pool timeouts, and verified Neon PITR recovery scripts (`npm run dr:verify`).
