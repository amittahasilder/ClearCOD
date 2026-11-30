import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ShipmentForm } from "@/components/shipments/shipment-form";
import { ApiValidationError } from "@/server/api/validation";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  getShipmentDetailById,
  ShipmentServiceError,
  type ShipmentDetailDto,
} from "@/server/services/shipments";

export const instant = false;

export const metadata: Metadata = {
  title: "Edit Shipment — ClearCOD",
  description: "Edit eligible fields of a recorded courier shipment.",
};

export default async function EditShipmentPage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}) {
  const [{ id }, requestHeaders] = await Promise.all([params, headers()]);
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "shipments:write",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination={`/dashboard/shipments/${id}/edit`}
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="shipments">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs text-amber-900">
            Your workspace role ({resolved.shell.role}) has read-only access to
            shipments. Only Owner, Admin, and Operations members can edit
            shipments.
          </p>
          <Link
            href={`/dashboard/shipments/${id}`}
            className="mt-4 inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Back to Shipment Details
          </Link>
        </div>
      </DashboardShell>
    );
  }

  let shipment: ShipmentDetailDto | null = null;
  let unavailableMessage: string | null = null;

  try {
    shipment = await getShipmentDetailById(requestHeaders, id);
    if (shipment.status === "CANCELLED") {
      unavailableMessage =
        "Cancelled shipments are final historical records and cannot be edited.";
      shipment = null;
    }
  } catch (error: unknown) {
    if (
      error instanceof ShipmentServiceError &&
      error.code === "SHIPMENT_NOT_FOUND"
    ) {
      unavailableMessage = "This shipment was not found in your active workspace.";
    } else if (error instanceof ApiValidationError) {
      unavailableMessage = "Invalid shipment identifier.";
    } else {
      throw error;
    }
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="shipments">
      <div className="mx-auto max-w-3xl space-y-4">
        <Link
          href={`/dashboard/shipments/${id}`}
          className="inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
        >
          ← Back to Shipment Details
        </Link>
        {shipment ? (
          <ShipmentForm mode="edit" initialShipment={shipment} />
        ) : (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h2 className="text-base font-semibold text-[#0B1B34]">
              Shipment Cannot Be Edited
            </h2>
            <p className="mt-1.5 text-xs text-slate-600">{unavailableMessage}</p>
          </div>
        )}
      </div>
    </DashboardShell>
  );
}
