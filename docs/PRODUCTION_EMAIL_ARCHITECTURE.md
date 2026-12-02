# ClearCOD Production Email Architecture (Step 12B.1)

## 1. Overview

ClearCOD's server-only email delivery system (`src/server/email/`) supports two operational transports:
1. **`resend` (`ResendEmailTransport`):** Production transactional email provider using the official `resend` SDK (`src/server/email/resend-transport.ts`).
2. **`test-capture` (`IsolatedFileCaptureTransport`):** Strictly local loopback development/test transport writing to Git-ignored `.tmp-email-capture/outbox.jsonl` (forbidden when `NODE_ENV=production`).

Supported message kinds (zero arbitrary email-sending endpoints exist):
- `email_verification` (initial verification & verification resend)
- `password_reset` (single-use password recovery link)
- `password_changed` (post-reset security notification)
- `organization_invitation` (workspace team invitations & token-rotated resends)

---

## 2. Strict Environment Validation (`src/server/email/transport-policy.ts`)

When `EMAIL_TRANSPORT=resend`, `resolveEmailTransportPolicy` enforces fail-closed validation:
- `RESEND_API_KEY` must be present, start with `re_`, and have length `>= 20`.
- `EMAIL_FROM` must be a valid sender email address; when `NODE_ENV=production`, placeholder/unverified domains (`.local`, `.localhost`, `.example`, `example.com`, `resend.dev`) are **rejected** with `503 EMAIL_CONFIGURATION_ERROR`.
- `BETTER_AUTH_URL` must be a valid URL; when `NODE_ENV=production`, it must use `https://` and must not target a loopback host.
- `EMAIL_PROVIDER_TIMEOUT_MS` is bounded between `1000ms` and `15000ms` (default `5000ms`).

All outbound action links (`verificationUrl`, `resetUrl`, `invitationUrl`) are verified by `assertTrustedActionUrl` against `BETTER_AUTH_URL` origin before dispatch.

---

## 3. Acceptance vs Delivery Honesty

External email APIs queue messages asynchronously. `ResendEmailTransport` therefore returns:
```json
{
  "accepted": true,
  "delivered": false,
  "deliveryStatus": "accepted_by_provider",
  "messageId": "re_...",
  "transport": "resend",
  "idempotencyKey": "clearcod-..."
}
```
ClearCOD **never claims an email was delivered to an inbox** merely because Resend returned HTTP 200. Confirmed delivery requires future webhook tracking.

---

## 4. Idempotency, Bounded Retries, Security & Enumeration Prevention

- **Duplicate-Send Prevention:** `buildEmailIdempotencyKey` derives a deterministic SHA-256 `Idempotency-Key` (`clearcod-<kind>-<32hex>`) from operation metadata without embedding raw recipient emails, tokens, or URLs. Resend receives this key on every attempt.
- **Bounded Retries:** Only transient provider errors (`429`, `408`, `5xx`, network error, or bounded timeout) are retried (at most 2 retries with short backoff) and ONLY when an idempotency key is present. Permanent errors (`400`, `401`, `403`, `422`) fail immediately without retry.
- **HTML Injection & Plain-Text:** All templates (`src/server/email/templates.ts`) escape dynamic HTML values (`&`, `<`, `>`, `"`, `'`) and include plain-text (`text`) alternatives.
- **Zero Secret/Token Logging:** API keys, verification tokens, password-reset links, invitation tokens, and full message contents are never logged or included in error messages (`EmailProviderError` sanitizes all failures to HTTP `503`).
- **Password-Reset Account Enumeration Resistance:** Unconfigured/misconfigured transport is rejected pre-lookup by `preflightEmailDelivery` (`503`). If Resend suffers a transient outage *during* `sendResetPassword`, `src/server/auth/auth.ts` suppresses `EmailProviderError` so known and unknown emails return identical generic `200` responses.
- **Invitation Atomicity:** In `src/server/services/team-management.ts`, invitation creation and token-rotated resends wrap DB mutation + email dispatch in a single transaction; any email provider failure executes `ROLLBACK` and returns `503 EMAIL_SERVICE_UNAVAILABLE`.
