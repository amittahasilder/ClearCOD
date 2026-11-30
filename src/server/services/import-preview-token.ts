import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

export const PREVIEW_CONFIRMATION_TTL_SECONDS = 15 * 60; // 15 minutes

export interface ImportPreviewTokenClaims {
  readonly v: 1;
  /** Authenticated domain user UUID (public.users.id) */
  readonly sub: string;
  /** Authorized organization UUID */
  readonly org: string;
  /** Selected courier profile UUID */
  readonly cid: string;
  /** Courier profile row_version at preview time */
  readonly cv: number;
  /** Courier active status at preview time */
  readonly ca: boolean;
  /** Courier merchant_account_ref at preview time */
  readonly cmr: string | null;
  /** Validated adapter ID (e.g. SYNTHETIC_TEST_V1) */
  readonly aid: string;
  /** Validated adapter version */
  readonly av: string;
  /** Exact uploaded CSV file SHA-256 */
  readonly fsha: string;
  /** Canonical normalized preview digest */
  readonly pfp: string;
  /** Validated row count */
  readonly rc: number;
  /** SHA-256 digest of matched shipment IDs + rowVersions + statuses */
  readonly ss: string;
  /** SHA-256 digest of existing committed source rows & legacy settlement items */
  readonly es: string;
  /** Issued-at Unix epoch seconds */
  readonly iat: number;
  /** Expiration Unix epoch seconds */
  readonly exp: number;
}

export type VerifyImportPreviewTokenResult =
  | {
      readonly ok: true;
      readonly claims: ImportPreviewTokenClaims;
    }
  | {
      readonly ok: false;
      readonly code: "INVALID_CONFIRMATION_TOKEN" | "PREVIEW_TOKEN_EXPIRED";
      readonly message: string;
    };

/**
 * Resolves a dedicated 32-byte signing key for import preview confirmation tokens.
 *
 * Uses CLEARCOD_IMPORT_PREVIEW_SECRET when configured (>= 32 bytes), or derives a
 * purpose-separated 32-byte key from BETTER_AUTH_SECRET via HKDF-SHA256 so session
 * secrets are never reused directly across cryptographic domains.
 */
export function resolveImportPreviewSigningKey(env: {
  readonly dedicatedSecret?: string;
  readonly betterAuthSecret?: string;
} = {
  dedicatedSecret: process.env.CLEARCOD_IMPORT_PREVIEW_SECRET,
  betterAuthSecret: process.env.BETTER_AUTH_SECRET,
}): Buffer {
  const dedicated = (env.dedicatedSecret ?? "").trim();
  if (dedicated.length >= 32) {
    return Buffer.from(
      hkdfSync(
        "sha256",
        Buffer.from(dedicated, "utf8"),
        Buffer.from("clearcod-import-preview-dedicated-v1", "utf8"),
        Buffer.from("hmac-sha256-confirmation-token", "utf8"),
        32,
      ),
    );
  }

  const fallback = (env.betterAuthSecret ?? "").trim();
  if (fallback.length >= 32) {
    return Buffer.from(
      hkdfSync(
        "sha256",
        Buffer.from(fallback, "utf8"),
        Buffer.from("clearcod-import-preview-derived-v1", "utf8"),
        Buffer.from("hmac-sha256-confirmation-token", "utf8"),
        32,
      ),
    );
  }

  throw new Error(
    "Import preview confirmation signing secret is not configured (requires >= 32 bytes).",
  );
}

function signSegment(payloadB64Url: string, key: Buffer): string {
  return createHmac("sha256", key)
    .update(`v1.${payloadB64Url}`, "utf8")
    .digest("base64url");
}

export function signImportPreviewToken(
  claims: ImportPreviewTokenClaims,
  signingKey: Buffer,
): string {
  const payloadJson = JSON.stringify(claims);
  const payloadB64Url = Buffer.from(payloadJson, "utf8").toString("base64url");
  const sigB64Url = signSegment(payloadB64Url, signingKey);
  return `v1.${payloadB64Url}.${sigB64Url}`;
}

function isValidClaimsShape(value: unknown): value is ImportPreviewTokenClaims {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  const hex64 = /^[a-f0-9]{64}$/;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  return (
    c.v === 1 &&
    typeof c.sub === "string" &&
    uuid.test(c.sub) &&
    typeof c.org === "string" &&
    uuid.test(c.org) &&
    typeof c.cid === "string" &&
    uuid.test(c.cid) &&
    typeof c.cv === "number" &&
    Number.isInteger(c.cv) &&
    c.cv >= 1 &&
    typeof c.ca === "boolean" &&
    (c.cmr === null || typeof c.cmr === "string") &&
    typeof c.aid === "string" &&
    c.aid.length >= 1 &&
    c.aid.length <= 64 &&
    typeof c.av === "string" &&
    c.av.length >= 1 &&
    c.av.length <= 32 &&
    typeof c.fsha === "string" &&
    hex64.test(c.fsha) &&
    typeof c.pfp === "string" &&
    hex64.test(c.pfp) &&
    typeof c.rc === "number" &&
    Number.isInteger(c.rc) &&
    c.rc >= 1 &&
    c.rc <= 5000 &&
    typeof c.ss === "string" &&
    hex64.test(c.ss) &&
    typeof c.es === "string" &&
    hex64.test(c.es) &&
    typeof c.iat === "number" &&
    Number.isInteger(c.iat) &&
    typeof c.exp === "number" &&
    Number.isInteger(c.exp) &&
    c.exp > c.iat &&
    c.exp - c.iat <= PREVIEW_CONFIRMATION_TTL_SECONDS + 60
  );
}

/**
 * Verifies signature and structure using constant-time HMAC comparison.
 * When `checkExpiration` is false, caller can inspect claims for durable idempotency
 * replay while still rejecting tampered/forged tokens.
 */
export function verifyImportPreviewToken(
  token: string,
  signingKey: Buffer,
  options: {
    readonly nowEpochSeconds?: number;
    readonly checkExpiration?: boolean;
  } = {},
): VerifyImportPreviewTokenResult {
  const trimmed = token.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    return {
      ok: false,
      code: "INVALID_CONFIRMATION_TOKEN",
      message: "Import preview confirmation token is malformed.",
    };
  }

  const [, payloadB64Url, providedSigB64Url] = parts;
  if (!payloadB64Url || !providedSigB64Url) {
    return {
      ok: false,
      code: "INVALID_CONFIRMATION_TOKEN",
      message: "Import preview confirmation token is incomplete.",
    };
  }

  const expectedSigB64Url = signSegment(payloadB64Url, signingKey);
  const expectedBuf = Buffer.from(expectedSigB64Url, "utf8");
  const providedBuf = Buffer.from(providedSigB64Url, "utf8");
  if (
    expectedBuf.byteLength !== providedBuf.byteLength ||
    !timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return {
      ok: false,
      code: "INVALID_CONFIRMATION_TOKEN",
      message: "Import preview confirmation token signature is invalid.",
    };
  }

  let parsed: unknown;
  try {
    const decoded = Buffer.from(payloadB64Url, "base64url").toString("utf8");
    parsed = JSON.parse(decoded);
  } catch {
    return {
      ok: false,
      code: "INVALID_CONFIRMATION_TOKEN",
      message: "Import preview confirmation token payload could not be decoded.",
    };
  }

  if (!isValidClaimsShape(parsed)) {
    return {
      ok: false,
      code: "INVALID_CONFIRMATION_TOKEN",
      message: "Import preview confirmation token claims are invalid.",
    };
  }

  const now = options.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  if (options.checkExpiration !== false && now >= parsed.exp) {
    return {
      ok: false,
      code: "PREVIEW_TOKEN_EXPIRED",
      message:
        "This import preview confirmation has expired (15-minute limit). Please run a fresh validation preview.",
    };
  }

  return { ok: true, claims: parsed };
}
