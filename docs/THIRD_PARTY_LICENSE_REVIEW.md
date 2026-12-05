# ClearCOD v1.0.0 — Third-Party License & IP Review

- **Audit Date:** 2026-12-03
- **Audit Method:** Programmatic inspection of all installed `node_modules/*/package.json` manifests, fonts, and bundled UI assets.
- **Legal Disclaimer:** This is an engineering compliance inventory, **not legal advice**. Have qualified legal counsel review commercial redistribution terms before commercial sale.

---

## 1. Direct Dependencies (100% Commercially Permissive)

| Package | Installed Version | License | Runtime / Dev | Commercial Redistribution Notes |
| :--- | :---: | :---: | :---: | :--- |
| `next` | `16.4.6` | **MIT** | Runtime | Permissive; retain copyright/license notice |
| `react` / `react-dom` | `19.3.0` | **MIT** | Runtime | Permissive; retain copyright/license notice |
| `better-auth` | `1.7.28` | **MIT** | Runtime | Permissive; retain copyright/license notice |
| `drizzle-orm` | `0.45.4` | **Apache-2.0** | Runtime | Permissive; retain Apache-2.0 notice |
| `pg` | `8.23.1` | **MIT** | Runtime | Permissive; retain copyright/license notice |
| `@upstash/redis` | `1.41.1` | **MIT** | Runtime | Permissive; retain copyright/license notice |
| `@upstash/ratelimit` | `2.2.4` | **MIT** | Runtime | Permissive; retain copyright/license notice |
| `resend` | `6.41.0` | **MIT** | Runtime | Permissive; retain copyright/license notice |
| `server-only` | `0.0.1` | **MIT** | Runtime | Permissive |
| `tailwindcss` / `@tailwindcss/turbopack` | `4.3.3` | **MIT** | Dev/Build | Permissive |
| `typescript` | `5.9.3` | **Apache-2.0** | Dev/Build | Permissive |
| `drizzle-kit` | `0.31.11` | **MIT** | Dev | Permissive |
| `eslint` / `eslint-config-next` | `9.39.5` / `16.4.6` | **MIT** | Dev | Permissive |
| `@types/node`, `@types/pg`, `@types/react`, `@types/react-dom` | — | **MIT** | Dev | Permissive |

---

## 2. Transitive Dependencies Flagged for Review (Zero Strong Copyleft)

- **Strong Copyleft (`GPL`, `AGPL`, `SSPL`):** **0 packages found** across the entire dependency tree.
- **Weak / File-Level Copyleft Transitive Packages (4 packages):**
  1. `lightningcss` (`1.32.0`) & `lightningcss-win32-x64-msvc` (`1.32.0`) — **MPL-2.0** (build-time CSS engine used by Tailwind CSS v4).
  2. `axe-core` (`4.14.1`) — **MPL-2.0** (dev-only linting dependency via `eslint-config-next`).
  3. `@img/sharp-win32-x64` (`0.35.5`) — **Apache-2.0 AND LGPL-3.0-or-later** (optional image optimization native binary used by Next.js).
- **Redistribution Impact:** Because the ClearCOD v1.0.0 source package **excludes `node_modules/`** (buyers install third-party packages directly from npm via `npm ci`), none of these third-party binaries are redistributed inside `clearcod-v1.0.0.zip`.

---

## 3. Fonts, Icons & Visual Assets
- **Fonts:** `Geist`, `Geist Mono`, `Noto Sans Bengali`, and `Noto Sans SC` loaded via `next/font/google` — all licensed under **SIL Open Font License 1.1** (commercially permissive and freely redistributable in web applications).
- **Icons & Charts:** 100% custom inline SVG components authored in-repo (zero third-party stock images, zero unlicensed icon fonts).
- **Screenshots (`docs/screenshots/`):** Original captures of the ClearCOD synthetic-data UI authored by the project owner.
