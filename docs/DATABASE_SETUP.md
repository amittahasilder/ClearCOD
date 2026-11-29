# ClearCOD — Database Setup & Connection Verification

- **Project:** ClearCOD
- **Stage:** Step 05B.2 — Drizzle ORM Installation & Neon PostgreSQL Connection Verification
- **Database Provider:** Neon Managed PostgreSQL (Singapore region, `ap-southeast-1.aws.neon.tech`)
- **Verified PostgreSQL Version:** `18.7`
- **Target Development Database:** `clearcod`
- **Security Note:** This document contains zero real credentials, usernames, passwords, or private connection strings.

---

## 1. Installed Database Dependencies

All installed packages are stable (non-prerelease) releases compatible with Node.js `v26.13.1` Active LTS, Next.js `16.4.6`, and TypeScript `5.9.3`:

| Package | Dependency Type | Installed Version | Purpose |
| --- | --- | --- | --- |
| `drizzle-orm` | `dependencies` | `0.45.4` | TypeScript SQL ORM for PostgreSQL (`drizzle-orm/node-postgres`) |
| `pg` | `dependencies` | `8.23.1` | Official `node-postgres` PostgreSQL driver |
| `server-only` | `dependencies` | `0.0.1` | Guarantees Next.js server-only DB modules cannot be imported into client bundles |
| `drizzle-kit` | `devDependencies` | `0.31.11` | SQL migration generator and schema CLI (ready for Step 05B.3) |
| `@types/pg` | `devDependencies` | `8.23.1` | TypeScript type definitions for `pg` |

- **`dotenv` not installed:** Node.js `v26.13.1` provides built-in `process.loadEnvFile(".env.local")`, so an extra `dotenv` package was not required for Step 05B.2.

---

## 2. Environment Configuration

1. Keep `.env.example` tracked in Git with empty placeholders only:
   ```env
   DATABASE_URL=
   DATABASE_URL_UNPOOLED=
   ```
2. Copy the placeholders into `.env.local` (which is ignored by `.gitignore` and must never be committed) and set:
   - **`DATABASE_URL`**: Neon **pooled** connection string (hostname includes `-pooler.`) for runtime application queries.
   - **`DATABASE_URL_UNPOOLED`**: Neon **direct (unpooled)** connection string (same endpoint without `-pooler.`) for schema migrations and administrative tasks.
3. Verify Git protection before running any database commands:
   ```powershell
   git check-ignore -v .env.local
   git ls-files .env.local
   ```
   `.env.local` must match `.gitignore` and return empty output from `git ls-files`.

---

## 3. Database Connection Test Procedure

A reusable verification script is provided at `scripts/db-check.ts` and exposed via:

```powershell
npm.cmd run db:check
```

What `scripts/db-check.ts` checks:
1. Confirms `.env.local` exists and loads it via Node.js built-in `process.loadEnvFile(".env.local")`.
2. Validates that both `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) are well-formed `postgresql://` URLs targeting the **exact same Neon endpoint and target database (`clearcod`)**.
3. Rejects insecure `sslmode` values (`disable`, `allow`, `prefer`).
4. Opens separate read-only connections for both the pooled and direct endpoints, executes:
   ```sql
   SELECT 1 AS ok, current_database() AS database_name, current_setting('server_version') AS server_version
   ```
5. Verifies active TLS encryption and peer certificate/hostname authorization on the live socket.
6. Closes every PostgreSQL client cleanly in `finally` blocks and redacts any connection strings or passwords if an error occurs.

---

## 4. TLS Verification Approach

Following the official `node-postgres` (`pg`) documentation:
- Passing `connectionString` with `sslmode=...` takes precedence over a separate `ssl` options object in `pg`.
- To guarantee strict **CA certificate chain validation and hostname verification** without disabling certificate checks (`rejectUnauthorized` is **never** set to `false`) and without modifying `.env.local`:
  - `scripts/db-check.ts` parses the configured URL in memory and enforces `sslmode=verify-full` while preserving `channel_binding=require`.
  - After connecting, the script inspects the active Node.js `TLSSocket` to verify `encrypted === true`, `authorized === true`, negotiated TLS protocol (`TLSv1.3`), and peer certificate Common Name (`*.c-5.ap-southeast-1.aws.neon.tech`).

---

## 5. Actual Verification Results (2026-11-28)

### A. Live Database Connection (`npm.cmd run db:check`)
- **Environment Security:** `.env.local` present, Git-ignored (`.gitignore:41:.env.*`), and untracked.
- **Endpoint Alignment:** `MATCH` — both `DATABASE_URL` and `DATABASE_URL_UNPOOLED` target the same Singapore Neon endpoint (`ap-southeast-1.aws.neon.tech`) and database `clearcod`.
- **Pooled Connection (`DATABASE_URL`):** **PASS**
  - `SELECT 1`: `OK`
  - Database verified: `clearcod`
  - PostgreSQL version: `18.7 (3190d2f)`
  - TLS verification: `encrypted=true`, `authorized=true`, `protocol=TLSv1.3`, `peerCN=*.c-5.ap-southeast-1.aws.neon.tech`
- **Direct Connection (`DATABASE_URL_UNPOOLED`):** **PASS**
  - `SELECT 1`: `OK`
  - Database verified: `clearcod`
  - PostgreSQL version: `18.7 (3190d2f)`
  - TLS verification: `encrypted=true`, `authorized=true`, `protocol=TLSv1.3`, `peerCN=*.c-5.ap-southeast-1.aws.neon.tech`

### B. Regression Suite
- **`npm.cmd test`:** **PASS** (`8/8` unit tests passed, `0` failed, `178ms`)
- **`npm.cmd run lint`:** **PASS** (`exit code 0`, `0` errors, `0` warnings)
- **`npx.cmd tsc --noEmit`:** **PASS** (`exit code 0`)
- **`npm.cmd run build`:** **PASS** (`exit code 0`, Turbopack compiled in `797ms`, `/` and `/demo` prerendered cleanly)

---

## 6. Remaining Limitations & Next Milestone Notes

1. **No Schema or Migrations Applied Yet:** Zero database tables have been created and zero migrations have been run in Step 05B.2 (planned for Step 05B.3).
2. **Temporary Owner Role in Local `.env.local`:** The current local connection uses the Neon owner role strictly for initial local connectivity testing. A restricted non-owner, non-`BYPASSRLS` runtime role (`clearcod_app`) will be provisioned in a dedicated security milestone before handling multi-tenant production traffic.
3. **Explicit `sslmode=verify-full` in Production:** Local `.env.local` currently contains `sslmode=require` (enforced to `verify-full` in `scripts/db-check.ts`). Production environment variables should explicitly specify `sslmode=verify-full`.
4. **Dev-Only Transitive Audit Notice:** Installing `drizzle-kit@0.31.11` introduced `4 moderate` transitive dev-dependency audit notices (primarily via `@esbuild-kit/*` / `esbuild` used only by the CLI during development, not shipped in the Next.js production bundle). Review before CI enforcement.
5. **No Public DB APIs or Auth Yet:** No API routes, authentication, or real customer data are connected yet; existing landing page and `/demo` synthetic dashboard remain untouched.
