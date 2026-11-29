# ClearCOD — Secure Member Invitation Design

**Milestone:** Step 06D — Secure Team Management, Member Invitations, and RBAC  
**Database Migrations:** `drizzle/migrations/0006_organization_invitations.sql`, `drizzle/migrations/0007_team_management_security.sql`  
**Role Provisioning:** `drizzle/security/team_role_and_grants.template.sql`, `scripts/db-provision-team-role.ts`  
**Service Layer:** `src/server/services/team-management.ts`, `src/server/email/templates.ts`, `src/server/email/delivery.ts`

---

## 1. Data Model (`public.organization_invitations`)

`public.organization_invitations` is the 13th table in the `public` schema with `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`:

| Column | Type | Security / Integrity Constraint |
| --- | --- | --- |
| `id` | `uuid` PK | `gen_random_uuid()` |
| `organization_id` | `uuid` NOT NULL | `REFERENCES organizations(id) ON DELETE RESTRICT` |
| `invited_email` | `text` NOT NULL | Normalized lowercase trimmed email; `btrim(invited_email) = lower(btrim(invited_email))` |
| `role` | `text` NOT NULL | `CHECK (role IN ('ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER'))` — `OWNER` strictly disallowed |
| `token_hash` | `text` NOT NULL UNIQUE | SHA-256 hex digest (`length(token_hash) = 64`), raw token is **never** persisted |
| `status` | `text` NOT NULL | `CHECK (status IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED'))` |
| `invited_by_user_id` | `uuid` NOT NULL | `REFERENCES users(id) ON DELETE RESTRICT` + composite tenant FK `(organization_id, invited_by_user_id) REFERENCES organization_memberships(organization_id, user_id) ON DELETE RESTRICT` |
| `accepted_by_user_id` | `uuid` NULL | `REFERENCES users(id) ON DELETE RESTRICT`; required iff `status = 'ACCEPTED'` |
| `expires_at` | `timestamptz` NOT NULL | `CHECK (expires_at > created_at)` — default TTL **48 hours** |
| `accepted_at` | `timestamptz` NULL | Required iff `status = 'ACCEPTED'` |
| `revoked_at` | `timestamptz` NULL | Required iff `status = 'REVOKED'` |
| `created_at` / `updated_at` | `timestamptz` NOT NULL | `updated_at` maintained by `organization_invitations_set_updated_at_trg` |

### Key Uniqueness & Tenant-Isolation Guarantees
- **No Duplicate Active Pending Invitations:** Partial unique index `organization_invitations_org_email_pending_uidx` on `(organization_id, lower(invited_email)) WHERE status = 'PENDING'`.
- **Fail-Closed Token Lookup RLS Policy:** `team_definer_invitation_by_token_hash` allows `clearcod_team_definer` to read an invitation row **only** when `token_hash = public.app_current_invite_token_hash()` (a transaction-local `app.current_invite_token_hash` setting returning `NULL` if missing or not a 64-character lowercase hex digest).

---

## 2. Cryptographic Token & URL Transport Security

1. **Token Generation:** 32 bytes (256 bits) from Node.js `crypto.randomBytes(32)`, encoded as `base64url`.
2. **Storage:** Only `SHA-256(rawToken)` (lowercase 64-character hex string) is stored in `organization_invitations.token_hash`. Raw tokens are never written to PostgreSQL, audit logs, error messages, or server console logs.
3. **Fragment-Based Acceptance URL (`#token=...`):**
   - Invitation emails link to `${appUrl}/invite/accept#token=<rawToken>` rather than `?token=...`.
   - URL fragments are **never sent to HTTP servers**, preventing accidental capture in reverse-proxy logs, server access logs, or `Referer` headers.
   - `/invite/accept`, `/api/invitations/preview`, and `/api/invitations/accept` also send `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
   - On page load, `InviteAcceptPanel` extracts the token from `window.location.hash`, immediately strips the fragment from the URL bar and browser history via `window.history.replaceState(null, "", "/invite/accept")`, keeps it temporarily in `sessionStorage` so a redirect through `/login` or `/register` preserves the invitation flow, and submits it strictly in a `POST` JSON body.

---

## 3. Lifecycle & Concurrency Controls

All state transitions run inside PostgreSQL `SECURITY DEFINER` transactions guarded by per-organization `pg_advisory_xact_lock(hashtext('clearcod:org-team:' || org_id::text))` and write atomic `audit_logs` entries:

### 3.1 Create Invitation (`POST /api/team/invitations`)
- Enforces same-origin CSRF, verified session, `OWNER` membership (`team:invite`), and non-owner target role.
- Runs email transport pre-flight check (`assertEmailDeliveryReady()`) **before** creating the database row so unconfigured email fails closed (`503`) without leaving dangling pending invites.
- Inside PostgreSQL (`app_create_organization_invitation`):
  - Auto-expires any stale `PENDING` rows whose `expires_at <= now()` for that `(organization_id, email)` before duplicate checks.
  - Rejects if the email already has an existing membership (`ACTIVE` or `SUSPENDED`) in that organization (`ALREADY_MEMBER`, `409`).
  - Rejects if an active unexpired `PENDING` invitation already exists (`INVITATION_ALREADY_PENDING`, `409`).
- Sends the invitation email via `src/server/email/delivery.ts`. If SMTP/provider delivery fails after insert, the invitation is automatically revoked (`app_revoke_organization_invitation`) and `503` is returned so no un-emailed ghost invitation remains active.

### 3.2 Resend Invitation (`POST /api/team/invitations/[invitationId]/resend`)
- `OWNER` only (`team:manage_invitations`), email transport pre-flight required.
- Generates a fresh 256-bit token + SHA-256 hash and extends `expires_at` by 48 hours (`app_resend_organization_invitation`).
- **Immediately invalidates the previous token** by replacing `token_hash` atomically.
- Logs `TEAM_INVITATION_RESENT` without storing any token value.

### 3.3 Revoke Invitation (`POST /api/team/invitations/[invitationId]/revoke`)
- `OWNER` only (`team:manage_invitations`).
- Marks a `PENDING` invitation `REVOKED` with `revoked_at = now()` (`app_revoke_organization_invitation`).
- Logs `TEAM_INVITATION_REVOKED`. Subsequent preview or acceptance attempts using that token are rejected.

### 3.4 Preview Invitation (`POST /api/invitations/preview`)
- Same-origin CSRF protected, `GET` returns `405 Method Not Allowed`.
- Accepts `{ token }` in JSON body, computes SHA-256 hash, and queries `app_preview_organization_invitation_by_hash`.
- Returns only minimal safe display metadata (organization name, assigned role, masked email, status, expiry). Never leaks member lists, internal user IDs, or token hashes.

### 3.5 Accept Invitation (`POST /api/invitations/accept`)
- Requires authenticated session + **verified email** + mapped `public.users` profile (an invited user can complete `/api/account/profile-setup` directly on `/invite/accept` **without creating their own business organization first**).
- Inside PostgreSQL (`app_accept_organization_invitation`):
  1. Looks up invitation by `token_hash` (`FOR UPDATE`).
  2. Acquires the per-organization advisory lock (`clearcod:org-team:<org_id>`), then re-checks status and expiry.
  3. Verifies `lower(btrim(user.email)) = lower(btrim(invitation.invited_email))` — wrong-email accounts receive `403 INVITATION_EMAIL_MISMATCH` without modifying the invitation.
  4. Rejects `ACCEPTED`, `REVOKED`, or `EXPIRED` invitations (`409` / `410`).
  5. Rejects if the user already holds a membership (`ACTIVE` or `SUSPENDED`) in that organization (`409 ALREADY_MEMBER`).
  6. Atomically creates the `ACTIVE` `organization_memberships` row with the invited non-owner role, marks the invitation `ACCEPTED` (`accepted_by_user_id`, `accepted_at`), and writes `TEAM_INVITATION_ACCEPTED` to `audit_logs`.
- Sets `clearcod_active_org_id` HttpOnly cookie to the newly joined organization so the user lands directly on `/dashboard` in that workspace.
- **Concurrent Acceptance Safety:** Because `app_accept_organization_invitation` locks the invitation row and acquires the per-org advisory lock before checking `status = 'PENDING'`, concurrent acceptance requests with the same token guarantee that **at most one** succeeds (`200`) and all others fail cleanly (`409`), creating exactly **one** membership row.

---

## 4. Email Delivery Architecture Reuse

Step 06D reuses the server-only email delivery subsystem introduced in Step 06B.1 (`src/server/email/`):
- **Production (`NODE_ENV=production`):** `test-capture` is strictly forbidden; missing SMTP configuration fails closed with `503`.
- **Isolated Local Testing:** `EMAIL_TRANSPORT=test-capture` writes JSONL envelopes to Git-ignored `.tmp-email-capture/outbox.jsonl` so live tests verify genuine email verification links and invitation `#token=` links end-to-end without leaking secrets to source control or console logs.
