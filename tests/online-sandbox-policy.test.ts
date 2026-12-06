import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  RateLimitServiceUnavailableError,
  resolveRateLimitConfig,
} from "../src/server/rate-limit/engine.ts";
import {
  evaluateOnlineSandboxPolicy,
  isApprovedSandboxUserEmail,
} from "../src/server/security/online-sandbox-policy.ts";
import { evaluateSyntheticImportPolicy } from "../src/server/services/import-preview-policy.ts";
import { evaluateLegacyAllocationReleasePolicy } from "../src/server/services/production-release-policy.ts";

const VALID_SANDBOX_ENV: Record<string, string> = {
  NODE_ENV: "production",
  CLEARCOD_ONLINE_SANDBOX_MODE: "true",
  CLEARCOD_SANDBOX_IDENTITY: "clearcod-online-sandbox",
  CLEARCOD_SANDBOX_ALLOWED_HOST: "clearcod-sandbox.vercel.app",
  BETTER_AUTH_URL: "https://clearcod-sandbox.vercel.app",
  CLEARCOD_SANDBOX_EXACT_POOLED_HOST:
    "ep-sandbox-isolated-999-pooler.ap-southeast-1.aws.neon.tech",
  CLEARCOD_SANDBOX_DB_HOST_PREFIX: "ep-sandbox-isolated-999",
  CLEARCOD_FORBIDDEN_PROD_HOST_PREFIX: "ep-billowing-glade",
  DATABASE_URL:
    "postgresql://clearcod_app:sandboxpass@ep-sandbox-isolated-999-pooler.ap-southeast-1.aws.neon.tech/clearcod?sslmode=verify-full",
  AUTH_DATABASE_URL:
    "postgresql://clearcod_auth:sandboxauthpass@ep-sandbox-isolated-999-pooler.ap-southeast-1.aws.neon.tech/clearcod?sslmode=verify-full",
  CLEARCOD_SANDBOX_ALLOWED_EMAILS:
    "owner@example.com, reviewer@example.com",
};

test("SANDBOX-BYPASS-1: setting ONLY CLEARCOD_ONLINE_SANDBOX_MODE=true fails closed in production", () => {
  const res = evaluateOnlineSandboxPolicy({
    NODE_ENV: "production",
    CLEARCOD_ONLINE_SANDBOX_MODE: "true",
  });
  assert.equal(res.enabled, false);
  assert.equal(res.realFinancialPostingPermitted, false);

  const importRes = evaluateSyntheticImportPolicy({
    nodeEnv: "production",
    enableSyntheticEnvFlag: "true",
    allowedOrgIdsEnv: "11111111-1111-4111-8111-111111111111",
    organizationId: "11111111-1111-4111-8111-111111111111",
    verifiedOnlineSandbox: res.enabled,
  });
  assert.equal(importRes.allowed, false);

  const allocRes = evaluateLegacyAllocationReleasePolicy("production", res.enabled);
  assert.equal(allocRes.allowed, false);
});

test("SANDBOX-BYPASS-2: blocks reusing development DB, production DB, owner role, or missing TLS verify-full", () => {
  // Dev DB reuse must fail closed
  const devDbAttempt = evaluateOnlineSandboxPolicy({
    ...VALID_SANDBOX_ENV,
    CLEARCOD_SANDBOX_DB_HOST_PREFIX: "ep-young-thunder-bi5ywtn5",
    DATABASE_URL:
      "postgresql://clearcod_app:pass@ep-young-thunder-bi5ywtn5-pooler.ap-southeast-1.aws.neon.tech/clearcod?sslmode=verify-full",
    AUTH_DATABASE_URL:
      "postgresql://clearcod_auth:pass@ep-young-thunder-bi5ywtn5-pooler.ap-southeast-1.aws.neon.tech/clearcod?sslmode=verify-full",
  });
  assert.equal(devDbAttempt.enabled, false);
  assert.equal(devDbAttempt.reasonCode, "SANDBOX_DB_HOST_CONFLICT");

  // Production DB prefix must fail closed
  const prodDbAttempt = evaluateOnlineSandboxPolicy({
    ...VALID_SANDBOX_ENV,
    CLEARCOD_SANDBOX_DB_HOST_PREFIX: "ep-billowing-glade",
  });
  assert.equal(prodDbAttempt.enabled, false);
  assert.equal(prodDbAttempt.reasonCode, "SANDBOX_DB_HOST_CONFLICT");

  // Spoofed host matching prefix ONLY (not exact approved host) must fail closed
  const prefixSpoofAttempt = evaluateOnlineSandboxPolicy({
    ...VALID_SANDBOX_ENV,
    DATABASE_URL:
      "postgresql://clearcod_app:sandboxpass@ep-sandbox-isolated-999-evil.attacker.com/clearcod?sslmode=verify-full",
  });
  assert.equal(prefixSpoofAttempt.enabled, false);
  assert.equal(prefixSpoofAttempt.reasonCode, "INVALID_SANDBOX_DATABASE_URL");

  // Privileged clearcod_owner role must fail closed
  const ownerRoleAttempt = evaluateOnlineSandboxPolicy({
    ...VALID_SANDBOX_ENV,
    DATABASE_URL:
      "postgresql://clearcod_owner:pass@ep-sandbox-isolated-999-pooler.ap-southeast-1.aws.neon.tech/clearcod?sslmode=verify-full",
  });
  assert.equal(ownerRoleAttempt.enabled, false);
  assert.equal(ownerRoleAttempt.reasonCode, "INVALID_SANDBOX_DATABASE_URL");

  // Weak sslmode=require (not verify-full) must fail closed
  const weakTlsAttempt = evaluateOnlineSandboxPolicy({
    ...VALID_SANDBOX_ENV,
    AUTH_DATABASE_URL:
      "postgresql://clearcod_auth:pass@ep-sandbox-isolated-999-pooler.ap-southeast-1.aws.neon.tech/clearcod?sslmode=require",
  });
  assert.equal(weakTlsAttempt.enabled, false);
  assert.equal(weakTlsAttempt.reasonCode, "INVALID_SANDBOX_AUTH_DATABASE_URL");
});

test("SANDBOX-BYPASS-3: rejects HTTP/mismatched host and enforces approved test user email allowlist", () => {
  const wrongHost = evaluateOnlineSandboxPolicy({
    ...VALID_SANDBOX_ENV,
    BETTER_AUTH_URL: "https://evil-attacker.example.com",
  });
  assert.equal(wrongHost.enabled, false);
  assert.equal(wrongHost.reasonCode, "SANDBOX_HOST_MISMATCH");

  const noEmails = evaluateOnlineSandboxPolicy({
    ...VALID_SANDBOX_ENV,
    CLEARCOD_SANDBOX_ALLOWED_EMAILS: "",
  });
  assert.equal(noEmails.enabled, false);
  assert.equal(noEmails.reasonCode, "SANDBOX_EMAIL_ALLOWLIST_REQUIRED");

  assert.equal(
    isApprovedSandboxUserEmail("owner@example.com", VALID_SANDBOX_ENV),
    true,
  );
  assert.equal(
    isApprovedSandboxUserEmail("OWNER@EXAMPLE.COM", VALID_SANDBOX_ENV),
    true,
  );
  assert.equal(
    isApprovedSandboxUserEmail("stranger@gmail.com", VALID_SANDBOX_ENV),
    false,
  );
});

test("SANDBOX-PASS-1: enables synthetic workflows ONLY when all 6 factors pass, while keeping real financial posting permanently disabled", () => {
  const res = evaluateOnlineSandboxPolicy(VALID_SANDBOX_ENV);
  assert.equal(res.enabled, true);
  assert.equal(res.realFinancialPostingPermitted, false);

  const importRes = evaluateSyntheticImportPolicy({
    nodeEnv: "production",
    enableSyntheticEnvFlag: "true",
    allowedOrgIdsEnv: "",
    organizationId: "11111111-1111-4111-8111-111111111111",
    verifiedOnlineSandbox: res.enabled,
    allowAllSandboxOrgs: true,
  });
  assert.equal(importRes.allowed, true);

  const allocRes = evaluateLegacyAllocationReleasePolicy("production", res.enabled);
  assert.equal(allocRes.allowed, true);
});

test("SANDBOX-RL-1: postgres-sandbox rate limiter fails closed unless all 6 sandbox factors pass, and memory remains forbidden", () => {
  // Single flag + postgres-sandbox must fail closed with 503
  assert.throws(
    () =>
      resolveRateLimitConfig({
        NODE_ENV: "production",
        RATE_LIMIT_BACKEND: "postgres-sandbox",
        CLEARCOD_ONLINE_SANDBOX_MODE: "true",
      }),
    RateLimitServiceUnavailableError,
  );

  // Memory fallback remains forbidden even with valid sandbox env
  assert.throws(
    () =>
      resolveRateLimitConfig({
        ...VALID_SANDBOX_ENV,
        RATE_LIMIT_BACKEND: "memory",
      }),
    RateLimitServiceUnavailableError,
  );

  // Valid 6-factor sandbox resolves postgres-sandbox cleanly
  const cfg = resolveRateLimitConfig({
    ...VALID_SANDBOX_ENV,
    RATE_LIMIT_BACKEND: "postgres-sandbox",
  });
  assert.equal(cfg.mode, "postgres-sandbox");
  assert.equal(cfg.isProduction, true);

  // Migration 0028 SQL security invariants: pinned search_path, PUBLIC revoked, clearcod_auth EXECUTE only
  const sql = readFileSync(
    "drizzle/migrations/0028_sandbox_pg_rate_limit.sql",
    "utf8",
  );
  assert.ok(sql.includes("SET search_path = pg_catalog, auth"));
  assert.ok(sql.includes("REVOKE ALL ON TABLE auth.sandbox_rate_limits FROM PUBLIC"));
  assert.ok(sql.includes("REVOKE ALL ON FUNCTION auth.consume_sandbox_rate_limit"));
  assert.ok(sql.includes("GRANT EXECUTE ON FUNCTION auth.consume_sandbox_rate_limit(TEXT, BIGINT, INTEGER) TO clearcod_auth"));
});
