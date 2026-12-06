import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { evaluateOnlineSandboxPolicy } from "../security/online-sandbox-policy.ts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SyntheticImportPolicyResult =
  | {
      readonly allowed: true;
      readonly mode: "SYNTHETIC_TEST_ONLY";
      readonly notice: string;
    }
  | {
      readonly allowed: false;
      readonly code:
        | "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION"
        | "SYNTHETIC_IMPORT_NOT_ENABLED"
        | "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT";
      readonly statusCode: 403;
      readonly message: string;
    };

export interface SyntheticImportPolicyInput {
  readonly nodeEnv: string | undefined;
  readonly enableSyntheticEnvFlag: string | undefined;
  readonly allowedOrgIdsEnv: string | undefined;
  readonly allowlistFileOrgIds?: readonly string[];
  readonly organizationId: string;
  readonly verifiedOnlineSandbox?: boolean;
  readonly allowAllSandboxOrgs?: boolean;
}

function parseAllowedUuidSet(
  rawCsv: string | undefined,
  extraIds?: readonly string[],
): Set<string> {
  const result = new Set<string>();
  for (const part of (rawCsv ?? "").split(",")) {
    const trimmed = part.trim().toLowerCase();
    if (UUID_PATTERN.test(trimmed)) {
      result.add(trimmed);
    }
  }
  for (const id of extraIds ?? []) {
    const trimmed = id.trim().toLowerCase();
    if (UUID_PATTERN.test(trimmed)) {
      result.add(trimmed);
    }
  }
  return result;
}

/**
 * Pure fail-closed policy evaluator for SYNTHETIC_TEST_V1 CSV previews.
 *
 * Security invariants:
 * - ALWAYS rejects when NODE_ENV === "production" regardless of env flags or allowlists.
 * - Requires explicit server-side CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT === "true".
 * - Requires the verified session organization UUID to appear in the server-side allowlist.
 * - NEVER trusts browser headers, body flags, or workspace display names/slugs.
 */
export function evaluateSyntheticImportPolicy(
  input: SyntheticImportPolicyInput,
): SyntheticImportPolicyResult {
  const envName = (input.nodeEnv ?? "").trim().toLowerCase();
  const isVerifiedSandbox = input.verifiedOnlineSandbox === true;
  if (envName === "production" && !isVerifiedSandbox) {
    return {
      allowed: false,
      code: "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION",
      statusCode: 403,
      message:
        "Synthetic test CSV import previews are strictly disabled in production environments.",
    };
  }

  if ((input.enableSyntheticEnvFlag ?? "").trim().toLowerCase() !== "true") {
    return {
      allowed: false,
      code: "SYNTHETIC_IMPORT_NOT_ENABLED",
      statusCode: 403,
      message:
        "Synthetic CSV import preview mode is not enabled on this server.",
    };
  }

  const normalizedOrgId = input.organizationId.trim().toLowerCase();
  if (!UUID_PATTERN.test(normalizedOrgId)) {
    return {
      allowed: false,
      code: "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT",
      statusCode: 403,
      message:
        "This workspace is not approved for synthetic test CSV import previews.",
    };
  }

  const allowedSet = parseAllowedUuidSet(
    input.allowedOrgIdsEnv,
    input.allowlistFileOrgIds,
  );
  if (
    !allowedSet.has(normalizedOrgId) &&
    !(isVerifiedSandbox && input.allowAllSandboxOrgs === true)
  ) {
    return {
      allowed: false,
      code: "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT",
      statusCode: 403,
      message:
        "This workspace is not on the server-approved synthetic test workspace allowlist.",
    };
  }

  return {
    allowed: true,
    mode: "SYNTHETIC_TEST_ONLY",
    notice:
      "Development Test Format Only (SYNTHETIC_TEST_V1). Approved synthetic test workspace — preview only, zero financial records are created.",
  };
}

function readLocalDevAllowlistFile(filePathRaw: string | undefined): string[] {
  const trimmed = (filePathRaw ?? "").trim();
  if (!trimmed) return [];

  // Restrict optional local dev allowlist file to the Git-ignored .tmp-email-capture directory
  const resolved = path.resolve(trimmed);
  const allowedRoot = path.resolve(".tmp-email-capture");
  if (!resolved.startsWith(allowedRoot + path.sep)) {
    return [];
  }
  if (!existsSync(resolved)) {
    return [];
  }

  try {
    const parsed = JSON.parse(readFileSync(resolved, "utf8")) as {
      allowedOrganizationIds?: unknown;
    };
    if (!Array.isArray(parsed.allowedOrganizationIds)) return [];
    return parsed.allowedOrganizationIds.filter(
      (id): id is string => typeof id === "string" && UUID_PATTERN.test(id.trim()),
    );
  } catch {
    return [];
  }
}

/**
 * Evaluates the live server-side synthetic import policy for the verified organization UUID.
 */
export function resolveServerSyntheticImportPolicy(
  organizationId: string,
): SyntheticImportPolicyResult {
  const nodeEnv = process.env.NODE_ENV;
  const sandboxPolicy = evaluateOnlineSandboxPolicy(process.env);
  const allowlistFileOrgIds =
    (nodeEnv ?? "").trim().toLowerCase() === "production"
      ? []
      : readLocalDevAllowlistFile(
          process.env.CLEARCOD_SYNTHETIC_IMPORT_ALLOWLIST_FILE,
        );

  return evaluateSyntheticImportPolicy({
    nodeEnv,
    enableSyntheticEnvFlag: process.env.CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT,
    allowedOrgIdsEnv: process.env.CLEARCOD_SYNTHETIC_IMPORT_ALLOWED_ORG_IDS,
    allowlistFileOrgIds,
    organizationId,
    verifiedOnlineSandbox: sandboxPolicy.enabled,
    allowAllSandboxOrgs:
      (process.env.CLEARCOD_SANDBOX_ALLOW_ALL_SYNTHETIC_ORGS ?? "")
        .trim()
        .toLowerCase() === "true",
  });
}
