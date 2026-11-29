import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { OrderForm } from "@/components/orders/order-form";
import { ApiValidationError } from "@/server/api/validation";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  getOrderDetailById,
  OrderServiceError,
  type OrderDetailDto,
} from "@/server/services/orders";

export const instant = false;

export const metadata: Metadata = {
  title: "Edit Order — ClearCOD",
  description: "Edit eligible fields of an existing merchant COD order.",
};

export default async function EditOrderPage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}) {
  const [{ id }, requestHeaders] = await Promise.all([params, headers()]);
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "orders:write",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination={`/dashboard/orders/${id}/edit`}
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="orders">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs text-amber-900">
            Your workspace role ({resolved.shell.role}) has read-only access to
            orders. Only Owner, Admin, and Operations members can edit orders.
          </p>
          <Link
            href={`/dashboard/orders/${id}`}
            className="mt-4 inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Back to Order Details
          </Link>
        </div>
      </DashboardShell>
    );
  }

  let order: OrderDetailDto | null = null;
  let unavailableMessage: string | null = null;

  try {
    order = await getOrderDetailById(requestHeaders, id);
    if (order.orderStatus === "CANCELLED") {
      unavailableMessage =
        "Cancelled orders are final historical records and cannot be edited.";
      order = null;
    }
  } catch (error: unknown) {
    if (
      error instanceof OrderServiceError &&
      error.code === "ORDER_NOT_FOUND"
    ) {
      unavailableMessage = "This order was not found in your active workspace.";
    } else if (error instanceof ApiValidationError) {
      unavailableMessage = "Invalid order identifier.";
    } else {
      throw error;
    }
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="orders">
      <div className="mx-auto max-w-3xl space-y-4">
        <Link
          href={`/dashboard/orders/${id}`}
          className="inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
        >
          ← Back to Order Details
        </Link>
        {order ? (
          <OrderForm mode="edit" initialOrder={order} />
        ) : (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h2 className="text-base font-semibold text-[#0B1B34]">
              Order Cannot Be Edited
            </h2>
            <p className="mt-1.5 text-xs text-slate-600">{unavailableMessage}</p>
          </div>
        )}
      </div>
    </DashboardShell>
  );
}
