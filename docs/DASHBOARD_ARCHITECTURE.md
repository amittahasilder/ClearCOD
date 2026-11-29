# ClearCOD — Protected Dashboard Architecture (Step 06C)

- **Project:** ClearCOD
- **Routes Added:** `/onboarding`, `/dashboard`, `/api/organizations/onboarding`, `/api/organizations/current`
- **Route Updated:** `/account` (shows Business Workspace status & direct link to `/onboarding` or `/dashboard`)
- **Design System:** Deep navy `#0B1B34`, blue accent `#1D4ED8`, crisp white cards, light slate (`bg-slate-50`) canvas, Geist typography

---

## 1. Protected Routing State Machine (Zero Redirect Loops)

Every protected App Router page uses `export const instant = false` so unauthenticated or ineligible requests return true server-side HTTP `307` redirects before streaming HTML shells:

```mermaid
flowchart TD
    Req["User requests /dashboard or /onboarding"]
    S1{"Live Better Auth session?"}
    S2{"Email verified?"}
    S3{"Mapped public.users identity?"}
    S4{"Active organization membership?"}
    S5{"Inactive/pending membership?"}

    Req --> S1
    S1 -- No --> Login["307 -> /login"]
    S1 -- Yes --> S2
    S2 -- No --> Verify["307 -> /verify-email?reason=unverified"]
    S2 -- Yes --> S3
    S3 -- No --> Account["307 -> /account (Complete Profile Setup)"]
    S3 -- Yes --> S4
    S4 -- Yes --> Dash["Allow /dashboard (and /onboarding -> 307 /dashboard)"]
    S4 -- No --> S5
    S5 -- Yes --> Inactive["/dashboard -> 307 /account; /onboarding shows fail-closed notice"]
    S5 -- No --> Onb["Allow /onboarding (and /dashboard -> 307 /onboarding)"]
```

- **No Side Effects on GET:** Neither `GET /account`, `GET /onboarding`, nor `GET /dashboard` ever creates domain identities, organizations, or memberships. Mutations happen strictly via CSRF-protected `POST` routes (`/api/account/profile-setup` and `/api/organizations/onboarding`).

---

## 2. Dashboard Shell Structure (`src/components/dashboard/dashboard-shell.tsx`)

1. **Desktop Sidebar & Mobile Drawer:**
   - Persistent `w-64` deep navy `#0B1B34` left sidebar on `lg+` viewports and an accessible toggleable mobile navigation drawer on smaller viewports (`aria-expanded`, `aria-controls`, keyboard focus rings).
   - Displays Active Workspace Name, Authorized Role Badge (`Owner`, `Administrator`, `Finance`, `Operations`, `Viewer`), and Currency (`BDT`).
2. **Prepared Navigation Items:**
   - **Active:** `Overview` (`/dashboard`)
   - **Clearly Marked Unavailable (`aria-disabled="true"`, zero broken 404 links):** `Orders`, `Shipments`, `Settlements`, `Receipts`, `Import Data`, `Reports`, `Team` (`Step 06D`), `Settings`.
3. **Top Header:**
   - Authorized business name, role badge, Bangladesh / `BDT` / `Asia/Dhaka` metadata, `/account` link, and working `LogoutButton`.
4. **Honest Empty States (Zero Synthetic Business Metrics):**
   - KPI summary cards explicitly show `—` with honest empty-state labels (`No orders imported yet`, `No settlement statements yet`, `No receipts recorded yet`).
   - Synthetic demo figures remain strictly isolated on the public `/demo` sandbox route (never rendered as real tenant metrics on `/dashboard`).
   - Existing `/` landing page, `/demo` reconciliation dashboard, and financial calculation engine (`src/lib/reconciliation/*`) remain completely untouched.
