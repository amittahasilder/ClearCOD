import "server-only";

import {
  isValidImportIdempotencyKey,
  sanitizeUploadedFilename,
  type ImportCommitReceiptDto,
} from "@/lib/csv/preview-types";
import { isValidUuid } from "@/lib/organizations/validation";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import { ApiValidationError } from "@/server/api/validation";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
} from "@/server/db/poisha";
import {
  evaluateLiveCsvPreviewInTransaction,
  ImportPreviewServiceError,
} from "@/server/services/import-preview";
import {
  resolveImportPreviewSigningKey,
  verifyImportPreviewToken,
} from "@/server/services/import-preview-token";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const IMPORT_COMMIT_RATE_LIMIT = 10;
const IMPORT_COMMIT_WINDOW_MS = 60_000;

export interface CommitCsvImportInput {
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly courierId: string;
  readonly adapterId: string;
  readonly confirmationToken: string;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

function mapGatewayDatabaseError(error: unknown): never {
  const pgErr = error as { code?: string; message?: string; constraint?: string };
  const msg = pgErr?.message ?? "";

  if (pgErr?.code === "42501" || msg.includes("IMPORT_COMMIT_FORBIDDEN")) {
    throw new ImportPreviewServiceError(
      "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT",
      403,
      "Active OWNER, ADMIN, or FINANCE membership is required to commit CSV imports.",
    );
  }
  if (msg.includes("IDEMPOTENCY_KEY_CONFLICT") || pgErr?.constraint === "import_records_org_type_idemp_uidx") {
    throw new ImportPreviewServiceError(
      "IDEMPOTENCY_KEY_CONFLICT",
      409,
      "This idempotency key was already used for a different import payload or user.",
    );
  }
  if (msg.includes("DUPLICATE_FILE_SHA256") || pgErr?.constraint === "import_records_dedupe_uidx") {
    throw new ImportPreviewServiceError(
      "DUPLICATE_FILE_SHA256",
      409,
      "An identical CSV file (matching SHA-256 fingerprint) has already been imported in this workspace.",
    );
  }
  if (msg.includes("CONFLICTING_SOURCE_DATA")) {
    throw new ImportPreviewServiceError(
      "CONFLICTING_SOURCE_DATA",
      409,
      "One or more rows conflict with previously imported courier source records with different financial values.",
    );
  }
  if (
    msg.includes("DUPLICATE_BUSINESS_EVENT") ||
    pgErr?.constraint === "import_source_rows_org_courier_event_uq"
  ) {
    throw new ImportPreviewServiceError(
      "DUPLICATE_BUSINESS_EVENT",
      409,
      "One or more settlement business events have already been imported in an earlier CSV import.",
    );
  }
  if (msg.includes("LEGACY_SETTLEMENT_EVENT_CONFLICT")) {
    throw new ImportPreviewServiceError(
      "LEGACY_SETTLEMENT_EVENT_CONFLICT",
      409,
      "One or more matched shipments already have legacy settlement items without a canonical business event key; import failed closed.",
    );
  }
  if (
    msg.includes("STALE_PREVIEW_COURIER_STATE") ||
    msg.includes("STALE_PREVIEW_SHIPMENT_STATE")
  ) {
    throw new ImportPreviewServiceError(
      "STALE_PREVIEW",
      409,
      "Courier or shipment records changed since your preview was generated. Please run a fresh validation preview.",
    );
  }
  if (msg.includes("COURIER_NOT_FOUND")) {
    throw new ImportPreviewServiceError(
      "COURIER_NOT_FOUND",
      404,
      "Selected courier profile was not found in your active workspace.",
    );
  }
  if (msg.includes("DUPLICATE_IN_FILE") || pgErr?.constraint === "import_source_rows_org_import_shipment_uq") {
    throw new ImportPreviewServiceError(
      "IMPORT_NOT_ELIGIBLE",
      409,
      "Duplicate consignment or business event detected inside the uploaded CSV.",
    );
  }

  throw error;
}

function buildReceiptDto(options: {
  readonly importRecordId: string;
  readonly auditLogId: string;
  readonly courier: {
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
  };
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly sanitizedFilename: string;
  readonly fileSha256: string;
  readonly previewFingerprint: string;
  readonly rowCount: number;
  readonly totalGrossPoisha: string;
  readonly totalNetPoisha: string;
  readonly processedAt: string;
  readonly idempotentReplay: boolean;
}): ImportCommitReceiptDto {
  const grossBig = parseDbBigIntPoisha(options.totalGrossPoisha, "totalGrossPoisha");
  const netBig = parseDbBigIntPoisha(options.totalNetPoisha, "totalNetPoisha");

  return {
    importRecordId: options.importRecordId,
    auditLogId: options.auditLogId,
    courierId: options.courier.id,
    courierCode: options.courier.code,
    courierDisplayName: options.courier.displayName,
    adapterId: options.adapterId,
    adapterVersion: options.adapterVersion,
    sanitizedFilename: options.sanitizedFilename,
    fileSha256: options.fileSha256,
    previewFingerprint: options.previewFingerprint,
    rowCount: options.rowCount,
    totalReportedGrossCodPoisha: grossBig.toString(),
    totalReportedGrossCodBdt: formatExactBigIntPoishaToDecimal(grossBig),
    totalReportedNetSettlementPoisha: netBig.toString(),
    totalReportedNetSettlementBdt: formatExactBigIntPoishaToDecimal(netBig),
    processedAt: options.processedAt,
    idempotentReplay: options.idempotentReplay,
    sourceEvidenceNotice:
      "Development test format only. Imported courier-reported source records are not independently verified settlements or confirmed merchant payments.",
  };
}

/**
 * Atomically commits a verified synthetic CSV import into `public.import_records` and
 * `public.import_source_rows` via `public.app_commit_csv_import(...)`.
 *
 * Security & Integrity Guarantees:
 * - Never trusts client-submitted normalized rows, totals, or matching results.
 * - Re-parses and re-validates the re-uploaded original CSV bytes on the server.
 * - Verifies HMAC-SHA256 confirmation token signature, actor/org/courier/adapter binding,
 *   file SHA-256, preview fingerprint, shipment/courier state digests, and expiration.
 * - Enforces live RBAC (`imports:commit`), durable actor-bound idempotency, and all-or-nothing commit.
 * - Never modifies existing orders, shipments, settlement_batches, settlement_items, receipts, or allocations.
 */
export async function commitCsvImport(
  requestHeaders: Headers,
  input: CommitCsvImportInput,
): Promise<ImportCommitReceiptDto> {
  if (!isValidUuid(input.courierId)) {
    throw new ApiValidationError("courierId must be a valid UUID.", {
      courierId: "Select a valid courier profile.",
    });
  }

  const normalizedAdapterId = input.adapterId.trim().toUpperCase();
  if (!normalizedAdapterId) {
    throw new ApiValidationError("adapterId is required.", {
      adapterId: "Select a supported CSV adapter.",
    });
  }

  const trimmedIdempKey = input.idempotencyKey.trim();
  if (!isValidImportIdempotencyKey(trimmedIdempKey)) {
    throw new ApiValidationError(
      "idempotencyKey must be 8-128 safe characters ([A-Za-z0-9._:-]).",
      {
        idempotencyKey: "Provide a valid 8-128 character idempotency key.",
      },
    );
  }

  const trimmedToken = input.confirmationToken.trim();
  if (!trimmedToken) {
    throw new ImportPreviewServiceError(
      "INVALID_CONFIRMATION_TOKEN",
      400,
      "A signed preview confirmation token is required to commit an import.",
    );
  }

  let signingKey: Buffer;
  try {
    signingKey = resolveImportPreviewSigningKey();
  } catch {
    throw new ImportPreviewServiceError(
      "IMPORT_SIGNING_NOT_CONFIGURED",
      503,
      "Import confirmation signing is not configured on this server.",
    );
  }

  // Verify token signature & structure first (expiration is enforced for NEW commits below,
  // while still blocking tampered/forged/cross-user tokens on every request including replays).
  const sigCheck = verifyImportPreviewToken(trimmedToken, signingKey, {
    checkExpiration: false,
  });
  if (!sigCheck.ok) {
    throw new ImportPreviewServiceError(sigCheck.code, 400, sigCheck.message);
  }
  const tokenClaims = sigCheck.claims;

  const sanitizedFilename = sanitizeUploadedFilename(input.filename);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "imports:commit" },
    async ({ client, organization, session, identity }) => {
      await checkApiRateLimit({
        scope: "api:write:import-commit",
        key: `${session.authUserId}:${organization.id}`,
        limit: IMPORT_COMMIT_RATE_LIMIT,
        windowMs: IMPORT_COMMIT_WINDOW_MS,
      });

      // 1. Bind confirmation token strictly to authenticated domain user & active organization
      if (
        tokenClaims.sub !== identity.domainUserId ||
        tokenClaims.org !== organization.id
      ) {
        throw new ImportPreviewServiceError(
          "PREVIEW_TOKEN_CONTEXT_MISMATCH",
          403,
          "Preview confirmation token does not belong to the active user or workspace.",
        );
      }

      if (
        tokenClaims.cid !== input.courierId ||
        tokenClaims.aid !== normalizedAdapterId
      ) {
        throw new ImportPreviewServiceError(
          "PREVIEW_TOKEN_MISMATCH",
          400,
          "Preview confirmation token does not match the selected courier or CSV adapter.",
        );
      }

      // 2. Re-validate policy, courier, file magic bytes, and re-parse + re-match live on server
      const evaluated = await evaluateLiveCsvPreviewInTransaction({
        client,
        organizationId: organization.id,
        domainUserId: identity.domainUserId,
        input: {
          filename: sanitizedFilename,
          mimeType: input.mimeType,
          bytes: input.bytes,
          courierId: input.courierId,
          adapterId: normalizedAdapterId,
        },
        issueConfirmationToken: false,
      });

      // 3. Check durable actor-bound idempotency BEFORE rejecting already-committed file / expired token
      const existingIdempRes = await client.query<{
        id: string;
        idempotency_actor_user_id: string | null;
        idempotency_payload_hash: string | null;
        idempotency_response: Record<string, unknown> | null;
        row_count: number;
        file_sha256: string;
        preview_fingerprint: string | null;
        original_filename: string;
        adapter_id: string | null;
        adapter_version: string | null;
        processed_at: Date | null;
      }>(
        `SELECT id,
                idempotency_actor_user_id,
                idempotency_payload_hash,
                idempotency_response,
                row_count,
                file_sha256,
                preview_fingerprint,
                original_filename,
                adapter_id,
                adapter_version,
                processed_at
           FROM public.import_records
          WHERE organization_id = $1
            AND import_type = 'SETTLEMENT_STATEMENT'
            AND idempotency_key = $2
          LIMIT 1`,
        [organization.id, trimmedIdempKey],
      );

      if (existingIdempRes.rows.length > 0) {
        const existing = existingIdempRes.rows[0]!;
        if (
          existing.idempotency_actor_user_id === identity.domainUserId &&
          existing.idempotency_payload_hash?.trim().toLowerCase() ===
            evaluated.idempotencyPayloadHash &&
          existing.idempotency_response
        ) {
          const resp = existing.idempotency_response;
          return buildReceiptDto({
            importRecordId: existing.id,
            auditLogId: String(resp.auditLogId ?? ""),
            courier: evaluated.courier,
            adapterId: existing.adapter_id ?? evaluated.adapterId,
            adapterVersion: existing.adapter_version ?? evaluated.adapterVersion,
            sanitizedFilename: existing.original_filename,
            fileSha256: existing.file_sha256.trim(),
            previewFingerprint:
              existing.preview_fingerprint?.trim() ??
              String(resp.previewFingerprint ?? ""),
            rowCount: existing.row_count,
            totalGrossPoisha: String(resp.totalReportedGrossCodPoisha ?? "0"),
            totalNetPoisha: String(resp.totalReportedNetSettlementPoisha ?? "0"),
            processedAt: (existing.processed_at ?? new Date()).toISOString(),
            idempotentReplay: true,
          });
        }

        throw new ImportPreviewServiceError(
          "IDEMPOTENCY_KEY_CONFLICT",
          409,
          "This idempotency key was already used for a different import payload or user.",
        );
      }

      // 4. For any NEW commit, strictly enforce token expiration!
      const nowEpoch = Math.floor(Date.now() / 1000);
      if (nowEpoch >= tokenClaims.exp) {
        throw new ImportPreviewServiceError(
          "PREVIEW_TOKEN_EXPIRED",
          400,
          "This import preview confirmation has expired (15-minute limit). Please run a fresh validation preview.",
        );
      }

      // 5. Enforce exact file SHA-256 and adapter version match with signed preview
      if (evaluated.fileSha256 !== tokenClaims.fsha) {
        throw new ImportPreviewServiceError(
          "PREVIEW_FILE_MISMATCH",
          400,
          "Uploaded CSV file does not match the file validated during preview. Re-run preview before importing.",
        );
      }
      if (evaluated.adapterVersion !== tokenClaims.av) {
        throw new ImportPreviewServiceError(
          "PREVIEW_TOKEN_MISMATCH",
          400,
          "CSV adapter version changed since preview was generated. Re-run preview before importing.",
        );
      }

      // 6. Enforce courier & shipment & existing-event freshness
      if (
        evaluated.courier.rowVersion !== tokenClaims.cv ||
        evaluated.courier.isActive !== tokenClaims.ca ||
        evaluated.courier.merchantAccountRef !== tokenClaims.cmr ||
        evaluated.shipmentsStateDigest !== tokenClaims.ss ||
        evaluated.existingEventsStateDigest !== tokenClaims.es
      ) {
        // If an intervening commit caused an exact duplicate file or business event conflict, surface the specific 409 reason
        if (evaluated.commitBlockedErrorCode === "DUPLICATE_FILE_SHA256") {
          throw new ImportPreviewServiceError(
            "DUPLICATE_FILE_SHA256",
            409,
            evaluated.commitBlockedReason ??
              "An identical CSV file has already been imported.",
          );
        }
        if (evaluated.commitBlockedErrorCode === "CONFLICTING_SOURCE_DATA") {
          throw new ImportPreviewServiceError(
            "CONFLICTING_SOURCE_DATA",
            409,
            evaluated.commitBlockedReason ??
              "Conflicting source data was committed after your preview.",
          );
        }
        if (evaluated.commitBlockedErrorCode === "DUPLICATE_BUSINESS_EVENT") {
          throw new ImportPreviewServiceError(
            "DUPLICATE_BUSINESS_EVENT",
            409,
            evaluated.commitBlockedReason ??
              "One or more business events were already imported after your preview.",
          );
        }
        throw new ImportPreviewServiceError(
          "STALE_PREVIEW",
          409,
          "Courier, shipment, or import records changed since preview was generated. Please run a fresh validation preview.",
        );
      }

      // 7. Enforce all-or-nothing eligibility & preview fingerprint equality
      if (
        !evaluated.commitEligible ||
        evaluated.previewFingerprint !== tokenClaims.pfp ||
        evaluated.commitReadyRows.length !== tokenClaims.rc
      ) {
        const errCode = evaluated.commitBlockedErrorCode ?? "IMPORT_NOT_ELIGIBLE";
        const status =
          errCode === "DUPLICATE_FILE_SHA256" ||
          errCode === "DUPLICATE_BUSINESS_EVENT" ||
          errCode === "CONFLICTING_SOURCE_DATA" ||
          errCode === "STALE_PREVIEW"
            ? 409
            : 400;
        throw new ImportPreviewServiceError(
          errCode,
          status,
          evaluated.commitBlockedReason ??
            "All rows must be valid, matched, and non-duplicate before committing.",
        );
      }

      // 8. Execute atomic SECURITY DEFINER import gateway (re-verifies auth, locks, idempotency, freshness, uniqueness)
      try {
        const gwRes = await client.query<{
          import_record_id: string;
          audit_log_id: string;
          row_count: number;
          file_sha256: string;
          preview_fingerprint: string;
          total_reported_gross_cod_poisha: string;
          total_reported_net_settlement_poisha: string;
          processed_at: Date;
          idempotent_replay: boolean;
        }>(
          `SELECT *
             FROM public.app_commit_csv_import(
               $1::text,
               $2::uuid,
               $3::uuid,
               $4::integer,
               $5::boolean,
               $6::text,
               $7::text,
               $8::text,
               $9::text,
               $10::text,
               $11::integer,
               $12::text,
               $13::text,
               $14::text,
               $15::text,
               $16::jsonb
             )`,
          [
            session.authUserId,
            organization.id,
            evaluated.courier.id,
            tokenClaims.cv,
            tokenClaims.ca,
            tokenClaims.cmr,
            evaluated.adapterId,
            evaluated.adapterVersion,
            sanitizedFilename,
            evaluated.fileSha256,
            evaluated.byteSize,
            evaluated.previewFingerprint,
            trimmedIdempKey,
            evaluated.idempotencyPayloadHash,
            input.requestId,
            JSON.stringify(evaluated.commitReadyRows),
          ],
        );

        const row = gwRes.rows[0];
        if (!row) {
          throw new Error("Import gateway did not return a commit receipt.");
        }

        return buildReceiptDto({
          importRecordId: row.import_record_id,
          auditLogId: row.audit_log_id,
          courier: evaluated.courier,
          adapterId: evaluated.adapterId,
          adapterVersion: evaluated.adapterVersion,
          sanitizedFilename,
          fileSha256: row.file_sha256.trim(),
          previewFingerprint: row.preview_fingerprint.trim(),
          rowCount: row.row_count,
          totalGrossPoisha: row.total_reported_gross_cod_poisha,
          totalNetPoisha: row.total_reported_net_settlement_poisha,
          processedAt: row.processed_at.toISOString(),
          idempotentReplay: row.idempotent_replay,
        });
      } catch (error: unknown) {
        mapGatewayDatabaseError(error);
      }
    },
  );
}
