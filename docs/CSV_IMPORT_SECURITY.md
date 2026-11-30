# ClearCOD — CSV Import Security Controls & Threat Model (Step 08A)

**Milestone:** Step 08A — Courier CSV Import Architecture, Source Validation & Offline Parser Foundation  
**Primary Files:** `src/lib/csv/parser.ts`, `src/lib/csv/adapters/registry.ts`, `src/lib/csv/matching.ts`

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
- **Database Privilege Posture Unchanged:** Step 08A adds **zero** database migrations, **zero** new roles, and **zero** write grants to `clearcod_app`. Future Step 08B+ commit workflows must re-verify `settlements:write` (`OWNER`/`ADMIN`/`FINANCE`) inside PostgreSQL under the established `clearcod:org-team:<org>` shared advisory lock.
