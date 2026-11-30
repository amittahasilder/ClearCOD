# ClearCOD — CSV Import Security Controls & Threat Model (Steps 08A–08B.2)

**Milestones:** Step 08A (Offline Parser), Step 08B.1 (Preview), Step 08B.2 (Atomic Commit, Signed Confirmation & Import History)  
**Primary Files:** `src/lib/csv/parser.ts`, `src/lib/csv/event-identity.ts`, `src/lib/csv/preview-types.ts`, `src/lib/csv/adapters/registry.ts`, `src/lib/csv/matching.ts`, `src/server/services/import-preview-policy.ts`, `src/server/services/import-preview-token.ts`, `src/server/services/import-preview.ts`, `src/server/services/import-commit.ts`, `src/server/services/import-history.ts`, `drizzle/migrations/0017_durable_import_source_records.sql`, `drizzle/migrations/0018_import_write_gateway_security.sql`

---

## 1. Zero-Dependency Offline Parser Supply-Chain Security

ClearCOD's CSV parser (`src/lib/csv/parser.ts`) is implemented in pure TypeScript with **zero third-party CSV packages**, avoiding supply-chain CVEs, prototype-pollution parser gadgets, and prerelease dependencies.

---

## 2. File & Input Security Controls

| Control | Default Limit / Behavior | Threat Mitigated |
| --- | --- | --- |
| **Max File Size** | `5 MiB` (`5,242,880` bytes), configurable | Memory exhaustion / DoS upload bombs |
| **Max Data Rows** | `5,000` rows per file, configurable | CPU exhaustion / long-running transaction locks |
| **Max Columns** | `64` columns per row, configurable | Wide-row parser DoS |
| **Max Field Size** | `4,096` bytes per cell, configurable | Single-cell memory/log amplification |
| **Binary / NUL Rejection** | Any `0x00` byte rejected (`UNSUPPORTED_BINARY_CONTENT`) | Disguised executables, Excel `.xlsx`/`.xls` binary uploads |
| **Strict UTF-8 Decoding** | `TextDecoder("utf-8", { fatal: true })`; UTF-16/UTF-32 BOM rejected (`UNSUPPORTED_ENCODING`); UTF-8 BOM stripped safely | Encoding confusion & mojibake silent corruption |
| **Delimiter Enforcement** | Comma `,` only; `;`, `\t`, `\|` header lines rejected (`UNSUPPORTED_DELIMITER`) | Silent single-column misparsing |
| **Header Hardening** | Rejects blank headers (`MISSING_HEADER`) and case-insensitive duplicates (`DUPLICATE_HEADER`) | Column shadowing & silent field overwrite |
| **Strict RFC 4180 Grammar** | Rejects unclosed quotes, unescaped inner quotes, trailing chars after closing quote, inconsistent column counts | Row-splitting & field-smuggling attacks |
| **No External File URLs** | Offline buffer/string input only; ZERO URL fetching | SSRF & arbitrary remote file inclusion |
| **No Public Upload Endpoints** | Zero upload routes exposed in Step 08A | Unauthenticated or premature ingestion exposure |

---

## 3. Untrusted Content & Spreadsheet Formula Injection (CWE-1236)

1. **Inert Data Storage:** Every cell in an imported CSV is treated strictly as untrusted UTF-8 text. The parser NEVER evaluates formulas, scripts, macros, HTML, or embedded instructions.
2. **Import-Time Warning:** `isFormulaLikeUntrustedValue` detects leading `=`, `+`, `-`, `@`, `\t`, or `\r` (including after leading whitespace/control chars) on non-numeric cells and emits a non-blocking `UNTRUSTED_FORMULA_LIKE_TEXT` warning while keeping the verbatim value for audit integrity.
3. **Export-Time Neutralization:** `sanitizeCsvExportCell` prefixes any formula-triggering cell with `'` and applies RFC 4180 double-quote escaping so future ClearCOD CSV exports can never execute commands when opened in Excel or Google Sheets.

---

## 4. Privacy, Tenant Isolation & Fail-Closed Adapter Controls

- **Zero PII Matching:** Matching operates strictly on `(organizationId, courierId, exact consignmentRef)` and optional `merchantAccountRef`. Customer names, phone numbers, and addresses are NEVER required or used for matching.
- **Cross-Tenant Isolation:** `classifyAndMatchNormalizedRows` filters candidate shipments and settled events strictly to the authorized `organizationId` and `courierId`; cross-tenant consignment collisions produce `VALID_UNMATCHED` without disclosing another tenant's shipment existence.
- **Fail-Closed Adapters:** `SYNTHETIC_TEST_V1` is blocked unless `allowSyntheticTestAdapter: true` is passed explicitly in test/dev code. All real courier IDs (`PATHAO_SETTLEMENT`, `STEADFAST_SETTLEMENT`, `REDX_SETTLEMENT`, `PAPERFLY_SETTLEMENT`) fail closed with `ADAPTER_NOT_VALIDATED`.
- **Database Privilege Posture Unchanged:** Steps 08A and 08B.1 add **zero** database migrations, **zero** new roles, and **zero** write grants to `clearcod_app`. Future Step 08B.2 commit workflows must re-verify `imports:commit` / `settlements:write` (`OWNER`/`ADMIN`/`FINANCE`) inside PostgreSQL under the established `clearcod:org-team:<org>` shared advisory lock.

---

## 5. Step 08B.1 Live Upload & Preview Hardening

| Layer | Security Control | Enforcement |
| --- | --- | --- |
| **Pre-Body Authorization** | `requireOrganizationPermission(headers, "imports:preview")` executes BEFORE reading multipart bytes | Unauthenticated (`401`), unverified, suspended, `OPERATIONS`, and `VIEWER` callers (`403`) cannot force server memory allocation |
| **Streaming Request Cap** | `readBoundedRequestBytes` aborts stream at `5 MiB + 128 KiB` before `FormData` parsing | Prevents oversized upload memory exhaustion (`413 PAYLOAD_TOO_LARGE`) |
| **Strict Multipart Allowlist** | Only `file` (max 1), `courierId`, and `adapterId` allowed | Blocks mass-assignment / spoofed client flags (`allowSynthetic`, `organizationId`) with `400` |
| **Zero-Disk Processing** | Uploaded bytes stay strictly in request-scoped memory (`Uint8Array`) | Zero temporary files written to disk; zero raw CSV rows or PII logged |
| **Magic-Byte & Extension Blocking** | Rejects `.xlsx`/`.xls`/`.zip`/`.exe`/`.pdf`/`.svg`/`.html` + `PK\x03\x04`, OLE2, GZIP, `%PDF`, `MZ`, `ELF`, and NUL bytes | Prevents disguised archives, spreadsheets, and binaries (`400`) |
| **Filename Sanitization** | `sanitizeUploadedFilename` strips directory paths, traversal (`..`), and control chars | Prevents path traversal and log/UI injection |
| **Server-Side Synthetic Allowlist** | `evaluateSyntheticImportPolicy` ALWAYS rejects `NODE_ENV=production`; requires `CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT=true` AND exact verified `organization.id` UUID on server allowlist | Never trusts browser flags, headers, or workspace display names |
| **Rate Limiting** | 20 requests / 60s per `(authUserId, organizationId)` (`api:write:import-preview`) | Mitigates CPU/DB preview flooding (`429 RATE_LIMIT_EXCEEDED` + `Retry-After`) |
| **Batched RLS Read Queries** | Max 3 parameterized `SELECT` queries (`ANY($3::text[])`) inside `FORCE RLS` transaction | Eliminates N+1 query DoS and enforces cross-tenant isolation at DB layer |
| **Adversarial & Fuzz Verification** | 150-case deterministic PRNG fuzz suite + malformed UTF-8 + multiline quotes + 6 binary magic headers (`CSV-7`) | Verified zero uncaught parser exceptions and strict resource bound enforcement |

---

## 6. Step 08B.2 Atomic Commit & Durable Source Evidence Hardening

| Layer | Security Control | Enforcement |
| --- | --- | --- |
| **Tamper-Proof Preview Token** | HMAC-SHA256 (`timingSafeEqual`) using dedicated `CLEARCOD_IMPORT_PREVIEW_SECRET` or HKDF-SHA256 purpose-separated subkey; 15-min TTL | Binds `domainUserId`, `organizationId`, `courierId` + `rowVersion`, `adapterId`/`version`, `fileSha256`, `previewFingerprint`, `shipmentsStateDigest`, `existingEventsStateDigest` |
| **Zero Client Trust on Commit** | Original CSV must be re-uploaded and re-parsed server-side; client rows/totals rejected (`400`) | Prevents modified-file attacks (`400 PREVIEW_FILE_MISMATCH`) and forged matching results |
| **Actor-Bound Durable Idempotency** | `import_records_org_type_idemp_uidx` + `idempotency_actor_user_id` + `idempotency_payload_hash` | Replay requires live `imports:commit` auth; different payload/actor returns `409`; expired token cannot authorize a new commit |
| **Dedicated `clearcod_import_definer`** | `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `search_path = pg_catalog, pg_temp`, zero dynamic SQL | `clearcod_app` retains ZERO direct write grants on all 14 `public.*` tables; `PUBLIC` and `clearcod_auth` revoked |
| **Append-Only Evidence Immutability** | `import_records_immutability_trg`, `import_records_no_delete_trg`, `import_source_rows_no_update_trg`, `import_source_rows_no_delete_trg` | Blocks tampering or permanent deletion of committed source evidence even by table owner |
| **Cross-Tenant History Isolation** | `FORCE RLS` + tenant-scoped queries on `GET /api/imports`, `[id]`, `[id]/rows` | Cross-tenant IDs return `404 IMPORT_NOT_FOUND` (zero enumeration) |
