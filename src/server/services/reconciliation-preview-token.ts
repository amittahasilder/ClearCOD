import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

export const RECONCILIATION_PREVIEW_TTL_SECONDS = 15 * 60; // 15 minutes

export interface CanonicalReconciliationFingerprintRow {
  readonly sourceRowId: string;
  readonly sourceRowNumber: number;
  readonly businessEventKey: string;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly statusDate: string;
  readonly settlementDate: string;
  readonly currencyCode: string;
  readonly courierReportedStatus: string;
  readonly courierReportedGrossCodPoisha: string;
  readonly courierReportedDeliveryFeePoisha: string;
  readonly courierReportedReturnFeePoisha: string;
  readonly courierReportedOtherFeePoisha: string | null;
  readonly courierReportedAdjustmentPoisha: string | null;
  readonly courierReportedNetSettlementPoisha: string;
  readonly matchedShipmentId: string | null;
  readonly matchedShipmentRowVersion: number | null;
  readonly merchantShipmentStatus: string | null;
  readonly merchantDataSource: string | null;
  readonly merchantRouteZone: string | null;
  readonly shipmentCodCollectedPoisha: string | null;
  readonly shipmentAdjustmentPoisha: string | null;
  readonly merchantOrderId: string | null;
  readonly merchantOrderRowVersion: number | null;
  readonly orderExpectedCodPoisha: string | null;
}

export interface CanonicalReconciliationFingerprintInput {
  readonly organizationId: string;
  readonly importRecordId: string;
  readonly fileSha256: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierRowVersion: number;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly ruleProviderId: string;
  readonly ruleVersion: string;
  readonly rows: readonly CanonicalReconciliationFingerprintRow[];
}

export interface ReconciliationPreviewTokenClaims {
  readonly v: 1;
  /** Authenticated domain user UUID (public.users.id) */
  readonly sub: string;
  /** Authorized organization UUID */
  readonly org: string;
  /** Committed import record UUID */
  readonly imp: string;
  /** Courier profile UUID */
  readonly cid: string;
  /** Courier profile row_version at preview time */
  readonly cv: number;
  /** Adapter ID (SYNTHETIC_TEST_V1) */
  readonly aid: string;
  /** Adapter version */
  readonly av: string;
  /** Rule provider ID (SYNTHETIC_FEE_RULES_V1) */
  readonly rpid: string;
  /** Rule version */
  readonly rv: string;
  /** Canonical 64-hex input fingerprint */
  readonly ifp: string;
  /** Issued-at Unix epoch seconds */
  readonly iat: number;
  /** Expiration Unix epoch seconds */
  readonly exp: number;
}

export type VerifyReconciliationPreviewTokenResult =
  | {
      readonly ok: true;
      readonly claims: ReconciliationPreviewTokenClaims;
    }
  | {
      readonly ok: false;
      readonly code: "INVALID_PREVIEW_TOKEN" | "PREVIEW_TOKEN_EXPIRED";
      readonly message: string;
    };

/**
 * Computes a deterministic 64-hex SHA-256 fingerprint over all source rows,
 * matched merchant shipment/order versions & inputs, courier row_version,
 * adapter version, and synthetic fee-rule version.
 */
export function computeReconciliationInputFingerprint(
  input: CanonicalReconciliationFingerprintInput,
): string {
  const orderedRows = [...input.rows].sort(
    (a, b) =>
      a.sourceRowNumber - b.sourceRowNumber ||
      a.sourceRowId.localeCompare(b.sourceRowId),
  );

  const canonical = {
    schema: "clearcod-reconciliation-fingerprint-v1",
    organizationId: input.organizationId.toLowerCase(),
    importRecordId: input.importRecordId.toLowerCase(),
    fileSha256: input.fileSha256.trim().toLowerCase(),
    courierId: input.courierId.toLowerCase(),
    courierCode: input.courierCode.trim().toUpperCase(),
    courierRowVersion: input.courierRowVersion,
    adapterId: input.adapterId.trim().toUpperCase(),
    adapterVersion: input.adapterVersion.trim(),
    ruleProviderId: input.ruleProviderId.trim().toUpperCase(),
    ruleVersion: input.ruleVersion.trim(),
    rows: orderedRows.map((r) => ({
      id: r.sourceRowId.toLowerCase(),
      n: r.sourceRowNumber,
      bek: r.businessEventKey.trim().toLowerCase(),
      sref: r.statementRef.trim(),
      cref: r.consignmentRef.trim(),
      sdate: r.statusDate,
      pdate: r.settlementDate,
      ccy: r.currencyCode.trim().toUpperCase(),
      rstat: r.courierReportedStatus,
      rgross: r.courierReportedGrossCodPoisha,
      rdeliv: r.courierReportedDeliveryFeePoisha,
      rret: r.courierReportedReturnFeePoisha,
      rother: r.courierReportedOtherFeePoisha,
      radj: r.courierReportedAdjustmentPoisha,
      rnet: r.courierReportedNetSettlementPoisha,
      sid: r.matchedShipmentId ? r.matchedShipmentId.toLowerCase() : null,
      sver: r.matchedShipmentRowVersion,
      mstat: r.merchantShipmentStatus,
      msrc: r.merchantDataSource,
      mzone: r.merchantRouteZone,
      mcod: r.shipmentCodCollectedPoisha,
      madj: r.shipmentAdjustmentPoisha,
      oid: r.merchantOrderId ? r.merchantOrderId.toLowerCase() : null,
      over: r.merchantOrderRowVersion,
      ocod: r.orderExpectedCodPoisha,
    })),
  };

  return createHash("sha256")
    .update(JSON.stringify(canonical), "utf8")
    .digest("hex");
}

export function computeReconciliationIdempotencyPayloadHash(options: {
  readonly organizationId: string;
  readonly importRecordId: string;
  readonly inputFingerprint: string;
}): string {
  return createHash("sha256")
    .update(
      `clearcod-reconciliation-save-v1|${options.organizationId.toLowerCase()}|${options.importRecordId.toLowerCase()}|${options.inputFingerprint.toLowerCase()}`,
      "utf8",
    )
    .digest("hex");
}

/**
 * Derives a dedicated purpose-separated 32-byte HMAC signing key for
 * reconciliation preview tokens via HKDF-SHA256.
 */
export function resolveReconciliationPreviewSigningKey(
  env: {
    readonly dedicatedSecret?: string;
    readonly betterAuthSecret?: string;
  } = {
    dedicatedSecret: process.env.CLEARCOD_RECONCILIATION_PREVIEW_SECRET,
    betterAuthSecret: process.env.BETTER_AUTH_SECRET,
  },
): Buffer {
  const dedicated = (env.dedicatedSecret ?? "").trim();
  if (dedicated.length >= 32) {
    return Buffer.from(
      hkdfSync(
        "sha256",
        Buffer.from(dedicated, "utf8"),
        Buffer.from("clearcod-reconciliation-preview-dedicated-v1", "utf8"),
        Buffer.from("hmac-sha256-reconciliation-preview-token", "utf8"),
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
        Buffer.from("clearcod-reconciliation-preview-derived-v1", "utf8"),
        Buffer.from("hmac-sha256-reconciliation-preview-token", "utf8"),
        32,
      ),
    );
  }

  throw new Error(
    "Reconciliation preview signing secret is not configured (requires >= 32 bytes).",
  );
}

function signSegment(payloadB64Url: string, key: Buffer): string {
  return createHmac("sha256", key)
    .update(`v1.${payloadB64Url}`, "utf8")
    .digest("base64url");
}

export function signReconciliationPreviewToken(
  claims: ReconciliationPreviewTokenClaims,
  signingKey: Buffer,
): string {
  const payloadJson = JSON.stringify(claims);
  const payloadB64Url = Buffer.from(payloadJson, "utf8").toString("base64url");
  const sigB64Url = signSegment(payloadB64Url, signingKey);
  return `v1.${payloadB64Url}.${sigB64Url}`;
}

function isValidClaimsShape(
  value: unknown,
): value is ReconciliationPreviewTokenClaims {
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
    typeof c.imp === "string" &&
    uuid.test(c.imp) &&
    typeof c.cid === "string" &&
    uuid.test(c.cid) &&
    typeof c.cv === "number" &&
    Number.isInteger(c.cv) &&
    c.cv >= 1 &&
    typeof c.aid === "string" &&
    c.aid.length >= 1 &&
    c.aid.length <= 64 &&
    typeof c.av === "string" &&
    c.av.length >= 1 &&
    c.av.length <= 32 &&
    typeof c.rpid === "string" &&
    c.rpid.length >= 1 &&
    c.rpid.length <= 64 &&
    typeof c.rv === "string" &&
    c.rv.length >= 1 &&
    c.rv.length <= 32 &&
    typeof c.ifp === "string" &&
    hex64.test(c.ifp) &&
    typeof c.iat === "number" &&
    Number.isInteger(c.iat) &&
    typeof c.exp === "number" &&
    Number.isInteger(c.exp) &&
    c.exp > c.iat &&
    c.exp - c.iat <= RECONCILIATION_PREVIEW_TTL_SECONDS + 60
  );
}

export function verifyReconciliationPreviewToken(
  token: string,
  signingKey: Buffer,
  options: {
    readonly nowEpochSeconds?: number;
    readonly checkExpiration?: boolean;
  } = {},
): VerifyReconciliationPreviewTokenResult {
  const trimmed = token.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    return {
      ok: false,
      code: "INVALID_PREVIEW_TOKEN",
      message: "Reconciliation preview token is malformed.",
    };
  }

  const [, payloadB64Url, providedSigB64Url] = parts;
  if (!payloadB64Url || !providedSigB64Url) {
    return {
      ok: false,
      code: "INVALID_PREVIEW_TOKEN",
      message: "Reconciliation preview token is incomplete.",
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
      code: "INVALID_PREVIEW_TOKEN",
      message: "Reconciliation preview token signature is invalid.",
    };
  }

  let parsed: unknown;
  try {
    const decoded = Buffer.from(payloadB64Url, "base64url").toString("utf8");
    parsed = JSON.parse(decoded);
  } catch {
    return {
      ok: false,
      code: "INVALID_PREVIEW_TOKEN",
      message: "Reconciliation preview token payload could not be decoded.",
    };
  }

  if (!isValidClaimsShape(parsed)) {
    return {
      ok: false,
      code: "INVALID_PREVIEW_TOKEN",
      message: "Reconciliation preview token claims are invalid.",
    };
  }

  const now = options.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  if (options.checkExpiration !== false && now >= parsed.exp) {
    return {
      ok: false,
      code: "PREVIEW_TOKEN_EXPIRED",
      message:
        "This reconciliation preview has expired (15-minute limit). Please recalculate preview before saving.",
    };
  }

  return { ok: true, claims: parsed };
}
