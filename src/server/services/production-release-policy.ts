import { evaluateOnlineSandboxPolicy } from "../security/online-sandbox-policy.ts";

export type LegacyAllocationReleasePolicyResult =
  | {
      readonly allowed: true;
    }
  | {
      readonly allowed: false;
      readonly code: "LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION";
      readonly statusCode: 403;
      readonly message: string;
    };

/**
 * Pure fail-closed production release safeguard for LEGACY_UNCLASSIFIED
 * receipt allocations.
 *
 * Security invariant:
 * - Real courier statement formats and contractual fee rules are not yet
 *   validated for production financial posting.
 * - Therefore, when NODE_ENV === "production", legacy receipt allocation MUST
 *   fail closed so unvalidated production financial mutations cannot execute.
 * - Development and automated test environments remain enabled for verification.
 */
export function evaluateLegacyAllocationReleasePolicy(
  nodeEnv: string | undefined,
  verifiedOnlineSandbox = false,
): LegacyAllocationReleasePolicyResult {
  const normalizedEnv = (nodeEnv ?? "").trim().toLowerCase();
  if (normalizedEnv === "production" && !verifiedOnlineSandbox) {
    return {
      allowed: false,
      code: "LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION",
      statusCode: 403,
      message:
        "Legacy receipt allocation is disabled in production until real courier statement formats and contractual fee rules are validated.",
    };
  }
  return { allowed: true };
}

export function resolveServerLegacyAllocationReleasePolicy(): LegacyAllocationReleasePolicyResult {
  const sandbox = evaluateOnlineSandboxPolicy(process.env);
  return evaluateLegacyAllocationReleasePolicy(
    process.env.NODE_ENV,
    sandbox.enabled,
  );
}
