import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  isSafeAuthCallbackDestination,
  mapOAuthCallbackError,
  normalizeOAuthEnvValue,
  sanitizeInternalRedirect,
  validateEmailAddress,
  validateLoginInput,
  validatePasswordResetInput,
  validatePasswordStrength,
  validateRegistrationInput,
} from "../src/lib/auth/validation.ts";
import {
  generateOrganizationSlug,
  hasAuthorizedRole,
  validateOnboardingInput,
} from "../src/lib/organizations/validation.ts";
import {
  isAssignableNonOwnerRole,
  roleHasPermission,
} from "../src/lib/rbac/permissions.ts";
import { validateSameOriginRequest } from "../src/server/auth/origin-guard.ts";
import { betterAuthDrizzleSchema } from "../src/server/db/auth-schema.ts";
import { createEmailDeliveryService } from "../src/server/email/delivery.ts";
import {
  buildPasswordChangedNotification,
  buildPasswordResetEmail,
  buildVerificationEmail,
} from "../src/server/email/templates.ts";
import {
  EmailConfigurationError,
  EmailServiceUnavailableError,
  preflightEmailDelivery,
  resolveEmailTransportPolicy,
  resolveTokenExpirations,
} from "../src/server/email/transport-policy.ts";

test("validates registration inputs and rejects weak passwords, invalid emails, and mismatched confirmations", () => {
  const valid = validateRegistrationInput({
    name: "  Tariq Hasan  ",
    email: "  Tariq@Example.COM ",
    password: "StrongPassword123",
    confirmPassword: "StrongPassword123",
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.normalized?.name, "Tariq Hasan");
  assert.equal(valid.normalized?.email, "tariq@example.com");

  // Weak passwords
  assert.ok(validatePasswordStrength("Short1"));
  assert.ok(validatePasswordStrength("alllowercase123"));
  assert.ok(validatePasswordStrength("ALLUPPERCASE123"));
  assert.ok(validatePasswordStrength("NoDigitsHereAtAll"));
  assert.equal(validatePasswordStrength("ValidPass123"), null);

  // Invalid email & mismatched confirmation
  const invalid = validateRegistrationInput({
    name: "A",
    email: "not-an-email",
    password: "weak",
    confirmPassword: "different",
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.fieldErrors.name);
  assert.ok(invalid.fieldErrors.email);
  assert.ok(invalid.fieldErrors.password);
  assert.ok(invalid.fieldErrors.confirmPassword);
});

test("validates login, email-only, and password-reset inputs cleanly", () => {
  assert.equal(
    validateLoginInput({ email: "user@example.com", password: "Secret1234" }).ok,
    true,
  );
  const bad = validateLoginInput({ email: "bad", password: "" });
  assert.equal(bad.ok, false);
  assert.ok(bad.fieldErrors.email);
  assert.ok(bad.fieldErrors.password);

  assert.equal(validateEmailAddress("  USER@Example.com ").normalized, "user@example.com");
  assert.equal(validateEmailAddress("invalid").ok, false);

  assert.equal(
    validatePasswordResetInput({
      password: "NewStrongPassword9",
      confirmPassword: "NewStrongPassword9",
    }).ok,
    true,
  );
  const badReset = validatePasswordResetInput({
    password: "weak",
    confirmPassword: "other",
  });
  assert.equal(badReset.ok, false);
  assert.ok(badReset.fieldErrors.password);
  assert.ok(badReset.fieldErrors.confirmPassword);
});

test("blocks open redirects and untrusted auth callback destinations", () => {
  assert.equal(sanitizeInternalRedirect("/account"), "/account");
  assert.equal(sanitizeInternalRedirect("/demo"), "/demo");

  assert.equal(sanitizeInternalRedirect("https://evil.example.com"), "/account");
  assert.equal(sanitizeInternalRedirect("http://evil.example.com"), "/account");
  assert.equal(sanitizeInternalRedirect("//evil.example.com"), "/account");
  assert.equal(sanitizeInternalRedirect("/\\evil.example.com"), "/account");
  assert.equal(sanitizeInternalRedirect("javascript:alert(1)"), "/account");
  assert.equal(sanitizeInternalRedirect("/account\r\nSet-Cookie: a=1"), "/account");
  assert.equal(sanitizeInternalRedirect(null), "/account");

  const trusted = "http://127.0.0.1:3001";
  assert.equal(isSafeAuthCallbackDestination("/verify-email?verified=1", trusted), true);
  assert.equal(isSafeAuthCallbackDestination("http://127.0.0.1:3001/reset-password", trusted), true);
  assert.equal(isSafeAuthCallbackDestination("https://evil.example.com/phish", trusted), false);
  assert.equal(isSafeAuthCallbackDestination("//evil.example.com/phish", trusted), false);
  assert.equal(isSafeAuthCallbackDestination("/\\evil.example.com", trusted), false);
  assert.equal(isSafeAuthCallbackDestination("javascript:alert(1)", trusted), false);
});

test("exports all 5 Better Auth tables in the dedicated auth Drizzle schema", () => {
  for (const key of [
    "user",
    "session",
    "account",
    "verification",
    "rateLimit",
  ] as const) {
    assert.ok(key in betterAuthDrizzleSchema, `Missing auth schema key: ${key}`);
  }
});

test("email transport policy forbids test-capture in production and fails closed without configuration", async () => {
  // 1. Test-only transport MUST be rejected in production even if explicitly flagged
  assert.throws(
    () =>
      resolveEmailTransportPolicy({
        NODE_ENV: "production",
        EMAIL_TRANSPORT: "test-capture",
        CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT: "true",
        BETTER_AUTH_URL: "http://127.0.0.1:3001",
      }),
    EmailConfigurationError,
  );

  // 2. Test-only transport MUST be rejected for non-loopback URLs
  assert.throws(
    () =>
      resolveEmailTransportPolicy({
        NODE_ENV: "development",
        EMAIL_TRANSPORT: "test-capture",
        CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT: "true",
        BETTER_AUTH_URL: "https://app.clearcod.example",
      }),
    EmailConfigurationError,
  );

  // 3. Test-only transport MUST require explicit authorization flag
  assert.throws(
    () =>
      resolveEmailTransportPolicy({
        NODE_ENV: "development",
        EMAIL_TRANSPORT: "test-capture",
        BETTER_AUTH_URL: "http://127.0.0.1:3001",
      }),
    EmailConfigurationError,
  );

  // 4. Path traversal in capture file path MUST be rejected
  assert.throws(
    () =>
      resolveEmailTransportPolicy({
        NODE_ENV: "development",
        EMAIL_TRANSPORT: "test-capture",
        CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT: "true",
        BETTER_AUTH_URL: "http://127.0.0.1:3001",
        CLEARCOD_TEST_EMAIL_CAPTURE_FILE: "../escape.jsonl",
      }),
    EmailConfigurationError,
  );

  // 5. Missing transport returns honest 503 and rejects sends without false success
  const unconfiguredEnv = {
    NODE_ENV: "development",
    BETTER_AUTH_URL: "http://127.0.0.1:3001",
  };
  const policy = resolveEmailTransportPolicy(unconfiguredEnv);
  assert.equal(policy.configured, false);

  for (const path of [
    "/api/auth/sign-up/email",
    "/api/auth/send-verification-email",
    "/api/auth/request-password-reset",
  ]) {
    const preflight = preflightEmailDelivery(path, unconfiguredEnv);
    assert.equal(preflight.ok, false);
    if (!preflight.ok) {
      assert.equal(preflight.status, 503);
      assert.equal(preflight.code, "EMAIL_SERVICE_UNAVAILABLE");
    }
  }

  const service = createEmailDeliveryService(unconfiguredEnv);
  await assert.rejects(
    () =>
      service.sendVerificationEmail({
        recipientName: "Test",
        recipientEmail: "test@synthetic.clearcod.invalid",
        verificationUrl: "http://127.0.0.1:3001/api/auth/verify-email?token=abc",
        expiresInSeconds: 1800,
      }),
    EmailServiceUnavailableError,
  );

  // 6. Configurable token lifetimes stay within safe clamped bounds
  const defaults = resolveTokenExpirations({});
  assert.equal(defaults.emailVerificationExpiresIn, 1800);
  assert.equal(defaults.passwordResetExpiresIn, 1800);

  const custom = resolveTokenExpirations({
    EMAIL_VERIFICATION_EXPIRES_IN: "900",
    PASSWORD_RESET_EXPIRES_IN: "600",
  });
  assert.equal(custom.emailVerificationExpiresIn, 900);
  assert.equal(custom.passwordResetExpiresIn, 600);

  const outOfRange = resolveTokenExpirations({
    EMAIL_VERIFICATION_EXPIRES_IN: "5",
    PASSWORD_RESET_EXPIRES_IN: "999999",
  });
  assert.equal(outOfRange.emailVerificationExpiresIn, 1800);
  assert.equal(outOfRange.passwordResetExpiresIn, 1800);
});

test("email templates escape HTML entities safely", () => {
  const verify = buildVerificationEmail({
    recipientName: `<script>alert("x")</script>`,
    recipientEmail: "user@synthetic.clearcod.invalid",
    from: "no-reply@clearcod.local",
    verificationUrl: "http://127.0.0.1:3001/api/auth/verify-email?token=t1",
    expiresInSeconds: 1800,
  });
  assert.equal(verify.html.includes("<script>"), false);
  assert.ok(verify.html.includes("&lt;script&gt;"));

  const reset = buildPasswordResetEmail({
    recipientName: "Tariq",
    recipientEmail: "user@synthetic.clearcod.invalid",
    from: "no-reply@clearcod.local",
    resetUrl: "http://127.0.0.1:3001/api/auth/reset-password/t2?callbackURL=%2Freset-password",
    expiresInSeconds: 1800,
  });
  assert.equal(reset.kind, "password_reset");

  const changed = buildPasswordChangedNotification({
    recipientName: "Tariq",
    recipientEmail: "user@synthetic.clearcod.invalid",
    from: "no-reply@clearcod.local",
    changedAtUtc: "2026-11-29 04:00:00 UTC",
  });
  assert.equal(changed.kind, "password_changed");
});

test("same-origin CSRF guard allows matching origin and blocks cross-origin or missing origin requests", () => {
  const trusted = "http://127.0.0.1:3001";

  assert.equal(
    validateSameOriginRequest(new Headers({ origin: trusted }), trusted).ok,
    true,
  );
  assert.equal(
    validateSameOriginRequest(
      new Headers({ referer: `${trusted}/account` }),
      trusted,
    ).ok,
    true,
  );
  assert.equal(
    validateSameOriginRequest(
      new Headers({ origin: "https://evil.example.com" }),
      trusted,
    ).ok,
    false,
  );
  assert.equal(
    validateSameOriginRequest(new Headers({ origin: "null" }), trusted).ok,
    false,
  );
  assert.equal(
    validateSameOriginRequest(new Headers(), trusted).ok,
    false,
  );
  assert.equal(
    validateSameOriginRequest(
      new Headers({ origin: trusted, "sec-fetch-site": "cross-site" }),
      trusted,
    ).ok,
    false,
  );
});

test("identity mapping SQL migrations enforce FK restrict, uniqueness, immutability, safe search_path, and PUBLIC revocation", () => {
  const mig0003 = readFileSync(
    "drizzle/migrations/0003_user_identity_mapping.sql",
    "utf8",
  );
  const mig0004 = readFileSync(
    "drizzle/migrations/0004_identity_mapping_security.sql",
    "utf8",
  );

  assert.match(mig0003, /ADD COLUMN "auth_user_id" text/i);
  assert.match(mig0003, /REFERENCES "auth"\."user"\("id"\) ON DELETE restrict/i);
  assert.match(mig0003, /UNIQUE\("auth_user_id"\)/i);
  assert.equal(/ON DELETE cascade/i.test(mig0003), false);

  assert.match(mig0004, /SECURITY DEFINER/i);
  assert.match(mig0004, /SET search_path = pg_catalog, pg_temp/i);
  assert.match(
    mig0004,
    /REVOKE ALL ON FUNCTION public\.get_authenticated_user_identity\(text\) FROM PUBLIC/i,
  );
  assert.match(
    mig0004,
    /REVOKE ALL ON FUNCTION public\.ensure_authenticated_user_identity\(text\) FROM PUBLIC/i,
  );
  assert.match(mig0004, /CREATE TRIGGER users_immutable_auth_mapping_trg/i);
  assert.equal(/EXECUTE\s+'/i.test(mig0004), false);
  assert.equal(/postgres(?:ql)?:\/\//i.test(mig0003 + mig0004), false);
});

test("validates organization onboarding inputs, slug generation, RBAC helpers, and migration 0005 SQL security", () => {
  const valid = validateOnboardingInput({
    businessName: "  Dhaka   Loom & Apparel Ltd.  ",
    country: "BD",
    currency: "BDT",
    timezone: "Asia/Dhaka",
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.normalized?.businessName, "Dhaka Loom & Apparel Ltd.");
  assert.equal(valid.normalized?.country, "BD");
  assert.equal(valid.normalized?.currency, "BDT");
  assert.equal(valid.normalized?.timezone, "Asia/Dhaka");

  const invalid = validateOnboardingInput({
    businessName: "A",
    country: "US",
    currency: "USD",
    timezone: "America/New_York",
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.fieldErrors.businessName);
  assert.ok(invalid.fieldErrors.country);
  assert.ok(invalid.fieldErrors.currency);
  assert.ok(invalid.fieldErrors.timezone);

  const slug1 = generateOrganizationSlug("Dhaka Loom & Apparel Ltd.", "a1b2c3d4");
  const slug2 = generateOrganizationSlug("ঢাকা শপ", "deadbeef");
  assert.match(slug1, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.match(slug2, /^merchant-deadbeef$/);

  assert.equal(hasAuthorizedRole("OWNER", ["OWNER", "ADMIN"]), true);
  assert.equal(hasAuthorizedRole("VIEWER", ["OWNER", "ADMIN"]), false);

  const mig0005 = readFileSync(
    "drizzle/migrations/0005_organization_onboarding_security.sql",
    "utf8",
  );
  assert.match(mig0005, /CREATE OR REPLACE FUNCTION public\.app_current_user_id\(\)/i);
  assert.match(mig0005, /SECURITY DEFINER/i);
  assert.match(mig0005, /SET search_path = pg_catalog, pg_temp/i);
  assert.match(mig0005, /pg_advisory_xact_lock/i);
  assert.match(mig0005, /'ORGANIZATION_CREATED'/);
  assert.match(mig0005, /REVOKE ALL ON FUNCTION public\.create_initial_organization_for_user/i);
  assert.equal(/EXECUTE\s+'/i.test(mig0005), false);
  assert.equal(/postgres(?:ql)?:\/\//i.test(mig0005), false);
});

test("enforces explicit deny-by-default RBAC permission matrix across all 5 roles and verifies migrations 0006/0007", () => {
  // OWNER
  assert.equal(roleHasPermission("OWNER", "team:read"), true);
  assert.equal(roleHasPermission("OWNER", "team:invite"), true);
  assert.equal(roleHasPermission("OWNER", "team:manage_invitations"), true);
  assert.equal(roleHasPermission("OWNER", "team:manage_members"), true);
  assert.equal(roleHasPermission("OWNER", "reports:financial:read"), true);

  // ADMIN: can read team, CANNOT invite/manage members in Step 06D
  assert.equal(roleHasPermission("ADMIN", "team:read"), true);
  assert.equal(roleHasPermission("ADMIN", "team:invite"), false);
  assert.equal(roleHasPermission("ADMIN", "team:manage_invitations"), false);
  assert.equal(roleHasPermission("ADMIN", "team:manage_members"), false);
  assert.equal(roleHasPermission("ADMIN", "settlements:write"), true);

  // FINANCE: financial permissions reserved; NO team access, NO order writes
  assert.equal(roleHasPermission("FINANCE", "team:read"), false);
  assert.equal(roleHasPermission("FINANCE", "team:invite"), false);
  assert.equal(roleHasPermission("FINANCE", "settlements:write"), true);
  assert.equal(roleHasPermission("FINANCE", "receipts:write"), true);
  assert.equal(roleHasPermission("FINANCE", "reports:financial:read"), true);
  assert.equal(roleHasPermission("FINANCE", "orders:write"), false);

  // OPERATIONS: orders/shipments reserved; NO financial mutations, NO financial reports, NO team access
  assert.equal(roleHasPermission("OPERATIONS", "team:read"), false);
  assert.equal(roleHasPermission("OPERATIONS", "orders:write"), true);
  assert.equal(roleHasPermission("OPERATIONS", "shipments:write"), true);
  assert.equal(roleHasPermission("OPERATIONS", "settlements:read"), false);
  assert.equal(roleHasPermission("OPERATIONS", "settlements:write"), false);
  assert.equal(roleHasPermission("OPERATIONS", "receipts:write"), false);
  assert.equal(roleHasPermission("OPERATIONS", "reports:financial:read"), false);

  // VIEWER: read-only permitted info & future financial reports; NO mutations, NO team access
  assert.equal(roleHasPermission("VIEWER", "workspace:read"), true);
  assert.equal(roleHasPermission("VIEWER", "reports:financial:read"), true);
  assert.equal(roleHasPermission("VIEWER", "team:read"), false);
  assert.equal(roleHasPermission("VIEWER", "orders:write"), false);
  assert.equal(roleHasPermission("VIEWER", "settlements:write"), false);
  assert.equal(roleHasPermission("VIEWER", "receipts:write"), false);

  // Deny by default for null/undefined
  assert.equal(roleHasPermission(null, "workspace:read"), false);
  assert.equal(isAssignableNonOwnerRole("OWNER"), false);
  assert.equal(isAssignableNonOwnerRole("FINANCE"), true);

  const mig0006 = readFileSync(
    "drizzle/migrations/0006_organization_invitations.sql",
    "utf8",
  );
  const mig0007 = readFileSync(
    "drizzle/migrations/0007_team_management_security.sql",
    "utf8",
  );

  assert.match(mig0006, /CREATE TABLE "organization_invitations"/i);
  assert.match(
    mig0006,
    /CHECK \("organization_invitations"\."role" IN \('ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER'\)\)/i,
  );
  assert.match(mig0006, /UNIQUE\("token_hash"\)/i);
  assert.equal(/ON DELETE cascade/i.test(mig0006), false);

  assert.match(mig0007, /ALTER TABLE public\.organization_invitations FORCE ROW LEVEL SECURITY/i);
  assert.match(mig0007, /SECURITY DEFINER/i);
  assert.match(mig0007, /SET search_path = pg_catalog, pg_temp/i);
  assert.match(mig0007, /pg_advisory_xact_lock/i);
  assert.match(mig0007, /REVOKE ALL ON FUNCTION public\.manage_organization_member/i);
  assert.equal(/EXECUTE\s+'/i.test(mig0007), false);
  assert.equal(/postgres(?:ql)?:\/\//i.test(mig0006 + mig0007), false);
});

test("normalizes OAuth env values safely and maps OAuth callback errors without reflecting untrusted query strings", () => {
  assert.equal(normalizeOAuthEnvValue(undefined), "");
  assert.equal(normalizeOAuthEnvValue("  plain-value  "), "plain-value");
  assert.equal(normalizeOAuthEnvValue('  "quoted-secret"  '), "quoted-secret");
  assert.equal(normalizeOAuthEnvValue(" 'single-quoted' "), "single-quoted");
  assert.equal(normalizeOAuthEnvValue('mismatched"quote'), 'mismatched"quote');

  assert.equal(mapOAuthCallbackError(null), null);
  assert.equal(mapOAuthCallbackError(""), null);
  assert.match(mapOAuthCallbackError("invalid_code") ?? "", /client secret|authorization/i);
  assert.match(mapOAuthCallbackError("state_mismatch") ?? "", /expired|start Google sign-in again/i);
  assert.match(mapOAuthCallbackError("state_not_found") ?? "", /expired|start Google sign-in again/i);
  assert.match(mapOAuthCallbackError("access_denied") ?? "", /canceled/i);
  assert.match(mapOAuthCallbackError("unable_to_create_user") ?? "", /approved verified sandbox/i);
  assert.match(mapOAuthCallbackError("unable_to_create_session") ?? "", /approved verified sandbox/i);

  // Never reflect raw untrusted error query params into rendered copy
  const injected = "<script>alert(1)</script>";
  const mappedInjected = mapOAuthCallbackError(injected) ?? "";
  assert.equal(mappedInjected.includes("<script>"), false);
  assert.equal(mappedInjected.includes("alert"), false);

  // Verify OAuth error routing and post-login session/domain mapping guards in source
  const authSrc = readFileSync("src/server/auth/auth.ts", "utf8");
  const loginFormSrc = readFileSync("src/components/auth/login-form.tsx", "utf8");
  assert.match(authSrc, /errorURL:\s*"\/login"/);
  assert.match(authSrc, /session:\s*\{[\s\S]*create:\s*\{[\s\S]*before:/);
  assert.match(authSrc, /ensure_authenticated_user_identity/);
  assert.match(loginFormSrc, /errorCallbackURL:\s*"\/login"/);
  assert.match(loginFormSrc, /sanitizeInternalRedirect\(\s*effectiveNextPath,\s*"\/dashboard"/);
});



