import assert from "node:assert/strict";
import test from "node:test";

import { assertApprovedRecoveryConnectionString } from "../scripts/dr-verify-recovery.ts";

test("DR-GUARD-1: Recovery verification script strictly rejects production, primary dev, missing URL, and insecure sslmode", () => {
  // Missing URL
  assert.throws(() => assertApprovedRecoveryConnectionString(undefined));
  assert.throws(() => assertApprovedRecoveryConnectionString(""));

  // Production endpoint MUST be rejected
  assert.throws(() =>
    assertApprovedRecoveryConnectionString(
      "postgresql://clearcod_owner:pass@ep-billowing-glade-12345.ap-southeast-1.aws.neon.tech/clearcod?sslmode=verify-full",
    ),
  );

  // Primary dev-migration-test endpoint MUST be rejected
  assert.throws(() =>
    assertApprovedRecoveryConnectionString(
      "postgresql://clearcod_owner:pass@ep-young-thunder-bi5ywtn5.ap-southeast-1.aws.neon.tech/clearcod?sslmode=verify-full",
    ),
  );

  // Insecure sslmode MUST be rejected
  assert.throws(() =>
    assertApprovedRecoveryConnectionString(
      "postgresql://clearcod_owner:pass@ep-isolated-dr-recovery-999.ap-southeast-1.aws.neon.tech/clearcod?sslmode=disable",
    ),
  );

  // Isolated recovery endpoint accepted and normalized to sslmode=verify-full
  const verified = assertApprovedRecoveryConnectionString(
    "postgresql://clearcod_owner:pass@ep-isolated-dr-recovery-999.ap-southeast-1.aws.neon.tech/clearcod",
  );
  assert.match(verified, /sslmode=verify-full/);
});
