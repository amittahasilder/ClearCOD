import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { OrderDetailPanel } from "@/components/orders/order-detail-panel";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  getOrderDetailById,
  OrderServiceError,
  type OrderDetailDto,
} from "@/server/services/orders";
import { ApiValidationError } from "@/server/api/validation";

export const instant = false;

export const metadata: Metadata = {
  title: "Order Details — ClearCOD",
  description: "View order details, expected COD value, and linked shipments.",
};

export default async function OrderDetailPage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}) {
  const [{ id }, requestHeaders] = await Promise.all([params, headers()]);
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "orders:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination={`/dashboard/orders/${id}`}
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="orders">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
          Your role does not have permission to view orders.
        </div>
      </DashboardShell>
    );
  }

  let order: OrderDetailDto | null = null;
  let notFoundMessage: string | null = null;

  try {
    order = await getOrderDetailById(requestHeaders, id);
  } catch (error: unknown) {
    if (
      error instanceof OrderServiceError &&
      error.code === "ORDER_NOT_FOUND"
    ) {
      notFoundMessage = "This order was not found in your active workspace.";
    } else if (error instanceof ApiValidationError) {
      notFoundMessage = "Invalid order identifier.";
    } else {
      throw error;
    }
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="orders">
      {order ? (
        <OrderDetailPanel
          order={order}
          canWriteOrders={roleHasPermission(resolved.shell.role, "orders:write")}
          canWriteShipments={roleHasPermission(
            resolved.shell.role,
            "shipments:write",
          )}
        />
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-base font-semibold text-[#0B1B34]">
            Order Unavailable
          </h2>
          <p className="mt-1.5 text-xs text-slate-600">{notFoundMessage}</p>
          <Link
            href="/dashboard/orders"
            className="mt-4 inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Return to Orders
          </Link>
        </div>
      )}
    </DashboardShell>
  );
}
