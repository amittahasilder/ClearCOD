import { syntheticTestV1Adapter } from "./synthetic-test-v1.ts";
import type {
  CourierCsvAdapter,
  UnvalidatedCourierPlaceholder,
} from "./types.ts";

/**
 * Real Bangladesh courier adapters are explicitly marked NOT_VALIDATED until
 * authorized, anonymized real merchant settlement CSVs and merchant-specific
 * contractual fee schedules are supplied and verified.
 */
export const UNVALIDATED_COURIER_ADAPTERS: readonly UnvalidatedCourierPlaceholder[] = [
  {
    courierName: "Pathao Courier",
    adapterId: "PATHAO_SETTLEMENT",
    validationStatus: "NOT_VALIDATED",
    blockingReason:
      "No authorized Pathao settlement CSV sample or contractual fee schedule has been supplied.",
  },
  {
    courierName: "Steadfast Courier",
    adapterId: "STEADFAST_SETTLEMENT",
    validationStatus: "NOT_VALIDATED",
    blockingReason:
      "No authorized Steadfast settlement CSV sample or contractual fee schedule has been supplied.",
  },
  {
    courierName: "RedX",
    adapterId: "REDX_SETTLEMENT",
    validationStatus: "NOT_VALIDATED",
    blockingReason:
      "No authorized RedX settlement CSV sample or contractual fee schedule has been supplied.",
  },
  {
    courierName: "Paperfly",
    adapterId: "PAPERFLY_SETTLEMENT",
    validationStatus: "NOT_VALIDATED",
    blockingReason:
      "No authorized Paperfly settlement CSV sample or contractual fee schedule has been supplied.",
  },
] as const;

const REGISTERED_ADAPTERS: ReadonlyMap<string, CourierCsvAdapter> = new Map([
  [syntheticTestV1Adapter.adapterId, syntheticTestV1Adapter],
]);

export type AdapterResolutionResult =
  | {
      readonly ok: true;
      readonly adapter: CourierCsvAdapter;
    }
  | {
      readonly ok: false;
      readonly code: "ADAPTER_NOT_VALIDATED" | "UNSUPPORTED_SOURCE_FORMAT";
      readonly message: string;
    };

/**
 * Resolves a CSV adapter strictly by allowlisted ID (or safe synthetic header check).
 * Real courier IDs explicitly fail closed with ADAPTER_NOT_VALIDATED.
 * Production environments should forbid SYNTHETIC_TEST_V1 unless explicitly enabled for offline tests.
 */
export function resolveCsvAdapter(options: {
  readonly requestedAdapterId?: string;
  readonly normalizedHeaders: readonly string[];
  readonly allowSyntheticTestAdapter?: boolean;
}): AdapterResolutionResult {
  const allowSynthetic = options.allowSyntheticTestAdapter === true;
  const requested = (options.requestedAdapterId ?? "").trim().toUpperCase();

  if (requested.length > 0) {
    const unvalidated = UNVALIDATED_COURIER_ADAPTERS.find(
      (u) =>
        u.adapterId === requested ||
        u.courierName.toUpperCase().startsWith(requested),
    );
    if (unvalidated) {
      return {
        ok: false,
        code: "ADAPTER_NOT_VALIDATED",
        message: `${unvalidated.courierName} adapter (${unvalidated.adapterId}) is NOT VALIDATED: ${unvalidated.blockingReason}`,
      };
    }

    const found = REGISTERED_ADAPTERS.get(requested);
    if (!found) {
      return {
        ok: false,
        code: "UNSUPPORTED_SOURCE_FORMAT",
        message: `Unsupported courier CSV adapter "${requested}".`,
      };
    }

    if (found.validationStatus === "SYNTHETIC_TEST_ONLY" && !allowSynthetic) {
      return {
        ok: false,
        code: "ADAPTER_NOT_VALIDATED",
        message: `Adapter "${found.adapterId}" is restricted to synthetic development/testing only and cannot run in production mode.`,
      };
    }

    return { ok: true, adapter: found };
  }

  // Auto-detection only checks permitted adapters; never guesses unvalidated real courier formats
  if (allowSynthetic) {
    const check = syntheticTestV1Adapter.validateHeaders(
      options.normalizedHeaders,
    );
    if (check.matched) {
      return { ok: true, adapter: syntheticTestV1Adapter };
    }
  }

  return {
    ok: false,
    code: "UNSUPPORTED_SOURCE_FORMAT",
    message:
      "Unrecognized or unvalidated courier CSV header layout. No validated real courier adapter is configured yet.",
  };
}
