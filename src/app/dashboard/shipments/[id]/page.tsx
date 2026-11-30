import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ShipmentDetailPanel } from "@/components/shipments/shipment-detail-panel";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { ApiValidationError } from "@/server/api/validation";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  getShipmentDetailById,
  ShipmentServiceError,
  type ShipmentDetailDto,
} from "@/server/services/shipments";

export const instant = false;

export const metadata: Metadata = {
  title: "Shipment Details — ClearCOD",
  description: "View shipment details, manual status history, and COD basis.",
};

export default async function ShipmentDetailPage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}) {
  const [{ id }, requestHeaders] = await Promise.all([params, headers()]);
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "shipments:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination={`/dashboard/shipments/${id}`}
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="shipments">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
          Your role does not have permission to view shipments.
        </div>
      </DashboardShell>
    );
  }

  let shipment: ShipmentDetailDto | null = null;
  let notFoundMessage: string | null = null;

  try {
    shipment = await getShipmentDetailById(requestHeaders, id);
  } catch (error: unknown) {
    if (
      error instanceof ShipmentServiceError &&
      error.code === "SHIPMENT_NOT_FOUND"
    ) {
      notFoundMessage = "This shipment was not found in your active workspace.";
    } else if (error instanceof ApiValidationError) {
      notFoundMessage = "Invalid shipment identifier.";
    } else {
      throw error;
    }
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="shipments">
      {shipment ? (
        <ShipmentDetailPanel
          shipment={shipment}
          canWriteShipments={roleHasPermission(
            resolved.shell.role,
            "shipments:write",
          )}
        />
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-base font-semibold text-[#0B1B34]">
            Shipment Unavailable
          </h2>
          <p className="mt-1.5 text-xs text-slate-600">{notFoundMessage}</p>
          <Link
            href="/dashboard/shipments"
            className="mt-4 inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Return to Shipments
          </Link>
        </div>
      )}
    </DashboardShell>
  );
}
