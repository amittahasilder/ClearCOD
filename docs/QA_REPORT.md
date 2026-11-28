# ClearCOD — Step 04B Frontend QA Report

- **Project:** ClearCOD
- **Workspace:** `C:\Naruto\BEST_FULL_STCAK_PROJECT\clearcod`
- **Date:** 2026-11-28
- **Routes Audited:** `/` (Landing Page), `/demo` (Interactive Reconciliation Dashboard)
- **Live Dev Server URL:** `http://localhost:3001` (`/` and `/demo`; port `3000` was occupied by another process `3508`, so Next.js bound to `3001`)

---

## 1. Tests Performed

### A. Static Code, Responsive Layout, Accessibility & Security Audit
Audited all frontend, domain, validation, CSV export, and test files:
- `src/app/layout.tsx`, `src/app/globals.css`, `src/app/page.tsx`, `src/app/demo/page.tsx`
- `src/components/site-header.tsx`, `src/components/reconciliation-preview.tsx`
- `src/components/demo/demo-dashboard.tsx`, `src/components/demo/settlement-comparison-chart.tsx`, `src/components/demo/add-receipt-form.tsx`
- `src/lib/reconciliation/types.ts`, `fixtures.ts`, `calculations.ts`, `validation.ts`, `csv-export.ts`
- `tests/reconciliation.test.ts`
- `package.json`, `tsconfig.json`, `AGENTS.md`

### B. Automated Unit & Build Verification
Executed all configured automated suites after applying fixes (with no dev server running during `next build` to avoid `.next` lock conflicts):
1. `npm.cmd test` (`node --test tests/*.test.ts`)
2. `npm.cmd run lint` (`eslint`)
3. `npx.cmd tsc --noEmit`
4. `npm.cmd run build` (`next build`)

### C. Automated Browser Verification Attempt
Started `npm.cmd run dev` (bound to `http://localhost:3001`) and attempted automated browser inspection via Chrome DevTools MCP (`browser` subagent) without altering personal Chrome settings or Windows execution policy.

---

## 2. Bugs Discovered

| ID | Severity | Area | File | Description |
| --- | --- | --- | --- | --- |
| **QA-01** | Medium | Responsive (`360px`) | `src/components/demo/demo-dashboard.tsx` | On `360px` mobile screens, the sticky `/demo` header combined hamburger toggle, brand mark/wordmark, `Export CSV` (with icon), and `Reset Demo` with padding/gaps totaling ~406px, causing horizontal crowding/clipping. |
| **QA-02** | Medium | Responsive (`768px`) | `src/components/site-header.tsx` | At the `768px` (`md`) tablet breakpoint, showing the logo, 3 nav links (`gap-8`), and both header CTAs (`See How It Works` + `Explore Demo`) totaled ~763px, risking awkward wrapping inside the 64px header bar. |
| **QA-03** | Medium | Keyboard Accessibility | `src/components/site-header.tsx`, `src/components/demo/demo-dashboard.tsx` | Open mobile navigation drawers on `/` and `/demo` did not dismiss when pressing the `Escape` key and did not restore focus to the toggle button. |
| **QA-04** | High | CSV Security (Formula Injection) | `src/lib/reconciliation/csv-export.ts` | `sanitizeCsvCell` only stripped ASCII spaces (`replace(/^ +/, "")`) before checking formula prefixes (`=`, `+`, `-`, `@`), leaving newline- or non-breaking-space-prefixed payloads (`\n=1+1`, `\u00A0=1+1`) un-prefixed. |
| **QA-05** | Low | CSV Download Reliability | `src/components/demo/demo-dashboard.tsx` | `URL.revokeObjectURL(url)` executed synchronously right after `link.click()`, which can interrupt Blob downloads in some browsers before reading finishes. |
| **QA-06** | Low | Accessibility & UX | `src/components/reconciliation-preview.tsx`, `src/components/demo/demo-dashboard.tsx`, `src/lib/reconciliation/validation.ts` | Data tables lacked `sr-only` `<caption>` labels; clicking the preview order button bubbled to the parent `<tr>` `onClick` and used `aria-current` instead of `aria-pressed`; shipment search lacked an explicit keyboard-accessible `Clear` button; invalid amount error did not explicitly state "without commas". |
| **QA-07** | Low | Tooling Warning | `package.json` | Running `npm.cmd test` emitted a Node.js `MODULE_TYPELESS_PACKAGE_JSON` warning because `"type": "module"` was omitted. |

---

## 3. Bugs Fixed

- **QA-01 Fixed:** Adjusted `/demo` header spacing (`px-3 sm:px-6 lg:px-8`), added `whitespace-nowrap`, tightened mobile button padding (`px-2.5 sm:px-3`), hid the decorative download icon below `sm`, and shortened visible mobile reset text to `Reset` (with full `aria-label="Reset demo to initial synthetic data"`). Total mobile header width now fits comfortably within `360px`.
- **QA-02 Fixed:** Adjusted `/` header nav gap to `gap-5 lg:gap-8`, added `whitespace-nowrap` to all nav links and buttons, and moved the secondary `See How It Works` header button to `lg:inline-flex` while keeping `Explore Demo` visible from `md` upward (`How It Works` remains in the primary nav at `md`).
- **QA-03 Fixed:** Added `Escape` key listeners to both mobile menus (`SiteHeader` and `DemoDashboard`) that close the drawer and restore focus to the menu toggle button via `useRef`.
- **QA-04 Fixed:** Updated `sanitizeCsvCell` to normalize all leading whitespace (`replace(/^[\s\u00A0]+/, "")`) and treat leading `\t`, `\r`, and `\n` as dangerous triggers; added regression assertions for `\n=1+1` and `\u00A0=1+1` in `tests/reconciliation.test.ts`.
- **QA-05 Fixed:** Deferred `URL.revokeObjectURL(url)` with `window.setTimeout(..., 1000)`.
- **QA-06 Fixed:** Added `sr-only` captions to all 3 data tables, stopped event propagation and switched to `aria-pressed` on the preview row button, added an accessible `Clear` button to shipment search, and updated the invalid BDT error message to clarify `"without commas"` (plus added `"1,010"` rejection assertion in tests).
- **QA-07 Fixed:** Added `"type": "module"` to `package.json`; verified clean warning-free execution across `test`, `lint`, `tsc`, and `build`.

---

## 4. Passed Checks

- **`npm.cmd test` (PASS — 8/8 tests, 0 failures, 0 warnings, 135ms):**
  - Initial integer poisha financial totals verified:
    - Total COD Collected: `BDT 3,000` (`300,000` poisha)
    - Total Delivery Charges: `BDT 140` (`14,000` poisha)
    - Total Return Charges: `BDT 30` (`3,000` poisha)
    - Expected Settlement: `BDT 2,830` (`283,000` poisha)
    - Courier-Reported Settlement: `BDT 2,810` (`281,000` poisha)
    - Merchant-Confirmed Receipts: `BDT 1,800` (`180,000` poisha)
    - Settlement Variance (batch-level): `BDT 20` (`2,000` poisha)
    - Awaiting Receipt Confirmation: `BDT 1,010` (`101,000` poisha)
  - BDT string-to-poisha parsing without floating-point drift (including rejection of `"1,010"`, `"-10"`, `"10.123"`, `"1e3"`, `"abc"`).
  - Adding a `BDT 1010` receipt updates Confirmed Receipts to `BDT 2,810`, Awaiting Confirmation to `BDT 0`, and keeps Settlement Variance at `BDT 20`.
  - Duplicate receipt rejection (exact, case-insensitive, whitespace-trimmed).
  - Rejection of invalid dates (`2026-02-30`), zero/negative/excessive amounts (`1010.01`), and additions once balance reaches `BDT 0`.
  - Reset restores 3 shipments and 1 initial receipt (`BDT 1,800`) cleanly with no duplicates across repeated resets.
  - Shipment status filtering (`All`, `Delivered`, `Returned`) and case-insensitive search.
  - CSV export consistency with domain totals (initial and post-receipt) and formula-injection sanitization (`=`, `+`, `-`, `@`, `\t`, `\n`, `\u00A0`, leading spaces, RFC-4180 quotes/commas).
- **`npm.cmd run lint` (PASS — exit code `0`, 0 errors, 0 warnings).**
- **`npx.cmd tsc --noEmit` (PASS — exit code `0`, 0 TypeScript errors).**
- **`npm.cmd run build` (PASS — exit code `0`, Turbopack compiled in `1212ms`, TypeScript passed in `2.7s`, static prerender succeeded for `/`, `/_not-found`, and `/demo`).**
- **`npm.cmd run dev` (RUNNING — ready in `451ms` on `http://localhost:3001`).**

---

## 5. Failed Checks

- **None** among all executed automated checks (`test`, `lint`, `tsc`, `build`).
- **Blocked (not passed):** Automated live Chrome DevTools execution could not connect because Chrome remote debugging (`DevToolsActivePort`) was unavailable (see Section 6).

---

## 6. Unverified Checks (Manual Browser Testing Required)

Because automated browser access via Chrome DevTools failed with:
```text
ENOENT: no such file or directory, open 'C:\Users\Nahi\AppData\Local\Google\Chrome\User Data\DevToolsActivePort'
```
the following checks are **unverified** by automation and must be confirmed manually in a real browser:

1. **Runtime Browser Console & Network Errors:** Open DevTools Console on `http://localhost:3001/` and `http://localhost:3001/demo` and verify 0 console errors / hydration warnings.
2. **Responsive Visual Inspection Across 7 Viewports:**
   - Mobile: `360px`, `390px` (check header fit, no horizontal page scroll, mobile drawer open + `Escape` close, table inner horizontal scroll)
   - Tablet: `768px`, `1024px` (check `/` navbar alignment and `/demo` card grids)
   - Laptop: `1366px`
   - Desktop: `1440px`, `1920px` (check sidebar sticky alignment, typography scale, spacing)
3. **Interactive UI Walkthrough:**
   - On `/`: click nav links, test synthetic preview filters/row selection, click **Explore Demo** -> navigates to `/demo`.
   - On `/demo`: verify initial metrics (`2,830` / `2,810` / `1,800` / `20` / `1,010`), toggle **Inspect Calculation Details**, filter (`Delivered`, `Returned`, `All`) and search (`DEMO-S002` + **Clear**).
   - Submit duplicate `DEMO-RCPT-001` (rejected), invalid `1011` or `-50` (rejected), then valid `DEMO-RCPT-002` + `2026-11-28` + `1010` -> verify Confirmed = `BDT 2,810`, Awaiting = `BDT 0`, Variance = `BDT 20`.
   - Click **Export CSV** and inspect downloaded `.csv` file in Excel/Notepad.
   - Click **Reset Demo** -> verify original state restored without duplicates; test browser refresh resets demo state; click **Back to Homepage** -> navigates to `/`.

---

## 7. Remaining Limitations

1. **Automated Browser Visual Verification Unavailable:** Local Chrome does not expose `DevToolsActivePort` and no headless Playwright/Puppeteer browser binary is installed in the project (none was added to avoid unnecessary dependencies and personal Chrome settings were left untouched).
2. **Port 3000 Occupied Externally:** Process `3508` is currently using port `3000`, so the development server is running on `http://localhost:3001`.
3. **In-Memory Demo Persistence Only:** All `/demo` data is synthetic and resets on page refresh (PostgreSQL, authentication, real courier APIs, and payments are intentionally out of scope until Step 05+).
