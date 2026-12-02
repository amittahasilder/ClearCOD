import "server-only";

import { roleHasPermission } from "@/lib/rbac/permissions";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
  parseExactBigIntPoishaString,
} from "@/server/db/poisha";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const ZERO = BigInt(0);

export const SYNTHETIC_PAYMENT_RECONCILIATION_NOTICE =
  "Synthetic Test Payments — Not Verified Bank Receipts. Allocations on this page apply strictly between SYNTHETIC_TEST receipts and positive SYNTHETIC_TEST settlements and are excluded from real/legacy dashboard totals.";

export interface EligibleSyntheticReceiptOptionDto {
  readonly id: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly reference: string;
  readonly transactionRef: string | null;
  readonly receivedDate: string;
  readonly paymentChannel: string;
  readonly currencyCode: string;
  readonly amountPoisha: string;
  readonly amountBdt: string;
  readonly allocatedPoisha: string;
  readonly allocatedBdt: string;
  readonly remainingPoisha: string;
  readonly remainingBdt: string;
}

export interface EligibleSyntheticSettlementOptionDto {
  readonly id: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly externalBatchRef: string;
  readonly statementDate: string;
  readonly status: string;
  readonly currencyCode: string;
  readonly expectedSettlementPoisha: string | null;
  readonly expectedSettlementBdt: string | null;
  readonly courierReportedSettlementPoisha: string;
  readonly courierReportedSettlementBdt: string;
  readonly confirmedReceiptsPoisha: string;
  readonly confirmedReceiptsBdt: string;
  readonly awaitingConfirmationPoisha: string;
  readonly awaitingConfirmationBdt: string;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
}

export interface SyntheticAllocationHistoryRowDto {
  readonly id: string;
  readonly receiptId: string;
  readonly receiptReference: string;
  readonly settlementBatchId: string;
  readonly externalBatchRef: string;
  readonly courierId: string;
  readonly courierDisplayName: string;
  readonly allocatedPoisha: string;
  readonly allocatedBdt: string;
  readonly status: string;
  readonly provenanceClass: "SYNTHETIC_TEST";
  readonly createdAt: string;
}

export interface SyntheticAllocationAuditRowDto {
  readonly id: string;
  readonly action: string;
  readonly entityId: string | null;
  readonly actorUserId: string | null;
  readonly requestId: string | null;
  readonly createdAt: string;
}

export interface PaymentReconciliationSummaryDto {
  readonly syntheticReceiptsCount: number;
  readonly syntheticReceiptsTotalPoisha: string;
  readonly syntheticReceiptsTotalBdt: string;
  readonly syntheticAllocatedTotalPoisha: string;
  readonly syntheticAllocatedTotalBdt: string;
  readonly syntheticUnallocatedTotalPoisha: string;
  readonly syntheticUnallocatedTotalBdt: string;
  readonly syntheticPositiveBatchesCount: number;
  readonly syntheticReportedPositiveTotalPoisha: string;
  readonly syntheticReportedPositiveTotalBdt: string;
  readonly syntheticAwaitingConfirmationTotalPoisha: string;
  readonly syntheticAwaitingConfirmationTotalBdt: string;
  readonly syntheticConfirmedBatchesCount: number;
  readonly syntheticPartiallyConfirmedBatchesCount: number;
  readonly syntheticOpenBatchesCount: number;
  readonly syntheticActiveAllocationsCount: number;
}

export interface PaymentReconciliationWorkspaceDto {
  readonly canAllocate: boolean;
  readonly syntheticPolicyAllowed: boolean;
  readonly syntheticPolicyMessage: string | null;
  readonly syntheticNotice: string;
  readonly summary: PaymentReconciliationSummaryDto;
  readonly eligibleReceipts: readonly EligibleSyntheticReceiptOptionDto[];
  readonly eligibleSettlements: readonly EligibleSyntheticSettlementOptionDto[];
  readonly recentAllocations: readonly SyntheticAllocationHistoryRowDto[];
  readonly recentAudits: readonly SyntheticAllocationAuditRowDto[];
}

function toIsoString(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

/**
 * Loads the segregated SYNTHETIC_TEST payment reconciliation workspace using
 * `clearcod_app` inside a single tenant-scoped transaction. Requires both
 * `receipts:read` and `settlements:read` (enforced via `receipts:read` + role check).
 */
export async function getPaymentReconciliationWorkspaceData(
  requestHeaders: Headers,
): Promise<PaymentReconciliationWorkspaceDto> {
  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "receipts:read" },
    async ({ client, organization, membership }) => {
      const canAllocate = roleHasPermission(
        membership.role,
        "receipts:allocate",
      );
      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );

      const [
        receiptAggRes,
        batchAggRes,
        allocAggRes,
        receiptsRes,
        batchesRes,
        historyRes,
        auditsRes,
      ] = await Promise.all([
        client.query<{ cnt: number; total_poisha: string }>(
          `SELECT count(*)::int AS cnt,
                  COALESCE(SUM(amount_poisha::numeric), 0)::text AS total_poisha
             FROM public.receipts
            WHERE organization_id = $1
              AND provenance_class = 'SYNTHETIC_TEST'
              AND status = 'RECORDED'`,
          [organization.id],
        ),
        client.query<{
          positive_cnt: number;
          reported_positive_poisha: string;
          open_cnt: number;
          partial_cnt: number;
          confirmed_cnt: number;
        }>(
          `SELECT count(*) FILTER (WHERE courier_reported_settlement_poisha > 0)::int AS positive_cnt,
                  COALESCE(SUM(CASE WHEN courier_reported_settlement_poisha > 0 THEN courier_reported_settlement_poisha::numeric ELSE 0 END), 0)::text AS reported_positive_poisha,
                  count(*) FILTER (WHERE courier_reported_settlement_poisha > 0 AND status = 'OPEN')::int AS open_cnt,
                  count(*) FILTER (WHERE courier_reported_settlement_poisha > 0 AND status = 'PARTIALLY_CONFIRMED')::int AS partial_cnt,
                  count(*) FILTER (WHERE courier_reported_settlement_poisha > 0 AND status = 'CONFIRMED')::int AS confirmed_cnt
             FROM public.settlement_batches
            WHERE organization_id = $1
              AND provenance_class = 'SYNTHETIC_TEST'`,
          [organization.id],
        ),
        client.query<{ cnt: number; allocated_poisha: string }>(
          `SELECT count(*)::int AS cnt,
                  COALESCE(SUM(allocated_poisha::numeric), 0)::text AS allocated_poisha
             FROM public.receipt_allocations
            WHERE organization_id = $1
              AND provenance_class = 'SYNTHETIC_TEST'
              AND status = 'ACTIVE'`,
          [organization.id],
        ),
        client.query<{
          id: string;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          reference: string;
          transaction_ref: string | null;
          received_date: string;
          payment_channel: string;
          currency_code: string;
          amount_poisha: string;
          allocated_poisha: string;
        }>(
          `WITH alloc_sums AS (
             SELECT receipt_id,
                    COALESCE(SUM(allocated_poisha::numeric), 0)::text AS allocated_poisha
               FROM public.receipt_allocations
              WHERE organization_id = $1
                AND provenance_class = 'SYNTHETIC_TEST'
                AND status = 'ACTIVE'
              GROUP BY receipt_id
           )
           SELECT r.id,
                  r.courier_id,
                  c.code AS courier_code,
                  c.display_name AS courier_display_name,
                  r.reference,
                  r.transaction_ref,
                  r.received_date::text AS received_date,
                  r.payment_channel,
                  r.currency_code,
                  r.amount_poisha::text AS amount_poisha,
                  COALESCE(a.allocated_poisha, '0') AS allocated_poisha
             FROM public.receipts AS r
             JOIN public.couriers AS c
               ON c.organization_id = r.organization_id
              AND c.id = r.courier_id
             LEFT JOIN alloc_sums AS a
               ON a.receipt_id = r.id
            WHERE r.organization_id = $1
              AND r.provenance_class = 'SYNTHETIC_TEST'
              AND r.status = 'RECORDED'
              AND r.eligible_for_real_allocation = false
            ORDER BY r.received_date DESC, r.created_at DESC
            LIMIT 100`,
          [organization.id],
        ),
        client.query<{
          id: string;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          external_batch_ref: string;
          statement_date: string;
          status: string;
          currency_code: string;
          expected_settlement_poisha: string | null;
          courier_reported_settlement_poisha: string;
          signed_variance_poisha: string | null;
          confirmed_poisha: string;
        }>(
          `WITH alloc_sums AS (
             SELECT settlement_batch_id,
                    COALESCE(SUM(allocated_poisha::numeric), 0)::text AS confirmed_poisha
               FROM public.receipt_allocations
              WHERE organization_id = $1
                AND provenance_class = 'SYNTHETIC_TEST'
                AND status = 'ACTIVE'
              GROUP BY settlement_batch_id
           )
           SELECT b.id,
                  b.courier_id,
                  c.code AS courier_code,
                  c.display_name AS courier_display_name,
                  b.external_batch_ref,
                  b.statement_date::text AS statement_date,
                  b.status,
                  b.currency_code,
                  b.expected_settlement_poisha::text AS expected_settlement_poisha,
                  b.courier_reported_settlement_poisha::text AS courier_reported_settlement_poisha,
                  b.signed_variance_poisha::text AS signed_variance_poisha,
                  COALESCE(a.confirmed_poisha, '0') AS confirmed_poisha
             FROM public.settlement_batches AS b
             JOIN public.couriers AS c
               ON c.organization_id = b.organization_id
              AND c.id = b.courier_id
             LEFT JOIN alloc_sums AS a
               ON a.settlement_batch_id = b.id
            WHERE b.organization_id = $1
              AND b.provenance_class = 'SYNTHETIC_TEST'
              AND b.eligible_for_real_settlement = false
              AND b.courier_reported_settlement_poisha > 0
            ORDER BY b.statement_date DESC, b.created_at DESC
            LIMIT 100`,
          [organization.id],
        ),
        client.query<{
          id: string;
          receipt_id: string;
          receipt_reference: string;
          settlement_batch_id: string;
          external_batch_ref: string;
          courier_id: string;
          courier_display_name: string;
          allocated_poisha: string;
          status: string;
          created_at: Date | string;
        }>(
          `SELECT a.id,
                  a.receipt_id,
                  r.reference AS receipt_reference,
                  a.settlement_batch_id,
                  b.external_batch_ref,
                  r.courier_id,
                  c.display_name AS courier_display_name,
                  a.allocated_poisha::text AS allocated_poisha,
                  a.status,
                  a.created_at
             FROM public.receipt_allocations AS a
             JOIN public.receipts AS r
               ON r.organization_id = a.organization_id
              AND r.id = a.receipt_id
             JOIN public.settlement_batches AS b
               ON b.organization_id = a.organization_id
              AND b.id = a.settlement_batch_id
             JOIN public.couriers AS c
               ON c.organization_id = r.organization_id
              AND c.id = r.courier_id
            WHERE a.organization_id = $1
              AND a.provenance_class = 'SYNTHETIC_TEST'
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 50`,
          [organization.id],
        ),
        client.query<{
          id: string;
          action: string;
          entity_id: string | null;
          actor_user_id: string | null;
          request_id: string | null;
          created_at: Date | string;
        }>(
          `SELECT id, action, entity_id, actor_user_id, request_id, created_at
             FROM public.audit_logs
            WHERE organization_id = $1
              AND action = 'SYNTHETIC_RECEIPT_ALLOCATED'
            ORDER BY created_at DESC
            LIMIT 25`,
          [organization.id],
        ),
      ]);

      const totalReceipts = parseExactBigIntPoishaString(
        receiptAggRes.rows[0]?.total_poisha ?? "0",
        "total_poisha",
      );
      const totalAllocated = parseExactBigIntPoishaString(
        allocAggRes.rows[0]?.allocated_poisha ?? "0",
        "allocated_poisha",
      );
      const totalUnallocated = totalReceipts - totalAllocated;
      const totalReportedPositive = parseExactBigIntPoishaString(
        batchAggRes.rows[0]?.reported_positive_poisha ?? "0",
        "reported_positive_poisha",
      );
      const totalAwaiting = totalReportedPositive - totalAllocated;

      const eligibleReceipts: EligibleSyntheticReceiptOptionDto[] = [];
      for (const r of receiptsRes.rows) {
        const amount = parseDbBigIntPoisha(r.amount_poisha, "amount_poisha");
        const allocated = parseExactBigIntPoishaString(
          r.allocated_poisha,
          "allocated_poisha",
        );
        const remaining = amount - allocated;
        if (remaining <= ZERO) continue;
        eligibleReceipts.push({
          id: r.id,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          reference: r.reference,
          transactionRef: r.transaction_ref,
          receivedDate: r.received_date,
          paymentChannel: r.payment_channel,
          currencyCode: r.currency_code.trim(),
          amountPoisha: amount.toString(),
          amountBdt: formatExactBigIntPoishaToDecimal(amount),
          allocatedPoisha: allocated.toString(),
          allocatedBdt: formatExactBigIntPoishaToDecimal(allocated),
          remainingPoisha: remaining.toString(),
          remainingBdt: formatExactBigIntPoishaToDecimal(remaining),
        });
      }

      const eligibleSettlements: EligibleSyntheticSettlementOptionDto[] = [];
      for (const b of batchesRes.rows) {
        const reported = parseDbBigIntPoisha(
          b.courier_reported_settlement_poisha,
          "courier_reported_settlement_poisha",
        );
        const confirmed = parseExactBigIntPoishaString(
          b.confirmed_poisha,
          "confirmed_poisha",
        );
        const awaiting = reported - confirmed;
        if (awaiting <= ZERO) continue;
        const expected =
          b.expected_settlement_poisha !== null
            ? parseDbBigIntPoisha(
                b.expected_settlement_poisha,
                "expected_settlement_poisha",
              )
            : null;
        const variance =
          b.signed_variance_poisha !== null
            ? parseDbBigIntPoisha(
                b.signed_variance_poisha,
                "signed_variance_poisha",
              )
            : null;
        eligibleSettlements.push({
          id: b.id,
          courierId: b.courier_id,
          courierCode: b.courier_code,
          courierDisplayName: b.courier_display_name,
          externalBatchRef: b.external_batch_ref,
          statementDate: b.statement_date,
          status: b.status,
          currencyCode: b.currency_code.trim(),
          expectedSettlementPoisha: expected !== null ? expected.toString() : null,
          expectedSettlementBdt:
            expected !== null ? formatExactBigIntPoishaToDecimal(expected) : null,
          courierReportedSettlementPoisha: reported.toString(),
          courierReportedSettlementBdt: formatExactBigIntPoishaToDecimal(reported),
          confirmedReceiptsPoisha: confirmed.toString(),
          confirmedReceiptsBdt: formatExactBigIntPoishaToDecimal(confirmed),
          awaitingConfirmationPoisha: awaiting.toString(),
          awaitingConfirmationBdt: formatExactBigIntPoishaToDecimal(awaiting),
          signedVariancePoisha: variance !== null ? variance.toString() : null,
          signedVarianceBdt:
            variance !== null ? formatExactBigIntPoishaToDecimal(variance) : null,
        });
      }

      const recentAllocations: SyntheticAllocationHistoryRowDto[] =
        historyRes.rows.map((h) => {
          const amt = parseDbBigIntPoisha(
            h.allocated_poisha,
            "allocated_poisha",
          );
          return {
            id: h.id,
            receiptId: h.receipt_id,
            receiptReference: h.receipt_reference,
            settlementBatchId: h.settlement_batch_id,
            externalBatchRef: h.external_batch_ref,
            courierId: h.courier_id,
            courierDisplayName: h.courier_display_name,
            allocatedPoisha: amt.toString(),
            allocatedBdt: formatExactBigIntPoishaToDecimal(amt),
            status: h.status,
            provenanceClass: "SYNTHETIC_TEST",
            createdAt: toIsoString(h.created_at),
          };
        });

      const recentAudits: SyntheticAllocationAuditRowDto[] =
        auditsRes.rows.map((a) => ({
          id: a.id,
          action: a.action,
          entityId: a.entity_id,
          actorUserId: a.actor_user_id,
          requestId: a.request_id,
          createdAt: toIsoString(a.created_at),
        }));

      return {
        canAllocate,
        syntheticPolicyAllowed: syntheticPolicy.allowed,
        syntheticPolicyMessage: syntheticPolicy.allowed
          ? null
          : syntheticPolicy.message,
        syntheticNotice: SYNTHETIC_PAYMENT_RECONCILIATION_NOTICE,
        summary: {
          syntheticReceiptsCount: receiptAggRes.rows[0]?.cnt ?? 0,
          syntheticReceiptsTotalPoisha: totalReceipts.toString(),
          syntheticReceiptsTotalBdt:
            formatExactBigIntPoishaToDecimal(totalReceipts),
          syntheticAllocatedTotalPoisha: totalAllocated.toString(),
          syntheticAllocatedTotalBdt:
            formatExactBigIntPoishaToDecimal(totalAllocated),
          syntheticUnallocatedTotalPoisha: totalUnallocated.toString(),
          syntheticUnallocatedTotalBdt:
            formatExactBigIntPoishaToDecimal(totalUnallocated),
          syntheticPositiveBatchesCount: batchAggRes.rows[0]?.positive_cnt ?? 0,
          syntheticReportedPositiveTotalPoisha: totalReportedPositive.toString(),
          syntheticReportedPositiveTotalBdt:
            formatExactBigIntPoishaToDecimal(totalReportedPositive),
          syntheticAwaitingConfirmationTotalPoisha: totalAwaiting.toString(),
          syntheticAwaitingConfirmationTotalBdt:
            formatExactBigIntPoishaToDecimal(totalAwaiting),
          syntheticConfirmedBatchesCount:
            batchAggRes.rows[0]?.confirmed_cnt ?? 0,
          syntheticPartiallyConfirmedBatchesCount:
            batchAggRes.rows[0]?.partial_cnt ?? 0,
          syntheticOpenBatchesCount: batchAggRes.rows[0]?.open_cnt ?? 0,
          syntheticActiveAllocationsCount: allocAggRes.rows[0]?.cnt ?? 0,
        },
        eligibleReceipts,
        eligibleSettlements,
        recentAllocations,
        recentAudits,
      };
    },
  );
}
