import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ShipmentForm } from "@/components/shipments/shipment-form";
import { listCouriersForOrganization } from "@/server/services/couriers";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { listEligibleOrdersForShipment } from "@/server/services/shipments";

export const instant = false;

export const metadata: Metadata = {
  title: "New Shipment — ClearCOD",
  description: "Record a manual courier dispatch for an eligible OPEN order.",
};

export default async function NewShipmentPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ orderId?: string }>;
}) {
  const [resolvedParams, requestHeaders] = await Promise.all([
    searchParams,
    headers(),
  ]);

  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "shipments:write",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/shipments/new"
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
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({resolved.shell.role}) has read-only access to
            shipments. Only Owner, Admin, and Operations members can record or
            edit shipments.
          </p>
          <Link
            href="/dashboard/shipments"
            className="mt-4 inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Return to Shipments
          </Link>
        </div>
      </DashboardShell>
    );
  }

  const [eligibleOrders, activeCouriersResult] = await Promise.all([
    listEligibleOrdersForShipment(requestHeaders),
    listCouriersForOrganization(
      requestHeaders,
      new URLSearchParams("limit=100&isActive=true&sortBy=displayName&sortDir=asc"),
    ),
  ]);

  return (
    <DashboardShell {...resolved.shell} activeNav="shipments">
      <div className="mx-auto max-w-3xl space-y-4">
        <Link
          href="/dashboard/shipments"
          className="inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
        >
          ← Back to Shipments
        </Link>
        <ShipmentForm
          mode="create"
          eligibleOrders={eligibleOrders}
          activeCouriers={activeCouriersResult.items}
          preselectedOrderId={
            typeof resolvedParams.orderId === "string"
              ? resolvedParams.orderId
              : undefined
          }
        />
      </div>
    </DashboardShell>
  );
}
