import { computeBufferSha256 } from "./parser.ts";

export interface BusinessEventIdentityInput {
  readonly adapterId: string;
  readonly effectiveMerchantAccountRef: string | null;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly reportedStatus: string;
  readonly settlementDate: string;
}

/**
 * Computes the canonical cross-file business-event key (64-hex SHA-256).
 *
 * Scoped by adapter semantics and merchant account identity — strictly independent of
 * source filename, row order, whitespace, BOM, or line endings.
 */
export function computeCanonicalBusinessEventKey(
  input: BusinessEventIdentityInput,
): string {
  const canonical = [
    "v1",
    input.adapterId.trim().toUpperCase(),
    (input.effectiveMerchantAccountRef ?? "").trim().toLowerCase(),
    input.statementRef.trim().toLowerCase(),
    input.consignmentRef.trim().toLowerCase(),
    input.reportedStatus.trim().toUpperCase(),
    input.settlementDate.trim(),
  ].join("|");
  return computeBufferSha256(canonical);
}

export interface NormalizedRowPayloadHashInput {
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly effectiveMerchantAccountRef: string | null;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly reportedStatus: string;
  readonly statusDate: string;
  readonly settlementDate: string;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  readonly grossCodPoisha: bigint;
  readonly deliveryFeePoisha: bigint;
  readonly returnFeePoisha: bigint;
  readonly otherFeePoisha: bigint | null;
  readonly adjustmentPoisha: bigint | null;
  readonly netSettlementPoisha: bigint;
}

/**
 * Computes the canonical SHA-256 payload digest of all normalized financial and
 * status fields on a row, distinguishing identical re-uploads from conflicting
 * restatements with changed financial values.
 *
 * Preserves exact null vs 0 distinction.
 */
export function computeNormalizedRowPayloadHash(
  input: NormalizedRowPayloadHashInput,
): string {
  const canonical = JSON.stringify({
    v: 1,
    aid: input.adapterId.trim().toUpperCase(),
    av: input.adapterVersion.trim(),
    mr: (input.effectiveMerchantAccountRef ?? "").trim().toLowerCase() || null,
    sr: input.statementRef.trim().toLowerCase(),
    cr: input.consignmentRef.trim().toLowerCase(),
    st: input.reportedStatus.trim().toUpperCase(),
    sd: input.statusDate.trim(),
    setd: input.settlementDate.trim(),
    ps: input.periodStart ?? null,
    pe: input.periodEnd ?? null,
    gross: input.grossCodPoisha.toString(),
    deliv: input.deliveryFeePoisha.toString(),
    ret: input.returnFeePoisha.toString(),
    other: input.otherFeePoisha !== null ? input.otherFeePoisha.toString() : null,
    adj: input.adjustmentPoisha !== null ? input.adjustmentPoisha.toString() : null,
    net: input.netSettlementPoisha.toString(),
  });
  return computeBufferSha256(canonical);
}

export interface MatchedShipmentStateTuple {
  readonly shipmentId: string;
  readonly rowVersion: number;
  readonly status: string;
  readonly consignmentId: string;
}

/**
 * Binds all matched shipment IDs, row versions, statuses, and consignments into a
 * compact deterministic SHA-256 digest embedded in the signed preview token.
 */
export function computeShipmentsStateDigest(
  tuples: readonly MatchedShipmentStateTuple[],
): string {
  const sorted = [...tuples].sort((a, b) =>
    a.shipmentId.localeCompare(b.shipmentId),
  );
  return computeBufferSha256(
    JSON.stringify(
      sorted.map((t) => [
        t.shipmentId,
        t.rowVersion,
        t.status,
        t.consignmentId.trim().toLowerCase(),
      ]),
    ),
  );
}

export interface ExistingEventStateTuple {
  readonly source: "IMPORT_SOURCE_ROW" | "LEGACY_SETTLEMENT_ITEM";
  readonly shipmentId: string;
  readonly businessEventKey: string | null;
  readonly payloadHashOrNet: string;
}

/**
 * Binds existing committed source rows and legacy settlement items for the preview's
 * consignments so any intervening import or settlement invalidates the preview token.
 */
export function computeExistingEventsStateDigest(
  tuples: readonly ExistingEventStateTuple[],
): string {
  const sorted = [...tuples].sort((a, b) => {
    const k1 = `${a.source}|${a.shipmentId}|${a.businessEventKey ?? ""}|${a.payloadHashOrNet}`;
    const k2 = `${b.source}|${b.shipmentId}|${b.businessEventKey ?? ""}|${b.payloadHashOrNet}`;
    return k1.localeCompare(k2);
  });
  return computeBufferSha256(JSON.stringify(sorted));
}

/**
 * Computes the deterministic request payload fingerprint used for durable
 * idempotency replay vs 409 conflict detection.
 *
 * Binds courierId, adapterId, adapterVersion, and exact uploaded file SHA-256 so it
 * remains invariant across initial commit and subsequent idempotent replays while
 * detecting any modified CSV content or parameter mismatch.
 * (Actor binding is enforced separately via idempotency_actor_user_id.)
 */
export function computeCommitIdempotencyPayloadHash(input: {
  readonly courierId: string;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly fileSha256: string;
}): string {
  const canonical = JSON.stringify({
    v: 1,
    cid: input.courierId,
    aid: input.adapterId.trim().toUpperCase(),
    av: input.adapterVersion.trim(),
    fsha: input.fileSha256.trim().toLowerCase(),
  });
  return computeBufferSha256(canonical);
}
